package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func monitorRows(t *testing.T, out any, key string) []object {
	t.Helper()
	var list []object
	if e := json.Unmarshal(out.(object)[key].(json.RawMessage), &list); e != nil {
		t.Fatal(e)
	}
	return list
}
func TestRuntimeTracePreflight(t *testing.T) {
	s := server{origins: []string{"http://localhost:5174"}}
	req := httptest.NewRequest("OPTIONS", "/v1/session", nil)
	req.Header.Set("Origin", s.origins[0])
	req.Header.Set("Access-Control-Request-Method", "GET")
	req.Header.Set("Access-Control-Request-Headers", "X-Request-Id,X-Keagent-Task")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)
	if w.Code != 204 {
		t.Fatal(w.Code)
	}
}
func TestRuntimeTracksActualCallsAndTaskRetries(t *testing.T) {
	s := adminCreditServer(t)
	ctx := t.Context()
	task, trace := id(), id()
	// A local provider returns one valid completion, then fails. Both business and telemetry layers run.
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/timeout" {
			w.WriteHeader(504)
			return
		}
		if r.URL.Path == "/fail" {
			w.WriteHeader(503)
			return
		}
		io.WriteString(w, `{"choices":[{"message":{"content":"本地测试"}}]}`)
	}))
	defer mock.Close()
	c := context.WithValue(ctx, traceKey{}, callTrace{s, "u1", trace, task})
	c = withAIGroup(s.withProviderUsageReference(c, "u1", "script", task, ""), "script", 7, aiValues{})
	if _, e := completionWithContent(c, mock.Client(), mock.URL, "local-model", "test", "test", "test", nil); e != nil {
		t.Fatal(e)
	}
	if _, e := completionWithContent(c, mock.Client(), mock.URL+"/fail", "local-model", "test", "test", "test", nil); e == nil {
		t.Fatal("provider failure missing")
	}

	if _, e := completionWithContent(c, mock.Client(), mock.URL+"/timeout", "local-model", "test", "test", "test", nil); e == nil {
		t.Fatal("timeout missing")
	}
	// A historical usage record cannot supply a configuration version or latency.
	if _, e := s.db.Exec(`INSERT INTO keagent_provider_usage(id,owner_id,operation,task_id,batch_id,business_ref,provider,model,provider_ref,status,usage_source,unit,created_at) SELECT 'old','u1','script',$1,'','','mock','old','','succeeded','unknown','tokens',started_at-interval '1 minute' FROM keagent_monitor_start`, task); e != nil {
		t.Fatal(e)
	}
	out, e := s.runtimeMonitor(ctx, url.Values{"id": {task}})
	if e != nil {
		t.Fatal(e)
	}
	totals := monitorRows(t, out, "totals")[0]
	if totals["calls"] != 4.0 || totals["successes"] != 2.0 || totals["timeouts"] != 1.0 {
		t.Fatal(totals)
	}
	trend := monitorRows(t, out, "trend")
	n := 0
	for _, point := range trend {
		n += int(point["calls"].(float64))
	}
	if len(trend) != 24 || n != 4 {
		t.Fatal("trend counts", len(trend), n)
	}
	details := monitorRows(t, out, "details")
	for _, d := range details {
		if d["id"] == "old" {
			if d["version"] != nil || d["durationMs"] != nil {
				t.Fatal(d)
			}
		} else if d["version"] != 7.0 || d["requestId"] != trace {
			t.Fatal(d)
		}
	}
	created := time.Now().UTC().Add(-time.Hour)
	a := actor{UserID: "u1"}
	send := func(rev int, state, stage, archive, failure, first string) {
		t.Helper()
		_, e := s.uploadTaskObservations(ctx, a, mustJSON(object{"tasks": []object{{"taskId": task, "revision": rev, "state": state, "stage": stage, "archive": archive, "firstFailure": first, "failure": failure, "createdAt": created, "changedAt": created.Add(time.Duration(rev) * time.Minute)}}}))
		if e != nil {
			t.Fatal(e)
		}
	}
	send(1, "failed", "render", "none", "transcode", "transcode")
	send(3, "succeeded", "archive", "failed", "archive", "transcode")
	send(2, "running", "render", "none", "", "")
	out, e = s.runtimeMonitor(ctx, url.Values{"view": {"tasks"}, "id": {task}})
	if e != nil {
		t.Fatal(e)
	}
	rows := monitorRows(t, out, "details")
	if len(rows) != 1 || rows[0]["state"] != "succeeded" || rows[0]["archive"] != "failed" || rows[0]["firstFailure"] != "transcode" {
		t.Fatal(rows)
	}
}
func TestPrivateDiagnosticReplayDownloadAndExpiry(t *testing.T) {
	s := adminCreditServer(t)
	ctx := t.Context()
	a := actor{UserID: "u1"}
	end := time.Now().UTC()
	in := diagnosticSnapshot{ID: id(), Version: "0.1.10", WindowEnd: end, Entries: []diagnosticEvent{{At: end.Add(-5 * time.Minute), Kind: "task", Stage: "render", Code: "transcode", TaskID: id()}}}
	var mu sync.Mutex
	var stored []byte
	var puts int
	var deleted bool
	s.db.SetMaxOpenConns(1)
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if (r.Method == "PUT" || r.Method == "DELETE") && s.db.Stats().InUse != 0 {
			t.Error("database connection held during diagnostics transfer")
		}
		switch r.Method {
		case "PUT":
			if r.Header.Get("Authorization") == "" || r.Header.Get("x-oss-object-acl") != "private" {
				t.Error("private signed PUT required")
			}
			stored, _ = io.ReadAll(r.Body)
			puts++
		case "GET":
			if r.URL.Query().Get("x-oss-signature") == "" && r.Header.Get("Authorization") == "" {
				w.WriteHeader(403)
				return
			}
			w.Write(stored)
		case "DELETE":
			deleted = true
			w.WriteHeader(204)
		}
	}))
	defer mock.Close()
	cfg := oss.LoadDefaultConfig().WithRegion("cn-beijing").WithEndpoint(mock.URL).WithUsePathStyle(true).WithCredentialsProvider(credentials.NewStaticCredentialsProvider("test", "local-only"))
	s.mediaStore = &ossLibrary{oss.NewClient(cfg), "private-bucket"}
	raw, _ := json.Marshal(in)
	for i := 0; i < 2; i++ {
		if _, e := s.uploadDiagnostic(ctx, a, raw); e != nil {
			t.Fatal(e)
		}
	}
	mu.Lock()
	written := puts
	mu.Unlock()
	if written != 1 {
		t.Fatalf("PUTs=%d", written)
	}
	for _, owner := range []string{"u1", "other"} {
		_, e := s.db.Exec(`INSERT INTO keagent_service_call(id,request_id,owner_id,task_id,service,provider,model,outcome,duration_ms,created_at) VALUES($1,$2,$3,$4,'tts','test','test','failed',12,$5)`, id(), id(), owner, in.Entries[0].TaskID, end)
		if e != nil {
			t.Fatal(e)
		}
	}
	timeline, e := s.diagnosticTimeline(ctx, actor{UserID: "admin"}, in.ID)
	if e != nil {
		t.Fatal(e)
	}
	legacy := timeline.(object)["snapshot"].(diagnosticSnapshot)
	if legacy.Incident || len(legacy.Entries) != 1 || legacy.Entries[0].Code != "transcode" || len(monitorRows(t, timeline, "calls")) != 1 {
		t.Fatal(timeline)
	}
	if _, e := s.uploadDiagnostic(ctx, actor{UserID: "other"}, raw); e == nil {
		t.Fatal("cross-account replay")
	}
	changed := in
	changed.Version = "0.1.11"
	if _, e := s.uploadDiagnostic(ctx, a, mustJSON(changed)); e == nil {
		t.Fatal("changed replay")
	}
	unsafe := strings.Replace(string(raw), `"kind":"task"`, `"kind":"task","message":"private cookie"`, 1)
	if _, e := s.uploadDiagnostic(ctx, a, []byte(unsafe)); e == nil {
		t.Fatal("raw diagnostic field accepted")
	}
	in.Entries[0].At = end.Add(-5*time.Minute - time.Nanosecond)
	if _, e := s.uploadDiagnostic(ctx, a, mustJSON(in)); e == nil {
		t.Fatal("out of window")
	}
	out, e := s.listDiagnostics(ctx, url.Values{"search": {in.ID}})
	if e != nil || out.(object)["total"] != 1 {
		t.Fatal(out, e)
	}
	link, e := s.downloadDiagnostic(ctx, actor{UserID: "admin"}, mustJSON(object{"id": in.ID}))
	if e != nil {
		t.Fatal(e)
	}
	res, e := http.Get(link.(object)["url"].(string))
	if e != nil {
		t.Fatal(e)
	}
	defer res.Body.Close()
	zr, e := gzip.NewReader(res.Body)
	if e != nil {
		t.Fatal(e)
	}
	content, e := io.ReadAll(zr)
	zr.Close()
	if e != nil || !bytes.Contains(content, []byte(in.ID)) || !bytes.Contains(content, []byte("transcode")) {
		t.Fatal("wrong diagnostic contents")
	}
	var audits int
	if e = s.db.QueryRow(`SELECT count(*) FROM keagent_audit WHERE action='diagnostics.download' AND target_id=$1`, in.ID).Scan(&audits); e != nil || audits != 1 {
		t.Fatal(audits, e)
	}
	if _, e = s.db.Exec(`UPDATE keagent_diagnostic_report SET expires_at=now()-interval '1 minute' WHERE id=$1`, in.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = s.downloadDiagnostic(ctx, a, mustJSON(object{"id": in.ID})); e == nil {
		t.Fatal("expired link issued")
	}
	if _, e = s.diagnosticTimeline(ctx, a, in.ID); e == nil {
		t.Fatal("expired timeline available")
	}
	if more, e := s.purgeDiagnostic(ctx); !more || e != nil {
		t.Fatal(more, e)
	}
	mu.Lock()
	defer mu.Unlock()
	if !deleted {
		t.Fatal("expired OSS object not deleted")
	}
}

