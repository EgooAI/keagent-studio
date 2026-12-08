package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

type queryTrace []string

func (q *queryTrace) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	*q = append(*q, data.SQL)
	return ctx
}
func (*queryTrace) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// Record the actual SQL sent to the isolated schema, including transaction boundaries.
func tracedTestServer(t *testing.T) (*server, *queryTrace) {
	t.Helper()
	fixture := productionTestDB(t)
	cfg, err := pgx.ParseConfig(os.Getenv("ADMIN_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	var path string
	if err = fixture.QueryRow("SHOW search_path").Scan(&path); err != nil {
		t.Fatal(err)
	}
	cfg.RuntimeParams["search_path"] = path
	trace := new(queryTrace)
	cfg.Tracer = trace
	db := stdlib.OpenDB(*cfg)
	t.Cleanup(func() { db.Close() })
	return &server{db: db}, trace
}

func TestRespondPreservesBusinessErrors(t *testing.T) {
	credit := creditFail(http.StatusPaymentRequired, "CREDITS_INSUFFICIENT", "积分不足，请先充值或兑换")
	for _, test := range []struct {
		name    string
		err     error
		status  int
		message string
		code    string
	}{
		{"credit", credit, 402, "积分不足，请先充值或兑换", "CREDITS_INSUFFICIENT"},
		{"wrapped credit", fmt.Errorf("charge: %w", credit), 402, "积分不足，请先充值或兑换", "CREDITS_INSUFFICIENT"},
		{"validation", fail(422, "请选择房源"), 422, "请选择房源", ""},
		{"exchange", exchangeFail(409, "CONFLICT", "成片已更新"), 409, "成片已更新", "CONFLICT"},
		{"provider", providerHTTPError{fault: fault{502, "配音服务返回错误"}}, 502, "配音服务返回错误", ""},
		{"unknown", fmt.Errorf("private database connection details"), 500, "服务暂时繁忙，请稍后重试", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			respond(w, nil, test.err)
			var body struct {
				Error struct{ Message, Code string }
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if w.Code != test.status || body.Error.Message != test.message || body.Error.Code != test.code {
				t.Fatalf("response = %d %s", w.Code, w.Body.String())
			}
		})
	}
}

func signedGatewayRequest(s *server, method, path string, a actor) *http.Request {
	a.Timestamp, a.Nonce = time.Now().Unix(), id()
	raw, _ := json.Marshal(a)
	encoded := base64.RawURLEncoding.EncodeToString(raw)
	r := httptest.NewRequest(method, path, nil)
	h := hmac.New(sha256.New, []byte(s.secret))
	digest := sha256.Sum256(nil)
	fmt.Fprintf(h, "%s\n%s\n%s\n%x", method, r.URL.RequestURI(), encoded, digest)
	r.Header.Set("X-Keagent-Context", encoded)
	r.Header.Set("X-Keagent-Signature", hex.EncodeToString(h.Sum(nil)))
	return r
}

func TestGatewayIdentity(t *testing.T) {
	s := &server{secret: "test-secret-with-at-least-32-characters"}
	r := signedGatewayRequest(s, "POST", "/v1/commands/saveDraft", actor{UserID: "user-a", SessionID: "session-a"})
	a, err := s.verify(r, nil)
	if err != nil || a.UserID != "user-a" {
		t.Fatalf("valid signature refused: %v", err)
	}
	if _, err = s.verify(r, nil); err == nil {
		t.Fatal("replay accepted")
	}
	r.URL.Path = "/v1/admin/resources"
	if _, err = s.verify(r, nil); err == nil {
		t.Fatal("changed target accepted")
	}
	r.Header.Set("X-Keagent-Signature", "bad")
	if _, err = s.verify(r, nil); err == nil {
		t.Fatal("forged identity accepted")
	}
}

func TestCloudCompletion(t *testing.T) {
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer server-only-test-key" {
			t.Error("missing provider credential")
		}
		var body object
		if json.NewDecoder(r.Body).Decode(&body) != nil || body["model"] != "test-model" {
			t.Error("invalid provider payload")
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"真实接口测试文案"}}]}`))
	}))
	defer provider.Close()
	text, err := completion(t.Context(), provider.Client(), provider.URL, "test-model", "server-only-test-key", object{"community": "测试小区"})
	if err != nil || text != "真实接口测试文案" {
		t.Fatalf("completion failed: %v", err)
	}
}
func TestUnconfiguredAI(t *testing.T) {
	t.Setenv("AI_API_KEY", "")
	if _, err := generate(t.Context(), object{}); err == nil {
		t.Fatal("unconfigured AI succeeded")
	}
}
func TestWorkspaceStartsEmpty(t *testing.T) {
	w := initial("Alice")
	if len(rows(w["tasks"])) != 0 || len(rows(w["properties"])) != 0 || obj(w["profile"])["name"] != "Alice" {
		t.Fatal("real workspace contains demo data")
	}
}

func TestWorkspaceReadAndCommandQueries(t *testing.T) {
	s, trace := tracedTestServer(t)
	s.db.SetMaxOpenConns(1)
	ctx := t.Context()
	a := actor{UserID: "owner", Name: "Alice"}
	if _, err := s.db.Exec(`INSERT INTO keagent_setting VALUES('credit_welcome','{"enabled":true,"amount":15}')`); err != nil {
		t.Fatal(err)
	}
	// Even a rejected first command used to persist the seed and its welcome credits.
	_, err := s.command(ctx, a, "saveDraft", nil)
	expectExchangeStatus(t, err, 422)
	var lots, balance int
	if err := s.db.QueryRow(`SELECT count(*),sum(remaining) FROM keagent_credit_lot WHERE owner_id=$1`, a.UserID).Scan(&lots, &balance); err != nil || lots != 1 || balance != 15 {
		t.Fatalf("welcome grant: lots=%d balance=%d err=%v", lots, balance, err)
	}
	for range 2 {
		*trace = nil
		w, err := s.workspacePayload(ctx, a)
		if err != nil || obj(w["profile"])["name"] != a.Name || !slices.Equal(*trace, []string{selectWorkspace}) {
			t.Fatalf("read: err=%v SQL=%v", err, *trace)
		}
	}
	*trace = nil
	if _, err := s.command(ctx, a, "saveDraft", []any{object{"title": "draft"}}); err != nil {
		t.Fatal(err)
	}
	if len(*trace) != 4 || (*trace)[0] != "begin" || (*trace)[1] != selectWorkspace+" FOR UPDATE" ||
		!strings.HasPrefix((*trace)[2], "UPDATE keagent_workspace") || (*trace)[3] != "commit" {
		t.Fatalf("unexpected command SQL: %v", *trace)
	}
}

func TestWorkspaceConcurrentFirstUse(t *testing.T) {
	s := &server{db: productionTestDB(t)}
	if _, err := s.db.Exec(`INSERT INTO keagent_setting VALUES('credit_welcome','{"enabled":true,"amount":15}')`); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	var wg sync.WaitGroup
	start := make(chan struct{})
	names := make(chan string, 8)
	for i := range cap(names) {
		wg.Go(func() {
			<-start
			w, err := s.workspacePayload(ctx, actor{UserID: "owner", Name: fmt.Sprint(i)})
			if err != nil {
				t.Error(err)
				return
			}
			names <- str(obj(w["profile"])["name"])
		})
	}
	close(start)
	wg.Wait()
	close(names)
	winner := <-names
	for name := range names {
		if name != winner {
			t.Fatalf("conflicting seeds %q and %q", winner, name)
		}
	}
	var lots, total int
	if err := s.db.QueryRow(`SELECT count(*),sum(remaining) FROM keagent_credit_lot WHERE owner_id='owner'`).Scan(&lots, &total); err != nil || lots != 1 || total != 15 {
		t.Fatalf("concurrent welcome grant: lots=%d balance=%d err=%v", lots, total, err)
	}
}
