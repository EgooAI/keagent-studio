package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestEventHubRoutingAndBackpressure(t *testing.T) {
	var h eventHub
	old := h.subscribe(actor{UserID: "u", DeviceID: "old", SessionID: "old-session"})
	newDevice := h.subscribe(actor{UserID: "u", DeviceID: "new", SessionID: "other-session"})
	newSession := h.subscribe(actor{UserID: "u", DeviceID: "other", SessionID: "new-session"})
	otherUser := h.subscribe(actor{UserID: "other", DeviceID: "old", SessionID: "old-session"})
	tests := []struct {
		event realtimeEvent
		want  []bool
	}{
		{realtimeEvent{Type: "library.changed", UserID: "u", ExcludeDeviceID: "new"}, []bool{true, false, true, false}},
		{realtimeEvent{Type: "credits.changed", UserID: "u", ExcludeSessionID: "new-session"}, []bool{true, true, false, false}},
		{realtimeEvent{Type: "credits.changed", UserID: "u", SessionID: "new-session"}, []bool{false, false, true, false}},
		{realtimeEvent{Type: "credits.changed", UserID: "u", DeviceID: "new"}, []bool{false, true, false, false}},
		{realtimeEvent{Type: "announcements.changed", UserID: "*"}, []bool{true, true, true, true}},
	}
	for _, tc := range tests {
		h.publishLocal(tc.event)
		for i, sub := range []*eventSubscriber{old, newDevice, newSession, otherUser} {
			select {
			case ev := <-sub.queue:
				if !tc.want[i] || ev != tc.event {
					t.Fatalf("unexpected event for subscriber %d: %+v", i, ev)
				}
			default:
				if tc.want[i] {
					t.Fatalf("missing %s for subscriber %d", tc.event.Type, i)
				}
			}
		}
	}
	for range cap(old.queue) + 10 {
		h.publishLocal(realtimeEvent{Type: "credits.changed", UserID: "u", DeviceID: "old"})
	}
	active := h.subscribe(actor{UserID: "u", DeviceID: "new", SessionID: "new-session"})
	ev := revokedEvent("u", "DEVICE_REPLACED")
	ev.ExcludeDeviceID, ev.ExcludeSessionID = active.deviceID, active.sessionID
	h.publishLocal(ev)
	select {
	case <-old.done:
		if old.final != ev {
			t.Fatal("revocation lost behind full refresh queue")
		}
	default:
		t.Fatal("old session still connected")
	}
	for _, sub := range []*eventSubscriber{newDevice, newSession} {
		select {
		case <-sub.done:
			if sub.final != ev {
				t.Fatalf("unexpected revocation for (%s, %s): %+v", sub.deviceID, sub.sessionID, sub.final)
			}
		default:
			t.Fatalf("missing DEVICE_REPLACED for (%s, %s)", sub.deviceID, sub.sessionID)
		}
	}
	for _, sub := range []*eventSubscriber{active, otherUser} {
		select {
		case <-sub.done:
			t.Fatal("unrelated session was revoked")
		default:
		}
	}
}

func TestEventHubGlobalLimit(t *testing.T) {
	s := new(server)
	var first *eventSubscriber
	for i := range maxEventStreams {
		sub := s.events.subscribe(actor{UserID: fmt.Sprint(i), DeviceID: "one"})
		if sub == nil {
			t.Fatalf("rejected connection %d", i)
		}
		if i == 0 {
			first = sub
		}
	}
	w := httptest.NewRecorder()
	s.serveEventStream(w, httptest.NewRequest("GET", "/v1/events/stream", nil), actor{UserID: "another", DeviceID: "two"})
	if w.Code != 503 {
		t.Fatalf("capacity status %d", w.Code)
	}
	s.events.publishLocal(revokedEvent(first.userID, "DEVICE_REVOKED"))
	if s.events.subscribe(actor{UserID: "another", DeviceID: "two"}) != nil {
		t.Fatal("closing stream released its slot before its handler returned")
	}
	s.events.unsubscribe(first)
	if s.events.subscribe(actor{UserID: "another", DeviceID: "two"}) == nil {
		t.Fatal("capacity not released")
	}
}

