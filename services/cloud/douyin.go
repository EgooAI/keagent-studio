package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/mail"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	"github.com/jackc/pgx/v5/pgconn"
)

const douyinSchema = `
CREATE TABLE IF NOT EXISTS keagent_douyin_account (
 id text PRIMARY KEY, owner_id text NOT NULL, device_id text NOT NULL, payload jsonb NOT NULL);
CREATE INDEX IF NOT EXISTS keagent_douyin_account_owner ON keagent_douyin_account(owner_id,device_id);
CREATE TABLE IF NOT EXISTS keagent_douyin_publish (
 id text PRIMARY KEY, owner_id text NOT NULL, device_id text NOT NULL, artifact_id text NOT NULL,
 handoff_id text NOT NULL REFERENCES keagent_artifact_handoff(id), request_key text NOT NULL,
 fingerprint text NOT NULL, state text NOT NULL, payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), heartbeat_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,request_key));
CREATE INDEX IF NOT EXISTS keagent_douyin_publish_owner ON keagent_douyin_publish(owner_id,created_at DESC);
ALTER TABLE keagent_douyin_publish ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
-- Include recent receipts from before submission times were recorded separately.
UPDATE keagent_douyin_publish SET submitted_at=heartbeat_at
 WHERE submitted_at IS NULL AND heartbeat_at>now()-interval '1 hour'
 AND (state IN ('submitting','accepted','unknown') OR (state='canceled' AND payload->>'errorCode'='USER_CONFIRMED_SCHEDULE_CANCELED'));
CREATE INDEX IF NOT EXISTS keagent_publish_quota_account ON keagent_douyin_publish ((payload->>'accountId'), (COALESCE(submitted_at,created_at))) WHERE state IN ('running','submitting','accepted','unknown') OR (state='canceled' AND payload->>'errorCode'='USER_CONFIRMED_SCHEDULE_CANCELED');
CREATE TABLE IF NOT EXISTS keagent_publish_policy (
 id integer PRIMARY KEY CHECK(id=1), hourly_limit integer NOT NULL CHECK(hourly_limit > 0));
INSERT INTO keagent_publish_policy VALUES(1,2) ON CONFLICT DO NOTHING;
-- Older clients could bind multiple profiles for one platform on the same device.
DO $migration$
BEGIN
 IF to_regclass(format('%I.keagent_douyin_account_platform_slot', current_schema())) IS NULL THEN
  LOCK TABLE keagent_douyin_account IN SHARE ROW EXCLUSIVE MODE;
  WITH ranked AS (
   SELECT a.id, row_number() OVER (
    PARTITION BY a.owner_id,a.device_id,COALESCE(a.payload->>'platform','douyin')
    ORDER BY EXISTS(SELECT 1 FROM keagent_douyin_publish p WHERE p.owner_id=a.owner_id AND p.device_id=a.device_id
      AND p.payload->>'accountId'=a.id AND p.state IN ('running','submitting','unknown')) DESC,
     (a.payload->>'loginStatus'='logged_in') DESC NULLS LAST,
     (a.payload->>'savedProfile'='true') DESC NULLS LAST,
     (a.payload->>'lastCheckedAt')::timestamptz DESC NULLS LAST,a.id
   ) AS position
   FROM keagent_douyin_account a WHERE NOT (a.payload ? 'unboundAt')
    AND COALESCE(a.payload->>'platform','douyin') IN ('douyin','channels')
  )
  UPDATE keagent_douyin_account a SET payload=a.payload||jsonb_build_object('unboundAt',now())
  FROM ranked r WHERE r.id=a.id AND r.position>1;
  CREATE UNIQUE INDEX IF NOT EXISTS keagent_douyin_account_platform_slot
   ON keagent_douyin_account(owner_id,device_id,(COALESCE(payload->>'platform','douyin')))
   WHERE NOT (payload ? 'unboundAt') AND COALESCE(payload->>'platform','douyin') IN ('douyin','channels');
 END IF;
END $migration$;
CREATE INDEX IF NOT EXISTS keagent_douyin_publish_created ON keagent_douyin_publish(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS keagent_douyin_publish_artifact ON keagent_douyin_publish(owner_id,artifact_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS keagent_douyin_health (
 id integer PRIMARY KEY CHECK(id=1), failures integer NOT NULL DEFAULT 0, window_at timestamptz,
 incident boolean NOT NULL DEFAULT false);
INSERT INTO keagent_douyin_health(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS keagent_douyin_observation (record_id text PRIMARY KEY, state text NOT NULL);
CREATE TABLE IF NOT EXISTS keagent_douyin_mail (
 id text PRIMARY KEY, kind text NOT NULL, record_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 next_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, attempts integer NOT NULL DEFAULT 0);
`

type douyinInput struct {
	Platform    string   `json:"platform,omitempty"`
	RequestKey  string   `json:"requestKey"`
	HandoffID   string   `json:"handoffId"`
	AccountID   string   `json:"accountId"`
	Title       string   `json:"title"`
	ShortTitle  *string  `json:"shortTitle,omitempty"`
	Description string   `json:"description"`
	Hashtags    []string `json:"hashtags"`
	CoverRef    string   `json:"coverRef,omitempty"`
	Batch       bool     `json:"batch,omitempty"`
	ScheduledAt int64    `json:"scheduledAt,omitempty"`
}
type douyinLog struct {
	Step       string `json:"step"`
	Status     string `json:"status"`
	Timestamp  string `json:"timestamp"`
	DurationMS int64  `json:"durationMs,omitempty"`
	ErrorCode  string `json:"errorCode,omitempty"`
}

const remoteReconcileCondition = `p.state='unknown' AND (p.heartbeat_at < now()-interval '7 days' OR EXISTS(SELECT 1 FROM keagent_device d WHERE d.id=p.device_id AND d.owner_id=p.owner_id AND d.revoked))`

