package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"io"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type diagnosticEvent struct {
	Detail    string    `json:"detail,omitempty"`
	At        time.Time `json:"at"`
	Kind      string    `json:"kind"`
	Stage     string    `json:"stage"`
	Code      string    `json:"code"`
	TaskID    string    `json:"taskId,omitempty"`
	RequestID string    `json:"requestId,omitempty"`
	Status    int       `json:"status,omitempty"`
	Duration  int64     `json:"durationMs,omitempty"`
}
type diagnosticSnapshot struct {
	ID        string            `json:"id"`
	Version   string            `json:"version"`
	WindowEnd time.Time         `json:"windowEnd"`
	Entries   []diagnosticEvent `json:"entries"`
}

var appVersionPattern = regexp.MustCompile(`^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(?:-[a-zA-Z0-9.-]{1,24})?$`)
var diagnosticDetails = words("CREDITS_INSUFFICIENT ACCOUNT_EXPIRED DEVICE_REPLACED ACCOUNT_DISABLED ACCOUNT_ARCHIVED PASSWORD_CHANGED PROVIDER_TIMEOUT ENOSPC EACCES EPERM ENOENT ECONNRESET ECONNREFUSED ETIMEDOUT invalid_container missing_video codec_error probe_failed encoder_failed")
var diagnosticStages = words("session account credits catalog assets script tts voice opening render archive queue review production beike service pending queued preparing running finished canceled")
var diagnosticCodes = words("ok http_error network timeout canceled queued running review succeeded failed media_format transcode ai_timeout ai_service asset_source archive interrupted unknown pending")

