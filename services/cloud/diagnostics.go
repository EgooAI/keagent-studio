package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"io"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

type diagnosticEvent struct {
	EventID     string    `json:"eventId,omitempty"`
	RetryOf     string    `json:"retryOf,omitempty"`
	Count       *int      `json:"count,omitempty"`
	Action      string    `json:"action,omitempty"`
	OperationID string    `json:"operationId,omitempty"`
	AssetID     string    `json:"assetId,omitempty"`
	VideoCodec  string    `json:"videoCodec,omitempty"`
	AudioCodec  string    `json:"audioCodec,omitempty"`
	ExitCode    *int64    `json:"exitCode,omitempty"`
	Detail      string    `json:"detail,omitempty"`
	At          time.Time `json:"at"`
	Kind        string    `json:"kind"`
	Stage       string    `json:"stage"`
	Code        string    `json:"code"`
	TaskID      string    `json:"taskId,omitempty"`
	RequestID   string    `json:"requestId,omitempty"`
	Status      int       `json:"status,omitempty"`
	Duration    int64     `json:"durationMs,omitempty"`
}
type diagnosticSnapshot struct {
	SelectedOperationID string            `json:"selectedOperationId,omitempty"`
	TriggerEventID      string            `json:"triggerEventId,omitempty"`
	Part                int               `json:"part,omitempty"`
	Parts               int               `json:"parts,omitempty"`
	TriggerAt           *time.Time        `json:"triggerAt,omitempty"`
	WindowStart         *time.Time        `json:"windowStart,omitempty"`
	Omitted             int               `json:"omitted,omitempty"`
	Incident            bool              `json:"incident,omitempty"`
	ID                  string            `json:"id"`
	Version             string            `json:"version"`
	WindowEnd           time.Time         `json:"windowEnd"`
	Entries             []diagnosticEvent `json:"entries"`
}

//go:embed diagnostic_catalog.json
var diagnosticCatalogJSON []byte
var diagnosticCatalog struct {
	Actions, OpeningDetails         map[string]string
	Codecs, PublishErrors, Failures []string
}

func init() {
	if err := json.Unmarshal(diagnosticCatalogJSON, &diagnosticCatalog); err != nil {
		panic(err)
	}
}
func validDiagnosticEvent(entry diagnosticEvent) bool {
	for _, ref := range []string{entry.EventID, entry.TaskID, entry.RequestID, entry.OperationID, entry.RetryOf, entry.AssetID} {
		if ref != "" && !traceID.MatchString(ref) {
			return false
		}
	}
	for _, codec := range []string{entry.AudioCodec, entry.VideoCodec} {
		if codec != "" && !slices.Contains(diagnosticCatalog.Codecs, codec) {
			return false
		}
	}
	return (entry.Kind == "request" || entry.Kind == "task" || entry.Kind == "desktop") &&
		(entry.Action == "" || diagnosticCatalog.Actions[entry.Action] != "") &&
		(entry.Detail == "" || diagnosticDetails[entry.Detail] ||
			(entry.Stage == "opening" && diagnosticCatalog.OpeningDetails[entry.Detail] != "") ||
			(entry.Stage == "publish" && slices.Contains(diagnosticCatalog.PublishErrors, entry.Detail))) &&
		diagnosticStages[entry.Stage] && diagnosticCodes[entry.Code] &&
		(entry.Count == nil || (*entry.Count >= 0 && *entry.Count <= 100000)) &&
		entry.Status >= 0 && entry.Status <= 599 && entry.Duration >= 0 && entry.Duration <= 86400000 &&
		(entry.ExitCode == nil || (*entry.ExitCode >= -2147483648 && *entry.ExitCode <= 4294967295))
}

var appVersionPattern = regexp.MustCompile(`^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(?:-[a-zA-Z0-9.-]{1,24})?$`)
var diagnosticDetails = words("CREDITS_INSUFFICIENT ACCOUNT_EXPIRED DEVICE_REPLACED ACCOUNT_DISABLED ACCOUNT_ARCHIVED PASSWORD_CHANGED PROVIDER_TIMEOUT ENOSPC EACCES EPERM ENOENT ECONNRESET ECONNREFUSED ETIMEDOUT invalid_container missing_video codec_error probe_failed encoder_failed no_video_frame unsupported_source MODULE_NOT_FOUND cause_unknown browser_exited profile_busy operation_busy")
var diagnosticStages = words("session account credits catalog assets script tts voice opening render archive queue review production beike service pending queued preparing running finished canceled publish")
var diagnosticCodes = words("blocked partial observed ok retrying http_error network timeout canceled queued running review succeeded failed media_format transcode ai_timeout ai_service asset_source archive interrupted unknown pending")