func TestIncidentDiagnosticMediaContract(t *testing.T) {
	end := time.Now().UTC()
	exit := int64(43)
	snap := diagnosticSnapshot{ID: id(), Version: "0.1.10", WindowEnd: end, Incident: true, Entries: []diagnosticEvent{{At: end, Kind: "desktop", Stage: "opening", Action: "opening_transcode", OperationID: id(), AssetID: id(), Code: "transcode", VideoCodec: "hevc", AudioCodec: "none", ExitCode: &exit}}}
	packed, err := packDiagnostic(snap)
	if err != nil {
		t.Fatal(err)
	}
	roundtrip, err := readDiagnosticTimeline(bytes.NewReader(packed), snap.ID)
	if err != nil || !roundtrip.Incident || roundtrip.Entries[0].VideoCodec != "hevc" || *roundtrip.Entries[0].ExitCode != 43 {
		t.Fatal(roundtrip, err)
	}
	for action, detail := range map[string]string{
		"opening_validate": "opening_duration_mismatch", "opening_pack": "encoder_failed",
		"opening_store_media": "opening_size_limit", "opening_store_preview": "EEXIST", "opening_store_index": "ENOSPC",
		"opening_cleanup": "EBUSY",
	} {
		entry := snap.Entries[0]
		entry.Action, entry.Code, entry.Detail = action, "failed", detail
		if !validDiagnosticEvent(entry) {
			t.Fatalf("invalid opening diagnostic %s/%s", action, detail)
		}
	}
	for _, field := range []*string{&snap.Entries[0].Action, &snap.Entries[0].OperationID, &snap.Entries[0].AssetID, &snap.Entries[0].AudioCodec, &snap.Entries[0].Detail} {
		prev := *field
		*field = "private/local/path"
		if _, err = packDiagnostic(snap); err == nil {
			t.Fatal("unsanitized evidence accepted")
		}
		*field = prev
	}
}

