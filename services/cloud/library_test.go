package main

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestLibraryTotalBytes(t *testing.T) {
	s := &server{db: productionTestDB(t), mediaStore: &ossLibrary{}}
	ctx := t.Context()
	a := actor{UserID: "owner", SessionID: "session", DeviceID: "device"}
	if _, err := s.registerDesktop(ctx, a, mustJSON(object{"id": a.DeviceID})); err != nil {
		t.Fatal(err)
	}
	first := libraryFile{Hash: strings.Repeat("a", 64), Bytes: 3 << 30, MD5: "dGVzdA=="}
	second := libraryFile{Hash: strings.Repeat("b", 64), Bytes: 42, MD5: first.MD5}
	for _, f := range []libraryFile{first, second} {
		if _, err := s.db.Exec(`INSERT INTO keagent_library_blob(owner_id,hash,bytes,md5,verified) VALUES($1,$2,$3,$4,true)`, a.UserID, f.Hash, f.Bytes, f.MD5); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.db.Exec(`INSERT INTO keagent_library_item(owner_id,kind,item_id,revision,manifest) VALUES
		('owner','music','legacy',1,'{"files":[{"bytes":20},{"bytes":3}]}'),('owner','music','empty',1,'{}')`); err != nil {
		t.Fatal(err)
	}
	check := func(want int64) {
		t.Helper()
		var stored int64
		if err := s.db.QueryRow(`SELECT total_bytes FROM keagent_library_item WHERE owner_id='owner' AND item_id='track'`).Scan(&stored); err != nil || stored != want {
			t.Fatalf("stored bytes=%d want=%d err=%v", stored, want, err)
		}
		list, err := s.library(ctx, a, "list", []byte("{}"))
		if err != nil {
			t.Fatal(err)
		}
		items := list.(object)["items"].([]object)
		if len(items) != 3 || items[0]["bytes"] != int64(0) || items[1]["bytes"] != int64(23) || items[2]["bytes"] != want {
			t.Fatalf("listed sizes: %v", items)
		}
	}
	commit := func(revision int64, files ...libraryFile) {
		t.Helper()
		in := libraryInput{Kind: "music", ID: "track", Revision: revision, Manifest: libraryManifest{Data: json.RawMessage("{}"), Files: files}}
		if _, err := s.library(ctx, a, "commit", mustJSON(in)); err != nil {
			t.Fatal(err)
		}
	}
	commit(0, first, second)
	check(first.Bytes + second.Bytes)
	commit(1, second)
	check(second.Bytes)
	if _, err := s.db.Exec(`UPDATE keagent_library_item SET deleted_at=now()-interval '8 days' WHERE item_id='track'`); err != nil {
		t.Fatal(err)
	}
	janitorCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { defer close(done); s.libraryJanitor(janitorCtx) }()
	defer func() { cancel(); <-done }()
	for deadline := time.Now().Add(5 * time.Second); ; {
		var cleared bool
		if err := s.db.QueryRow(`SELECT manifest='{}' FROM keagent_library_item WHERE item_id='track'`).Scan(&cleared); err != nil {
			t.Fatal(err)
		}
		if cleared {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("janitor did not expire item")
		}
		time.Sleep(10 * time.Millisecond)
	}
	check(0)
}

func TestRevokedDeviceRequiresFreshDesktopSession(t *testing.T) {
	s := exchangeTestServer(t)
	ctx := t.Context()
	a := actor{UserID: "owner", SessionID: "old"}
	register := func(who actor, device string) error {
		_, e := s.registerDesktop(ctx, who, mustJSON(object{"id": device, "name": "local"}))
		return e
	}
	if e := register(a, "machine"); e != nil {
		t.Fatal(e)
	}
	if _, e := s.admin(httptest.NewRequest("POST", "/v1/admin/devices/revoke", nil), actor{UserID: "admin"}, mustJSON(object{"id": "machine"})); e != nil {
		t.Fatal(e)
	}
	if e := register(a, "new-machine"); e == nil {
		t.Fatal("retired session registered a fresh identity")
	}
	a.SessionID = "new"
	w := httptest.NewRecorder()
	respond(w, nil, register(a, "machine"))
	var reply struct{ Error struct{ Code string } }
	if w.Code != 403 || json.Unmarshal(w.Body.Bytes(), &reply) != nil || reply.Error.Code != "DEVICE_REVOKED" {
		t.Fatalf("unexpected registration response %d %s", w.Code, w.Body.String())
	}
	if e := register(a, "new-machine"); e != nil {
		t.Fatal(e)
	}
}
func TestLibraryJanitorContinuesAfterObjectFailure(t *testing.T) {
	s := exchangeTestServer(t)
	ctx := t.Context()
	// A single free connection must be available to other work throughout OSS I/O.
	s.db.SetMaxOpenConns(1)
	bad, good := strings.Repeat("a", 64), strings.Repeat("b", 64)
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if e := s.db.PingContext(r.Context()); e != nil {
			t.Error(e)
		}
		if strings.HasSuffix(r.URL.Path, bad) {
			w.WriteHeader(403)
			return
		}
		w.WriteHeader(204)
	}))
	defer storage.Close()
	store := &ossLibrary{oss.NewClient(oss.LoadDefaultConfig().WithRegion("cn-beijing").WithEndpoint(storage.URL).WithUsePathStyle(true).WithCredentialsProvider(credentials.NewStaticCredentialsProvider("local", "fixture"))), "test"}
	for _, h := range []string{bad, good} {
		if _, e := s.db.Exec("INSERT INTO keagent_library_blob(owner_id,hash,bytes,md5,verified,touched_at) VALUES('a',$1,1,'',true,now()-interval '9 days')", h); e != nil {
			t.Fatal(e)
		}
	}
	if !s.removeUnusedLibraryBlob(ctx, store) || !s.removeUnusedLibraryBlob(ctx, store) || s.removeUnusedLibraryBlob(ctx, store) {
		t.Fatal("cleanup did not visit both objects and respect retry delay")
	}
	var deferred bool
	if e := s.db.QueryRow("SELECT delete_after>now() FROM keagent_library_blob WHERE hash=$1", bad).Scan(&deferred); e != nil || !deferred {
		t.Fatal(deferred, e)
	}
	var n int
	if e := s.db.QueryRow("SELECT count(*) FROM keagent_library_blob WHERE hash=$1", good).Scan(&n); e != nil || n != 0 {
		t.Fatal(n, e)
	}
}

