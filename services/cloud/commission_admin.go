package main

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

const billingMonthSQL = "to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM')"

type receipt struct{ id, source, store string }

func (o receipt) event(ctx context.Context, tx *sql.Tx, kind, role, user string, fen, credits, bps int64) error {
	if user == "" {
		return nil
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO keagent_commission_event(id,order_id,event_type,beneficiary_role,beneficiary_user_id,billing_month,amount_fen,credit_amount,rate_bps,store_id,source_user_id) VALUES($1,$2,$3,$4,$5,`+billingMonthSQL+`,$6,$7,$8,$9,$10)`, id(), o.id, kind, role, user, fen, credits, bps, o.store, o.source)
	return err
}
func partnerUser(ctx context.Context, tx *sql.Tx, key string) (string, error) {
	if key == "" {
		return "", nil
	}
	var user string
	err := tx.QueryRowContext(ctx, `SELECT user_id FROM keagent_partner WHERE id=$1 AND status='active' AND (expires_at IS NULL OR expires_at>now())`, key).Scan(&user)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return user, err
}
func signupOrder(ctx context.Context, tx *sql.Tx, a actor, in channelInput, p channelPolicy, kind string) error {
	target, typ, fen, bd, bdBonus := in.ID, "store", p["storeDeployFeeFen"], in.BDID, p["bdStoreBonusFen"]
	o := receipt{id: id(), store: in.ID}
	referral := p["referralStoreCredits"]
	switch kind {
	case "agent_fee":
		typ = "partner"
		fen = p["agentFeeFen"]
		bd = in.ParentBDID
		bdBonus = p["bdAgentBonusFen"]
		o.store = ""
		referral = 0
	case "personal_annual":
		typ = "user"
		target = in.UserID
		fen = p["personalAnnualFeeFen"]
		bdBonus = p["bdPersonalBonusFen"]
		o.source = in.UserID
		o.store = ""
		referral = p["referralPersonalCredits"]
	}
	meta := object{"agentId": in.AgentID, "storeId": o.store}
	if kind != "agent_fee" {
		t := termTarget{Kind: "store", ID: target}
		if typ == "user" {
			t.Kind = "personal"
		}
		snap, e := currentTerm(ctx, tx, t)
		if e != nil {
			return e
		}
		meta["target"] = t
		meta["after"] = snap
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO keagent_order(id,order_type,target_type,target_id,amount_fen,pay_note,operator_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, o.id, kind, typ, target, fen, in.PayNote, a.UserID, mustJSON(meta))
	if err != nil {
		return err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "channel.order.activate", o.id, object{"orderType": kind, "targetId": target, "amountFen": fen}); err != nil {
		return err
	}
	if kind == "store_deploy" && in.AgentID != "" {
		var user string
		err = tx.QueryRowContext(ctx, `SELECT user_id FROM keagent_partner WHERE id=$1 FOR UPDATE`, in.AgentID).Scan(&user)
		if err != nil {
			return err
		}
		var ordinal int64
		err = tx.QueryRowContext(ctx, `SELECT count(*) FROM keagent_order WHERE order_type='store_deploy' AND status='activated' AND metadata->>'agentId'=$1 AND to_char(activated_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM')=`+billingMonthSQL, in.AgentID).Scan(&ordinal)
		if err != nil {
			return err
		}
		bonus := p["agentTierLowFen"]
		if ordinal > p["agentTierThreshold"] {
			bonus = p["agentTierHighFen"]
		}
		if err = o.event(ctx, tx, "agent_tier_bonus", "agent", user, bonus, 0, 0); err != nil {
			return err
		}
	}
	user, err := partnerUser(ctx, tx, bd)
	if err != nil {
		return err
	}
	if err = o.event(ctx, tx, "bd_signup_bonus", "bd", user, bdBonus, 0, 0); err != nil {
		return err
	}
	if referral > 0 && in.ReferrerUserID != "" {
		exp := time.Now().AddDate(0, 0, int(p["referralGrantValidityDays"]))
		if _, err = grantCredits(ctx, tx, in.ReferrerUserID, "granted", referral, "referral_grant", o.id, &exp, a.UserID, "转介绍奖励"); err != nil {
			return err
		}
		return o.event(ctx, tx, "referral_credits", "referrer", in.ReferrerUserID, 0, referral, 0)
	}
	return nil
}
func recordTopup(ctx context.Context, tx *sql.Tx, a actor, in channelInput) (string, error) {
	var err error
	if err := requireCreditUser(ctx, tx, in.UserID); err != nil {
		return "", err
	}
	o := receipt{id: in.ID, source: in.UserID}
	if in.RequestKey != "" {
		o.id = in.RequestKey
	}
	var same bool
	err = tx.QueryRowContext(ctx, `SELECT order_type='credit_topup' AND target_id=$2 AND amount_fen=$3 AND pay_note=$4 FROM keagent_order WHERE id=$1`, o.id, in.UserID, in.AmountFen, in.PayNote).Scan(&same)
	if err == nil {
		if same {
			return o.id, nil
		}
		return "", fail(409, "收款单编号已使用")
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	var agent, owner, bd string
	err = tx.QueryRowContext(ctx, `SELECT s.id,s.agent_id,s.owner_user_id,s.bd_id FROM keagent_account_profile p JOIN keagent_store s ON s.id=p.store_id WHERE p.user_id=$1 AND plan_type='enterprise'`, in.UserID).Scan(&o.store, &agent, &owner, &bd)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	quote, err := topupQuote(ctx, tx, in.UserID, "", in.AmountFen)
	if err != nil {
		return "", err
	}
	if in.QuoteID != "" && in.QuoteID != quote.ID {
		return "", fail(409, "充值规则或客户权益已更新，请重新确认到账积分")
	}
	credits := quote.Paid
	if quote.Gift > 0 {
		until := time.Now().AddDate(0, 0, quote.Days)
		if _, err = grantCredits(ctx, tx, in.UserID, "granted", quote.Gift, "campaign", o.id, &until, a.UserID, "充值活动赠分"); err != nil {
			return "", err
		}
	}
	lot, err := grantCredits(ctx, tx, in.UserID, "purchased", credits, "topup_order", o.id, nil, a.UserID, in.PayNote)
	if err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO keagent_order(id,order_type,target_type,target_id,amount_fen,credits_granted,credit_lot_id,pay_note,operator_id,metadata) VALUES($1,'credit_topup','user',$2,$3,$4,$5,$6,$7,$8)`, o.id, in.UserID, in.AmountFen, credits, lot, in.PayNote, a.UserID, mustJSON(object{"storeId": o.store, "agentId": agent, "bdId": bd, "ownerUserId": owner, "quote": quote}))
	if err == nil {
		err = writeCreditAudit(ctx, tx, a.UserID, "channel.order.activate", o.id, object{"ownerId": in.UserID, "orderId": o.id, "amountFen": in.AmountFen, "amount": credits, "lotId": lot, "storeId": o.store, "reason": in.PayNote, "result": "succeeded"})
	}
	return o.id, err
}

// Read the current plan, store, active partners and rates in one PostgreSQL snapshot.
// No commercial advisory lock is needed. An unseeded policy simply yields no events.
func recordVideoCommissionTx(ctx context.Context, tx *sql.Tx, hold creditHold, captured []creditAllocation) error {
	if hold.Op != "video_produce" || len(captured) == 0 {
		return nil
	}
	// Check the credit-only data first so an unseeded installation can settle
	// holds even when its channel tables have not been created yet.
	var purchased, granted int64
	err := tx.QueryRowContext(ctx, `
SELECT coalesce(sum(a.amount) FILTER (WHERE l.kind='purchased'),0),
       coalesce(sum(a.amount) FILTER (WHERE l.kind='granted'),0)
FROM jsonb_to_recordset($1::jsonb) AS a("lotId" text, amount bigint)
JOIN keagent_credit_lot l ON l.id=a."lotId"
WHERE a.amount>0 AND EXISTS (SELECT 1 FROM keagent_setting WHERE id='channel_policy')`,
		mustJSON(captured)).Scan(&purchased, &granted)
	if err != nil || purchased == 0 {
		return err
	}
	meta := object{"holdId": hold.ID, "taskId": hold.RefID, "idemKey": hold.IdemKey,
		"purchasedSpent": purchased, "grantedSpent": granted, "mixed": granted > 0}
	_, err = tx.ExecContext(ctx, `
WITH policy AS (
  SELECT `+videoPolicySQL+` AS rates FROM keagent_setting WHERE id='channel_policy'
)
INSERT INTO keagent_commission_event
  (id,order_id,event_type,beneficiary_user_id,beneficiary_role,billing_month,amount_fen,store_id,source_user_id,metadata)
SELECT gen_random_uuid()::text,$1,'video_rev_share',b.user_id,b.role,`+billingMonthSQL+`,
       b.fen,s.id,p.user_id,$2::jsonb
FROM keagent_account_profile p
JOIN keagent_store s ON s.id=p.store_id
LEFT JOIN keagent_partner agent ON agent.id=s.agent_id AND agent.status='active' AND (agent.expires_at IS NULL OR agent.expires_at>now())
LEFT JOIN keagent_partner bd ON bd.id=s.bd_id AND bd.status='active' AND (bd.expires_at IS NULL OR bd.expires_at>now())
CROSS JOIN policy
CROSS JOIN LATERAL (VALUES
  ('agent',agent.user_id,(rates->>'agentVideoShareFen')::bigint),
  ('store_owner',CASE WHEN s.owner_expires_at IS NULL OR s.owner_expires_at>now() THEN s.owner_user_id END,(rates->>'storeOwnerVideoShareFen')::bigint),
  ('bd',bd.user_id,(rates->>'bdVideoShareFen')::bigint)
) AS b(role,user_id,fen)
WHERE p.user_id=$3 AND p.plan_type='enterprise' AND b.user_id<>'' AND b.fen>0
ON CONFLICT (order_id,event_type,beneficiary_user_id,beneficiary_role) DO NOTHING`,
		"hold:"+hold.ID, mustJSON(meta), hold.OwnerID)
	return err
}

func refundOrder(ctx context.Context, tx *sql.Tx, a actor, key string, reasons ...string) error {
	reason := "订单退单"
	if len(reasons) > 0 && strings.TrimSpace(reasons[0]) != "" {
		reason = strings.TrimSpace(reasons[0])
	}
	if len([]rune(reason)) > 300 {
		return fail(422, "退单原因最多 300 字")
	}
	var status, lot, user, kind string
	var granted, fen int64
	err := tx.QueryRowContext(ctx, `SELECT status,credit_lot_id,target_id,credits_granted,order_type,amount_fen FROM keagent_order WHERE id=$1 FOR UPDATE`, key).Scan(&status, &lot, &user, &granted, &kind, &fen)
	if errors.Is(err, sql.ErrNoRows) {
		return fail(404, "收款单不存在")
	}
	if err != nil || status == "refunded" {
		return err
	}
	if err = rollbackService(ctx, tx, key, kind, user); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO keagent_commission_event(id,order_id,event_type,beneficiary_user_id,beneficiary_role,billing_month,amount_fen,credit_amount,rate_bps,store_id,source_user_id,metadata)
 SELECT 'refund-'||id,order_id,'refund_clawback',beneficiary_user_id,beneficiary_role,`+billingMonthSQL+`,-amount_fen,-credit_amount,rate_bps,store_id,source_user_id,jsonb_build_object('originalEventId',id) FROM keagent_commission_event WHERE order_id=$1 AND event_type NOT IN ('refund_clawback','video_rev_share')`, key)
	if err != nil {
		return err
	}
	if err = reverseBonus(ctx, tx, key, a.UserID); err != nil {
		return err
	}
	if kind == "store_topup" {
		user = "pool:" + user
	}
	if kind == "credit_topup" || kind == "store_topup" {
		var held int64
		var available int64
		err = tx.QueryRowContext(ctx, `SELECT remaining,held FROM keagent_credit_lot WHERE id=$1 FOR UPDATE`, lot).Scan(&available, &held)
		if err != nil {
			return err
		}
		if held > 0 {
			return fail(409, "仍有在途冻结，请结算后再退单")
		}
		if _, err = tx.ExecContext(ctx, `UPDATE keagent_credit_lot SET remaining=0 WHERE id=$1`, lot); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_credit_ledger(id,owner_id,kind,lot_id,amount,ref_id,operator_id) VALUES($1,$2,'adjust',$3,$4,$5,$6)`, id(), user, lot, -available, key, a.UserID); err != nil {
			return err
		}
		if err = writeCreditAudit(ctx, tx, a.UserID, "credit.topup.refund", key, object{"recovered": available, "shortfall": granted - available, "orderId": key, "ownerId": user, "amountFen": fen, "before": available, "after": 0, "reason": reason, "result": "succeeded"}); err != nil {
			return err
		}
	}
	if kind != "credit_topup" {
		if err = writeCreditAudit(ctx, tx, a.UserID, "channel.order.refund", key, object{"orderId": key, "before": "已入账", "after": "已退款", "amountFen": fen, "reason": reason, "result": "succeeded"}); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `UPDATE keagent_order SET status='refunded',refunded_at=now(),metadata=metadata||jsonb_build_object('refundOperator',$2::text,'refundReason',$3::text) WHERE id=$1`, key, a.UserID, reason)
	return err
}

func reverseBonus(ctx context.Context, tx *sql.Tx, key, operator string) error {
	var pending bool
	if err := tx.QueryRowContext(ctx, `SELECT coalesce(bool_or(held>0),false) FROM (SELECT held FROM keagent_credit_lot WHERE source_ref=$1 AND source IN ('campaign','referral_grant') ORDER BY id FOR UPDATE) locked`, key).Scan(&pending); err != nil {
		return err
	}
	if pending {
		return fail(409, "关联赠分仍有冻结，请先完成对账")
	}
	_, err := tx.ExecContext(ctx, `WITH prior AS (SELECT id,owner_id,remaining FROM keagent_credit_lot WHERE source_ref=$1 AND source IN ('campaign','referral_grant') AND remaining>0 FOR UPDATE),
 changed AS(UPDATE keagent_credit_lot l SET remaining=0 FROM prior p WHERE l.id=p.id AND l.held=0 RETURNING p.*)
 INSERT INTO keagent_credit_ledger(id,owner_id,kind,lot_id,amount,ref_id,operator_id) SELECT gen_random_uuid()::text,owner_id,'adjust',id,-remaining,$1,$2 FROM changed`, key, operator)
	return err
}