func TestDiagnosticPartsAndBeikeEvidence(t *testing.T) {
	s := adminCreditServer(t)
	end := time.Now().UTC()
	start := end.Add(-20 * time.Minute)
	failAt := end.Add(-time.Second)
	op := id()
	report := diagnosticSnapshot{ID: id(), Version: "0.1.11", Part: 1, Parts: 2, WindowStart: &start, WindowEnd: end, Incident: true, TriggerAt: &failAt, Entries: []diagnosticEvent{
		{At: start, Kind: "desktop", Stage: "beike", Action: "beikeBrowser.login", Code: "running", OperationID: op},
		{At: failAt, Kind: "desktop", Stage: "beike", Action: "beike_binary", Code: "failed", Detail: "ENOENT", OperationID: op},
	}}
	for i := 0; i < 2; i++ {
		done, err := s.collectDiagnosticPart(t.Context(), "user", &report)
		if err != nil || done {
			t.Fatal(done, err)
		}
	}
	report.Part = 2
	report.Entries = []diagnosticEvent{{At: end, Kind: "desktop", Stage: "beike", Action: "beike_feedback", Code: "failed", OperationID: op}}
	if _, err := s.collectDiagnosticPart(t.Context(), "other", &report); err == nil {
		t.Fatal("cross-account part accepted")
	}
	done, err := s.collectDiagnosticPart(t.Context(), "user", &report)
	if err != nil || !done || len(report.Entries) != 3 {
		t.Fatal(done, err)
	}
	packed, err := packDiagnostic(report)
	if err != nil {
		t.Fatal(err)
	}
	got, err := readDiagnosticTimeline(bytes.NewReader(packed), report.ID)
	if err != nil || got.TriggerAt == nil || !got.TriggerAt.Equal(failAt) || got.Entries[1].Detail != "ENOENT" {
		t.Fatal(got, err)
	}
}
