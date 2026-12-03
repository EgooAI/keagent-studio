package main

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"
)

func governanceCall(s *server, user, method, path string, in object) (any, error) {
	b, _ := json.Marshal(in)
	return s.governance(httptest.NewRequest(method, "http://localhost/v1/governance/"+path, nil), actor{UserID: user}, b)
}
func governanceFixture(t *testing.T) *server {
	t.Helper()
	s := commercialFixture(t)
	_, err := s.db.Exec(`ALTER TABLE "user" ADD COLUMN keagent_archived_at timestamptz, ADD COLUMN "banReason" text, ADD COLUMN "banExpires" timestamptz, ADD COLUMN "updatedAt" timestamptz;
 CREATE TABLE "session"(id text PRIMARY KEY,"userId" text);
 INSERT INTO keagent_store(id,name) VALUES ('north','北店'),('south','南店');
 INSERT INTO keagent_account_profile(user_id,store_id,plan_type) VALUES('employee','north','enterprise'),('old','south','enterprise') ON CONFLICT(user_id) DO UPDATE SET store_id=excluded.store_id,plan_type=excluded.plan_type;
 INSERT INTO keagent_store_manager VALUES('owner','north'),('owner2','south');`)
	if err != nil {
		t.Fatal(err)
	}
	return s
}
func reportAs(t *testing.T, s *server, user string, params url.Values) ([]channelRow, channelRow, int64) {
	t.Helper()
	v, err := governanceCall(s, user, "GET", "reports?"+params.Encode(), nil)
	if err != nil {
		t.Fatal(err)
	}
	m := v.(object)
	return m["items"].([]channelRow), m["totals"].(channelRow), m["total"].(int64)
}
func expectMetric(t *testing.T, r channelRow, k string, n int64) {
	t.Helper()
	var got json.Number
	if e := json.Unmarshal(r[k], &got); e != nil || got.String() != strconv.FormatInt(n, 10) {
		t.Fatalf("%s: got %s, want %d", k, r[k], n)
	}
}
func TestGovernanceDailyLedgerAndHistoricalStore(t *testing.T) {
	s := governanceFixture(t)
	// The same task reserves 100 late on day one and settles 80 just after Beijing midnight.
	_, err := s.db.Exec(`INSERT INTO keagent_credit_lot(id,owner_id,kind,initial_amount,remaining,source) VALUES ('paid','employee','purchased',1000,0,'topup_order');
 INSERT INTO keagent_order(id,order_type,target_type,target_id,amount_fen,credits_granted,credit_lot_id,metadata,activated_at,refunded_at,status) VALUES ('receipt-a','credit_topup','user','employee',10000,1000,'paid','{"storeId":"north"}','2025-11-01T14:00Z','2025-11-03T06:00Z','refunded');
 INSERT INTO keagent_credit_hold(id,owner_id,op,ref_id,amount,state,allocation,idem_key,created_at) VALUES('h1','employee','script','task-a',100,'captured','[]','once','2025-11-01T15:59Z');
 INSERT INTO keagent_credit_ledger(id,owner_id,kind,lot_id,amount,op,ref_id,idem_key,metadata,created_at) VALUES
 ('grant','employee','grant','paid',1000,'','receipt-a','','{}','2025-11-01T14:00Z'),
 ('hold','employee','hold','paid',-100,'script','task-a','once','{}','2025-11-01T15:59Z'),
 ('capture','employee','capture','paid',0,'script','task-a','once','{"spent":80}','2025-11-01T16:00Z'),
 ('release','employee','release','paid',20,'','h1','','{}','2025-11-01T16:01Z');
 UPDATE keagent_account_profile SET store_id='south' WHERE user_id='employee';
 INSERT INTO keagent_credit_ledger(id,owner_id,kind,lot_id,amount,ref_id,created_at) VALUES('reclaim','employee','adjust','paid',-920,'receipt-a','2025-11-03T06:00Z'),('bonus','employee','grant','',9,'','2025-11-03T06:01Z'),('legacy','employee','adjust','',2,'','2025-11-04T06:00Z');
 UPDATE keagent_credit_ledger SET store_at_event=NULL WHERE id='legacy';
 INSERT INTO keagent_credit_lot(id,owner_id,kind,initial_amount,remaining,source) VALUES('new-balance','employee','purchased',11,11,'admin_grant');
 UPDATE "user" SET banned=true,keagent_archived_at=now() WHERE id='employee'`)
	if err != nil {
		t.Fatal(err)
	}
	q := url.Values{"ownerId": {"employee"}, "view": {"daily"}, "from": {"2025-11-01"}, "to": {"2025-11-04"}}
	days, sums, n := reportAs(t, s, "super", q)
	if n != 4 || len(days) != 4 {
		t.Fatal(n, days)
	}
	for i, v := range []int64{11, 9, 920, 900} {
		expectMetric(t, days[i], "closing", v)
	}
	for i, v := range []int64{9, 920, 900, 0} {
		expectMetric(t, days[i], "opening", v)
	}
	for k, v := range map[string]int64{"topup": 1000, "reserved": 100, "released": 20, "spent": 80, "clawback": 920, "gift": 9, "adjustIn": 2, "receiptFen": 10000, "refundFen": 10000, "available": 11, "held": 0} {
		expectMetric(t, sums, k, v)
	}
	expectMetric(t, days[2], "spent", 80)
	expectMetric(t, days[1], "refundFen", 10000)
	expectMetric(t, days[3], "refundFen", 0)
	q.Set("view", "entries")
	q.Set("kind", "capture")
	q.Set("reference", "h1")
	items, _, n := reportAs(t, s, "super", q)
	if n != 1 || string(items[0]["taskRef"]) != "\"task-a\"" {
		t.Fatal(items)
	}
	expectMetric(t, items[0], "balance", 900)
	q.Del("reference")
	q.Del("kind")
	entries, scoped, n := reportAs(t, s, "owner", q)
	if n != 5 || len(entries) != 5 || scoped["receiptFen"] != nil {
		t.Fatal(n, scoped)
	}
	expectMetric(t, scoped, "spent", 80)
	expectMetric(t, scoped, "gift", 0)
	_, south, n := reportAs(t, s, "owner2", q)
	if n != 1 {
		t.Fatal(n)
	}
	expectMetric(t, south, "gift", 9)
	expectMetric(t, south, "spent", 0)
	q.Set("view", "groups")
	q.Set("group", "store")
	rows, _, n := reportAs(t, s, "super", q)
	if n != 3 {
		t.Fatal(rows)
	}
	q.Set("group", "op")
	rows, _, n = reportAs(t, s, "super", q)
	if n != 1 {
		t.Fatal(n)
	}
	expectMetric(t, rows[0], "spent", 80)
	q.Set("view", "entries")
	q.Set("storeId", ":unknown")
	_, legacy, n := reportAs(t, s, "super", q)
	if n != 1 {
		t.Fatal(n)
	}
	expectMetric(t, legacy, "adjustIn", 2)
}
func TestGovernanceStoreRestrictionsAndArchive(t *testing.T) {
	s := governanceFixture(t)
	for _, tc := range []struct {
		user, verb, path string
		input            object
	}{
		{"owner", "GET", "reports?ownerId=old", nil}, {"owner", "GET", "reports?storeId=south", nil}, {"owner", "POST", "disable", object{"userId": "old", "reason": "测试"}}, {"owner", "POST", "archive", object{"userId": "employee", "reason": "测试"}}, {"owner", "POST", "access", object{"userId": "employee", "role": "platform", "reason": "测试"}}, {"owner", "POST", "create", object{"storeId": "south", "role": "member", "reason": "测试"}}, {"owner", "GET", "directory?archived=true", nil}, {"employee", "GET", "reports", nil}, {"super", "POST", "disable", object{"userId": "super", "reason": "测试"}},
	} {
		_, err := governanceCall(s, tc.user, tc.verb, tc.path, tc.input)
		if f, ok := err.(fault); !ok || f.status != 403 {
			t.Fatalf("%s %s: %v", tc.user, tc.path, err)
		}
	}
	if _, e := s.db.Exec(`INSERT INTO "session" VALUES('existing','employee')`); e != nil {
		t.Fatal(e)
	}
	for _, action := range []string{"disable", "enable", "archive", "restore", "enable"} {
		by := "super"
		if action == "disable" {
			by = "owner"
		}
		if _, err := governanceCall(s, by, "POST", action, object{"userId": "employee", "reason": "人员变动"}); err != nil {
			t.Fatal(action, err)
		}
		if action == "archive" {
			v, e := governanceCall(s, "super", "GET", "directory?q=employee", nil)
			if e != nil || len(v.([]channelRow)) != 0 {
				t.Fatal(v, e)
			}
			v, e = governanceCall(s, "super", "GET", "directory?q=employee&archived=true", nil)
			if e != nil || len(v.([]channelRow)) != 1 {
				t.Fatal(v, e)
			}
		}
		if action == "restore" && scalar(t, s, `SELECT count(*) FROM "user" WHERE id='employee' AND banned AND keagent_archived_at IS NULL`) != 1 {
			t.Fatal("restoration must require explicit enable")
		}
	}
	if scalar(t, s, `SELECT count(*) FROM "session" WHERE "userId"='employee'`) != 0 || scalar(t, s, `SELECT count(*) FROM keagent_audit WHERE target_id='employee' AND metadata->>'reason'='人员变动'`) != 5 {
		t.Fatal("session revocation or audit trail")
	}
}
func TestGovernanceLedgerPagination(t *testing.T) {
	s := governanceFixture(t)
	_, err := s.db.Exec(`INSERT INTO keagent_credit_ledger(id,owner_id,kind,amount,created_at) SELECT 'page-'||i,'employee','adjust',1,'2025-11-01 01:00Z'::timestamptz+i*interval '1 second' FROM generate_series(1,61)i; INSERT INTO keagent_credit_lot(id,owner_id,kind,initial_amount,remaining,source) VALUES('manual','employee','purchased',61,61,'admin_grant')`)
	if err != nil {
		t.Fatal(err)
	}
	q := url.Values{"view": {"entries"}, "ownerId": {"employee"}, "page": {"2"}}
	rows, stats, n := reportAs(t, s, "super", q)
	if n != 61 || len(rows) != 30 {
		t.Fatal(n, len(rows))
	}
	expectMetric(t, rows[0], "balance", 31)
	expectMetric(t, stats, "available", 61)
	q.Set("page", "3")
	rows, _, _ = reportAs(t, s, "super", q)
	expectMetric(t, rows[0], "balance", 1)
}