type douyinRecord struct {
	RemoteReconcile bool `json:"remoteReconcile,omitempty"`
	douyinInput
	ID           string      `json:"id"`
	OwnerID      string      `json:"ownerId"`
	DeviceID     string      `json:"deviceId"`
	ArtifactID   string      `json:"artifactId"`
	State        string      `json:"state"`
	Progress     int         `json:"progress"`
	CreatedAt    string      `json:"createdAt"`
	UpdatedAt    string      `json:"updatedAt"`
	ExternalID   string      `json:"externalId,omitempty"`
	URL          string      `json:"url,omitempty"`
	ResultSource string      `json:"resultSource,omitempty"`
	ErrorCode    string      `json:"errorCode,omitempty"`
	Logs         []douyinLog `json:"logs"`
}

var douyinWord = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)
var douyinStep = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
var douyinPostID = regexp.MustCompile(`^[0-9]{5,30}$`)
var channelsShortTitle = regexp.MustCompile(`^[\p{L}\p{N}《》“”:+?%°]{7,15}$`)

func (v douyinInput) fingerprint() string {
	// Old desktop requests omitted the platform for Douyin.
	if v.Platform == "douyin" {
		v.Platform = ""
	}
	return exchangeFingerprint(v)
}

func validateDouyinInput(v douyinInput) error {
	if v.Platform != "" && v.Platform != "channels" && v.Platform != "douyin" {
		return exchangeFail(422, "INVALID_INPUT", "发布平台无效")
	}
	if v.ShortTitle != nil && (v.Platform != "channels" || !channelsShortTitle.MatchString(*v.ShortTitle)) {
		return exchangeFail(422, "INVALID_INPUT", "视频号短标题须为 7 至 15 个字符，可使用文字、数字及《》“”:+?%°")
	}
	caption := strings.TrimSpace(v.Description)
	if v.Hashtags == nil || len(v.Hashtags) > 30 {
		return exchangeFail(422, "INVALID_INPUT", "话题过多")
	}
	for _, tag := range v.Hashtags {
		clean := strings.TrimPrefix(tag, "#")
		if clean == "" || len(utf16.Encode([]rune(clean))) > 100 || strings.ContainsAny(clean, "# \t\r\n\x00") {
			return exchangeFail(422, "INVALID_INPUT", "话题格式无效")
		}
		for _, r := range clean {
			if unicode.IsSpace(r) || r < 32 {
				return exchangeFail(422, "INVALID_INPUT", "话题格式无效")
			}
		}
		if caption != "" {
			caption += " "
		}
		caption += "#" + clean
	}
	if !exchangeKey.MatchString(v.RequestKey) || !exchangeID.MatchString(v.HandoffID) || !exchangeID.MatchString(v.AccountID) || strings.TrimSpace(v.Title) == "" || len(utf16.Encode([]rune(v.Title))) > 30 || len(utf16.Encode([]rune(caption))) > 1000 || (v.CoverRef != "" && !exchangeID.MatchString(v.CoverRef)) {
		return exchangeFail(422, "INVALID_INPUT", "发布参数无效；标题最多30字符，正文与话题合计最多1000字符")
	}
	if v.ScheduledAt != 0 && (v.Batch || v.ScheduledAt < 0 || v.ScheduledAt%60 != 0) {
		return exchangeFail(422, "INVALID_SCHEDULE", "定时发布须选择有效的单条预约时间")
	}
	for _, r := range v.Title + v.Description + strings.Join(v.Hashtags, "") {
		if r < 32 && r != '\n' && r != '\r' && r != '\t' {
			return exchangeFail(422, "INVALID_INPUT", "文案包含无效字符")
		}
	}
	return nil
}
func validDouyinResult(externalID, link string) bool {
	return douyinPostID.MatchString(externalID) && link == "https://www.douyin.com/video/"+externalID
}
func validDouyinLogs(logs []douyinLog) bool {
	if logs == nil || len(logs) > 128 {
		return false
	}
	for _, entry := range logs {
		_, err := time.Parse(time.RFC3339Nano, entry.Timestamp)
		if !douyinStep.MatchString(entry.Step) || err != nil || entry.DurationMS < 0 || entry.DurationMS > 86400000 || (entry.Status != "started" && entry.Status != "completed" && entry.Status != "failed") || (entry.ErrorCode != "" && !douyinWord.MatchString(entry.ErrorCode)) {
			return false
		}
	}
	return true
}
func readDouyinRecord(ctx context.Context, q exchangeReader, owner, recordID string, lock bool) (douyinRecord, error) {
	var v douyinRecord
	var raw []byte
	query := `SELECT payload FROM keagent_douyin_publish WHERE owner_id=$1 AND id=$2`
	if lock {
		query += ` FOR UPDATE`
	}
	err := q.QueryRowContext(ctx, query, owner, recordID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return v, exchangeFail(404, "NOT_FOUND", "发布记录不存在")
	}
	if err != nil {
		return v, err
	}
	err = json.Unmarshal(raw, &v)
	return v, err
}

