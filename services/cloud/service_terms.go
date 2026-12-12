package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

func syncStoreExpiry(ctx context.Context, tx *sql.Tx, store string) error {
	_, err := tx.ExecContext(ctx, `UPDATE keagent_account_profile p SET expires_at=s.expires_at,updated_at=now() FROM keagent_store s WHERE s.id=$1 AND p.store_id=s.id AND p.plan_type='enterprise' AND p.expiry_mode='store' AND p.expires_at IS DISTINCT FROM s.expires_at`, store)
	return err
}

const termList = `SELECT * FROM (
 SELECT 'store' kind,s.id,s.name,s.status,s.expires_at,s.expiry_mode,s.name store_name,NULL::timestamptz store_until,'' store_status,
 (SELECT count(*) FROM keagent_account_profile WHERE store_id=s.id AND expiry_mode='store') followers
 FROM keagent_store s
 UNION ALL
 SELECT 'owner',s.id,coalesce(nullif(u.name,''),u.email),s.status,s.owner_expires_at,CASE WHEN s.owner_expires_at IS NULL THEN 'store' ELSE 'fixed' END,s.name,s.expires_at,s.status,0
 FROM keagent_store s JOIN "user" u ON u.id=s.owner_user_id WHERE to_jsonb(u)->>'keagent_archived_at' IS NULL
 UNION ALL
 SELECT p.plan_type,p.user_id,coalesce(nullif(u.name,''),u.email),CASE WHEN u.banned THEN 'disabled' ELSE 'active' END,p.expires_at,p.expiry_mode,coalesce(s.name,''),s.expires_at,coalesce(s.status,''),0
 FROM keagent_account_profile p JOIN "user" u ON u.id=p.user_id LEFT JOIN keagent_store s ON s.id=p.store_id WHERE to_jsonb(u)->>'keagent_archived_at' IS NULL
 UNION ALL
 SELECT k.partner_type,k.id,coalesce(nullif(k.display_name,''),u.name,u.email),k.status,k.expires_at,CASE WHEN k.expires_at IS NULL THEN 'unset' ELSE 'fixed' END,'',NULL,'',0 FROM keagent_partner k JOIN "user" u ON u.id=k.user_id WHERE to_jsonb(u)->>'keagent_archived_at' IS NULL
 ) t ORDER BY least(expires_at,store_until) NULLS LAST,kind,id`

type termTarget struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}
type termRequest struct {
	Targets            []termTarget
	Mode, Unit, Reason string
	Count              int
	Until              *time.Time
}
type termState struct {
	Until  *time.Time `json:"until"`
	Mode   string     `json:"mode"`
	Status string     `json:"status"`
	Link   string     `json:"link"`
}

func currentTerm(ctx context.Context, tx *sql.Tx, t termTarget) (v termState, err error) {
	var q string
	switch t.Kind {
	case "personal", "enterprise":
		q = `SELECT expires_at,expiry_mode,plan_type,store_id FROM keagent_account_profile WHERE user_id=$1 FOR UPDATE`
	case "store":
		q = `SELECT expires_at,expiry_mode,status,'' FROM keagent_store WHERE id=$1 FOR UPDATE`
	case "owner":
		q = `SELECT owner_expires_at,CASE WHEN owner_expires_at IS NULL THEN 'store' ELSE 'fixed' END,status,owner_user_id FROM keagent_store WHERE id=$1 AND owner_user_id<>'' FOR UPDATE`
	case "agent", "bd":
		q = `SELECT expires_at,CASE WHEN expires_at IS NULL THEN 'unset' ELSE 'fixed' END,status,partner_type FROM keagent_partner WHERE id=$1 FOR UPDATE`
	default:
		return v, fail(422, "请选择有效服务对象")
	}
	err = tx.QueryRowContext(ctx, q, t.ID).Scan(&v.Until, &v.Mode, &v.Status, &v.Link)
	if errors.Is(err, sql.ErrNoRows) {
		return v, fail(404, "服务对象不存在")
	}
	if err == nil && ((t.Kind == "personal" || t.Kind == "enterprise") && v.Status != t.Kind || (t.Kind == "agent" || t.Kind == "bd") && v.Link != t.Kind) {
		err = fail(409, "归属已变更，请刷新后重试")
	}
	return
}
func setTerm(ctx context.Context, tx *sql.Tx, t termTarget, v termState) error {
	var err error
	switch t.Kind {
	case "personal", "enterprise":
		if v.Mode == "store" {
			err = tx.QueryRowContext(ctx, "SELECT expires_at FROM keagent_store WHERE id=$1", v.Link).Scan(&v.Until)
			if err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, `UPDATE keagent_account_profile SET expires_at=$2,expiry_mode=$3,updated_at=now() WHERE user_id=$1`, t.ID, v.Until, v.Mode)
	case "store":
		_, err = tx.ExecContext(ctx, `UPDATE keagent_store SET expires_at=$2,expiry_mode=$3,status=$4,updated_at=now() WHERE id=$1`, t.ID, v.Until, v.Mode, v.Status)
		if err == nil {
			err = syncStoreExpiry(ctx, tx, t.ID)
		}
	case "owner":
		_, err = tx.ExecContext(ctx, `UPDATE keagent_store SET owner_expires_at=$2,updated_at=now() WHERE id=$1`, t.ID, v.Until)
	case "agent", "bd":
		_, err = tx.ExecContext(ctx, `UPDATE keagent_partner SET expires_at=$2,updated_at=now() WHERE id=$1`, t.ID, v.Until)
	}
	return err
}