func diagnosticKey(owner, id string) string {
	return "diagnostics/v1/" + digestBytes([]byte(owner)) + "/" + id + ".jsonl.gz"
}
func packDiagnostic(in diagnosticSnapshot) ([]byte, error) {
	var buffer bytes.Buffer
	w := gzip.NewWriter(&buffer)
	encoder := json.NewEncoder(w)
	if err := encoder.Encode(object{"feedbackId": in.ID, "version": in.Version, "windowStart": in.WindowEnd.Add(-5 * time.Minute), "windowEnd": in.WindowEnd}); err != nil {
		return nil, err
	}
	for _, entry := range in.Entries {
		if entry.At.Before(in.WindowEnd.Add(-5*time.Minute)) || entry.At.After(in.WindowEnd) || (entry.Kind != "request" && entry.Kind != "task" && entry.Kind != "desktop") || (entry.Detail != "" && !diagnosticDetails[entry.Detail]) || !diagnosticStages[entry.Stage] || !diagnosticCodes[entry.Code] || (entry.TaskID != "" && !traceID.MatchString(entry.TaskID)) || (entry.RequestID != "" && !traceID.MatchString(entry.RequestID)) || entry.Status < 0 || entry.Status > 599 || entry.Duration < 0 || entry.Duration > 86400000 {
			return nil, fail(422, "日志包含无效字段")
		}
		if err := encoder.Encode(entry); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}
func (s *server) uploadDiagnostic(ctx context.Context, a actor, body []byte) (any, error) {
	var in diagnosticSnapshot
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&in) != nil || decoder.Decode(&struct{}{}) != io.EOF || !traceID.MatchString(in.ID) || !appVersionPattern.MatchString(in.Version) || in.Entries == nil || len(in.Entries) > 1500 || in.WindowEnd.Before(time.Now().Add(-30*24*time.Hour)) || in.WindowEnd.After(time.Now().Add(5*time.Minute)) {
		return nil, fail(422, "诊断日志格式或时间范围无效")
	}
	packed, e := packDiagnostic(in)
	if e != nil {
		return nil, e
	}
	if s.mediaStore == nil {
		return nil, fail(503, "诊断日志存储尚未配置")
	}
	checksum := digestBytes(packed)
	// Reserve the object before writing it. A crash after PUT leaves a tracked object for retry/expiry.
	_, e = s.db.ExecContext(ctx, `INSERT INTO keagent_diagnostic_report(id,owner_id,version,window_end,checksum,bytes,entries) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`, in.ID, a.UserID, in.Version, in.WindowEnd, checksum, len(packed), len(in.Entries))
	if e != nil {
		return nil, e
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	var ready bool
	e = tx.QueryRowContext(ctx, `SELECT ready FROM keagent_diagnostic_report WHERE id=$1 AND owner_id=$2 AND checksum=$3 AND expires_at>now() FOR UPDATE`, in.ID, a.UserID, checksum).Scan(&ready)
	if e == sql.ErrNoRows {
		return nil, fail(409, "反馈编号已失效或快照不一致")
	}
	if e != nil {
		return nil, e
	}
	if !ready {
		store := s.mediaStore
		key := diagnosticKey(a.UserID, in.ID)
		c, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		_, e = store.client.PutObject(c, &oss.PutObjectRequest{Bucket: &store.bucket, Key: &key, Body: bytes.NewReader(packed), ContentType: oss.Ptr("application/gzip"), Acl: oss.ObjectACLPrivate})
		if e != nil {
			return nil, fail(503, "日志存储暂时无法写入，请重试原反馈")
		}
		if _, e = tx.ExecContext(ctx, `UPDATE keagent_diagnostic_report SET ready=true WHERE id=$1`, in.ID); e != nil {
			return nil, e
		}
	}
	return object{"id": in.ID, "entries": len(in.Entries), "windowEnd": in.WindowEnd}, tx.Commit()
}

func (s *server) listDiagnostics(ctx context.Context, q url.Values) (any, error) {
	var from, to *time.Time
	for field, target := range map[string]**time.Time{"from": &from, "to": &to} {
		if v := q.Get(field); v != "" {
			instant, e := time.Parse(time.RFC3339, v)
			if e != nil {
				return nil, fail(422, "时间筛选无效")
			}
			*target = &instant
		}
	}
	if from != nil && to != nil && !to.After(*from) {
		return nil, fail(422, "结束时间须晚于开始时间")
	}
	args := []any{strings.TrimSpace(q.Get("search")), from, to}
	where := ` FROM keagent_diagnostic_report r LEFT JOIN "user" u ON u.id=r.owner_id WHERE ready AND expires_at>now()
        AND ($1='' OR r.id=$1 OR r.owner_id=$1 OR strpos(lower(COALESCE(u.name,'')||' '||COALESCE(u.email,'')),lower($1))>0)
        AND ($2::timestamptz IS NULL OR r.created_at>=$2) AND ($3::timestamptz IS NULL OR r.created_at<$3) `
	tx, e := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	var total int
	if e = tx.QueryRowContext(ctx, "SELECT count(*)"+where, args...).Scan(&total); e != nil {
		return nil, e
	}
	result, e := monitorJSON(ctx, tx, `SELECT r.id,r.owner_id AS "userId",COALESCE(u.name,'') AS name,r.version,r.entries,r.bytes,r.window_end AS "windowEnd",r.created_at AS "createdAt",r.expires_at AS "expiresAt"`+where+`ORDER BY r.created_at DESC,r.id LIMIT 30 OFFSET $4`, append(args, pageOffset(q))...)
	if e != nil {
		return nil, e
	}
	return object{"items": result, "total": total}, tx.Commit()
}
func (s *server) downloadDiagnostic(ctx context.Context, a actor, body []byte) (any, error) {
	var in struct{ ID string }
	if json.Unmarshal(body, &in) != nil || !traceID.MatchString(in.ID) {
		return nil, fail(422, "反馈编号无效")
	}
	store := s.mediaStore
	if store == nil {
		return nil, fail(503, "诊断日志存储尚未配置")
	}
	var owner string
	var expires time.Time
	e := s.db.QueryRowContext(ctx, `SELECT owner_id,expires_at FROM keagent_diagnostic_report WHERE id=$1 AND ready AND expires_at>now()`, in.ID).Scan(&owner, &expires)
	if errors.Is(e, sql.ErrNoRows) {
		return nil, fail(404, "日志不存在或已过期")
	}
	if e != nil {
		return nil, e
	}
	ttl := min(5*time.Minute, time.Until(expires))
	if ttl < time.Second {
		return nil, fail(404, "日志已过期")
	}
	key := diagnosticKey(owner, in.ID)
	link, e := store.client.Presign(ctx, &oss.GetObjectRequest{Bucket: &store.bucket, Key: &key, ResponseContentDisposition: oss.Ptr("attachment; filename=diagnostic-" + in.ID + ".jsonl.gz")}, oss.PresignExpires(ttl))
	if e != nil {
		return nil, fail(503, "无法生成下载地址")
	}
	if e = writeCreditAudit(ctx, s.db, a.UserID, "diagnostics.download", in.ID, object{"userId": owner}); e != nil {
		return nil, e
	}
	return object{"url": link.URL}, nil
}
func (s *server) purgeDiagnostic(ctx context.Context) (bool, error) {
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return false, e
	}
	defer tx.Rollback()
	var id, owner string
	e = tx.QueryRowContext(ctx, `SELECT id,owner_id FROM keagent_diagnostic_report WHERE expires_at<=now() AND (cleanup_after IS NULL OR cleanup_after<=now()) ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`).Scan(&id, &owner)
	if e == sql.ErrNoRows {
		return false, nil
	}
	if e != nil {
		return false, e
	}
	store := s.mediaStore
	key := diagnosticKey(owner, id)
	_, e = store.client.DeleteObject(ctx, &oss.DeleteObjectRequest{Bucket: &store.bucket, Key: &key})
	if e != nil {
		// A single temporarily unavailable object must not block the rest of the expired reports.
		if _, err := tx.ExecContext(ctx, `UPDATE keagent_diagnostic_report SET cleanup_after=now()+interval '1 hour' WHERE id=$1`, id); err != nil {
			return false, err
		}
		return true, tx.Commit()
	}
	if _, e = tx.ExecContext(ctx, `DELETE FROM keagent_diagnostic_report WHERE id=$1`, id); e != nil {
		return false, e
	}
	return true, tx.Commit()
}
func (s *server) diagnosticJanitor(ctx context.Context) {
	if s.mediaStore == nil {
		return
	}
	tick := time.NewTicker(time.Hour)
	defer tick.Stop()
	for {
		for {
			c, cancel := context.WithTimeout(ctx, 30*time.Second)
			more, e := s.purgeDiagnostic(c)
			cancel()
			if e != nil || !more {
				break
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