// The OSS protocol fixture receives the file body directly; the business API only sees its manifest.
func TestPersonalLibraryDirectTransferAndSwitch(t *testing.T) {
	s := exchangeTestServer(t)
	ctx := t.Context()
	files := map[string][]byte{}
	var mu sync.Mutex
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Method == "PUT" || r.Method == "GET" {
			if r.URL.Query().Get("x-oss-signature") == "" {
				t.Error("missing OSS V4 signature")
				w.WriteHeader(403)
				return
			}
		}
		switch r.Method {
		case "PUT":
			data, _ := io.ReadAll(r.Body)
			sum := md5.Sum(data)
			if r.Header.Get("Content-MD5") != base64.StdEncoding.EncodeToString(sum[:]) {
				w.WriteHeader(400)
				return
			}
			files[r.URL.Path] = data
		case "HEAD", "GET":
			data, ok := files[r.URL.Path]
			if !ok {
				w.WriteHeader(404)
				return
			}
			w.Header().Set("Content-Length", fmt.Sprint(len(data)))
			w.Header().Set("ETag", fmt.Sprintf("\"%x\"", md5.Sum(data)))
			if r.Method == "GET" {
				_, _ = w.Write(data)
			}
		case "DELETE":
			delete(files, r.URL.Path)
			w.WriteHeader(204)
		}
	}))
	defer storage.Close()
	cfg := oss.LoadDefaultConfig().WithRegion("cn-beijing").WithAdditionalHeaders([]string{"content-length"}).WithEndpoint(storage.URL).WithUsePathStyle(true).WithCredentialsProvider(credentials.NewStaticCredentialsProvider("local-key", "test-only-secret"))
	s.mediaStore = &ossLibrary{oss.NewClient(cfg), "private-test"}
	a := actor{UserID: "u", DeviceID: "desktop-a", SessionID: "session-a"}
	b := actor{UserID: "u", DeviceID: "desktop-b", SessionID: "session-b"}
	register := func(who actor, takeover bool) error {
		body, _ := json.Marshal(object{"id": who.DeviceID, "name": who.DeviceID, "takeover": takeover})
		_, e := s.registerDesktop(ctx, who, body)
		return e
	}
	if e := register(a, false); e != nil {
		t.Fatal(e)
	}
	if e := register(b, false); e == nil {
		t.Fatal("second desktop silently acquired entitlement")
	}
	call := func(who actor, op string, v any) (any, error) {
		body, _ := json.Marshal(v)
		return s.library(ctx, who, op, body)
	}
	must := func(who actor, op string, v any) object {
		r, e := call(who, op, v)
		if e != nil {
			t.Fatal(op, e)
		}
		return r.(object)
	}
	data := []byte("local direct upload bytes")
	sum := md5.Sum(data)
	f := libraryFile{Path: "music/test.mp3", Hash: digestBytes(data), Bytes: int64(len(data)), MD5: base64.StdEncoding.EncodeToString(sum[:])}
	auth := must(a, "put", object{"file": f})
	conflict := f
	conflict.Bytes++
	if _, e := call(a, "put", object{"file": conflict}); e == nil {
		t.Fatal("conflicting upload accepted")
	} else if f, ok := e.(fault); !ok || f.status != 409 {
		t.Fatal(e)
	}
	req, _ := http.NewRequest("PUT", auth["url"].(string), bytes.NewReader(data))
	for k, v := range auth["headers"].(map[string]string) {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-MD5", f.MD5)
	resp, e := http.DefaultClient.Do(req)
	if e != nil {
		t.Fatal(e)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatal("direct PUT", resp.StatusCode)
	}
	in := object{"kind": "music", "id": "music-1", "title": "音乐", "manifest": libraryManifest{Data: json.RawMessage(`{"name":"测试"}`), Files: []libraryFile{f}}}
	if _, e = call(a, "commit", in); e == nil {
		t.Fatal("unverified object committed")
	}
	must(a, "seal", object{"file": f})
	must(a, "commit", in)
	if !must(a, "put", object{"file": f})["ready"].(bool) {
		t.Fatal("duplicate upload")
	}
	if e = register(b, true); e != nil {
		t.Fatal(e)
	}
	if e = register(a, true); e == nil {
		t.Fatal("retired session regained control")
	}
	get := must(b, "get", in)
	url := get["urls"].(map[string]string)[f.Hash]
	resp, e = http.Get(url)
	if e != nil {
		t.Fatal(e)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !bytes.Equal(body, data) {
		t.Fatal("download mismatch")
	}
	stranger := actor{UserID: "other", DeviceID: "other", SessionID: "session-c"}
	if e = register(stranger, false); e != nil {
		t.Fatal(e)
	}
	if _, e = call(stranger, "get", in); e == nil {
		t.Fatal("private library leaked")
	}
	in["revision"] = 1
	must(b, "delete", in)
	if _, e = call(b, "commit", in); e == nil {
		t.Fatal("stale upload resurrected item")
	}
	in["revision"] = 2
	must(b, "restore", in)
	must(b, "get", in)
	// Reuse the original artifact on the second device. History and acceptance stay attached to its ID.
	original, metadata := exchangeInputs(t, s, a)
	original.Source.Producer = "panorama"
	artifact := mustExchange(t, s, a, "/v1/artifacts/create", original).(videoArtifact)
	if _, e = s.db.Exec("INSERT INTO keagent_library_item(owner_id,kind,item_id,revision) VALUES($1,'film',$2,1)", b.UserID, original.Source.TaskID); e != nil {
		t.Fatal(e)
	}
	copies := artifactAssets{}
	for _, m := range metadata {
		m.RequestKey = id()
		m.FileToken = id()
		v := mustExchange(t, s, b, "/v1/media-assets/register", m).(mediaAsset)
		if v.Kind == "video" {
			copies.Video = v.ID
		} else {
			copies.Cover = v.ID
		}
	}
	must(b, "bind", object{"kind": "film", "id": original.Source.TaskID, "manifest": object{"data": copies}})
	rebound := mustExchange(t, s, b, "/v1/artifacts/get", object{"id": artifact.ID}).(videoArtifact)
	if rebound.ID != artifact.ID || rebound.Assets != copies {
		t.Fatal("failed to resolve device copy")
	}
	approved := mustExchange(t, s, b, "/v1/artifacts/review", object{"id": artifact.ID, "expectedRevision": 1, "state": "approved"}).(videoArtifact)
	handoff := mustExchange(t, s, b, "/v1/artifact-handoffs/create", object{"requestKey": id(), "artifactId": artifact.ID, "expectedReviewRevision": approved.Review.Revision}).(artifactHandoff)
	if handoff.DeviceID != b.DeviceID || handoff.Artifact.Assets != copies {
		t.Fatal("wrong publishing device assets")
	}

	if _, e = s.db.Exec("INSERT INTO keagent_workspace(owner_id,payload) VALUES('desktop-fixture',$1)", `{"properties":[{"id":"test-house","title":"测试房源"}]}`); e != nil {
		t.Fatal(e)
	}
	// Exercise the production Electron transfer engine under two separate data directories.
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		who := map[string]actor{"a": {UserID: "desktop-fixture", DeviceID: "a", SessionID: "a"}, "b": {UserID: "desktop-fixture", DeviceID: "b", SessionID: "b"}}[r.Header.Get("X-Test-Device")]
		body, _ := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		var v any
		var e error
		if r.URL.Path == "/switch" {
			v, e = s.registerDesktop(r.Context(), who, body)
		} else {
			v, e = s.library(r.Context(), who, strings.TrimPrefix(r.URL.Path, "/v1/library/"), body)
		}
		if e != nil {
			t.Logf("%s: %v", r.URL.Path, e)
		}
		respond(w, v, e)
	}))
	defer api.Close()
	cmd := exec.CommandContext(t.Context(), "node", "testdata/library-direct.cjs", api.URL, t.TempDir())
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("desktop transfer: %v: %s", err, out)
	}
}