// A late platform receipt may follow an interrupted attempt whose hold the sweeper already released.
func capturePublishedRecord(ctx context.Context, tx *sql.Tx, v douyinRecord) error {
	var state, version, holdID string
	var uncollected bool
	var amount int64
	err := tx.QueryRowContext(ctx, `SELECT state,amount,price_version,id,metadata ? 'uncollectedCredits' FROM keagent_credit_hold WHERE owner_id=$1 AND op='video_publish' AND idem_key=$2 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE`, v.OwnerID, v.RequestKey).Scan(&state, &amount, &version, &holdID, &uncollected)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	} // Publication created before per-platform billing.
	if err != nil {
		return err
	}
	if uncollected {
		return nil
	}
	if state == "released" {
		if _, err = holdCreditsTx(ctx, tx, v.OwnerID, "video_publish", v.ID, amount, v.RequestKey, version, object{"platform": v.Platform, "artifactId": v.ArtifactID}); err != nil {
			var insufficient codedFault
			if errors.As(err, &insufficient) && insufficient.code == "CREDITS_INSUFFICIENT" {
				if _, err = tx.ExecContext(ctx, `UPDATE keagent_credit_hold SET metadata=metadata || $2::jsonb WHERE id=$1`, holdID, mustJSON(object{"uncollectedCredits": amount})); err != nil {
					return err
				}
				return writeCreditAudit(ctx, tx, v.OwnerID, "credit.publish.uncollected", v.ID, object{"amount": amount, "holdId": holdID, "reason": "late_receipt"})
			}
			return err
		}
	}
	return captureHoldByKeyTx(ctx, tx, v.OwnerID, "video_publish", v.RequestKey)
}
func writeDouyinRecord(ctx context.Context, tx *sql.Tx, v douyinRecord) error {
	if v.State == "accepted" {
		if err := capturePublishedRecord(ctx, tx, v); err != nil {
			return err
		}
	}
	if v.State == "failed" || v.State == "canceled" {
		if err := releaseHoldByKeyTx(ctx, tx, v.OwnerID, "video_publish", v.RequestKey, "publish_"+v.State); err != nil {
			return err
		}
	}
	raw, _ := json.Marshal(v)
	_, err := tx.ExecContext(ctx, `UPDATE keagent_douyin_publish SET payload=$3,state=$4,heartbeat_at=now(),
 submitted_at=CASE WHEN submitted_at IS NOT NULL THEN submitted_at
 WHEN state='running' AND $4='submitting' THEN now()
 WHEN $4 IN ('accepted','unknown') THEN heartbeat_at ELSE NULL END
 WHERE owner_id=$1 AND id=$2`, v.OwnerID, v.ID, raw, v.State)
	return err
}
func (s *server) douyin(ctx context.Context, a actor, operation string, body []byte) (any, error) {
	if operation == "accounts/list" {
		rr, err := s.db.QueryContext(ctx, `SELECT payload FROM keagent_douyin_account WHERE owner_id=$1 AND NOT(payload ? 'unboundAt') AND COALESCE(payload->>'platform','douyin') IN ('douyin','channels') ORDER BY id`, a.UserID)
		if err != nil {
			return nil, err
		}
		defer rr.Close()
		items := []object{}
		for rr.Next() {
			var raw []byte
			var v object
			if err = rr.Scan(&raw); err != nil {
				return nil, err
			}
			if err = json.Unmarshal(raw, &v); err != nil {
				return nil, err
			}
			if v["platform"] == nil {
				v["platform"] = "douyin"
			}
			items = append(items, v)
		}
		return object{"items": items}, rr.Err()
	}
	if operation == "workspace" {
		return s.publishWorkspace(ctx, a, body)
	}
	if operation == "records/list" {
		var in struct {
			Platform   string `json:"platform"`
			ArtifactID string `json:"artifactId"`
			Limit      int    `json:"limit"`
			Offset     int    `json:"offset"`
		}
		if err := decodeExchange(body, &in); err != nil {
			return nil, err
		}
		if in.Limit == 0 {
			in.Limit = 20
		}
		if in.Limit < 1 || in.Limit > 100 || in.Offset < 0 || (in.Platform != "" && in.Platform != "douyin" && in.Platform != "channels") {
			return nil, exchangeFail(422, "INVALID_INPUT", "分页参数无效")
		}
		where := ` WHERE owner_id=$1 AND ($2='' OR artifact_id=$2) AND ($3='' OR COALESCE(payload->>'platform','douyin')=$3)`
		var total int
		if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM keagent_douyin_publish`+where, a.UserID, in.ArtifactID, in.Platform).Scan(&total); err != nil {
			return nil, err
		}
		rr, err := s.db.QueryContext(ctx, `SELECT payload, `+remoteReconcileCondition+` FROM keagent_douyin_publish p`+where+` ORDER BY created_at DESC,id DESC LIMIT $4 OFFSET $5`, a.UserID, in.ArtifactID, in.Platform, in.Limit, in.Offset)
		if err != nil {
			return nil, err
		}
		defer rr.Close()
		items := []douyinRecord{}
		for rr.Next() {
			var raw []byte
			var v douyinRecord
			if err = rr.Scan(&raw, &v.RemoteReconcile); err != nil {
				return nil, err
			}
			if err = json.Unmarshal(raw, &v); err != nil {
				return nil, err
			}
			items = append(items, v)
		}
		return object{"items": items, "total": total, "limit": in.Limit, "offset": in.Offset}, rr.Err()
	}
	if operation == "records/get" {
		var in struct {
			ID string `json:"id"`
		}
		if err := decodeExchange(body, &in); err != nil {
			return nil, err
		}
		return readDouyinRecord(ctx, s.db, a.UserID, in.ID, false)
	}
	if err := requireExchangeDevice(a); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var result any
	switch operation {
	case "records/quota":
		var in struct {
			AccountID string `json:"accountId"`
		}
		if err = decodeExchange(body, &in); err != nil {
			return nil, err
		}
		return publishQuota(ctx, tx, a, in.AccountID, false)
	case "accounts/bind", "accounts/update", "accounts/unbind":
		if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "douyin:"+a.DeviceID); err != nil {
			return nil, err
		}
		var in struct {
			ID             string `json:"id"`
			Name           string `json:"name"`
			Platform       string `json:"platform,omitempty"`
			SavedProfile   bool   `json:"savedProfile,omitempty"`
			PlatformUserID string `json:"platformUserId,omitempty"`
			LoginStatus    string `json:"loginStatus"`
			SessionPurpose string `json:"sessionPurpose,omitempty"`
		}
		if err = decodeExchange(body, &in); err != nil {
			return nil, err
		}
		if (in.Platform != "" && in.Platform != "channels" && in.Platform != "douyin") || !exchangeID.MatchString(in.ID) || len([]rune(in.Name)) > 100 || len(in.PlatformUserID) > 150 {
			return nil, exchangeFail(422, "INVALID_INPUT", "账号参数无效")
		}
		if !strings.Contains(",logged_in,logged_out,expired,verification_required,risk_controlled,profile_unavailable,unknown,", ","+in.LoginStatus+",") {
			return nil, exchangeFail(422, "INVALID_INPUT", "登录状态无效")
		}
		var raw []byte
		var account object
		err = tx.QueryRowContext(ctx, `SELECT payload FROM keagent_douyin_account WHERE id=$1 AND owner_id=$2 AND device_id=$3 FOR UPDATE`, in.ID, a.UserID, a.DeviceID).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) && operation == "accounts/bind" {
			platform := in.Platform
			if platform == "" {
				platform = "douyin"
			}
			account = object{"id": in.ID, "deviceId": a.DeviceID, "platform": platform}
			err = nil
		} else if errors.Is(err, sql.ErrNoRows) {
			return nil, exchangeFail(404, "NOT_FOUND", "账号不存在或不属于当前设备")
		} else if err == nil {
			err = json.Unmarshal(raw, &account)
		}
		if err != nil {
			return nil, err
		}
		if account["platform"] == nil {
			account["platform"] = "douyin"
		}
		if account["platform"] != "douyin" && account["platform"] != "channels" {
			return nil, exchangeFail(410, "PLATFORM_RETIRED", "该平台已停用")
		}
		if in.Platform != "" && in.Platform != account["platform"] {
			return nil, exchangeFail(409, "ACCOUNT_CHANGED", "已绑定的账号不能切换平台")
		}
		if account["unboundAt"] != nil {
			return nil, exchangeFail(409, "ACCOUNT_UNAVAILABLE", "账号已解绑")
		}
		if operation == "accounts/unbind" {
			var busy bool
			err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_douyin_publish WHERE owner_id=$1 AND payload->>'accountId'=$2 AND state IN('running','submitting','unknown'))`, a.UserID, in.ID).Scan(&busy)
			if err != nil {
				return nil, err
			}
			if busy {
				return nil, exchangeFail(409, "ACCOUNT_BUSY", "请先完成发布或核对未知结果")
			}
			account["unboundAt"] = now()
		} else {
			if in.SavedProfile {
				if operation != "accounts/update" || in.PlatformUserID == "" || in.LoginStatus != "logged_in" {
					return nil, exchangeFail(422, "INVALID_INPUT", "请先确认平台账号身份")
				}
				account["savedProfile"] = true
			}
			account["name"] = in.Name
			switch in.SessionPurpose {
			case "social", "publish":
				if operation != "accounts/update" || account["platform"] != "douyin" {
					return nil, exchangeFail(422, "INVALID_INPUT", "账号用途无效")
				}
				if in.SessionPurpose == "social" {
					account["socialLoginStatus"] = in.LoginStatus
				} else {
					if account["socialLoginStatus"] == nil {
						account["socialLoginStatus"] = account["loginStatus"]
					}
					account["loginStatus"] = in.LoginStatus
					account["publishCheckedAt"] = now()
				}
			case "":
				account["loginStatus"] = in.LoginStatus
			default:
				return nil, exchangeFail(422, "INVALID_INPUT", "账号用途无效")
			}
			account["lastCheckedAt"] = now()
			if in.PlatformUserID != "" {
				if prior := str(account["platformUserId"]); prior != "" && prior != in.PlatformUserID {
					return nil, exchangeFail(409, "ACCOUNT_CHANGED", "该登录资料已绑定其他账号，请先解绑再换号")
				}
				account["platformUserId"] = in.PlatformUserID
			}
		}
		raw, _ = json.Marshal(account)
		var accountWrite sql.Result
		accountWrite, err = tx.ExecContext(ctx, `INSERT INTO keagent_douyin_account(id,owner_id,device_id,payload) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload WHERE keagent_douyin_account.owner_id=EXCLUDED.owner_id AND keagent_douyin_account.device_id=EXCLUDED.device_id`, in.ID, a.UserID, a.DeviceID, raw)
		var conflict *pgconn.PgError
		if errors.As(err, &conflict) && conflict.Code == "23505" && conflict.ConstraintName == "keagent_douyin_account_platform_slot" {
			return nil, exchangeFail(409, "PLATFORM_ACCOUNT_LIMIT", "本机已绑定该平台的账号，请先解绑再换号")
		}
		if err == nil {
			rows, e := accountWrite.RowsAffected()
			if e != nil {
				return nil, e
			}
			if rows != 1 {
				return nil, exchangeFail(404, "NOT_FOUND", "账号引用不可用")
			}
		}
		result = account
	case "records/create":
		var in douyinInput
		if err = decodeExchange(body, &in); err != nil {
			return nil, err
		}
		if err = validateDouyinInput(in); err != nil {
			return nil, err
		}
		_, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "douyin:"+a.DeviceID)
		if err != nil {
			return nil, err
		}
		var priorRaw []byte
		var fingerprint string
		err = tx.QueryRowContext(ctx, `SELECT payload,fingerprint FROM keagent_douyin_publish WHERE owner_id=$1 AND request_key=$2`, a.UserID, in.RequestKey).Scan(&priorRaw, &fingerprint)
		if err == nil {
			if fingerprint != in.fingerprint() {
				return nil, exchangeFail(409, "IDEMPOTENCY_CONFLICT", "请求键已绑定另一发布操作")
			}
			var prior douyinRecord
			if err = json.Unmarshal(priorRaw, &prior); err != nil {
				return nil, err
			}
			if prior.DeviceID != a.DeviceID {
				return nil, exchangeFail(409, "WRONG_DEVICE", "发布记录属于另一设备")
			}
			return object{"record": prior, "created": false}, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		var busy bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_douyin_publish WHERE owner_id=$1 AND device_id=$2 AND state IN('running','submitting'))`, a.UserID, a.DeviceID).Scan(&busy); err != nil {
			return nil, err
		}
		if busy {
			return nil, exchangeFail(409, "DEVICE_BUSY", "当前设备已有发布正在执行")
		}
		var handoffRaw []byte
		err = tx.QueryRowContext(ctx, `SELECT payload FROM keagent_artifact_handoff WHERE id=$1 AND owner_id=$2`, in.HandoffID, a.UserID).Scan(&handoffRaw)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, exchangeFail(404, "NOT_FOUND", "交接不存在")
		}
		if err != nil {
			return nil, err
		}
		var handoff artifactHandoff
		if err = json.Unmarshal(handoffRaw, &handoff); err != nil {
			return nil, err
		}
		if handoff.DeviceID != a.DeviceID {
			return nil, exchangeFail(409, "WRONG_DEVICE", "交接属于另一设备")
		}
		lock := " FOR SHARE"
		if in.Batch {
			lock = " FOR UPDATE"
		}
		current, e := deviceArtifact(ctx, tx, a, handoff.Artifact.ID, lock)
		if e != nil {
			return nil, e
		}
		if current.Review.State != "approved" || current.Review.Revision != handoff.Artifact.Review.Revision {
			return nil, exchangeFail(409, "REVISION_CONFLICT", "请重新接收已验收成片")
		}
		if _, e = readArtifactAssets(ctx, tx, a, current.Assets, true); e != nil {
			return nil, e
		}
		var platform string
		err = tx.QueryRowContext(ctx, `SELECT COALESCE(payload->>'platform','douyin') FROM keagent_douyin_account
			WHERE id=$1 AND owner_id=$2 AND device_id=$3 AND NOT(payload ? 'unboundAt') AND payload->>'loginStatus'='logged_in'
			AND (COALESCE(payload->>'platform','douyin')<>'channels' OR (payload->>'savedProfile'='true' AND COALESCE(payload->>'platformUserId','')<>''))`, in.AccountID, a.UserID, a.DeviceID).Scan(&platform)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		requestPlatform := in.Platform
		if requestPlatform == "" {
			requestPlatform = "douyin"
		}
		if platform != requestPlatform {
			return nil, exchangeFail(409, "ACCOUNT_UNAVAILABLE", "请先登录并保存对应平台的账号")
		}
		if in.ScheduledAt != 0 {
			offset := in.ScheduledAt - time.Now().Unix()
			if platform == "channels" && (in.ScheduledAt%3600 != 0 || offset <= 2*3600) {
				return nil, exchangeFail(422, "INVALID_SCHEDULE", "视频号预约须选择北京时间整点且提前超过 2 小时")
			}
			if offset < 2*3600 || offset > 14*86400 {
				return nil, exchangeFail(422, "INVALID_SCHEDULE", "预约时间须在 2 小时至 14 天内")
			}
		}
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_douyin_publish WHERE owner_id=$1 AND artifact_id=$2 AND payload->>'accountId'=$3 AND state='unknown')`, a.UserID, current.ID, in.AccountID).Scan(&busy); err != nil {
			return nil, err
		}
		if busy {
			return nil, exchangeFail(409, "OUTCOME_UNRESOLVED", "请先核对该成片在此账号的上次发布结果")
		}
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_douyin_publish
			WHERE owner_id=$1 AND artifact_id=$2 AND payload->>'accountId'=$3 AND state='accepted'
			AND (payload ? 'scheduledAt' OR $4))`, a.UserID, current.ID, in.AccountID, in.ScheduledAt != 0).Scan(&busy); err != nil {
			return nil, err
		}
		if busy {
			return nil, exchangeFail(409, "ARTIFACT_ALREADY_SUBMITTED", "该成片已提交到此发布账号")
		}
		if in.Batch {
			var state string
			err = tx.QueryRowContext(ctx, `SELECT state FROM keagent_douyin_publish WHERE owner_id=$1 AND artifact_id=$2
				AND COALESCE(payload->>'platform','douyin')=$3 AND state IN('running','submitting','accepted','unknown')
				ORDER BY (state='unknown') DESC,created_at DESC,id DESC LIMIT 1`, a.UserID, current.ID, platform).Scan(&state)
			if err == nil {
				if state == "unknown" {
					return nil, exchangeFail(409, "OUTCOME_UNRESOLVED", "请先核对该成片的上次发布结果")
				}
				return nil, exchangeFail(409, "ARTIFACT_ALREADY_SUBMITTED", "该成片已有发布提交或正在执行")
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return nil, err
			}
		}
		quota, e := publishQuota(ctx, tx, a, in.AccountID, true)
		if e != nil {
			return nil, e
		}
		if quota.RetryAt != 0 {
			return nil, exchangeFail(429, "PUBLISH_HOURLY_LIMIT", "已达到该平台账号的每小时发布上限，请稍后提交")
		}
		v := douyinRecord{douyinInput: in, ID: id(), OwnerID: a.UserID, DeviceID: a.DeviceID, ArtifactID: current.ID, State: "running", CreatedAt: now(), UpdatedAt: now(), Logs: []douyinLog{}}
		if _, err = pricedVideoHold(ctx, tx, a, "video_publish", v.ID, in.RequestKey, object{"platform": platform, "artifactId": current.ID}); err != nil {
			return nil, err
		}
		raw, _ := json.Marshal(v)
		_, err = tx.ExecContext(ctx, `INSERT INTO keagent_douyin_publish(id,owner_id,device_id,artifact_id,handoff_id,request_key,fingerprint,state,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, v.ID, a.UserID, a.DeviceID, v.ArtifactID, in.HandoffID, in.RequestKey, in.fingerprint(), v.State, raw)
		result = object{"record": v, "created": true}
	case "records/report":
		var in douyinRecord
		if err = decodeExchange(body, &in); err != nil {
			return nil, err
		}
		v, e := readDouyinRecord(ctx, tx, a.UserID, in.ID, true)
		if e != nil {
			return nil, e
		}
		if v.DeviceID != a.DeviceID {
			return nil, exchangeFail(409, "WRONG_DEVICE", "发布属于另一设备")
		}
		if in.fingerprint() != v.fingerprint() || !validDouyinLogs(in.Logs) || in.Progress < 0 || in.Progress > 100 || (in.ErrorCode != "" && !douyinWord.MatchString(in.ErrorCode)) {
			return nil, exchangeFail(422, "INVALID_INPUT", "发布回报无效")
		}
		if !douyinTransition(v, in) {
			return nil, exchangeFail(409, "STATE_CONFLICT", "发布状态已改变，请刷新")
		}
		if v.ResultSource == "manual" {
			return v, nil
		}
		v.State = in.State
		v.Progress = in.Progress
		v.ErrorCode = in.ErrorCode
		v.ExternalID = in.ExternalID
		v.URL = in.URL
		v.Logs = in.Logs
		v.ResultSource = in.ResultSource
		v.UpdatedAt = now()
		if err = writeDouyinRecord(ctx, tx, v); err != nil {
			return nil, err
		}
		if err = observeDouyin(ctx, tx, v); err != nil {
			return nil, err
		}
		result = v
	case "records/heartbeat":
		var in struct {
			ID string `json:"id"`
		}
		if err = decodeExchange(body, &in); err != nil {
			return nil, err
		}
		v, e := readDouyinRecord(ctx, tx, a.UserID, in.ID, true)
		if e != nil {
			return nil, e
		}
		if v.DeviceID != a.DeviceID {
			return nil, exchangeFail(409, "WRONG_DEVICE", "发布属于另一设备")
		}
		if v.State == "running" || v.State == "submitting" {
			_, err = tx.ExecContext(ctx, `UPDATE keagent_douyin_publish SET heartbeat_at=now() WHERE id=$1`, v.ID)
		}
		result = v
	case "records/reconcile":
		var in struct {
			ID              string `json:"id"`
			Published       *bool  `json:"published"`
			URL             string `json:"url"`
			CorrectAccepted bool   `json:"correctAccepted"`
		}
		if err = decodeExchange(body, &in); err != nil {
			return nil, err
		}
		if in.Published == nil || (!*in.Published && in.URL != "") {
			return nil, exchangeFail(422, "INVALID_INPUT", "请选择已发布或未发布")
		}
		published := *in.Published
		v, e := readDouyinRecord(ctx, tx, a.UserID, in.ID, true)
		if e != nil {
			return nil, e
		}
		if v.DeviceID != a.DeviceID {
			var allowed bool
			if e = tx.QueryRowContext(ctx, `SELECT (COALESCE(p.payload->>'resultSource','')='manual' OR (`+remoteReconcileCondition+`)) FROM keagent_douyin_publish p WHERE p.id=$1 AND p.owner_id=$2`, v.ID, a.UserID).Scan(&allowed); e != nil {
				return nil, e
			}
			if !allowed || a.DeviceID == "" {
				return nil, exchangeFail(409, "WRONG_DEVICE", "请在原设备核对；原设备解绑或结果待核对满七天后可在本机核对")
			}
		}
		correction := in.CorrectAccepted && !published && v.Platform == "channels" && v.State == "accepted" && v.DeviceID == a.DeviceID
		if v.ResultSource == "manual" {
			if (published && v.State == "accepted" && (in.URL == "" || in.URL == v.URL)) ||
				(!published && (v.ErrorCode == "USER_CONFIRMED_NOT_PUBLISHED" || v.ErrorCode == "USER_CONFIRMED_SCHEDULE_CANCELED")) {
				return v, nil
			}
			if !correction {
				return nil, exchangeFail(409, "STATE_CONFLICT", "人工核对结论已保存，不能改写")
			}
		}
		scheduledConfirmation := v.State == "accepted" && v.ScheduledAt != 0
		if in.CorrectAccepted && !correction {
			return nil, exchangeFail(409, "STATE_CONFLICT", "请刷新发布记录，在原设备核对视频号的提交结果")
		}
		if v.State != "unknown" && !scheduledConfirmation && !correction {
			return nil, exchangeFail(409, "STATE_CONFLICT", "只允许核对结果未知的发布")
		}
		v.ResultSource = "manual"
		v.UpdatedAt = now()
		if published {
			if in.URL != "" {
				if v.Platform == "channels" {
					return nil, exchangeFail(422, "INVALID_INPUT", "视频号作品请在视频号助手核对，无需填写链接")
				}
				u, e := url.Parse(in.URL)
				if e != nil {
					return nil, exchangeFail(422, "INVALID_INPUT", "作品链接无效")
				}
				externalID := strings.TrimPrefix(u.Path, "/video/")
				if !validDouyinResult(externalID, in.URL) {
					return nil, exchangeFail(422, "INVALID_INPUT", "请输入抖音作品的完整视频链接")
				}
				if scheduledConfirmation && externalID != v.ExternalID {
					return nil, exchangeFail(422, "INVALID_INPUT", "作品链接与预约回执不一致")
				}
				v.ExternalID, v.URL = externalID, in.URL
			}
			v.State = "accepted"
			v.Progress = 100
			v.ErrorCode = ""
		} else if scheduledConfirmation {
			v.State = "canceled"
			v.ExternalID, v.URL = "", ""
			v.ErrorCode = "USER_CONFIRMED_SCHEDULE_CANCELED"
		} else {
			v.State = "failed"
			v.ErrorCode = "USER_CONFIRMED_NOT_PUBLISHED"
		}
		if err = writeDouyinRecord(ctx, tx, v); err != nil {
			return nil, err
		}
		result = v
	default:
		return nil, fail(404, "抖音接口不存在")
	}
	if err != nil {
		return nil, err
	}
	if operation != "records/heartbeat" {
		_, err = tx.ExecContext(ctx, `INSERT INTO keagent_audit(id,actor_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5)`, id(), a.UserID, "douyin."+strings.ReplaceAll(operation, "/", "."), a.DeviceID, []byte(`{}`))
		if err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return result, nil
}
func douyinTransition(prior, next douyinRecord) bool {
	if next.State == "accepted" {
		validReceipt := validDouyinResult(next.ExternalID, next.URL)
		if prior.Platform == "channels" {
			validReceipt = next.ExternalID == "" && next.URL == ""
		}
		if !validReceipt || next.ResultSource != "platform" {
			return false
		}
	}
	if next.State != "accepted" && (next.ExternalID != "" || next.URL != "" || next.ResultSource != "") {
		return false
	}
	if prior.ResultSource == "manual" {
		return false
	}
	switch prior.State {
	case "running":
		return next.State == "running" || next.State == "submitting" || next.State == "failed" || next.State == "canceled"
	case "submitting":
		if next.State == "failed" {
			switch next.ErrorCode {
			case "PLATFORM_REJECTED":
				return true
			case "DESKTOP_ACK_TIMEOUT", "PUBLISH_TEXT_MISMATCH", "SCHEDULE_TIME_MISMATCH":
				// The Douyin worker stopped before the create request reached the platform.
				return prior.Platform == "douyin" || prior.Platform == ""
			}
		}
		return next.State == "submitting" || next.State == "accepted" || next.State == "unknown"
	case "unknown":
		return next.State == "unknown" || next.State == "accepted"
	case "failed":
		if prior.ErrorCode == "INTERRUPTED" {
			return next.State == "accepted" || next.State == "failed" || next.State == "canceled"
		}
	}
	return prior.State == next.State && prior.ExternalID == next.ExternalID && prior.ErrorCode == next.ErrorCode
}

