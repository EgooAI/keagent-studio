package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

type bonusTier struct {
	Yuan    int64 `json:"yuan"`
	Percent int64 `json:"percent"`
}
type offerSettings struct {
	Revision       int64            `json:"revision"`
	EnterpriseRate int64            `json:"enterpriseRate"`
	Stores         map[string]int64 `json:"stores"`
	Enabled        bool             `json:"enabled"`
	Starts         *time.Time       `json:"starts"`
	Ends           *time.Time       `json:"ends"`
	FirstPercent   int64            `json:"firstPercent"`
	Days           int              `json:"days"`
	Tiers          []bonusTier      `json:"tiers"`
}

func offers(ctx context.Context, q rowQuerier) (v offerSettings, err error) {
	v.Days = 30
	v.Stores = map[string]int64{}
	v.Tiers = []bonusTier{}
	var raw []byte
	err = q.QueryRowContext(ctx, "SELECT payload FROM keagent_setting WHERE id='commercial_offers'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
		return
	}
	if err == nil {
		err = json.Unmarshal(raw, &v)
	}
	return
}
func saveOffers(ctx context.Context, tx *sql.Tx, body []byte) (object, error) {
	old, err := offers(ctx, tx)
	if err != nil {
		return nil, err
	}
	var v offerSettings
	if json.Unmarshal(body, &v) != nil || v.Days < 1 || v.Days > 3650 || v.EnterpriseRate < 0 || v.EnterpriseRate > 1000000 || v.FirstPercent < 0 || v.FirstPercent > 100 || len(v.Tiers) > 30 || v.Stores == nil {
		return nil, fail(422, "请检查换算比例、赠分比例和有效天数")
	}
	if v.Revision != old.Revision {
		return nil, fail(409, "活动已被修改，请刷新后重试")
	}
	if v.Starts != nil && v.Ends != nil && !v.Ends.After(*v.Starts) {
		return nil, fail(422, "活动截止时间必须晚于开始时间")
	}
	var last int64
	for _, t := range v.Tiers {
		if t.Yuan <= last || t.Yuan > 100000000 || t.Percent < 0 || t.Percent > 100 {
			return nil, fail(422, "请按金额从小到大填写不同档位，赠送比例为 0–100%")
		}
		last = t.Yuan
	}
	for store, rate := range v.Stores {
		var found bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM keagent_store WHERE id=$1)", store).Scan(&found); err != nil {
			return nil, err
		}
		if !found || rate < 1 || rate > 1000000 {
			return nil, fail(422, "门店无效或协议比例超出范围")
		}
	}
	v.Revision++
	_, err = tx.ExecContext(ctx, `INSERT INTO keagent_setting VALUES('commercial_offers',$1) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`, mustJSON(v))
	return object{"before": old, "after": v}, err
}

type topupPreview struct {
	ID       string `json:"id"`
	Rate     int64  `json:"rate"`
	Paid     int64  `json:"paid"`
	Gift     int64  `json:"gift"`
	Days     int    `json:"days"`
	Percent  int64  `json:"percent"`
	First    bool   `json:"first"`
	Store    string `json:"store"`
	Version  int64  `json:"version"`
	Revision int64  `json:"revision"`
}

