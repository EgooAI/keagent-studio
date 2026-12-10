package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
)

type publishQuotaStatus struct {
	Limit   int   `json:"limit"`
	RetryAt int64 `json:"retryAt,omitempty"`
}

// Keep the same platform identity in one quota even if its local binding changes.
const publishAccountKey = `COALESCE('user:' || NULLIF(a.payload->>'platformUserId',''), 'binding:' || a.id)`

func publishQuota(ctx context.Context, tx *sql.Tx, actor actor, accountID string, reserve bool) (status publishQuotaStatus, err error) {
	var platform, key string
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(a.payload->>'platform','douyin'),`+publishAccountKey+`
 FROM keagent_douyin_account a WHERE a.owner_id=$1 AND a.device_id=$2 AND a.id=$3 AND NOT(a.payload ? 'unboundAt')`,
		actor.UserID, actor.DeviceID, accountID).Scan(&platform, &key)
	if errors.Is(err, sql.ErrNoRows) {
		return status, exchangeFail(409, "ACCOUNT_UNAVAILABLE", "本机发布账号不可用")
	}
	if err != nil {
		return
	}
	if reserve {
		// Serialize admissions across devices before counting committed reservations.
		if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "publish-quota:"+platform+":"+key); err != nil {
			return
		}
	}
	if err = tx.QueryRowContext(ctx, `SELECT hourly_limit FROM keagent_publish_policy WHERE id=1 FOR SHARE`).Scan(&status.Limit); err != nil {
		return
	}
	// With a lowered limit, enough old submissions must expire, not just the oldest one.
	var release sql.NullTime
	err = tx.QueryRowContext(ctx, `SELECT (SELECT CASE WHEN p.state='running' THEN now()+interval '1 hour'
 ELSE COALESCE(p.submitted_at,p.created_at)+interval '1 hour' END AS release_at
 FROM keagent_douyin_publish p JOIN keagent_douyin_account a ON a.id=p.payload->>'accountId'
 WHERE COALESCE(a.payload->>'platform','douyin')=$1 AND `+publishAccountKey+`=$2
 AND (p.state IN ('running','submitting','accepted','unknown')
      OR (p.state='canceled' AND p.payload->>'errorCode'='USER_CONFIRMED_SCHEDULE_CANCELED'))
 AND (p.state='running' OR COALESCE(p.submitted_at,p.created_at)>now()-interval '1 hour')
 ORDER BY release_at DESC OFFSET $3 LIMIT 1)`, platform, key, status.Limit-1).Scan(&release)
	if err == nil && release.Valid {
		status.RetryAt = release.Time.UnixMilli() + 1
	}
	return
}

func (s *server) adminPublishLimit(r *http.Request, a actor, body []byte) (any, error) {
	ctx := r.Context()
	if r.Method == http.MethodGet {
		var limit int
		err := s.db.QueryRowContext(ctx, `SELECT hourly_limit FROM keagent_publish_policy WHERE id=1`).Scan(&limit)
		return object{"limit": limit}, err
	}
	if r.Method != http.MethodPost {
		return nil, fail(405, "方法不支持")
	}
	var in struct {
		Limit int32 `json:"limit"`
	}
	if err := decodeExchange(body, &in); err != nil {
		return nil, err
	}
	if in.Limit < 1 {
		return nil, exchangeFail(422, "INVALID_INPUT", "每小时上限必须是正整数")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `UPDATE keagent_publish_policy SET hourly_limit=$1 WHERE id=1`, in.Limit); err != nil {
		return nil, err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "publishing.limit.update", "publishing", object{"limit": in.Limit}); err != nil {
		return nil, err
	}
	return in, s.commitEvent(ctx, tx, realtimeEvent{Type: "publishing.limit.changed", UserID: "*"})
}
