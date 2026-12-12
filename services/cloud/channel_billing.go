package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"
)

type EffectivePricing struct {
	PlanType       string           `json:"planType"`
	CreditsPerYuan int64            `json:"creditsPerYuan"`
	Version        string           `json:"version"`
	Prices         map[string]int64 `json:"prices"`
}

func channelLock(ctx context.Context, tx *sql.Tx, key string) error {
	_, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, key)
	return err
}
func effectivePricingForUser(ctx context.Context, q rowQuerier, ownerID string) (p EffectivePricing, err error) {
	t, err := loadCreditTariff(ctx, q)
	if err != nil {
		return p, err
	}
	p.Prices, p.Version, p.CreditsPerYuan = t.Prices, fmt.Sprintf("v%d", t.Version), t.CreditsPerYuan
	err = q.QueryRowContext(ctx, `SELECT COALESCE((SELECT plan_type FROM keagent_account_profile WHERE user_id=$1),'personal')`, ownerID).Scan(&p.PlanType)
	if err != nil {
		return p, err
	}
	if p.PlanType == "enterprise" {
		var store string
		if err = q.QueryRowContext(ctx, "SELECT store_id FROM keagent_account_profile WHERE user_id=$1", ownerID).Scan(&store); err != nil {
			return p, err
		}
		o, e := offers(ctx, q)
		if e != nil {
			return p, e
		}
		p.CreditsPerYuan = o.rate(store, p.CreditsPerYuan)
	}
	if p.PlanType == "personal" {
		ratio, ok := new(big.Rat).SetString(t.PersonalMultiplier.String())
		if !ok || ratio.Sign() <= 0 {
			return p, fail(500, "个人版倍率配置无效")
		}
		for op, price := range p.Prices {
			numerator := new(big.Int).Mul(big.NewInt(price), ratio.Num())
			whole, remainder := new(big.Int), new(big.Int)
			whole.QuoRem(numerator, ratio.Denom(), remainder)
			if remainder.Sign() != 0 {
				whole.Add(whole, big.NewInt(1))
			}
			if !whole.IsInt64() {
				return p, fail(500, "积分单价超出范围")
			}
			p.Prices[op] = whole.Int64()
		}
	}
	return
}
func requireActiveAccount(ctx context.Context, q rowQuerier, a actor) error {
	return requireFeature(ctx, q, a, "")
}
func requireFeature(ctx context.Context, q rowQuerier, a actor, feature string) error {
	if strings.Contains(","+a.Role+",", ",admin,") {
		return nil
	}
	var expired, allowed bool
	err := q.QueryRowContext(ctx, `WITH rules AS(SELECT coalesce((SELECT payload FROM keagent_setting WHERE id='channel_policy'),'{}'::jsonb) cfg),
 customer AS(SELECT cfg,coalesce(p.plan_type,'personal') plan,p.expiry_mode,p.expires_at account_exp,s.status,s.expires_at store_exp,
 now()-make_interval(days=>CASE WHEN $2='' THEN 0 ELSE coalesce((cfg->>'graceDays')::int,0) END) cutoff
 FROM rules LEFT JOIN keagent_account_profile p ON p.user_id=$1 LEFT JOIN keagent_store s ON s.id=p.store_id)
 SELECT coalesce(expiry_mode='suspended',false) OR coalesce(account_exp<=cutoff,false) OR (plan='enterprise' AND(status IS DISTINCT FROM 'active' OR coalesce(store_exp<=cutoff,false))),
 coalesce((cfg->>(plan||$2))::int,1)=1 FROM customer`, a.UserID, feature).Scan(&expired, &allowed)
	if err != nil {
		return err
	}
	if expired {
		return creditFail(403, "ACCOUNT_EXPIRED", "账号服务已到期，请联系管理员续费")
	}
	if !allowed {
		return fail(403, "当前套餐未开通此功能，请联系管理员")
	}
	return nil
}
func pricedVideoHold(ctx context.Context, tx *sql.Tx, a actor, op, ref, key string, meta object) (creditHold, error) {
	feature := "Produce"
	if op == "video_publish" {
		feature = "Publish"
	}
	if err := requireFeature(ctx, tx, a, feature); err != nil {
		return creditHold{}, err
	}
	if op == "video_produce" {
		// A replay can attach the desktop task ID after the original source-key receipt was paid.
		// Re-renders and AI retries must reuse that paid hold and its call counter.
		var canonical string
		err := tx.QueryRowContext(ctx, `SELECT h.idem_key FROM keagent_credit_artifact_task m
   JOIN keagent_video_artifact v ON v.id=m.artifact_id AND v.owner_id=m.owner_id
   JOIN keagent_credit_hold h ON h.owner_id=m.owner_id AND h.op='video_produce' AND h.state='captured' AND h.idem_key=v.producer||':'||v.task_id
   WHERE m.owner_id=$1 AND m.task_id=$2 ORDER BY h.created_at,h.id LIMIT 1`, a.UserID, key).Scan(&canonical)
		if err == nil {
			key = canonical
		} else if !errors.Is(err, sql.ErrNoRows) {
			return creditHold{}, err
		}
	}
	p, err := effectivePricingForUser(ctx, tx, a.UserID)
	if err != nil {
		return creditHold{}, err
	}
	if meta == nil {
		meta = object{}
	}
	meta["stage"] = op
	meta["unitPrice"] = p.Prices[op]
	return holdCreditsTx(ctx, tx, a.UserID, op, ref, p.Prices[op], key, p.Version, meta)
}