func TestGovernanceCreditSourcesAndExpiry(t *testing.T) {
	s := governanceFixture(t)
	grantForTest(t, s, "employee", creditKindPurchased, 100, 0)
	gift := grantForTest(t, s, "employee", creditKindGranted, 60, 24*time.Hour)
	_, e := s.adjustCredits(t.Context(), "employee", 25, "super", "补正")
	if e != nil {
		t.Fatal(e)
	}
	_, e = s.adjustCredits(t.Context(), "employee", -5, "super", "扣正")
	if e != nil {
		t.Fatal(e)
	}
	_, e = s.db.Exec(`UPDATE keagent_credit_lot SET expires_at=now()-interval '1 hour' WHERE id=$1`, gift)
	if e != nil {
		t.Fatal(e)
	}
	tx, e := s.db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback()
	if _, e = expireCreditsTx(t.Context(), tx, "employee"); e != nil {
		t.Fatal(e)
	}
	if e = tx.Commit(); e != nil {
		t.Fatal(e)
	}
	_, e = s.db.Exec(`INSERT INTO keagent_credit_lot(id,owner_id,kind,source,initial_amount,remaining) VALUES('voucher','employee','purchased','code',30,30);
 INSERT INTO keagent_credit_ledger(id,owner_id,lot_id,kind,amount) VALUES('redemption','employee','voucher','redeem',30)`)
	if e != nil {
		t.Fatal(e)
	}
	_, totals, _ := reportAs(t, s, "super", url.Values{"ownerId": {"employee"}})
	for k, v := range map[string]int64{"supplement": 100, "topup": 0, "gift": 60, "adjustIn": 25, "adjustOut": 5, "expired": 55, "redeem": 30, "spent": 0, "available": 155} {
		expectMetric(t, totals, k, v)
	}
}