func topupQuote(ctx context.Context, q rowQuerier, user, store string, fen int64) (v topupPreview, err error) {
	if fen <= 0 || fen > 10000000000 {
		return v, fail(422, "实收金额须大于零且不超过一亿元")
	}
	var eligible bool
	if user != "" {
		err = q.QueryRowContext(ctx, `SELECT coalesce(p.store_id,''),NOT coalesce(u.banned,false) AND to_jsonb(u)->>'keagent_archived_at' IS NULL,
 NOT EXISTS(SELECT 1 FROM keagent_order WHERE target_id=$1 AND order_type='credit_topup')
 FROM "user" u LEFT JOIN keagent_account_profile p ON p.user_id=u.id WHERE u.id=$1`, user).Scan(&store, &eligible, &v.First)
		if err == nil && eligible {
			err = requireActiveAccount(ctx, q, actor{UserID: user})
		}
	} else if store != "" {
		err = q.QueryRowContext(ctx, `SELECT status='active' AND (expires_at IS NULL OR expires_at>now()) FROM keagent_store WHERE id=$1`, store).Scan(&eligible)
	}
	if errors.Is(err, sql.ErrNoRows) || !eligible && err == nil {
		return v, fail(422, "账号或门店未启用、已归档或已到期")
	}
	if err != nil {
		return v, err
	}
	tariff, err := loadCreditTariff(ctx, q)
	if err != nil {
		return v, err
	}
	o, err := offers(ctx, q)
	if err != nil {
		return v, err
	}
	v.Store = store
	v.Rate = tariff.CreditsPerYuan
	v.Version = tariff.Version
	v.Revision = o.Revision
	v.Rate = o.rate(store, v.Rate)
	if v.Rate < 1 || v.Rate > 1000000 {
		return v, fail(422, "换算比例超出范围")
	}
	v.Paid = fen * v.Rate / 100
	if v.Paid < 1 {
		return v, fail(422, "该金额不足兑换 1 积分")
	}
	now := time.Now()
	if user != "" && o.Enabled && (o.Starts == nil || !now.Before(*o.Starts)) && (o.Ends == nil || now.Before(*o.Ends)) {
		for _, tier := range o.Tiers {
			if fen >= tier.Yuan*100 {
				v.Percent = tier.Percent
			}
		}
		if v.First {
			v.Percent = max(v.Percent, o.FirstPercent)
		}
		v.Gift = v.Paid * v.Percent / 100
		v.Days = o.Days
	}
	v.ID = fmt.Sprintf("%x", sha256.Sum256(mustJSON([]any{v, user, fen})))
	return v, nil
}
func readQuote(ctx context.Context, q rowQuerier, user, store, amount string) (topupPreview, error) {
	fen, _ := strconv.ParseInt(amount, 10, 64)
	return topupQuote(ctx, q, user, store, fen)
}
func changeBenefits(ctx context.Context, tx *sql.Tx, a actor, in channelInput, p channelPolicy) error {
	switch in.Operation {
	case "settings":
		if in.MonthlyTarget < 0 || in.MonthlyTarget > 1000000 {
			return fail(422, "请输入 0 至 1000000 的出片目标")
		}
		res, err := tx.ExecContext(ctx, "UPDATE keagent_store SET monthly_target=$2,pool_enabled=$3,updated_at=now() WHERE id=$1", in.StoreID, in.MonthlyTarget, in.PoolEnabled)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return fail(404, "门店不存在")
		}
		return nil
	case "offboard":
		if strings.TrimSpace(in.Reason) == "" {
			return fail(422, "请填写离职处理原因")
		}
		res, err := tx.ExecContext(ctx, `UPDATE keagent_account_profile p SET plan_type='personal',store_id='',agent_id='',bd_id='',expires_at=now(),expiry_mode='suspended',updated_at=now() FROM keagent_store s WHERE s.id=$1 AND s.id=p.store_id AND p.user_id=$2 AND p.plan_type='enterprise' AND s.owner_user_id<>p.user_id`, in.StoreID, in.UserID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return fail(409, "该成员已移出或仍为店东，请先核对归属")
		}
		return writeCreditAudit(ctx, tx, a.UserID, "governance.transfer", in.UserID, object{"before": in.StoreID, "after": "", "reason": in.Reason, "result": "succeeded"})
	}
	if in.StoreID == "" || in.AmountFen <= 0 || in.AmountFen > 10000000000 {
		return fail(422, "请检查门店与实收金额")
	}
	var seats int
	if err := tx.QueryRowContext(ctx, "SELECT seat_limit FROM keagent_store WHERE id=$1 AND status='active' AND (expires_at IS NULL OR expires_at>now()) FOR UPDATE", in.StoreID).Scan(&seats); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fail(409, "请先开通门店或办理续费")
		}
		return err
	}
	meta := object{"storeId": in.StoreID}
	var lot string
	var paid int64
	switch in.Operation {
	case "seat_purchase":
		if in.Count < 1 || in.Count > 200-seats || in.AmountFen != int64(in.Count)*p["seatPriceFen"] {
			return fail(422, "请核对单席价格和数量，席位总数最多为 200")
		}
		if _, err := tx.ExecContext(ctx, "UPDATE keagent_store SET seat_limit=$2,updated_at=now() WHERE id=$1", in.StoreID, seats+in.Count); err != nil {
			return err
		}
		meta["seatsBefore"] = seats
		meta["seatsAfter"] = seats + in.Count
	case "store_topup":
		v, err := topupQuote(ctx, tx, "", in.StoreID, in.AmountFen)
		if err != nil {
			return err
		}
		if v.ID != in.QuoteID {
			return fail(409, "报价已更新，请刷新后核对")
		}
		paid = v.Paid
		meta["quote"] = v
		lot, err = grantCredits(ctx, tx, "pool:"+in.StoreID, "purchased", paid, "topup_order", in.RequestKey, nil, a.UserID, in.PayNote)
		if err != nil {
			return err
		}
	default:
		return fail(422, "不支持的门店权益操作")
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO keagent_order(id,order_type,target_type,target_id,amount_fen,credits_granted,credit_lot_id,pay_note,operator_id,metadata) VALUES($1,$2,'store',$3,$4,$5,$6,$7,$8,$9)`, in.RequestKey, in.Operation, in.StoreID, in.AmountFen, paid, lot, in.PayNote, a.UserID, mustJSON(meta))
	return err
}

func (o offerSettings) rate(store string, base int64) int64 {
	if store != "" {
		if x := o.Stores[store]; x > 0 {
			return x
		}
		if o.EnterpriseRate > 0 {
			return o.EnterpriseRate
		}
	}
	return base
}
