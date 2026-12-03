package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

// Start from registered accounts so recipients with no previous credit lots are included.
const compensationRecipients = `FROM "user" u WHERE NOT COALESCE(u.banned,false) AND to_jsonb(u)->>'keagent_archived_at' IS NULL`

type compensationInput struct {
	RequestKey         string `json:"requestKey"`
	Amount             int64  `json:"amount"`
	ValidityDays       int    `json:"validityDays"`
	Note               string `json:"note"`
	ExpectedRecipients int64  `json:"expectedRecipients"`
}

func (s *server) adminCreditCompensation(r *http.Request, a actor, body []byte) (any, error) {
	ctx := r.Context()
	if r.Method == http.MethodGet {
		var count int64
		if err := s.db.QueryRowContext(ctx, "SELECT count(*) "+compensationRecipients).Scan(&count); err != nil {
			return nil, err
		}
		return object{"recipientCount": count, "operatorId": a.UserID}, nil
	}
	if r.Method != http.MethodPost {
		return nil, fail(405, "不支持此操作")
	}
	var in compensationInput
	if json.Unmarshal(body, &in) != nil || !exchangeKey.MatchString(in.RequestKey) || in.ExpectedRecipients <= 0 {
		return nil, fail(422, "请核对发放人数并填写整数积分和有效期")
	}
	in.Note = strings.TrimSpace(in.Note)
	if !validExchangeText(in.Note, 300) {
		return nil, fail(422, "请填写 1–300 字的发放原因")
	}
	if in.Amount <= 0 || in.Amount > 10_000_000 || in.ValidityDays <= 0 || in.ValidityDays > 3650 {
		return nil, fail(422, "每人积分须为 1–10000000，有效期须为 1–3650 天")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	// The success audit is the durable receipt. Concurrent retries wait for the
	// first transaction and then read its result, even if the population changed.
	auditID := "credit.compensation:" + in.RequestKey
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, auditID); err != nil {
		return nil, err
	}
	var operator, note string
	var amount, recipients int64
	var days int
	err = tx.QueryRowContext(ctx, `SELECT actor_id,metadata->>'note',(metadata->>'amount')::bigint,
 (metadata->>'validityDays')::int,(metadata->>'recipientCount')::bigint FROM keagent_audit WHERE id=$1`, auditID).
		Scan(&operator, &note, &amount, &days, &recipients)
	if err == nil {
		if operator != a.UserID || note != in.Note || amount != in.Amount || days != in.ValidityDays {
			return nil, exchangeFail(409, "COMPENSATION_ALREADY_ISSUED", "上次全员补偿已发放，请先到业务审计核对，再发起新的补偿")
		}
		return object{"recipientCount": recipients, "totalAmount": recipients * amount}, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}

	expires := time.Now().AddDate(0, 0, in.ValidityDays)
	result, err := tx.ExecContext(ctx, `WITH recipients AS MATERIALIZED (
 SELECT u.id `+compensationRecipients+`
), lots AS (
 INSERT INTO keagent_credit_lot(id,owner_id,kind,initial_amount,remaining,expires_at,source,source_ref)
 SELECT replace(gen_random_uuid()::text,'-',''),id,'granted',$3,$3,$4,'admin_grant',$5
 FROM recipients WHERE (SELECT count(*) FROM recipients)=$6`+grantLotEntriesSQL,
		a.UserID, in.Note, in.Amount, expires, in.RequestKey, in.ExpectedRecipients)
	if err != nil {
		return nil, err
	}
	recipients, err = result.RowsAffected()
	if err != nil {
		return nil, err
	}
	if recipients != in.ExpectedRecipients {
		return nil, exchangeFail(409, "COMPENSATION_AUDIENCE_CHANGED", "正常账号人数已变更，请核对最新人数和总积分后重新确认")
	}
	total := recipients * in.Amount
	metadata := object{"name": "全员补偿积分", "result": "succeeded", "amount": in.Amount, "validityDays": in.ValidityDays, "note": in.Note, "recipientCount": recipients, "totalAmount": total}
	if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_audit(id,actor_id,action,target_id,metadata)
 VALUES($1,$2,'credit.compensation',$3,$4)`, auditID, a.UserID, in.RequestKey, mustJSON(metadata)); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return object{"recipientCount": recipients, "totalAmount": total}, nil
}