// Natural months are clamped to month end, including leap-day renewals.
func addTerm(base time.Time, n int, unit string) (time.Time, error) {
	base = base.In(time.FixedZone("CST", 8*3600))
	if n < 1 {
		return base, fail(422, "延长时长必须为正整数")
	}
	switch unit {
	case "day":
		if n <= 36500 {
			return base.AddDate(0, 0, n), nil
		}
	case "month", "year":
		if unit == "year" {
			if n > 100 {
				return base, fail(422, "最多延期 100 年")
			}
			n *= 12
		}
		if n <= 1200 {
			first := base.AddDate(0, n, 1-base.Day())
			day := min(base.Day(), first.AddDate(0, 1, -1).Day())
			return first.AddDate(0, 0, day-1), nil
		}
	}
	return base, fail(422, "请输入不超过 100 年的有效时长")
}

func claimServiceRequest(ctx context.Context, tx *sql.Tx, a actor, path, key string, body []byte) (bool, error) {
	if len(key) < 8 || len(key) > 128 {
		return false, fail(422, "请提供有效的业务单号")
	}
	var match bool
	err := tx.QueryRowContext(ctx, `SELECT actor_id=$2 AND operation=$3 AND request=$4::jsonb FROM keagent_service_receipt WHERE request_key=$1`, key, a.UserID, path, body).Scan(&match)
	if err == nil {
		if !match {
			return false, fail(409, "该业务单号已用于其他操作")
		}
		return true, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO keagent_service_receipt(request_key,actor_id,operation,request) VALUES($1,$2,$3,$4)`, key, a.UserID, path, body)
	return false, err
}
func changeTerms(ctx context.Context, tx *sql.Tx, a actor, in channelInput, body []byte) error {
	var r termRequest
	if json.Unmarshal(body, &r) != nil || len(r.Targets) < 1 || len(r.Targets) > 200 || strings.TrimSpace(r.Reason) == "" {
		return fail(422, "请选择 1–200 个对象并填写原因")
	}
	paid := r.Mode == "renew"
	if paid && (len(r.Targets) != 1 || in.AmountFen <= 0 || in.AmountFen > 1000000000000) {
		return fail(422, "续费须逐笔登记实际收款")
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	seen := map[termTarget]bool{}
	for _, t := range r.Targets {
		if seen[t] {
			return fail(422, "请勿重复选择对象")
		}
		seen[t] = true
		old, err := currentTerm(ctx, tx, t)
		if err != nil {
			return err
		}
		next := old
		switch r.Mode {
		case "renew", "extend":
			if paid && (t.Kind != "store" && t.Kind != "personal" || old.Status == "disabled" || old.Status == "pending") {
				return fail(422, "仅个人客户或已开通门店可以办理续费")
			}
			if old.Mode == "permanent" || old.Mode == "store" {
				return fail(409, "永久有效或跟随门店的对象不能直接延期，请调整期限模式或为门店续费")
			}
			start := now
			if old.Until != nil && old.Until.After(start) {
				start = *old.Until
			}
			end, err := addTerm(start, r.Count, r.Unit)
			if err != nil {
				return err
			}
			next.Until = &end
			next.Mode = "fixed"
		case "fixed":
			if len(r.Targets) != 1 || r.Until == nil || r.Until.Year() < 1900 || r.Until.Year() > 9999 {
				return fail(422, "请选择单个对象及具体日期")
			}
			next.Until = r.Until
			next.Mode = "fixed"
		case "store":
			if t.Kind != "enterprise" && t.Kind != "owner" {
				return fail(422, "仅企业成员与店东可跟随门店")
			}
			next.Mode = "store"
			next.Until = nil
		case "permanent":
			if t.Kind == "owner" || t.Kind == "agent" || t.Kind == "bd" {
				return fail(422, "合作角色请设置合同到期日")
			}
			next.Mode = "permanent"
			next.Until = nil
		default:
			return fail(422, "不支持的期限操作")
		}
		if t.Kind == "store" && next.Status == "expired" && (next.Until == nil || next.Until.After(now)) {
			next.Status = "active"
		}
		if t.Kind == "agent" && old.Status == "active" && next.Until != nil && next.Until.After(now) {
			var full bool
			err = tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM keagent_partner k WHERE k.id<>$1 AND k.city_code=q.city_code AND k.partner_type='agent' AND k.status='active' AND (k.expires_at IS NULL OR k.expires_at>now()))>=q.max_agents FROM keagent_region_quota q JOIN keagent_partner p ON p.city_code=q.city_code WHERE p.id=$1`, t.ID).Scan(&full)
			if err != nil {
				return err
			}
			if full {
				return fail(409, "城市代理配额已满")
			}
		}
		if paid && t.Kind == "personal" {
			var active bool
			if err = tx.QueryRowContext(ctx, `SELECT NOT coalesce(banned,false) AND to_jsonb(u)->>'keagent_archived_at' IS NULL FROM "user" u WHERE id=$1`, t.ID).Scan(&active); err != nil {
				return err
			}
			if !active {
				return fail(409, "请先恢复账号再办理续费")
			}
		}
		if err = setTerm(ctx, tx, t, next); err != nil {
			return err
		}
		after, err := currentTerm(ctx, tx, t)
		if err != nil {
			return err
		}
		meta := object{"target": t, "before": old, "after": after, "requestKey": in.RequestKey, "reason": r.Reason, "unit": r.Unit, "count": r.Count}
		if paid {
			typ, kind := "user", "personal_renew"
			if t.Kind == "store" {
				typ, kind = "store", "store_renew"
			}
			if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_order(id,order_type,target_type,target_id,amount_fen,pay_note,operator_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, in.RequestKey, kind, typ, t.ID, in.AmountFen, r.Reason, a.UserID, mustJSON(meta)); err != nil {
				return err
			}
		}
		if err = writeCreditAudit(ctx, tx, a.UserID, "service."+r.Mode, t.ID, meta); err != nil {
			return err
		}
	}
	return nil
}