func diagnosticKey(owner, id string) string {
	return "diagnostics/v1/" + digestBytes([]byte(owner)) + "/" + id + ".jsonl.gz"
}
func packDiagnostic(in diagnosticSnapshot) ([]byte, error) {
	var buffer bytes.Buffer
	w := gzip.NewWriter(&buffer)
	encoder := json.NewEncoder(w)
	header := object{"feedbackId": in.ID, "version": in.Version, "windowStart": in.WindowEnd.Add(-5 * time.Minute), "windowEnd": in.WindowEnd}
	start := in.WindowEnd.Add(-5 * time.Minute)
	if in.WindowStart != nil {
		start = *in.WindowStart
		if start.After(in.WindowEnd) || in.WindowEnd.Sub(start) > 7*24*time.Hour || in.Omitted < 0 {
			return nil, fail(422, "操作日志时间范围无效")
		}
		header["schemaVersion"] = 2
		header["windowStart"] = start
		header["omitted"] = in.Omitted
	}
	if in.SelectedOperationID != "" {
		if !traceID.MatchString(in.SelectedOperationID) {
			return nil, fail(422, "操作编号无效")
		}
		header["selectedOperationId"] = in.SelectedOperationID
	}
	if in.Incident {
		if len(in.Entries) == 0 {
			return nil, fail(422, "故障现场缺少触发事件")
		}
		trigger := in.Entries[len(in.Entries)-1]
		triggerTime := in.WindowEnd
		if in.TriggerEventID != "" {
			header["triggerEventId"] = in.TriggerEventID
		}
		if in.TriggerAt != nil {
			triggerTime = *in.TriggerAt
			header["triggerAt"] = triggerTime
			for _, event := range in.Entries {
				if (in.TriggerEventID == "" || in.TriggerEventID == event.EventID) && event.At.Equal(triggerTime) && slices.Contains(diagnosticCatalog.Failures, event.Code) {
					trigger = event
					break
				}
			}
		}
		if (in.TriggerEventID != "" && trigger.EventID != in.TriggerEventID) || !trigger.At.Equal(triggerTime) || !slices.Contains(diagnosticCatalog.Failures, trigger.Code) {
			return nil, fail(422, "故障现场的触发事件无效")
		}
		header["incident"] = true
	}
	if err := encoder.Encode(header); err != nil {
		return nil, err
	}
	for _, entry := range in.Entries {
		if entry.At.Before(start) || entry.At.After(in.WindowEnd) || !validDiagnosticEvent(entry) {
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

// Decode both the original JSONL format and the richer incident reports.
func readDiagnosticTimeline(body io.Reader, id string) (diagnosticSnapshot, error) {
	var snapshot diagnosticSnapshot
	z, err := gzip.NewReader(body)
	if err != nil {
		return snapshot, err
	}
	defer z.Close()
	limited := &io.LimitedReader{R: z, N: 32 << 20}
	dec := json.NewDecoder(limited)
	var header struct {
		FeedbackID, Version, SelectedOperationID string
		TriggerEventID                           string
		TriggerAt                                *time.Time
		WindowStart                              *time.Time
		Omitted                                  int
		WindowEnd                                time.Time
		Incident                                 bool
	}
	if err := dec.Decode(&header); err != nil {
		return snapshot, err
	}
	if header.FeedbackID != id {
		return snapshot, errors.New("invalid diagnostic header")
	}
	snapshot = diagnosticSnapshot{SelectedOperationID: header.SelectedOperationID, TriggerEventID: header.TriggerEventID, TriggerAt: header.TriggerAt, WindowStart: header.WindowStart, Omitted: header.Omitted, ID: id, Version: header.Version, WindowEnd: header.WindowEnd, Incident: header.Incident, Entries: []diagnosticEvent{}}
	for {
		var event diagnosticEvent
		err := dec.Decode(&event)
		if err == io.EOF && limited.N > 0 {
			return snapshot, nil
		}
		if err != nil || len(snapshot.Entries) >= 48000 || !validDiagnosticEvent(event) {
			return snapshot, errors.New("invalid diagnostic event")
		}
		snapshot.Entries = append(snapshot.Entries, event)
	}
}

func (s *server) diagnosticTimeline(ctx context.Context, a actor, id string) (any, error) {
	if !traceID.MatchString(id) {
		return nil, fail(422, "反馈编号无效")
	}
	var owner string
	err := s.db.QueryRowContext(ctx, `SELECT owner_id FROM keagent_diagnostic_report WHERE id=$1 AND ready AND expires_at>now()`, id).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fail(404, "日志不存在或已过期")
	}
	if err != nil {
		return nil, err
	}
	store := s.mediaStore
	if store == nil {
		return nil, fail(503, "诊断日志存储尚未配置")
	}
	c, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	key := diagnosticKey(owner, id)
	res, err := store.client.GetObject(c, &oss.GetObjectRequest{Bucket: &store.bucket, Key: &key})
	if err != nil {
		return nil, fail(503, "暂时无法读取诊断日志")
	}
	defer res.Body.Close()
	snapshot, err := readDiagnosticTimeline(res.Body, id)
	if err != nil {
		return nil, fail(503, "诊断日志读取不完整，请重试")
	}
	requests, tasks := []string{}, []string{}
	for _, event := range snapshot.Entries {
		if event.Kind == "request" && event.RequestID != "" {
			requests = append(requests, event.RequestID)
		}
		if event.TaskID != "" {
			tasks = append(tasks, event.TaskID)
		}
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	start := snapshot.WindowEnd.Add(-5 * time.Minute)
	if snapshot.WindowStart != nil {
		start = *snapshot.WindowStart
	}
	calls, err := monitorJSON(ctx, tx, `SELECT id,request_id AS "requestId",task_id AS "taskId",service,provider,model,outcome,duration_ms AS "durationMs",created_at AS "createdAt" FROM keagent_service_call
		WHERE owner_id=$1 AND (request_id=ANY($2::text[]) OR (task_id=ANY($3::text[]) AND created_at BETWEEN $4 AND $5)) ORDER BY created_at,id`, owner, requests, tasks, start, snapshot.WindowEnd)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if err = writeCreditAudit(ctx, s.db, a.UserID, "diagnostics.view", id, object{"userId": owner}); err != nil {
		return nil, err
	}
	return object{"snapshot": snapshot, "calls": calls}, nil
}
func (s *server) uploadDiagnostic(ctx context.Context, a actor, body []byte) (any, error) {
	var in diagnosticSnapshot
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&in) != nil || decoder.Decode(&struct{}{}) != io.EOF || !traceID.MatchString(in.ID) || !appVersionPattern.MatchString(in.Version) || in.Entries == nil || len(in.Entries) > 1500 || in.WindowEnd.Before(time.Now().Add(-30*24*time.Hour)) || in.WindowEnd.After(time.Now().Add(5*time.Minute)) {
		return nil, fail(422, "诊断日志格式或时间范围无效")
	}
	if in.Part != 0 || in.Parts != 0 {
		if s.mediaStore == nil {
			return nil, fail(503, "诊断日志存储尚未配置")
		}
		done, err := s.collectDiagnosticPart(ctx, a.UserID, &in)
		if err != nil {
			return nil, err
		}
		if !done {
			return object{"id": in.ID, "part": in.Part}, nil
		}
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
	var ready bool
	e = s.db.QueryRowContext(ctx, `SELECT ready FROM keagent_diagnostic_report WHERE id=$1 AND owner_id=$2 AND checksum=$3 AND expires_at>now()+interval '30 seconds'`, in.ID, a.UserID, checksum).Scan(&ready)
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
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	var action, outcome string
	for _, e := range in.Entries {
		if e.Kind == "request" || e.Action == "" {
			continue
		}
		if action == "" {
			action = e.Action
		}
		outcome = e.Code
		if slices.Contains(diagnosticCatalog.Failures, e.Code) {
			break
		}
	}
	res, e := tx.ExecContext(ctx, `UPDATE keagent_diagnostic_report SET ready=true,action=$2,outcome=$3 WHERE id=$1 AND owner_id=$4 AND checksum=$5 AND expires_at>now()`, in.ID, action, outcome, a.UserID, checksum)
	if e != nil {
		return nil, e
	}
	if n, e := res.RowsAffected(); e != nil {
		return nil, e
	} else if n != 1 {
		return nil, fail(409, "反馈编号已过期")
	}
	if in.Parts > 0 {
		if _, e = tx.ExecContext(ctx, `DELETE FROM keagent_diagnostic_part WHERE owner_id=$1 AND report_id=$2`, a.UserID, in.ID); e != nil {
			return nil, e
		}
	}
	return object{"id": in.ID, "entries": len(in.Entries), "windowEnd": in.WindowEnd}, tx.Commit()
}

// Stage validated parts privately. Only the final request may publish a complete report.
func (s *server) collectDiagnosticPart(ctx context.Context, owner string, in *diagnosticSnapshot) (bool, error) {
	if in.Part < 1 || in.Parts < 2 || in.Part > in.Parts || in.Parts > 64 || len(in.Entries) == 0 || len(in.Entries) > 750 || in.WindowStart == nil {
		return false, fail(422, "诊断分段无效")
	}
	check := *in
	check.Incident = false
	if _, err := packDiagnostic(check); err != nil {
		return false, err
	}
	header := *in
	header.Part = 0
	header.Entries = nil
	raw, _ := json.Marshal(header)
	hash := digestBytes(raw)
	payload, _ := json.Marshal(in.Entries)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, `INSERT INTO keagent_diagnostic_part(owner_id,report_id,ordinal,header_digest,content) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(owner_id,report_id,ordinal) DO UPDATE SET expires_at=now()+interval '1 day'
    WHERE keagent_diagnostic_part.header_digest=excluded.header_digest AND keagent_diagnostic_part.content=excluded.content`, owner, in.ID, in.Part, hash, payload)
	if err != nil {
		return false, err
	}
	if n, _ := result.RowsAffected(); n != 1 {
		return false, fail(409, "分段内容不一致")
	}
	if in.Part < in.Parts {
		return false, tx.Commit()
	}
	rows, err := tx.QueryContext(ctx, `SELECT ordinal,content FROM keagent_diagnostic_part WHERE owner_id=$1 AND report_id=$2 AND header_digest=$3 ORDER BY ordinal`, owner, in.ID, hash)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	entries := []diagnosticEvent{}
	count := 0
	for rows.Next() {
		var ordinal int
		var content []byte
		if err = rows.Scan(&ordinal, &content); err != nil {
			return false, err
		}
		count++
		if ordinal != count {
			return false, fail(409, "分段不完整，请重试")
		}
		var part []diagnosticEvent
		if err = json.Unmarshal(content, &part); err != nil {
			return false, err
		}
		entries = append(entries, part...)
	}
	if err = rows.Err(); err != nil {
		return false, err
	}
	if count != in.Parts {
		return false, fail(409, "分段不完整，请重试")
	}
	in.Entries = entries
	return true, tx.Commit()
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
	result, e := monitorJSON(ctx, tx, `SELECT r.id,r.owner_id AS "userId",COALESCE(u.name,'') AS name,r.version,r.action,r.outcome,r.entries,r.bytes,r.window_end AS "windowEnd",r.created_at AS "createdAt",r.expires_at AS "expiresAt"`+where+`ORDER BY r.created_at DESC,r.id LIMIT 30 OFFSET $4`, append(args, pageOffset(q))...)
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
	var id, owner string
	e := s.db.QueryRowContext(ctx, `WITH next AS (SELECT id FROM keagent_diagnostic_report WHERE expires_at<=now() AND (cleanup_after IS NULL OR cleanup_after<=now()) ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED)
	UPDATE keagent_diagnostic_report r SET cleanup_after=now()+interval '1 hour' FROM next WHERE r.id=next.id RETURNING r.id,r.owner_id`).Scan(&id, &owner)
	if e == sql.ErrNoRows {
		return false, nil
	}
	if e != nil {
		return false, e
	}
	store := s.mediaStore
	key := diagnosticKey(owner, id)
	c, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	_, e = store.client.DeleteObject(c, &oss.DeleteObjectRequest{Bucket: &store.bucket, Key: &key})
	if e != nil {
		// A single temporarily unavailable object must not block the rest of the expired reports.
		return true, nil
	}
	if _, e = s.db.ExecContext(ctx, `DELETE FROM keagent_diagnostic_report WHERE id=$1 AND expires_at<=now()`, id); e != nil {
		return false, e
	}
	return true, nil
}
func (s *server) diagnosticJanitor(ctx context.Context) {
	if s.mediaStore == nil {
		return
	}
	tick := time.NewTicker(time.Hour)
	defer tick.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		_, _ = s.db.ExecContext(ctx, `DELETE FROM keagent_diagnostic_part WHERE expires_at<=now()`)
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