func TestEventNotificationOrigin(t *testing.T) {
	var h eventHub
	sub := h.subscribe(actor{UserID: "owner"})
	changed := creditsChanged("owner")
	h.receiveNotification(string(mustJSON(pgEvent{changed, h.originID()})))
	h.receiveNotification("{")
	h.receiveNotification(`{"type":"unknown","userId":"*"}`)
	if len(sub.queue) != 0 {
		t.Fatal("received local echo or malformed notification")
	}
	h.receiveNotification(string(mustJSON(pgEvent{changed, "another-instance"})))
	select {
	case got := <-sub.queue:
		if got != changed {
			t.Fatal(got)
		}
	default:
		t.Fatal("missing remote refresh")
	}
	// Control's password trigger uses no Go-specific envelope fields.
	h.receiveNotification(`{"type":"session.revoked","userId":"owner","code":"PASSWORD_CHANGED","message":"密码已修改，请重新登录"}`)
	select {
	case <-sub.done:
		if sub.final != revokedEvent("owner", "PASSWORD_CHANGED") {
			t.Fatal(sub.final)
		}
	default:
		t.Fatal("missing trigger revocation")
	}
}

const streamPath = "/v1/events/stream"

func testStreamHTTP(t *testing.T, handler http.Handler, writeTimeout time.Duration) *httptest.Server {
	t.Helper()
	ts := httptest.NewUnstartedServer(handler)
	ts.Config.WriteTimeout = writeTimeout
	ts.Start()
	t.Cleanup(ts.Close)
	return ts
}

type streamReader struct {
	reader *bufio.Reader
	header http.Header
}

func openTestStream(t *testing.T, ts *httptest.Server, headers http.Header) streamReader {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, "GET", ts.URL+streamPath, nil)
	if err != nil {
		t.Fatal(err)
	}
	if headers != nil {
		req.Header = headers.Clone()
	}
	req.Header.Set("Accept-Encoding", "gzip")
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	if resp.StatusCode != 200 {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("stream status %d: %s", resp.StatusCode, body)
	}
	return streamReader{bufio.NewReader(resp.Body), resp.Header}
}

func (r streamReader) frame(t *testing.T, want string) object {
	t.Helper()
	for {
		line, err := r.reader.ReadString('\n')
		if err != nil {
			t.Fatalf("waiting for %s: %v", want, err)
		}
		if line == ": ping\n" {
			if end, err := r.reader.ReadString('\n'); err != nil || end != "\n" {
				t.Fatalf("invalid ping: %q %v", end, err)
			}
			if want == "ping" {
				return nil
			}
			continue
		}
		if line != "event: "+want+"\n" {
			t.Fatalf("expected event %s, got %q", want, line)
		}
		data, err := r.reader.ReadString('\n')
		var v object
		if err != nil || !strings.HasPrefix(data, "data: ") || json.Unmarshal([]byte(strings.TrimPrefix(data, "data: ")), &v) != nil {
			t.Fatalf("invalid data: %q %v", data, err)
		}
		if end, err := r.reader.ReadString('\n'); err != nil || end != "\n" {
			t.Fatalf("invalid frame end: %q %v", end, err)
		}
		return v
	}
}

func (r streamReader) eof(t *testing.T) {
	t.Helper()
	if line, err := r.reader.ReadString('\n'); !errors.Is(err, io.EOF) || line != "" {
		t.Fatalf("expected EOF, got %q %v", line, err)
	}
}

func assertStreamHeaders(t *testing.T, h http.Header) {
	t.Helper()
	if h.Get("Content-Type") != "text/event-stream; charset=utf-8" || h.Get("Cache-Control") != "no-cache, no-store, no-transform" || h.Get("X-Accel-Buffering") != "no" || h.Get("Content-Encoding") != "" {
		t.Fatalf("stream headers: %v", h)
	}
}