func observeDouyin(ctx context.Context, tx *sql.Tx, v douyinRecord) error {
	if v.Platform == "channels" || v.ResultSource == "manual" || (v.State != "accepted" && !(v.State == "failed" && v.ErrorCode == "EXECUTION_FAILED")) {
		return nil
	}
	var previous string
	err := tx.QueryRowContext(ctx, `SELECT state FROM keagent_douyin_observation WHERE record_id=$1`, v.ID).Scan(&previous)
	if err == nil {
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO keagent_douyin_observation(record_id,state) VALUES($1,$2)`, v.ID, v.State)
	if err != nil {
		return err
	}
	var count int
	var started sql.NullTime
	var incident bool
	if err = tx.QueryRowContext(ctx, `SELECT failures,window_at,incident FROM keagent_douyin_health WHERE id=1 FOR UPDATE`).Scan(&count, &started, &incident); err != nil {
		return err
	}
	kind := ""
	if v.State == "accepted" {
		if incident {
			kind = "recovery"
		}
		count = 0
		started = sql.NullTime{}
		incident = false
	} else {
		if !started.Valid || time.Since(started.Time) > 24*time.Hour {
			count = 0
			started = sql.NullTime{Time: time.Now(), Valid: true}
		}
		count++
		if count >= 3 && !incident {
			incident = true
			kind = "failure"
		}
	}
	_, err = tx.ExecContext(ctx, `UPDATE keagent_douyin_health SET failures=$1,window_at=$2,incident=$3 WHERE id=1`, count, started, incident)
	if err != nil {
		return err
	}
	if kind != "" {
		_, err = tx.ExecContext(ctx, `INSERT INTO keagent_douyin_mail(id,kind,record_id) VALUES($1,$2,$3)`, id(), kind, v.ID)
	}
	return err
}

func (s *server) sweepDouyin(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rr, err := tx.QueryContext(ctx, `UPDATE keagent_douyin_publish SET state=CASE WHEN state='submitting' THEN 'unknown' ELSE 'failed' END,
 payload=payload || jsonb_build_object('state',CASE WHEN state='submitting' THEN 'unknown' ELSE 'failed' END,'errorCode',CASE WHEN state='submitting' THEN 'PUBLISH_OUTCOME_UNKNOWN' ELSE 'INTERRUPTED' END,'updatedAt',$1::text)
 WHERE state IN('running','submitting') AND heartbeat_at < now()-interval '90 seconds' RETURNING owner_id,request_key,state`, now())
	if err != nil {
		return err
	}
	type stale struct{ owner, key, state string }
	var records []stale
	for rr.Next() {
		var v stale
		if err = rr.Scan(&v.owner, &v.key, &v.state); err != nil {
			rr.Close()
			return err
		}
		records = append(records, v)
	}
	rr.Close()
	if err = rr.Err(); err != nil {
		return err
	}
	for _, v := range records {
		if err = writeCreditAudit(ctx, tx, "system", "publish.timeout", v.key, object{"state": v.state, "ownerId": v.owner}); err != nil {
			return err
		}
		if v.state == "failed" {
			if err = releaseHoldByKeyTx(ctx, tx, v.owner, "video_publish", v.key, "publish_failed"); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

func (s *server) adminDouyin(r *http.Request, a actor, body []byte) (any, error) {
	ctx := r.Context()
	op := strings.TrimPrefix(r.URL.Path, "/v1/admin/douyin/")
	if op == "settings" {
		if r.Method == "POST" {
			var in struct {
				OperationsEmail string `json:"operationsEmail"`
			}
			if err := decodeExchange(body, &in); err != nil {
				return nil, err
			}
			in.OperationsEmail = strings.TrimSpace(in.OperationsEmail)
			if in.OperationsEmail != "" {
				email, err := mail.ParseAddress(in.OperationsEmail)
				if err != nil || email.Address != in.OperationsEmail || len(in.OperationsEmail) > 254 {
					return nil, exchangeFail(422, "INVALID_INPUT", "运维邮箱无效")
				}
			}
			raw, _ := json.Marshal(in)
			tx, err := s.db.BeginTx(ctx, nil)
			if err != nil {
				return nil, err
			}
			defer tx.Rollback()
			if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_setting(id,payload) VALUES('douyin-alerts',$1) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload`, raw); err != nil {
				return nil, err
			}
			if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_audit(id,actor_id,action,target_id) VALUES($1,$2,'douyin.alerts.update','douyin-alerts')`, id(), a.UserID); err != nil {
				return nil, err
			}
			if err = tx.Commit(); err != nil {
				return nil, err
			}
		} else if r.Method != "GET" {
			return nil, fail(405, "方法不支持")
		}
		var raw []byte
		err := s.db.QueryRowContext(ctx, `SELECT payload FROM keagent_setting WHERE id='douyin-alerts'`).Scan(&raw)
		settings := object{"operationsEmail": "", "smtpConfigured": douyinSMTPConfigured()}
		if err == nil {
			var v object
			if err = json.Unmarshal(raw, &v); err != nil {
				return nil, err
			}
			settings["operationsEmail"] = v["operationsEmail"]
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		return settings, nil
	}
	if r.Method != "GET" {
		return nil, fail(405, "管理发布记录只读")
	}
	if op == "health" {
		var failures int
		var incident bool
		if err := s.db.QueryRowContext(ctx, `SELECT failures,incident FROM keagent_douyin_health WHERE id=1`).Scan(&failures, &incident); err != nil {
			return nil, err
		}
		var pending int
		if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM keagent_douyin_mail WHERE sent_at IS NULL`).Scan(&pending); err != nil {
			return nil, err
		}
		return object{"failures": failures, "incident": incident, "pendingEmails": pending}, nil
	}
	return s.adminPublishReport(r, op, true)
}