func rollbackService(ctx context.Context, tx *sql.Tx, key, kind, target string) error {
	var raw []byte
	if err := tx.QueryRowContext(ctx, "SELECT metadata FROM keagent_order WHERE id=$1", key).Scan(&raw); err != nil {
		return err
	}
	var m struct {
		Target                  termTarget
		Before, After           *termState
		SeatsBefore, SeatsAfter int
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return err
	}
	if kind == "seat_purchase" {
		var n, used int
		if err := tx.QueryRowContext(ctx, `SELECT seat_limit,(SELECT count(*) FROM keagent_account_profile WHERE store_id=$1 AND plan_type='enterprise' AND NOT (user_id=s.owner_user_id AND coalesce((SELECT payload->>'ownerFreeSeat' FROM keagent_setting WHERE id='channel_policy'),'0')='1')) FROM keagent_store s WHERE id=$1 FOR UPDATE`, target).Scan(&n, &used); err != nil {
			return err
		}
		if n != m.SeatsAfter || used > m.SeatsBefore {
			return fail(409, "席位已变更或已被占用，请先核对")
		}
		_, err := tx.ExecContext(ctx, "UPDATE keagent_store SET seat_limit=$2 WHERE id=$1", target, m.SeatsBefore)
		return err
	}
	if kind != "personal_renew" && kind != "store_renew" && kind != "store_deploy" && kind != "personal_annual" {
		return nil
	}
	if m.After == nil || m.Target.ID != target {
		return fail(409, "历史订单缺少权益快照，请先人工核对服务期限")
	}
	current, err := currentTerm(ctx, tx, m.Target)
	if err != nil {
		return err
	}
	if current.Status != m.After.Status || current.Mode != m.After.Mode || current.Link != m.After.Link || !sameExpiry(current.Until, m.After.Until) {
		return fail(409, "订单后权益已变更，请从最新一笔开始核对退单")
	}
	if m.Before != nil {
		return setTerm(ctx, tx, m.Target, *m.Before)
	}
	now := time.Now()
	current.Until = &now
	current.Mode = "suspended"
	if kind == "store_deploy" {
		current.Status = "expired"
	}
	return setTerm(ctx, tx, m.Target, current)
}
func sameExpiry(a, b *time.Time) bool {
	return a == nil && b == nil || a != nil && b != nil && a.Equal(*b)
}