func TestSSEWriteDeadlineAndRevocation(t *testing.T) {
	t.Setenv("KEAGENT_SSE_ENABLED", "")
	s, _ := newEventReadFixture(t)
	s.pingInterval = 15 * time.Millisecond
	headers := eventTestHeaders(t, s)
	ts := testStreamHTTP(t, s, 50*time.Millisecond)
	stream := openTestStream(t, ts, headers)
	assertStreamHeaders(t, stream.header)
	ready := stream.frame(t, "ready")
	if _, err := time.Parse(time.RFC3339Nano, str(ready["serverTime"])); err != nil || ready["pingMs"] != float64(15) || ready["maxAgeMs"] != float64(280000) {
		t.Fatal(ready)
	}
	afterTimeout := time.Now().Add(100 * time.Millisecond)
	for time.Now().Before(afterTimeout) {
		stream.frame(t, "ping")
	}
	for _, kind := range []string{"library.changed", "credits.changed", "announcements.changed"} {
		s.events.publishLocal(realtimeEvent{Type: kind, UserID: "user-a"})
		stream.frame(t, kind)
	}
	ev := revokedEvent("user-a", "DEVICE_REVOKED")
	ev.DeviceID = "device-a"
	started := time.Now()
	s.events.publishLocal(ev)
	data := stream.frame(t, ev.Type)
	stream.eof(t)
	if data["code"] != ev.Code || data["message"] != ev.Message || time.Since(started) > 500*time.Millisecond {
		t.Fatalf("delayed or wrong revocation: %v", data)
	}
}

func TestSSEReconnectAndOldestConnection(t *testing.T) {
	s := &server{maxStreamAge: 350 * time.Millisecond}
	ts := testStreamHTTP(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.serveEventStream(w, r, actor{UserID: "owner", DeviceID: "desktop", SessionID: r.Header.Get("Session")})
	}), 0)
	open := func(session string) streamReader {
		stream := openTestStream(t, ts, http.Header{"Session": {session}})
		stream.frame(t, "ready")
		return stream
	}
	first, second, third := open("a"), open("b"), open("c")
	first.eof(t)
	s.emitEvent(t.Context(), creditsChanged("owner"))
	for _, stream := range []streamReader{second, third} {
		stream.frame(t, "credits.changed")
		if data := stream.frame(t, "reconnect"); data["reason"] != "token_refresh" {
			t.Fatal(data)
		}
		stream.eof(t)
	}
}

func TestSSEFeatureSwitchAndAuthentication(t *testing.T) {
	s := &server{secret: "test-secret"}
	for _, tc := range []struct {
		enabled, method string
		signed          bool
		status          int
	}{
		{"false", "GET", false, 503}, {"0", "GET", false, 503}, {"", "POST", false, 405}, {"", "GET", false, 401}, {"", "GET", true, 403},
	} {
		t.Setenv("KEAGENT_SSE_ENABLED", tc.enabled)
		r := httptest.NewRequest(tc.method, streamPath, nil)
		if tc.signed {
			r = signedGatewayRequest(s, tc.method, streamPath, actor{UserID: "owner", SessionID: "web"})
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != tc.status || tc.status == 503 && !strings.Contains(w.Body.String(), `"code":"SSE_DISABLED"`) {
			t.Fatalf("%s: %d %s", tc.enabled, w.Code, w.Body.String())
		}
	}
}

// Fixed result sets let HTTP framing, caching and deadline tests run offline.
// The PostgreSQL tests below exercise the actual queries and transactions.
type eventReadFixture struct{ revision int64 }

func newEventReadFixture(t *testing.T) (*server, *eventReadFixture) {
	t.Helper()
	f := new(eventReadFixture)
	db := sql.OpenDB(f)
	t.Cleanup(func() { db.Close() })
	return &server{db: db}, f
}

func (f *eventReadFixture) Driver() driver.Driver                        { return f }
func (f *eventReadFixture) Open(string) (driver.Conn, error)             { return f, nil }
func (f *eventReadFixture) Connect(context.Context) (driver.Conn, error) { return f, nil }
func (*eventReadFixture) Close() error                                   { return nil }
func (*eventReadFixture) Begin() (driver.Tx, error) {
	return nil, errors.New("read fixture cannot begin a transaction")
}
func (*eventReadFixture) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("unexpected prepared statement")
}
func (*eventReadFixture) ExecContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Result, error) {
	if strings.HasPrefix(q, "UPDATE keagent_device SET seen_at") {
		return driver.RowsAffected(1), nil
	}
	return nil, fmt.Errorf("unexpected exec: %s", q)
}

