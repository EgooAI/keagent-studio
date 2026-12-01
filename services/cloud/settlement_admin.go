package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

func (s *server) settlements(r *http.Request, a actor, path string, body []byte) (any, error) {
	ctx := r.Context()
	parts := strings.Split(path, "/")
	if r.Method == http.MethodGet {
		switch len(parts) {
		case 1:
			return channelList(ctx, s.db, "SELECT * FROM keagent_settlement_batch ORDER BY billing_month DESC")
		case 2:
			return s.settlementDetail(ctx, parts[1])
		}
		return nil, fail(404, "结佣批次不存在")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	// Receipts, refunds and competing batch generations must agree on ownership of each event.
	if err = channelLock(ctx, tx, "commercial:offline"); err != nil {
		return nil, err
	}
	var target, action string
	switch {
	case r.Method == "POST" && path == "settlements/generate":
		var input struct{ BillingMonth string }
		if json.Unmarshal(body, &input) != nil {
			return nil, fail(422, "请选择结佣月份")
		}
		target, err = generateSettlement(ctx, tx, input.BillingMonth, a.UserID)
		action = "settlement.generate"
	case r.Method == "PUT" && len(parts) == 3 && parts[1] == "items":
		target = parts[2]
		action, err = updateSettlementItem(ctx, tx, target, a.UserID, body)
	case r.Method == "POST" && len(parts) == 3 && parts[2] == "confirm":
		target, action = parts[1], "settlement.confirm"
		err = confirmSettlement(ctx, tx, target)
	default:
		return nil, fail(405, "不支持此结佣操作")
	}
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "22003" {
			return nil, fail(422, "结佣金额合计超出 bigint 范围")
		}
		return nil, err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, action, target, object{"input": json.RawMessage(bodyOrObject(body))}); err != nil {
		return nil, err
	}
	return object{"id": target}, tx.Commit()
}

func (s *server) settlementDetail(ctx context.Context, batchID string) (any, error) {
	// Keep batch totals, item amounts and source events on the same revision while a draft is being refreshed.
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	b, err := channelList(ctx, tx, "SELECT * FROM keagent_settlement_batch WHERE id=$1", batchID)
	if err != nil {
		return nil, err
	}
	if len(b) == 0 {
		return nil, fail(404, "结佣批次不存在")
	}
	items, err := channelList(ctx, tx, `SELECT i.*,coalesce(nullif(u.name,''),'未知收款人') beneficiary_name
		FROM keagent_settlement_item i LEFT JOIN "user" u ON u.id=i.beneficiary_user_id
		WHERE i.batch_id=$1 ORDER BY beneficiary_name,i.beneficiary_user_id,i.beneficiary_role`, batchID)
	if err != nil {
		return nil, err
	}
	events, err := channelList(ctx, tx, `SELECT `+commissionNameColumns+commissionNamesFrom+commissionSourceJoin+` JOIN keagent_settlement_item i ON i.id=e.settlement_item_id
		WHERE i.batch_id=$1 ORDER BY e.billing_month,e.created_at,e.id`, batchID)
	if err != nil {
		return nil, err
	}
	return object{"batch": b[0], "items": items, "events": events}, tx.Commit()
}