// Script calls share the task's AI allowance but do not touch the wallet.
func (s *server) requireDraftScript(ctx context.Context, a actor) error {
	if err := requireFeature(ctx, s.db, a, "Produce"); err != nil {
		return err
	}
	task := billingTaskFromContext(ctx)
	if task.TaskID == "" {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = channelLock(ctx, tx, "billing:"+a.UserID+":video_produce:"+task.TaskID); err != nil {
		return err
	}
	var calls int
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM keagent_audit WHERE actor_id=$1 AND target_id=$2 AND action IN ('credit.video.draft-ai','credit.video.ai')`, a.UserID, task.TaskID).Scan(&calls)
	if err != nil {
		return err
	}
	if calls >= 10 {
		return creditFail(429, "VIDEO_AI_LIMIT", "本视频任务已达 10 次 AI 调用上限，请新建视频任务")
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "credit.video.draft-ai", task.TaskID, object{"stage": task.Stage}); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *server) reserveVideoHold(ctx context.Context, a actor, body []byte) (any, error) {
	var input object
	if json.Unmarshal(body, &input) != nil {
		return nil, fail(422, "视频任务参数无效")
	}
	ctx, err := withBillingTask(ctx, object{"billingContext": input}, "video_produce")
	if err != nil {
		return nil, err
	}
	task := billingTaskFromContext(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	_, meta := creditChargeDetails(ctx, task.TaskID, "video", 1, 0)
	h, err := pricedVideoHold(ctx, tx, a, "video_produce", task.TaskID, task.TaskID, meta)
	if err != nil {
		return nil, err
	}
	if task.EstimatedCredits != nil && h.Amount != *task.EstimatedCredits {
		current, err := effectivePricingForUser(ctx, tx, a.UserID)
		if err != nil {
			return nil, err
		}
		if current.Prices["video_produce"] != *task.EstimatedCredits || h.State != "held" {
			return nil, creditFail(409, "VIDEO_PRICE_CHANGED", "视频制作价格已更新，请核对当前价格后重新确认")
		}
		// Earlier desktop versions could reserve the former tariff while preparing the script.
		if err := releaseHoldWithReasonTx(ctx, tx, h.ID, "reprice"); err != nil {
			return nil, err
		}
		h, err = pricedVideoHold(ctx, tx, a, "video_produce", task.TaskID, task.TaskID, meta)
		if err != nil {
			return nil, err
		}
		if h.Amount != *task.EstimatedCredits {
			return nil, creditFail(409, "VIDEO_PRICE_CHANGED", "视频制作价格已更新，请重新确认")
		}
	}
	return object{"estimatedCredits": h.Amount, "estimateVersion": h.PriceVersion}, tx.Commit()
}

func (s *server) ensureVideoProduceHold(ctx context.Context, a actor) error {
	task := billingTaskFromContext(ctx)
	if task.TaskID == "" {
		return requireFeature(ctx, s.db, a, "Produce")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, meta := creditChargeDetails(ctx, task.TaskID, "video", 1, 0)
	h, err := pricedVideoHold(ctx, tx, a, "video_produce", task.TaskID, task.TaskID, meta)
	if err != nil {
		return err
	}
	var calls int
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(sum((metadata->>'aiCalls')::int),0) + (SELECT count(*) FROM keagent_audit WHERE actor_id=$1 AND target_id=$2 AND action='credit.video.draft-ai') FROM keagent_credit_hold WHERE owner_id=$1 AND op='video_produce' AND idem_key IN($2,$3)`, a.UserID, task.TaskID, h.IdemKey).Scan(&calls)
	if err != nil {
		return err
	}
	if calls >= 10 {
		return creditFail(429, "VIDEO_AI_LIMIT", "本视频任务已达 10 次 AI 调用上限，请新建视频任务")
	}
	if _, err = tx.ExecContext(ctx, `UPDATE keagent_credit_hold SET metadata=jsonb_set(metadata,'{aiCalls}',to_jsonb(COALESCE((metadata->>'aiCalls')::int,0)+1)) WHERE id=$1`, h.ID); err != nil {
		return err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "credit.video.ai", task.TaskID, object{"aiCalls": calls + 1}); err != nil {
		return err
	}
	return tx.Commit()
}
func heldByKey(ctx context.Context, tx *sql.Tx, owner, op, key string) (string, int64, error) {
	var hold string
	var amount int64
	err := tx.QueryRowContext(ctx, `SELECT id,amount FROM keagent_credit_hold WHERE owner_id=$1 AND op=$2 AND idem_key=$3 AND state='held' FOR UPDATE`, owner, op, key).Scan(&hold, &amount)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return hold, amount, err
}
func captureHoldByKeyTx(ctx context.Context, tx *sql.Tx, owner, op, key string) error {
	h, n, err := heldByKey(ctx, tx, owner, op, key)
	if err != nil || h == "" {
		return err
	}
	return captureHoldTx(ctx, tx, h, n)
}
func releaseHoldByKeyTx(ctx context.Context, tx *sql.Tx, owner, op, key, reason string) error {
	h, _, err := heldByKey(ctx, tx, owner, op, key)
	if err != nil || h == "" {
		return err
	}
	return releaseHoldWithReasonTx(ctx, tx, h, reason)
}
func (s *server) releaseVideoHold(ctx context.Context, a actor, body []byte) (any, error) {
	var in struct {
		TaskID    string `json:"taskId"`
		ReleaseID string `json:"releaseId"`
	}
	if json.Unmarshal(body, &in) != nil || !creditTaskID.MatchString(in.TaskID) || (in.ReleaseID != "" && !creditTaskID.MatchString(in.ReleaseID)) {
		return nil, fail(422, "视频任务编号无效")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = channelLock(ctx, tx, "billing:"+a.UserID+":video_produce:"+in.TaskID); err != nil {
		return nil, err
	}
	if in.ReleaseID != "" {
		res, e := tx.ExecContext(ctx, `INSERT INTO keagent_video_release_receipt VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, a.UserID, in.TaskID, in.ReleaseID)
		if e != nil {
			return nil, e
		}
		n, e := res.RowsAffected()
		if e != nil {
			return nil, e
		}
		if n == 0 {
			return object{"ok": true}, nil
		}
	}
	var exists bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_credit_artifact_task WHERE owner_id=$1 AND task_id=$2)`, a.UserID, in.TaskID).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		if err = releaseHoldByKeyTx(ctx, tx, a.UserID, "video_produce", in.TaskID, "task_canceled"); err != nil {
			return nil, err
		}
	}
	return object{"ok": true}, tx.Commit()
}

// Serialize new holds for one member and operation. Replays return before this check.
func checkMonthlyLimit(ctx context.Context, tx *sql.Tx, user, op string) error {
	suffix := "ProduceLimit"
	if op == "video_publish" {
		suffix = "PublishLimit"
	}
	var limit int64
	err := tx.QueryRowContext(ctx, `SELECT coalesce((payload->>(coalesce((SELECT plan_type FROM keagent_account_profile WHERE user_id=$1),'personal')||$2))::bigint,0) FROM keagent_setting WHERE id='channel_policy'`, user, suffix).Scan(&limit)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil || limit == 0 {
		return err
	}
	if err = channelLock(ctx, tx, "monthly:"+user+":"+op); err != nil {
		return err
	}
	var used int64
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM keagent_credit_hold WHERE owner_id=$1 AND op=$2 AND state<>'released' AND metadata->>'stage'=$2 AND created_at>=date_trunc('month',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`, user, op).Scan(&used)
	if err != nil {
		return err
	}
	if used >= limit {
		return fail(403, "本月套餐额度已用完，请联系管理员")
	}
	return nil
}