type eventTestRows struct {
	columns []string
	row     []driver.Value
}

func (r *eventTestRows) Columns() []string { return r.columns }
func (*eventTestRows) Close() error        { return nil }
func (r *eventTestRows) Next(dest []driver.Value) error {
	if r.row == nil {
		return io.EOF
	}
	copy(dest, r.row)
	r.row = nil
	return nil
}
func (f *eventReadFixture) QueryContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Rows, error) {
	switch {
	case q == sessionDesktopSQL:
		return &eventTestRows{[]string{"name", "email", "role", "displaced", "device_valid"}, []driver.Value{"Alice", "alice@example.invalid", "user", false, true}}, nil
	case q == streamAccessSQL:
		return &eventTestRows{[]string{"code"}, []driver.Value{""}}, nil
	case q == selectWorkspace:
		return &eventTestRows{[]string{"payload"}, []driver.Value{mustJSON(object{"revision": f.revision})}}, nil
	case strings.HasPrefix(q, "SELECT payload FROM keagent_resource"):
		return &eventTestRows{columns: []string{"payload"}}, nil
	case strings.HasPrefix(q, "SELECT kind,item_id,title,revision"):
		return &eventTestRows{columns: []string{"kind", "item_id", "title", "revision", "deleted", "recoverable", "bytes", "preview"}}, nil
	case strings.HasPrefix(q, "SELECT name FROM keagent_music_category"):
		return &eventTestRows{[]string{"name"}, []driver.Value{fmt.Sprint(f.revision)}}, nil
	default:
		return nil, fmt.Errorf("unexpected query: %s", q)
	}
}

func eventTestIdentity(t *testing.T) (*server, http.Header) {
	t.Helper()
	s := &server{db: productionTestDB(t), mediaStore: &ossLibrary{}}
	_, err := s.db.Exec(`CREATE TABLE "user"(id text PRIMARY KEY, name text, email text, role text, banned bool, "banExpires" timestamptz, keagent_archived_at timestamptz);
		CREATE TABLE "session"(id text PRIMARY KEY, "userId" text, "expiresAt" timestamptz);
		INSERT INTO "user"(id,name,email) VALUES('user-a','Alice','alice@example.invalid');
		INSERT INTO "session" VALUES('session-a','user-a',now()+interval '1 day');
		INSERT INTO keagent_device(id,owner_id,session_id,name,platform,seen_at) VALUES('device-a','user-a','session-a','local','test',now()-interval '1 day')`)
	if err != nil {
		t.Fatal(err)
	}
	return s, eventTestHeaders(t, s)
}

func eventTestHeaders(t *testing.T, s *server) http.Header {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	s.jwt = &jwtVerifier{issuer: "test-auth", audience: "keagent-api", keys: map[string]ed25519.PublicKey{"key": pub}, expires: time.Now().Add(time.Minute)}
	return http.Header{"Authorization": {"Bearer " + signAccess(t, priv, testClaims(), "key")}, "X-Keagent-Device": {"device-a"}}
}