const reportPlatformSQL = `COALESCE(payload->>'platform','douyin')`
const reportStateSQL = `CASE WHEN state='submitting' THEN 'running'
 WHEN state='accepted' AND payload ? 'scheduledAt' AND payload->>'resultSource'='platform' THEN 'scheduled'
 ELSE state END`

func (s *server) adminPublishReport(r *http.Request, op string, legacy bool) (any, error) {
	if r.Method != "GET" {
		return nil, fail(405, "管理发布记录只读")
	}
	ctx := r.Context()
	scope := reportPlatformSQL + ` IN ('douyin','channels')`
	if legacy {
		scope = reportPlatformSQL + `='douyin'`
	}
	if op == "detail" {
		var raw []byte
		var reportState string
		err := s.db.QueryRowContext(ctx, `SELECT payload,`+reportStateSQL+` FROM keagent_douyin_publish WHERE id=$1 AND `+scope, r.URL.Query().Get("id")).Scan(&raw, &reportState)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, exchangeFail(404, "NOT_FOUND", "记录不存在")
		}
		if err != nil {
			return nil, err
		}
		var v douyinRecord
		if err = json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		return douyinAdminProjection(v, true, reportState), nil
	}
	if op != "records" && op != "summary" {
		return nil, fail(404, "发布统计接口不存在")
	}
	query := r.URL.Query()
	limit := 20
	offset := 0
	var err error
	if query.Get("limit") != "" {
		limit, err = strconv.Atoi(query.Get("limit"))
		if err != nil {
			return nil, exchangeFail(422, "INVALID_INPUT", "分页无效")
		}
	}
	if query.Get("offset") != "" {
		offset, err = strconv.Atoi(query.Get("offset"))
		if err != nil {
			return nil, exchangeFail(422, "INVALID_INPUT", "分页无效")
		}
	}
	if limit < 1 || limit > 100 || offset < 0 {
		return nil, exchangeFail(422, "INVALID_INPUT", "分页无效")
	}
	from, to := query.Get("from"), query.Get("to")
	for _, v := range []string{from, to} {
		if v != "" {
			if _, err = time.Parse(time.RFC3339, v); err != nil {
				return nil, exchangeFail(422, "INVALID_INPUT", "时间范围无效")
			}
		}
	}
	platform := query.Get("platform")
	if platform != "" && platform != "douyin" && platform != "channels" {
		return nil, exchangeFail(422, "INVALID_INPUT", "发布平台无效")
	}
	stateExpr, endOp := reportStateSQL, "<"
	if legacy {
		stateExpr, endOp, platform = "state", "<=", "douyin"
	}
	where := ` WHERE ` + scope + ` AND ($1='' OR owner_id=$1) AND ($2='' OR device_id=$2) AND ($3='' OR ` + stateExpr + `=$3) AND ($4='' OR payload->>'errorCode'=$4) AND ($5='' OR created_at>=NULLIF($5,'')::timestamptz) AND ($6='' OR created_at` + endOp + `NULLIF($6,'')::timestamptz) AND ($7='' OR ` + reportPlatformSQL + `=$7)`
	args := []any{query.Get("ownerId"), query.Get("deviceId"), query.Get("state"), query.Get("errorCode"), from, to, platform}
	if op == "summary" {
		rr, e := s.db.QueryContext(ctx, `SELECT `+reportPlatformSQL+`,`+stateExpr+`,count(*) FROM keagent_douyin_publish`+where+` GROUP BY 1,2`, args...)
		if e != nil {
			return nil, e
		}
		defer rr.Close()
		states := map[string]int{}
		platforms := map[string]map[string]int{"douyin": {}, "channels": {}}
		total := 0
		for rr.Next() {
			var platform, state string
			var count int
			if e = rr.Scan(&platform, &state, &count); e != nil {
				return nil, e
			}
			states[state] += count
			platforms[platform][state] = count
			total += count
		}
		return object{"total": total, "states": states, "platforms": platforms}, rr.Err()
	}
	var total int
	if err = s.db.QueryRowContext(ctx, `SELECT count(*) FROM keagent_douyin_publish`+where, args...).Scan(&total); err != nil {
		return nil, err
	}
	args = append(args, limit, offset)
	rr, err := s.db.QueryContext(ctx, `SELECT payload,`+reportStateSQL+` FROM keagent_douyin_publish`+where+` ORDER BY created_at DESC,id DESC LIMIT $8 OFFSET $9`, args...)
	if err != nil {
		return nil, err
	}
	defer rr.Close()
	items := []object{}
	for rr.Next() {
		var raw []byte
		var v douyinRecord
		var reportState string
		if err = rr.Scan(&raw, &reportState); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		items = append(items, douyinAdminProjection(v, false, reportState))
	}
	return object{"items": items, "total": total, "limit": limit, "offset": offset}, rr.Err()
}
func douyinAdminProjection(v douyinRecord, detail bool, reportState string) object {
	result := object{"id": v.ID, "ownerId": v.OwnerID, "deviceId": v.DeviceID, "artifactId": v.ArtifactID, "handoffId": v.HandoffID, "accountId": v.AccountID, "state": v.State, "progress": v.Progress, "createdAt": v.CreatedAt, "updatedAt": v.UpdatedAt, "errorCode": v.ErrorCode, "externalId": v.ExternalID, "url": v.URL, "resultSource": v.ResultSource}
	platform := v.Platform
	if platform == "" {
		platform = "douyin"
	}
	result["platform"] = platform
	result["reportState"] = reportState
	if v.ScheduledAt != 0 {
		result["scheduledAt"] = v.ScheduledAt
	}
	if detail {
		result["logs"] = v.Logs
	}
	return result
}
