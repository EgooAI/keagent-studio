package main

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

//go:embed observability_schema.sql
var observabilitySchema string

type traceKey struct{}
type probeCallKey struct{}
type callTrace struct {
	server               *server
	owner, request, task string
}

var traceID = regexp.MustCompile(`^(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$`)

func monitoredRequest(s *server, r *http.Request, a actor, w http.ResponseWriter) *http.Request {
	trace := r.Header.Get("X-Request-Id")
	if !traceID.MatchString(trace) {
		trace = id()
	}
	task := r.Header.Get("X-Keagent-Task")
	if !traceID.MatchString(task) {
		task = ""
	}
	w.Header().Set("X-Request-Id", trace)
	return r.WithContext(context.WithValue(r.Context(), traceKey{}, callTrace{s, a.UserID, trace, task}))
}

// Keep the original public error and billing semantics while retaining transport timeouts for metrics.
type observedTimeout struct{ error }

func (e observedTimeout) ErrorCode() string { return "PROVIDER_TIMEOUT" }
func (e observedTimeout) Unwrap() error     { return e.error }
func providerStatusFailure(status int, public error) error {
	if status == http.StatusRequestTimeout || status == http.StatusGatewayTimeout {
		return observedTimeout{public}
	}
	return public
}
func transportFailure(public, cause error) error {
	var netErr net.Error
	if errors.Is(cause, context.DeadlineExceeded) || (errors.As(cause, &netErr) && netErr.Timeout()) {
		return observedTimeout{public}
	}
	return public
}
func startServiceCall(ctx context.Context, group, service, provider, model string) func(error) {
	t, _ := ctx.Value(traceKey{}).(callTrace)
	u := usageScope(ctx)
	if t.server == nil {
		t.server = u.server
	}
	if t.server == nil || t.server.db == nil {
		return func(error) {}
	}
	if t.owner == "" {
		t.owner = u.owner
	}
	if t.owner == "" {
		return func(error) {}
	}
	if t.task == "" {
		t.task = u.task
	}
	if t.task == "" {
		t.task = billingTaskFromContext(ctx).TaskID
	}
	if t.request == "" {
		t.request = id()
	}
	if probe, _ := ctx.Value(probeCallKey{}).(bool); probe {
		service = "probe." + service
	}
	started := time.Now()
	version := aiSnapshotFrom(ctx).versions[group]
	return func(err error) {
		elapsed := time.Since(started).Milliseconds()
		outcome := "succeeded"
		if err != nil {
			outcome = "failed"
			var timeout observedTimeout
			var netErr net.Error
			if errors.As(err, &timeout) || errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
				outcome = "timeout"
			}
		}
		c, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		_, _ = t.server.db.ExecContext(c, `INSERT INTO keagent_service_call(id,request_id,owner_id,task_id,service,provider,model,config_version,outcome,duration_ms,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, id(), t.request, t.owner, t.task, service, provider, model, version, outcome, elapsed, started)
	}
}

var taskStates = words("queued running review succeeded failed canceled")
var taskStages = words("pending queued preparing review running tts script opening render archive finished canceled")
var archiveStates = words("none pending succeeded failed")
var failureKinds = words("media_format transcode ai_timeout ai_service asset_source network archive interrupted unknown")

func words(s string) map[string]bool {
	m := map[string]bool{}
	for _, v := range strings.Fields(s) {
		m[v] = true
	}
	return m
}

type taskObservation struct {
	TaskID                                       string `json:"taskId"`
	Revision                                     int64  `json:"revision"`
	State, Stage, Archive, Failure, FirstFailure string
	CreatedAt, ChangedAt                         time.Time
}

func (s *server) uploadTaskObservations(ctx context.Context, a actor, body []byte) (any, error) {
	var in struct{ Tasks []taskObservation }
	if json.Unmarshal(body, &in) != nil || len(in.Tasks) == 0 || len(in.Tasks) > 100 {
		return nil, fail(422, "制作状态无效")
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	for _, t := range in.Tasks {
		if !traceID.MatchString(t.TaskID) || t.Revision < 1 || !taskStates[t.State] || !taskStages[t.Stage] || !archiveStates[t.Archive] || (t.Failure != "" && !failureKinds[t.Failure]) || (t.FirstFailure != "" && !failureKinds[t.FirstFailure]) || t.CreatedAt.IsZero() || t.ChangedAt.Before(t.CreatedAt) || t.ChangedAt.After(time.Now().Add(5*time.Minute)) {
			return nil, fail(422, "制作状态字段无效")
		}
		_, e = tx.ExecContext(ctx, `INSERT INTO keagent_production_monitor(owner_id,task_id,revision,state,stage,archive,first_failure,failure,created_at,changed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT(owner_id,task_id) DO UPDATE SET revision=excluded.revision,state=excluded.state,stage=excluded.stage,archive=excluded.archive,
        first_failure=COALESCE(NULLIF(keagent_production_monitor.first_failure,''),excluded.first_failure),failure=excluded.failure,changed_at=excluded.changed_at
        WHERE excluded.revision>keagent_production_monitor.revision`, a.UserID, t.TaskID, t.Revision, t.State, t.Stage, t.Archive, t.FirstFailure, t.Failure, t.CreatedAt, t.ChangedAt)
		if e != nil {
			return nil, e
		}
	}
	return object{"received": len(in.Tasks)}, tx.Commit()
}

const callHistory = `WITH calls AS (
  SELECT id,request_id,task_id,service,provider,model,config_version AS version,outcome,duration_ms,created_at FROM keagent_service_call WHERE created_at BETWEEN $1 AND $2
  UNION ALL
  SELECT id,'' AS request_id,task_id,operation AS service,provider,model,NULL AS version,status AS outcome,NULL AS duration_ms,created_at FROM keagent_provider_usage
    WHERE created_at BETWEEN $1 AND $2 AND created_at<(SELECT started_at FROM keagent_monitor_start)
), filtered AS (SELECT * FROM calls WHERE ($3='' OR task_id=$3 OR request_id=$3) AND ($4='' OR service=$4)) `
const callAggregates = `count(*) AS calls,count(*) FILTER(WHERE outcome='succeeded') AS successes,count(*) FILTER(WHERE outcome='timeout') AS timeouts,
count(*) FILTER(WHERE outcome IN ('failed','timeout')) AS failures,count(*) FILTER(WHERE outcome NOT IN ('succeeded','timeout','failed')) AS unknown,
round((percentile_cont(0.95) WITHIN GROUP(ORDER BY duration_ms))::numeric) AS "p95Ms"`

// Use one read snapshot for totals, groups and paged detail.
func monitorJSON(ctx context.Context, tx *sql.Tx, query string, args ...any) (json.RawMessage, error) {
	var result json.RawMessage
	err := tx.QueryRowContext(ctx, `SELECT COALESCE(json_agg(row_to_json(t)),'[]') FROM (`+query+`) t`, args...).Scan(&result)
	return result, err
}
func pageOffset(q url.Values) int {
	n, _ := strconv.Atoi(q.Get("page"))
	if n < 1 {
		n = 1
	}
	if n > 100000 {
		n = 100000
	}
	return (n - 1) * 30
}
func (s *server) runtimeMonitor(ctx context.Context, q url.Values) (any, error) {
	span := map[string]time.Duration{"1h": time.Hour, "24h": 24 * time.Hour, "7d": 7 * 24 * time.Hour, "30d": 30 * 24 * time.Hour}[q.Get("window")]
	if span == 0 {
		span = 24 * time.Hour
	}
	end := time.Now().UTC()
	start := end.Add(-span)
	tx, e := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	out := object{"minutes": span.Minutes(), "start": start, "end": end}
	type reportQuery struct {
		key, query string
		args       []any
	}
	var queries []reportQuery
	if q.Get("view") == "tasks" {
		where := ` FROM keagent_production_monitor WHERE created_at BETWEEN $1 AND $2 AND ($3='' OR task_id=$3) `
		args := []any{start, end, q.Get("id")}
		queries = []reportQuery{
			{"groups", `SELECT state,archive,count(*) AS tasks` + where + `GROUP BY state,archive`, args},
			{"reasons", `SELECT first_failure AS reason,count(*) AS tasks` + where + `AND first_failure<>'' GROUP BY first_failure ORDER BY count(*) DESC`, args},
			{"details", `SELECT task_id AS "taskId",state,stage,archive,first_failure AS "firstFailure",failure,created_at AS "createdAt",changed_at AS "changedAt"` + where + `ORDER BY created_at DESC,task_id LIMIT 30 OFFSET $4`, append(args, pageOffset(q))},
		}
	} else {
		args := []any{start, end, q.Get("id"), q.Get("service")}
		width := map[time.Duration]int{time.Hour: 300, 24 * time.Hour: 3600, 7 * 24 * time.Hour: 21600, 30 * 24 * time.Hour: 86400}[span]
		buckets := int(span.Seconds()) / width
		queries = []reportQuery{
			{"totals", callHistory + `SELECT ` + callAggregates + ` FROM filtered`, args},
			{"groups", callHistory + `SELECT service,provider,model,version,` + callAggregates + ` FROM filtered GROUP BY service,provider,model,version ORDER BY calls DESC,service,model`, args},
			{"trend", callHistory + `, buckets AS (
				SELECT least($6::int-1,floor(extract(epoch FROM (created_at-$1::timestamptz))/$5::int)::int) AS n,
				count(*) AS calls,count(*) FILTER(WHERE outcome='succeeded') AS successes,count(*) FILTER(WHERE outcome IN ('failed','timeout')) AS failures
				FROM filtered GROUP BY 1)
				SELECT $1::timestamptz+(i*$5::int)*interval '1 second' AS at,COALESCE(calls,0) AS calls,COALESCE(successes,0) AS successes,COALESCE(failures,0) AS failures
				FROM generate_series(0,$6::int-1) i LEFT JOIN buckets ON buckets.n=i ORDER BY i`, append(args, width, buckets)},
			{"details", callHistory + `SELECT id,request_id AS "requestId",task_id AS "taskId",service,model,version,outcome,duration_ms AS "durationMs",created_at AS "createdAt" FROM filtered ORDER BY created_at DESC,id LIMIT 30 OFFSET $5`, append(args, pageOffset(q))},
		}
	}
	for _, item := range queries {
		data, err := monitorJSON(ctx, tx, item.query, item.args...)
		if err != nil {
			return nil, err
		}
		out[item.key] = data
	}
	return out, tx.Commit()
}