func TestSSEHeartbeatAccessAndSeen(t *testing.T) {
	t.Setenv("KEAGENT_SSE_ENABLED", "")
	s, headers := eventTestIdentity(t)
	s.pingInterval = 25 * time.Millisecond
	ts := testStreamHTTP(t, s, 50*time.Millisecond)
	stream := openTestStream(t, ts, headers)
	assertStreamHeaders(t, stream.header)
	stream.frame(t, "ready")
	stream.frame(t, "ping")
	var recent bool
	if err := s.db.QueryRow("SELECT seen_at > now()-interval '5 seconds' FROM keagent_device").Scan(&recent); err != nil || !recent {
		t.Fatalf("seen_at update: %t %v", recent, err)
	}
	if _, err := s.db.Exec("UPDATE keagent_device SET seen_at=now()-interval '1 day'"); err != nil {
		t.Fatal(err)
	}
	stream.frame(t, "ping")
	if err := s.db.QueryRow("SELECT seen_at > now()-interval '5 seconds' FROM keagent_device").Scan(&recent); err != nil || recent {
		t.Fatalf("seen_at throttle: %t %v", recent, err)
	}
	if _, err := s.db.Exec(`UPDATE "user" SET keagent_archived_at=now()`); err != nil {
		t.Fatal(err)
	}
	if got := stream.frame(t, "session.revoked"); got["code"] != "ACCOUNT_ARCHIVED" {
		t.Fatal(got)
	}
	stream.eof(t)
}

func TestETagConditionalJSONAndGzip(t *testing.T) {
	value := object{"title": strings.Repeat("温度家", 200)}
	r := httptest.NewRequest("GET", "/", nil)
	w := httptest.NewRecorder()
	respondETag(&gzipResponseWriter{ResponseWriter: w}, r, value, nil)
	tag := w.Header().Get("ETag")
	gz, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(gz)
	gz.Close()
	if err != nil || tag == "" || !bytes.Equal(body, append(mustJSON(value), '\n')) {
		t.Fatal("unexpected gzip JSON representation", err)
	}
	for _, match := range []string{tag, `"stale", ` + tag, strings.TrimPrefix(tag, "W/"), "*"} {
		w = httptest.NewRecorder()
		r.Header.Set("If-None-Match", match)
		respondETag(&gzipResponseWriter{ResponseWriter: w}, r, value, nil)
		if w.Code != 304 || w.Body.Len() != 0 || w.Header().Get("ETag") != tag || w.Header().Get("Content-Encoding") != "" {
			t.Fatalf("conditional response %v", w)
		}
	}
	r.Header.Set("If-None-Match", tag)
	w = httptest.NewRecorder()
	value["title"] = "new title"
	respondETag(w, r, value, nil)
	if w.Code != 200 || w.Header().Get("ETag") == tag || !bytes.Equal(w.Body.Bytes(), append(mustJSON(value), '\n')) {
		t.Fatal("changed response", w)
	}
	w = httptest.NewRecorder()
	respondETag(w, r, nil, fail(403, "denied"))
	if w.Code != 403 || w.Header().Get("ETag") != "" {
		t.Fatal("conditional request hid error")
	}
}

func TestETagWorkspaceAndLibraryRoutes(t *testing.T) {
	s, f := newEventReadFixture(t)
	checkETagRoutes(t, s, eventTestHeaders(t, s), func(string) error { f.revision++; return nil })
}

func TestETagPostgresRoutes(t *testing.T) {
	s, headers := eventTestIdentity(t)
	checkETagRoutes(t, s, headers, func(q string) error { _, err := s.db.Exec(q); return err })
}