func TestGovernanceOutstandingHoldAfterStoreTransfer(t *testing.T) {
	s := governanceFixture(t)
	grantForTest(t, s, "employee", creditKindPurchased, 180, 0)
	hold := testCreditHold(t, s, "employee", "script", "moved-while-held", 100)
	if _, err := s.db.Exec(`UPDATE keagent_account_profile SET store_id='south' WHERE user_id='employee'`); err != nil {
		t.Fatal(err)
	}
	_, north, _ := reportAs(t, s, "owner", url.Values{})
	expectMetric(t, north, "held", 100)
	if err := s.captureHold(t.Context(), hold.ID, 80); err != nil {
		t.Fatal(err)
	}
	_, north, _ = reportAs(t, s, "owner", url.Values{})
	expectMetric(t, north, "held", 0)
	_, south, _ := reportAs(t, s, "owner2", url.Values{})
	expectMetric(t, south, "held", 0)
	expectMetric(t, south, "spent", 80)
}

func TestGovernanceFinanceAudit(t *testing.T) {
	s := governanceFixture(t)
	order := chWrite(t, s, "POST", "orders/topup", object{"userId": "employee", "amountFen": 1000, "payNote": "核对收款"})
	if scalar(t, s, `SELECT count(*) FROM keagent_audit WHERE action='channel.order.activate' AND target_id=$1 AND metadata->>'ownerId'='employee' AND metadata->>'amountFen'='1000' AND metadata->>'result'='succeeded'`, order) != 1 {
		t.Fatal("missing receipt audit")
	}
	path := "/v1/admin/credits/adjust"
	request := httptest.NewRequest("POST", "http://localhost"+path, nil)
	body := object{"ownerId": "employee", "delta": -1000000000, "note": "差错核对"}
	_, err := adminCall(t, s, actor{UserID: "super", Role: "admin"}, "POST", path, body)
	if err == nil {
		t.Fatal("unfunded adjustment succeeded")
	}
	raw, _ := json.Marshal(body)
	s.auditFailedFinance(request, actor{UserID: "super"}, raw, err)
	if scalar(t, s, `SELECT count(*) FROM keagent_audit WHERE action='credit.adjust' AND actor_id='super' AND target_id='employee' AND metadata->>'result'='failed' AND length(metadata->>'reason')>0`) != 1 {
		t.Fatal("missing rejected financial operation")
	}
}