func generateSettlement(ctx context.Context, tx *sql.Tx, month, operator string) (string, error) {
	if _, err := time.Parse("2006-01", month); err != nil || strings.HasPrefix(month, "0000") {
		return "", fail(422, "账期须为 YYYY-MM")
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO keagent_settlement_batch(id,billing_month,operator_id) VALUES($1,$2,$3)
		ON CONFLICT(billing_month) DO NOTHING`, id(), month, operator)
	if err != nil {
		return "", err
	}
	var batchID, status string
	if err = tx.QueryRowContext(ctx, "SELECT id,status FROM keagent_settlement_batch WHERE billing_month=$1 FOR UPDATE", month).Scan(&batchID, &status); err != nil {
		return "", err
	}
	if status != "draft" {
		return "", fail(409, "已锁单，不能重算")
	}
	// Reuse draft items so that adjustments and their audit targets survive regeneration.
	const eligible = "e.settlement_item_id='' AND e.billing_month<=$2 AND e.amount_fen<>0 AND e.beneficiary_role IN ('agent','bd','store_owner')"
	_, err = tx.ExecContext(ctx, `INSERT INTO keagent_settlement_item(id,batch_id,billing_month,beneficiary_user_id,beneficiary_role)
		SELECT gen_random_uuid()::text,$1,$2,e.beneficiary_user_id,e.beneficiary_role FROM keagent_commission_event e
		WHERE `+eligible+` GROUP BY e.beneficiary_user_id,e.beneficiary_role
		ON CONFLICT(batch_id,beneficiary_user_id,beneficiary_role) DO NOTHING`, batchID, month)
	if err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, `UPDATE keagent_commission_event e SET settlement_item_id=i.id FROM keagent_settlement_item i
		WHERE i.batch_id=$1 AND e.beneficiary_user_id=i.beneficiary_user_id AND e.beneficiary_role=i.beneficiary_role AND `+eligible, batchID, month)
	if err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, `UPDATE keagent_settlement_item i SET gross_fen=g.gross,net_fen=g.gross+i.adjust_fen,updated_at=now()
		FROM (SELECT e.settlement_item_id,sum(e.amount_fen) gross FROM keagent_commission_event e
			JOIN keagent_settlement_item item ON item.id=e.settlement_item_id WHERE item.batch_id=$1 GROUP BY e.settlement_item_id) g
		WHERE i.id=g.settlement_item_id AND i.gross_fen<>g.gross`, batchID)
	if err != nil {
		return "", err
	}
	return batchID, refreshSettlementTotals(ctx, tx, batchID)
}

func refreshSettlementTotals(ctx context.Context, tx *sql.Tx, batchID string) error {
	_, err := tx.ExecContext(ctx, `UPDATE keagent_settlement_batch SET total_gross_fen=t.gross,total_adjust_fen=t.adjust,total_net_fen=t.net,updated_at=now()
		FROM (SELECT coalesce(sum(gross_fen),0) gross,coalesce(sum(adjust_fen),0) adjust,coalesce(sum(net_fen),0) net
			FROM keagent_settlement_item WHERE batch_id=$1) t WHERE id=$1 AND (total_gross_fen,total_adjust_fen,total_net_fen) IS DISTINCT FROM (t.gross,t.adjust,t.net)`, batchID)
	return err
}

func confirmSettlement(ctx context.Context, tx *sql.Tx, batchID string) error {
	var status string
	var hasItems bool
	err := tx.QueryRowContext(ctx, `SELECT status,EXISTS(SELECT 1 FROM keagent_settlement_item WHERE batch_id=$1)
		FROM keagent_settlement_batch WHERE id=$1 FOR UPDATE`, batchID).Scan(&status, &hasItems)
	if errors.Is(err, sql.ErrNoRows) {
		return fail(404, "结佣批次不存在")
	}
	if err != nil {
		return err
	}
	if status != "draft" || !hasItems {
		return fail(409, "仅含明细的草稿可以锁单")
	}
	_, err = tx.ExecContext(ctx, "UPDATE keagent_settlement_batch SET status='confirmed',confirmed_at=now(),updated_at=now() WHERE id=$1", batchID)
	return err
}

func updateSettlementItem(ctx context.Context, tx *sql.Tx, itemID, operator string, body []byte) (string, error) {
	var in struct {
		AdjustFen    *json.Number
		AdjustNote   *string
		PayoutStatus *string
		PayoutNote   *string
	}
	if err := json.Unmarshal(body, &in); err != nil {
		return "", fail(422, "调账金额须为整数分")
	}
	var batchID, status, payout, oldNote string
	err := tx.QueryRowContext(ctx, `SELECT b.id,b.status,i.payout_status,i.payout_note FROM keagent_settlement_item i
		JOIN keagent_settlement_batch b ON b.id=i.batch_id WHERE i.id=$1 FOR UPDATE OF b,i`, itemID).Scan(&batchID, &status, &payout, &oldNote)
	if errors.Is(err, sql.ErrNoRows) {
		return "", fail(404, "结佣明细不存在")
	}
	if err != nil {
		return "", err
	}
	if in.PayoutStatus == nil && in.PayoutNote == nil {
		if status != "draft" {
			return "", fail(409, "已锁单，不能调账")
		}
		if in.AdjustFen == nil || in.AdjustNote == nil || strings.TrimSpace(*in.AdjustNote) == "" {
			return "", fail(422, "请输入整数分调账金额及原因")
		}
		amount, err := in.AdjustFen.Int64()
		if err != nil {
			return "", fail(422, "金额须为 bigint 范围内的整数分")
		}
		_, err = tx.ExecContext(ctx, `UPDATE keagent_settlement_item SET adjust_fen=$2,adjust_note=$3,net_fen=gross_fen+$2,updated_at=now() WHERE id=$1`, itemID, amount, strings.TrimSpace(*in.AdjustNote))
		if err != nil {
			return "", err
		}
		return "settlement.adjust", refreshSettlementTotals(ctx, tx, batchID)
	}
	if in.AdjustFen != nil || in.AdjustNote != nil || in.PayoutStatus == nil || *in.PayoutStatus != "paid" {
		return "", fail(422, "请选择单一调账或打款操作")
	}
	if status == "draft" {
		return "", fail(409, "请先确认锁单")
	}
	note := ""
	if in.PayoutNote != nil {
		note = strings.TrimSpace(*in.PayoutNote)
	}
	if payout == "paid" {
		if oldNote != note {
			return "", fail(409, "已打款，不能更改记录")
		}
		return "settlement.payout", nil
	}
	_, err = tx.ExecContext(ctx, `UPDATE keagent_settlement_item SET payout_status='paid',payout_note=$2,paid_at=now(),updated_at=now() WHERE id=$1`, itemID, note)
	if err != nil {
		return "", err
	}
	result, err := tx.ExecContext(ctx, `UPDATE keagent_settlement_batch SET status='paid',paid_at=now(),updated_at=now() WHERE id=$1 AND status='confirmed'
		AND NOT EXISTS(SELECT 1 FROM keagent_settlement_item WHERE batch_id=$1 AND payout_status='pending')`, batchID)
	if err != nil {
		return "", err
	}
	if n, err := result.RowsAffected(); err != nil {
		return "", err
	} else if n > 0 {
		return "settlement.payout", writeCreditAudit(ctx, tx, operator, "settlement.paid", batchID, object{"lastItemId": itemID})
	}
	return "settlement.payout", nil
}