func checkETagRoutes(t *testing.T, s *server, headers http.Header, change func(string) error) {
	t.Helper()
	for _, tc := range []struct{ method, path, change string }{
		{"GET", "/v1/workspace", `UPDATE keagent_workspace SET payload=payload||'{"changed":true}'`},
		{"POST", "/v1/library/list", `INSERT INTO keagent_music_category VALUES('user-a','new category')`},
	} {
		t.Run(tc.path, func(t *testing.T) {
			get := func(match string, status int) string {
				t.Helper()
				var body io.Reader
				if tc.method == "POST" {
					body = strings.NewReader("{}")
				}
				r := httptest.NewRequest(tc.method, tc.path, body)
				r.Header = headers.Clone()
				r.Header.Set("If-None-Match", match)
				w := httptest.NewRecorder()
				s.ServeHTTP(w, r)
				tag := w.Header().Get("ETag")
				if w.Code != status || tag == "" || w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Accept-Encoding") || status == 304 && w.Body.Len() != 0 || status == 200 && !json.Valid(w.Body.Bytes()) {
					t.Fatalf("%s: %d %v %s", tc.path, w.Code, w.Header(), w.Body)
				}
				return tag
			}
			tag := get("", 200)
			if get(`"other", `+tag, 304) != tag || get(`"other"`, 200) != tag {
				t.Fatal("unstable ETag")
			}
			if err := change(tc.change); err != nil {
				t.Fatal(err)
			}
			if get(tag, 200) == tag {
				t.Fatal("unchanged ETag after mutation")
			}
		})
	}
}

func TestEventPostgresDeliveryAndOrigin(t *testing.T) {
	db := productionTestDB(t)
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	a := actor{UserID: id(), DeviceID: "device", SessionID: "session"}
	local, remote := &server{db: db}, &server{db: db}
	localSub, remoteSub := local.events.subscribe(a), remote.events.subscribe(a)
	done := make(chan struct{}, 2)
	for _, s := range []*server{local, remote} {
		go func() { s.startEventListener(ctx, os.Getenv("ADMIN_TEST_DATABASE_URL")); done <- struct{}{} }()
	}
	defer func() { cancel(); <-done; <-done }()
	notify := func(ev realtimeEvent) {
		t.Helper()
		if _, err := db.ExecContext(ctx, "SELECT pg_notify('keagent_events',$1)", string(mustJSON(ev))); err != nil {
			t.Fatal(err)
		}
	}
	// Independent probes synchronize with each listener completing LISTEN.
	for _, s := range []*server{local, remote} {
		probe := s.events.subscribe(actor{UserID: id()})
	waitForListener:
		for {
			notify(creditsChanged(probe.userID))
			select {
			case <-probe.queue:
				break waitForListener
			case <-time.After(20 * time.Millisecond):
			case <-ctx.Done():
				t.Fatal("listener did not start")
			}
		}
		s.events.unsubscribe(probe)
	}
	ev := creditsChanged(a.UserID)
	local.emitEvent(ctx, ev)
	// Both connections see this origin-less notification after the first one.
	barrier := realtimeEvent{Type: "library.changed", UserID: a.UserID}
	notify(barrier)
	for _, sub := range []*eventSubscriber{localSub, remoteSub} {
		for _, want := range []realtimeEvent{ev, barrier} {
			select {
			case got := <-sub.queue:
				if got != want {
					t.Fatalf("duplicate or out of order: %+v, expected %+v", got, want)
				}
			case <-ctx.Done():
				t.Fatal("missing PG event", want)
			}
		}
	}
	password := revokedEvent(a.UserID, "PASSWORD_CHANGED")
	notify(password)
	for _, sub := range []*eventSubscriber{localSub, remoteSub} {
		select {
		case <-sub.done:
			if sub.final != password {
				t.Fatal(sub.final)
			}
		case <-ctx.Done():
			t.Fatal("missing password revocation")
		}
	}
}

