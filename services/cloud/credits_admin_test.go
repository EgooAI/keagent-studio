package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func adminCreditServer(t *testing.T) *server {
	t.Helper()
	s := creditTestServer(t)
	// admin 接口需要账号表；与生产一致的最小列集。
	if _, err := s.db.ExecContext(t.Context(), `CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, name text, email text, role text, banned boolean)`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(t.Context(), `INSERT INTO "user"(id,name,email,role) VALUES('u1','测试用户','u1@example.test','user'),('u2','另一用户','u2@example.test','user') ON CONFLICT DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	return s
}

func adminCall(t *testing.T, s *server, a actor, method, path string, body any) (any, error) {
	t.Helper()
	var payload []byte
	if body != nil {
		payload, _ = json.Marshal(body)
	}
	r := httptest.NewRequest(method, "http://internal"+path, bytes.NewReader(payload))
	return s.admin(r, a, payload)
}

func TestAdminCreditUsageInvalidRange(t *testing.T) {
	for _, query := range []string{
		"", "?from=2026-11-01", "?from=&to=2026-11-13",
		"?from=2026-02-30&to=2026-11-13", "?from=2026-11-14&to=2026-11-13",
		"?from=2026-11-01&from=2026-11-02&to=2026-11-13",
		"?from=2026-11-01&to=invalid", "?from=0000-01-01&to=2026-11-13",
	} {
		t.Run(query, func(t *testing.T) {
			_, err := adminCall(t, &server{}, actor{Role: "admin"}, "GET", "/v1/admin/credits/usage"+query, nil)
			if f, ok := err.(fault); !ok || f.status != 422 {
				t.Fatalf("expected invalid range rejection, got %v", err)
			}
		})
	}
}

func TestAdminCreditUsage(t *testing.T) {
	s := adminCreditServer(t)
	ctx := t.Context()
	admin := actor{UserID: "admin-1", Role: "admin"}
	grantForTest(t, s, "u1", creditKindGranted, 7, time.Hour)
	grantForTest(t, s, "u1", creditKindPurchased, 100, 0)
	grantForTest(t, s, "u2", creditKindPurchased, 100, 0)
	settle := func(owner, op, key, at string, amount, actual int64) {
		t.Helper()
		hold, err := s.holdCredits(ctx, owner, op, key, amount, key, "v1", nil)
		if err != nil {
			t.Fatal(err)
		}
		if err = s.captureHold(ctx, hold.ID, actual); err != nil {
			t.Fatal(err)
		}
		settledAt, err := time.Parse(time.RFC3339Nano, at)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = s.db.ExecContext(ctx, `UPDATE keagent_credit_ledger SET created_at=$1 WHERE owner_id=$2 AND idem_key=$3`, settledAt, owner, key); err != nil {
			t.Fatal(err)
		}
	}
	// 10 分跨赠送与充值两批结算，冻结 20 分的差额退回不算消耗。
	settle("u1", "script", "split", "2026-11-12T16:00:00Z", 20, 10)
	settle("u2", "script", "other-owner", "2026-11-13T15:59:59.999999Z", 5, 5)
	settle("u2", "tts", "tts", "2026-11-13T04:00:00Z", 30, 30)
	settle("u1", "opening", "before", "2026-11-12T15:59:59.999999Z", 11, 11)
	settle("u1", "opening", "after", "2026-11-13T16:00:00Z", 13, 13)
	settle("u1", "voice_clone", "released", "2026-11-13T04:00:00Z", 15, 0)
	if _, err := s.db.ExecContext(ctx, `INSERT INTO keagent_credit_ledger(id,owner_id,kind,amount,op,metadata,created_at) VALUES($1,'u1','capture',0,'image_expand','{"spent":8}','2026-10-30T04:00:00Z')`, id()); err != nil {
		t.Fatal(err)
	}
	if _, err := s.holdCredits(ctx, "u2", "opening", "pending", 20, "pending", "v1", nil); err != nil {
		t.Fatal(err)
	}
	// 其他流水即使带 spent 元数据也不能混进结算汇总。
	if _, err := s.db.ExecContext(ctx, `UPDATE keagent_credit_ledger SET created_at='2026-11-13T04:00:00Z', metadata=metadata || '{"spent":999}'::jsonb WHERE kind <> 'capture'`); err != nil {
		t.Fatal(err)
	}
	usage, err := adminCall(t, s, admin, "GET", "/v1/admin/credits/usage?from=2026-11-13&to=2026-11-13", nil)
	if err != nil {
		t.Fatal(err)
	}
	if obj(usage)["total"] != int64(45) {
		t.Fatalf("usage total: %#v", usage)
	}
	expected := map[string]int64{"script": 15, "tts": 30, "opening": 0, "voice_clone": 0, "video_produce": 0, "video_publish": 0}
	items := rows(obj(usage)["items"])
	if len(items) != len(expected) {
		t.Fatalf("services missing: %#v", items)
	}
	for _, item := range items {
		row := obj(item)
		if want, exists := expected[str(row["op"])]; !exists || row["spent"] != want {
			t.Fatalf("unexpected service consumption: %#v", row)
		}
	}
	empty, err := adminCall(t, s, admin, "GET", "/v1/admin/credits/usage?from=2026-12-01&to=2026-12-31", nil)
	if err != nil || obj(empty)["total"] != int64(0) || len(rows(obj(empty)["items"])) != len(expected) {
		t.Fatalf("empty range: %#v, %v", empty, err)
	}
	historical, err := adminCall(t, s, admin, "GET", "/v1/admin/credits/usage?from=2026-10-30&to=2026-10-30", nil)
	if err != nil || obj(historical)["total"] != int64(8) {
		t.Fatalf("historical usage: %#v, %v", historical, err)
	}
	var expanded int64
	for _, item := range rows(obj(historical)["items"]) {
		if row := obj(item); row["op"] == "image_expand" {
			expanded, _ = row["spent"].(int64)
		}
	}
	if expanded != 8 {
		t.Fatalf("historical expansion charge missing: %#v", historical)
	}
	detail, err := adminCall(t, s, admin, "GET", "/v1/admin/credits/list?ownerId=u1", nil)
	if err != nil {
		t.Fatal(err)
	}
	var splitSpent float64
	var splitRows int
	for _, item := range rows(obj(detail)["ledger"]) {
		row := obj(item)
		if row["kind"] == "capture" && row["refId"] == "split" {
			if row["amount"] != int64(0) {
				t.Fatalf("capture must not deduct balance twice: %#v", row)
			}
			splitSpent += obj(row["metadata"])["spent"].(float64)
			splitRows++
		}
	}
	if splitSpent != 10 || splitRows != 2 {
		t.Fatalf("split settlement detail: spent=%v rows=%d", splitSpent, splitRows)
	}
	s.secret = "test-secret-with-at-least-32-characters"
	for userID, want := range map[string]float64{"u1": 10, "u2": 35, "unused": 0} {
		w := signedCreditsRequest(t, s, "GET", "/v1/credits/usage?from=2026-11-13&to=2026-11-13&ownerId=u2", nil, userID)
		var own object
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &own) != nil || own["total"] != want {
			t.Fatalf("own usage must ignore supplied ownerId (%s): %d %s", userID, w.Code, w.Body.String())
		}
	}
	for _, path := range []string{
		"/v1/credits/usage?from=2026-11-13&to=2026-11-13",
		"/v1/admin/credits/usage?from=2026-11-13&to=2026-11-13",
	} {
		w := httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 401 {
			t.Fatalf("anonymous usage request accepted: %d", w.Code)
		}
	}
	w := signedCreditsRequest(t, s, "GET", "/v1/admin/credits/usage?from=2026-11-13&to=2026-11-13", nil, "u1")
	if w.Code != 403 {
		t.Fatalf("ordinary user queried global usage: %d", w.Code)
	}
	w = signedCreditsRequest(t, s, "GET", "/v1/credits/usage?from=2026-11-14&to=2026-11-13", nil, "u1")
	if w.Code != 422 {
		t.Fatalf("invalid user range accepted: %d", w.Code)
	}
	creditInvariant(t, s, "u1")
	creditInvariant(t, s, "u2")
}

func TestAdminCreditGrantAndList(t *testing.T) {
	s := adminCreditServer(t)
	admin := actor{UserID: "admin-1", Role: "admin"}

	if _, err := adminCall(t, s, admin, "POST", "/v1/admin/credits/grant", object{"ownerId": "u1", "kind": "purchased", "amount": 120, "note": ""}); err == nil {
		t.Fatal("grant without note accepted")
	}
	if _, err := adminCall(t, s, admin, "POST", "/v1/admin/credits/grant", object{"ownerId": "missing", "kind": "purchased", "amount": 10, "note": "x"}); err == nil {
		t.Fatal("grant to unknown user accepted")
	}
	if _, err := adminCall(t, s, admin, "POST", "/v1/admin/credits/grant", object{"ownerId": "u1", "kind": "granted", "amount": 30, "note": "x"}); err == nil {
		t.Fatal("granted without validity accepted")
	}
	result, err := adminCall(t, s, admin, "POST", "/v1/admin/credits/grant", object{"ownerId": "u1", "kind": "purchased", "amount": 120, "note": "线下收款充值"})
	if err != nil {
		t.Fatal(err)
	}
	if obj(result)["balance"] != int64(120) {
		t.Fatalf("grant result: %#v", result)
	}
	if _, err = adminCall(t, s, admin, "POST", "/v1/admin/credits/grant", object{"ownerId": "u1", "kind": "granted", "amount": 50, "validityDays": 30, "note": "活动赠送"}); err != nil {
		t.Fatal(err)
	}

	list, err := adminCall(t, s, admin, "GET", "/v1/admin/credits/list", nil)
	if err != nil {
		t.Fatal(err)
	}
	items := rows(obj(list)["items"])
	if len(items) != 1 || obj(items[0])["ownerId"] != "u1" || obj(items[0])["purchasedAvailable"] != int64(120) || obj(items[0])["grantedAvailable"] != int64(50) {
		t.Fatalf("admin credit list wrong: %#v", list)
	}
	if obj(items[0])["nextExpiry"] == nil {
		t.Fatal("nextExpiry missing in admin list")
	}

	detail, err := adminCall(t, s, admin, "GET", "/v1/admin/credits/list?ownerId=u1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows(obj(detail)["lots"])) != 2 || len(rows(obj(detail)["ledger"])) != 2 {
		t.Fatalf("owner detail wrong: %#v", detail)
	}
	// 操作记录已写入。
	var audits int
	if err := s.db.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM keagent_audit WHERE action='credit.grant' AND target_id='u1'`).Scan(&audits); err != nil || audits != 2 {
		t.Fatalf("grant audits: %d %v", audits, err)
	}
}

func TestAdminCreditAdjustAndSettle(t *testing.T) {
	s := adminCreditServer(t)
	admin := actor{UserID: "admin-1", Role: "admin"}
	grantForTest(t, s, "u1", creditKindPurchased, 100, 0)

	if _, err := adminCall(t, s, admin, "POST", "/v1/admin/credits/adjust", object{"ownerId": "u1", "delta": -30, "note": "差错扣减"}); err != nil {
		t.Fatal(err)
	}
	var adjustRows int
	if err := s.db.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM keagent_audit WHERE action='credit.adjust'`).Scan(&adjustRows); err != nil || adjustRows != 1 {
		t.Fatalf("adjust audit: %d %v", adjustRows, err)
	}

	hold, err := s.holdCredits(t.Context(), "u1", "script", "r1", 20, "admin-hold-key", "v1", nil)
	if err != nil {
		t.Fatal(err)
	}
	holds, err := adminCall(t, s, admin, "GET", "/v1/admin/credits/holds", nil)
	if err != nil || len(rows(holds)) != 1 {
		t.Fatalf("holds list: %#v %v", holds, err)
	}
	if _, err = adminCall(t, s, admin, "POST", "/v1/admin/credits/settle", object{"holdId": hold.ID, "action": "release"}); err != nil {
		t.Fatal(err)
	}
	available, held := creditBalances(t, s, "u1")
	if available != 70 || held != 0 {
		t.Fatalf("after settle release: available=%d held=%d", available, held)
	}
	if _, err = adminCall(t, s, admin, "POST", "/v1/admin/credits/settle", object{"holdId": hold.ID, "action": "release"}); err == nil {
		t.Fatal("settled hold accepted again")
	} else if fault, ok := err.(fault); !ok || fault.status != 409 {
		t.Fatalf("expected 409, got %#v", err)
	}
}

func TestAdminCreditPricingAndWelcome(t *testing.T) {
	s := adminCreditServer(t)
	admin := actor{UserID: "admin-1", Role: "admin"}

	configured, err := adminCall(t, s, admin, "GET", "/v1/admin/credits/pricing", nil)
	if err != nil || obj(configured)["version"] != "v2" {
		t.Fatalf("default pricing: %#v %v", configured, err)
	}
	if _, err = adminCall(t, s, admin, "PUT", "/v1/admin/credits/pricing", object{"prices": object{"opening": 150, "bogus": 3}}); err == nil {
		t.Fatal("unknown price key accepted")
	}
	if _, err = adminCall(t, s, admin, "PUT", "/v1/admin/credits/pricing", object{"prices": object{"image_expand": 3}}); err == nil {
		t.Fatal("retired image expansion price accepted")
	}
	if _, err = s.db.ExecContext(t.Context(), `INSERT INTO keagent_setting(id,payload) VALUES('credit_pricing','{"version":1,"prices":{"opening":150,"script":8}}') ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`); err != nil {
		t.Fatal(err)
	}
	_, err = adminCall(t, s, admin, "PUT", "/v1/admin/credits/pricing", object{"prices": object{"opening": 0, "script": 10}})
	if retired, ok := err.(fault); !ok || retired.status != 410 {
		t.Fatalf("retired opening price was editable: %v", err)
	}
	updated, err := adminCall(t, s, admin, "PUT", "/v1/admin/credits/pricing", object{"prices": object{"opening": 150, "tts_per_kilo_char": 20, "voice_clone": 90}})
	if err != nil || obj(updated)["version"] != "v2" {
		t.Fatalf("pricing update: %#v %v", updated, err)
	}
	prices := obj(updated)["prices"].(map[string]int64)
	if prices["opening"] != 150 || prices["script"] != 8 || prices["tts_per_kilo_char"] != 20 || prices["voice_clone"] != 90 {
		t.Fatalf("partial update did not preserve stored prices: %#v", prices)
	}

	if _, err = adminCall(t, s, admin, "GET", "/v1/admin/credits/welcome", nil); err != nil {
		t.Fatal(err)
	}
	welcome, err := adminCall(t, s, admin, "PUT", "/v1/admin/credits/welcome", object{"enabled": true, "amount": 20, "validityDays": 14})
	if err != nil || obj(welcome)["enabled"] != true {
		t.Fatalf("welcome update: %#v %v", welcome, err)
	}
	tx, err := s.db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = maybeGrantWelcomeCredits(t.Context(), tx, "fresh-user"); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	var remaining int64
	if err = s.db.QueryRowContext(t.Context(), `SELECT COALESCE(SUM(remaining),0) FROM keagent_credit_lot WHERE owner_id='fresh-user'`).Scan(&remaining); err != nil || remaining != 20 {
		t.Fatalf("welcome grant after config: remaining=%d err=%v", remaining, err)
	}
}

func TestAdminCreditCodes(t *testing.T) {
	s := adminCreditServer(t)
	admin := actor{UserID: "admin-1", Role: "admin"}

	if _, err := adminCall(t, s, admin, "POST", "/v1/admin/credit-codes", object{"amount": 0, "count": 3}); err == nil {
		t.Fatal("zero amount batch accepted")
	}
	if _, err := adminCall(t, s, admin, "POST", "/v1/admin/credit-codes", object{"amount": 50, "count": 501}); err == nil {
		t.Fatal("oversized batch accepted")
	}
	result, err := adminCall(t, s, admin, "POST", "/v1/admin/credit-codes", object{"amount": 50, "count": 3, "validityDays": 90, "note": "首批代理码"})
	if err != nil {
		t.Fatal(err)
	}
	codes, okCodes := obj(result)["codes"].([]string)
	if !okCodes || len(codes) != 3 || obj(result)["batchId"] == "" {
		t.Fatalf("codes result: %#v", result)
	}
	code := str(codes[0])
	if !strings.HasPrefix(code, "KECODE-") || len(code) != 7+16+3 {
		t.Fatalf("code format wrong: %s", code)
	}

	redeemed, err := s.redeemCreditCode(t.Context(), "u1", strings.ToLower(code))
	if err != nil || redeemed["amount"] != int64(50) {
		t.Fatalf("redeem generated code: %#v %v", redeemed, err)
	}
	batches, err := adminCall(t, s, admin, "GET", "/v1/admin/credit-codes", nil)
	if err != nil {
		t.Fatal(err)
	}
	items := rows(batches)
	if len(items) != 1 || obj(items[0])["total"] != int64(3) || obj(items[0])["used"] != int64(1) || obj(items[0])["expiresAt"] == nil {
		t.Fatalf("batch list wrong: %#v", batches)
	}
	var storedHashes int
	if err := s.db.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM keagent_credit_code WHERE code_hash NOT LIKE 'kecode%'`).Scan(&storedHashes); err != nil || storedHashes != 3 {
		t.Fatalf("codes must be stored hashed: %d %v", storedHashes, err)
	}
}