func TestEventBusinessWrites(t *testing.T) {
	s := governanceFixture(t)
	s.mediaStore = &ossLibrary{}
	ctx := t.Context()
	a := actor{UserID: "employee", DeviceID: "first", SessionID: "old"}
	next := actor{UserID: a.UserID, DeviceID: "second", SessionID: "new"}
	first, second := s.events.subscribe(a), s.events.subscribe(next)
	register := func(who actor, takeover bool) error {
		_, err := s.registerDesktop(ctx, who, mustJSON(object{"id": who.DeviceID, "takeover": takeover}))
		return err
	}
	if err := register(a, false); err != nil {
		t.Fatal(err)
	}
	if err := register(next, false); err == nil {
		t.Fatal("expected conflict")
	}
	select {
	case <-first.done:
		t.Fatal("rejected takeover revoked device")
	default:
	}
	if err := register(next, true); err != nil {
		t.Fatal(err)
	}
	assertRevoked := func(sub *eventSubscriber, code string) {
		t.Helper()
		select {
		case <-sub.done:
			if sub.final.Code != code {
				t.Fatalf("revoked with %q, expected %q", sub.final.Code, code)
			}
		default:
			t.Fatal("missing revocation", code)
		}
	}
	assertRevoked(first, "DEVICE_REPLACED")
	observer := s.events.subscribe(actor{UserID: a.UserID, DeviceID: "observer"})
	assertRefresh := func(sub *eventSubscriber, kind string) {
		t.Helper()
		select {
		case got := <-sub.queue:
			if got.Type != kind || got.UserID != a.UserID {
				t.Fatal(got)
			}
		default:
			t.Fatal("missing committed event", kind)
		}
	}
	if _, err := s.library(ctx, next, "music-categories", []byte(`{"changes":[{"add":"daily"}]}`)); err != nil {
		t.Fatal(err)
	}
	assertRefresh(observer, "library.changed")
	if len(second.queue) != 0 {
		t.Fatal("library change echoed to writer")
	}
	if _, err := s.adjustCredits(ctx, a.UserID, 10, "super", "test"); err != nil {
		t.Fatal(err)
	}
	assertRefresh(observer, "credits.changed")
	assertRefresh(second, "credits.changed")
	hold, err := s.holdCredits(ctx, a.UserID, "script", "", 5, "capture", "v1", nil)
	if err != nil {
		t.Fatal(err)
	}
	assertRefresh(observer, "credits.changed")
	if err = s.captureHold(ctx, hold.ID, 6); err == nil || len(observer.queue) != 0 {
		t.Fatal("failed capture notified")
	}
	if err = s.captureHold(ctx, hold.ID, 5); err != nil {
		t.Fatal(err)
	}
	assertRefresh(observer, "credits.changed")
	hold, err = s.holdCredits(ctx, a.UserID, "script", "", 5, "release", "v1", nil)
	if err != nil {
		t.Fatal(err)
	}
	assertRefresh(observer, "credits.changed")
	if err = s.releaseHold(ctx, hold.ID); err != nil {
		t.Fatal(err)
	}
	assertRefresh(observer, "credits.changed")
	const key = "93561ab0-786e-4995-9b58-59785ff2596b"
	unrelated := s.events.subscribe(actor{UserID: "another"})
	chWrite(t, s, "POST", "announcements", object{"action": "save", "id": key, "title": "title", "body": "body", "audience": "user", "targetId": a.UserID, "days": 1})
	for i, action := range []string{"publish", "withdraw"} {
		chWrite(t, s, "POST", "announcements", object{"action": action, "id": key, "revision": i + 1})
		assertRefresh(observer, "announcements.changed")
	}
	if len(unrelated.queue) != 0 {
		t.Fatal("user announcement broadcast to other users")
	}
	if _, err = s.admin(httptest.NewRequest("POST", "/v1/admin/devices/revoke", nil), actor{UserID: "super"}, mustJSON(object{"id": next.DeviceID})); err != nil {
		t.Fatal(err)
	}
	assertRevoked(second, "DEVICE_REVOKED")
	if _, err = governanceCall(s, "super", "POST", "disable", object{"userId": a.UserID, "reason": "test"}); err != nil {
		t.Fatal(err)
	}
	assertRevoked(observer, "ACCOUNT_DISABLED")
	observer = s.events.subscribe(a)
	if _, err = governanceCall(s, "super", "POST", "archive", object{"userId": a.UserID, "reason": "test"}); err != nil {
		t.Fatal(err)
	}
	assertRevoked(observer, "ACCOUNT_ARCHIVED")
}
