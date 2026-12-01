package main

import (
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"
)

// These tests use independent PostgreSQL schemas and real transactions for all money and lock assertions.
func commercialFixture(t *testing.T) *server {
	t.Helper()
	s := adminCreditServer(t)
	if _, err := s.db.Exec(artifactExchangeSchema + douyinSchema + `INSERT INTO "user"(id,name,role) SELECT v,v,'user' FROM unnest(ARRAY['owner','owner2','agent','agent2','agent3','agent4','bd','ref','old','employee'])v;
 INSERT INTO "user"(id,name,role) VALUES('super','总管','user,admin');`); err != nil {
		t.Fatal(err)
	}
	s.secret = "commercial-test"
	return s
}
func chWrite(t *testing.T, s *server, method, path string, input object) string {
	t.Helper()
	v, err := adminCall(t, s, actor{UserID: "super", Role: "admin"}, method, "/v1/admin/"+path, input)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	return obj(v)["id"].(string)
}
func scalar(t *testing.T, s *server, q string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := s.db.QueryRow(q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}
func preparePartners(t *testing.T, s *server) {
	t.Helper()
	chWrite(t, s, "POST", "regions", object{"cityCode": "sh", "cityName": "上海", "maxAgents": 3})
	chWrite(t, s, "POST", "partners", object{"id": "b", "partnerType": "bd", "userId": "bd"})
	chWrite(t, s, "POST", "partners", object{"id": "a", "partnerType": "agent", "userId": "agent", "cityCode": "sh", "parentBdId": "b", "recordOrder": true})
}
func addStore(t *testing.T, s *server) string {
	t.Helper()
	return chWrite(t, s, "POST", "stores", object{"name": "浦东", "ownerUserId": "owner", "agentId": "a", "bdId": "b", "referrerUserId": "ref", "recordOrder": true})
}
func TestWave1V1LegacyMigration(t *testing.T) {
	s := commercialFixture(t)
	grantForTest(t, s, "old", "purchased", 900, 0)
	for range 2 {
		if _, err := s.db.Exec(channelCommercialSchema); err != nil {
			t.Fatal(err)
		}
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_account_profile WHERE user_id='old' AND open_grant_done AND expires_at IS NULL AND plan_type='personal'`) != 1 || scalar(t, s, `SELECT count(*) FROM keagent_account_profile WHERE user_id='super'`) != 0 {
		t.Fatal("migration role or opening grant")
	}
	if n, _ := chargeBalance(t, s, "old"); n != 900 {
		t.Fatal(n)
	}
	a := actor{UserID: "old", DeviceID: "d"}
	in, _ := exchangeInputs(t, s, a)
	before, _ := chargeBalance(t, s, "old")
	mustExchange(t, s, a, "/v1/artifacts/create", in)
	if after, _ := chargeBalance(t, s, "old"); before-after != 270 {
		t.Fatal("personal production", before, after)
	}
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	h, err := pricedVideoHold(t.Context(), tx, a, "video_publish", "record", "personal-platform", nil)
	if err != nil || h.Amount != 90 {
		t.Fatal(h, err)
	}
	if err = captureHoldByKeyTx(t.Context(), tx, "old", "video_publish", "personal-platform"); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	chWrite(t, s, "POST", "orders/topup", object{"userId": "old", "amountFen": 10000})
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event`) != 0 {
		t.Fatal("personal recharge created commissions")
	}
	if _, err = s.db.Exec(`INSERT INTO "user"(id) VALUES('new-after-migration')`); err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec(channelCommercialSchema); err != nil {
		t.Fatal(err)
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_account_profile WHERE user_id='new-after-migration'`) != 0 {
		t.Fatal("restart consumed pending provisioning")
	}
}
func TestWave1V2SeatLimitAndOpeningGrant(t *testing.T) {
	s := commercialFixture(t)
	store := chWrite(t, s, "POST", "stores", object{"name": "测试门店"})
	for i := range 11 {
		if _, err := s.db.Exec(`INSERT INTO "user"(id) VALUES($1)`, fmt.Sprint(i)); err != nil {
			t.Fatal(err)
		}
	}
	errs := make(chan error, 11)
	for i := range 11 {
		go func() {
			_, err := adminCall(t, s, actor{UserID: "super"}, "POST", "/v1/admin/accounts/provision", object{"userId": fmt.Sprint(i), "planType": "enterprise", "storeId": store})
			errs <- err
		}()
	}
	successes := 0
	for range 11 {
		if err := <-errs; err == nil {
			successes++
		} else {
			expectExchangeStatus(t, err, 409)
		}
	}
	if successes != 10 {
		t.Fatal(successes)
	}
	var existing string
	if err := s.db.QueryRow(`SELECT user_id FROM keagent_account_profile LIMIT 1`).Scan(&existing); err != nil {
		t.Fatal(err)
	}
	chWrite(t, s, "POST", "accounts/provision", object{"userId": existing, "planType": "enterprise", "storeId": store})
	if scalar(t, s, `SELECT count(*) FROM keagent_credit_lot WHERE source='account_open_grant' AND kind='granted' AND remaining=1200 AND expires_at>now()+interval '364 days'`) != 10 {
		t.Fatal("missing or duplicate grant")
	}
}
func TestWave1V3ProduceConcurrencyAndRollback(t *testing.T) {
	s := commercialFixture(t)
	store := chWrite(t, s, "POST", "stores", object{"name": "企业门店"})
	a := actor{UserID: "employee", DeviceID: "d"}
	chWrite(t, s, "POST", "accounts/provision", object{"userId": a.UserID, "planType": "enterprise", "storeId": store})
	ctx, err := withBillingTask(t.Context(), object{"billingContext": object{"taskId": "task-1"}}, "tts")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errs := make(chan error, 11)
	for range 11 {
		wg.Add(1)
		go func() { defer wg.Done(); errs <- s.ensureVideoProduceHold(ctx, a) }()
	}
	wg.Wait()
	close(errs)
	allowed := 0
	for err := range errs {
		if err == nil {
			allowed++
		} else {
			requireCoded(t, err, 429, "VIDEO_AI_LIMIT")
		}
	}
	if allowed != 10 {
		t.Fatal(allowed)
	}
	if n, held := chargeBalance(t, s, a.UserID); n != 1020 || held != 180 {
		t.Fatal(n, held)
	}
	cancelCtx, err := withBillingTask(t.Context(), object{"billingContext": object{"taskId": "cancelled"}}, "script")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.ensureVideoProduceHold(cancelCtx, a); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err = s.releaseVideoHold(cancelCtx, a, []byte(`{"taskId":"cancelled"}`)); err != nil {
			t.Fatal(err)
		}
	}
	if n, held := chargeBalance(t, s, a.UserID); n != 1020 || held != 180 {
		t.Fatal("release failed", n, held)
	}
	in, _ := exchangeInputs(t, s, a)
	in.Source.Producer = "panorama"
	in.BillingTaskID = "task-1"
	before, _ := chargeBalance(t, s, a.UserID)
	for range 2 {
		mustExchange(t, s, a, "/v1/artifacts/create", in)
	}
	if after, held := chargeBalance(t, s, a.UserID); after != before || held != 0 {
		t.Fatal(after, held)
	}
	if _, err = s.releaseVideoHold(ctx, a, []byte(`{"taskId":"task-1"}`)); err != nil {
		t.Fatal(err)
	}
	in.Source.TaskID = "new-local"
	in.RequestKey = id()
	in.BillingTaskID = ""
	mustExchange(t, s, a, "/v1/artifacts/create", in)
	if n, _ := chargeBalance(t, s, a.UserID); n != before-180 {
		t.Fatal("local render", n)
	}
	// Unfunded local render must roll the new artifact back.
	if _, err = s.adjustCredits(ctx, a.UserID, -(before - 180), "super", "清空测试余额"); err != nil {
		t.Fatal(err)
	}
	in.Source.TaskID = "insufficient"
	in.RequestKey = id()
	_, err = exchangeCall(s, a, "/v1/artifacts/create", in)
	requireCoded(t, err, 402, "CREDITS_INSUFFICIENT")
	if scalar(t, s, `SELECT count(*) FROM keagent_video_artifact WHERE task_id='insufficient'`) != 0 {
		t.Fatal("unpaid artifact committed")
	}
	expiry := time.Now().Add(-time.Hour)
	chWrite(t, s, "PUT", "accounts/employee/profile", object{"expiresAt": expiry})
	_, err = exchangeCall(s, a, "/v1/artifacts/create", in)
	requireCoded(t, err, 403, "ACCOUNT_EXPIRED")
}
func TestWave1V4V6TopupRefundAndTransfers(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	store := addStore(t, s)
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "employee", "planType": "personal", "bdId": "b", "recordOrder": true, "referrerUserId": "ref"})
	chWrite(t, s, "POST", "orders/topup", object{"userId": "employee", "amountFen": 100})
	chWrite(t, s, "PUT", "accounts/employee/profile", object{"planType": "enterprise", "storeId": store})
	key := "topup-1"
	in := object{"userId": "employee", "amountFen": "120000", "requestKey": key}
	errs := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := adminCall(t, s, actor{UserID: "super"}, "POST", "/v1/admin/orders/topup", in)
			errs <- err
		}()
	}
	for range 2 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	if scalar(t, s, `SELECT sum(initial_amount) FROM keagent_credit_lot WHERE source_ref=$1 AND kind='purchased'`, key) != 144000 {
		t.Fatal("paid credits")
	}
	for user, want := range map[string]int64{"agent": 24000, "owner": 18000, "bd": 12000} {
		if got := scalar(t, s, `SELECT amount_fen FROM keagent_commission_event WHERE order_id=$1 AND beneficiary_user_id=$2`, key, user); got != want {
			t.Fatal(user, got)
		}
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE event_type='topup_rev_share'`) != 3 {
		t.Fatal("extra commission")
	}
	chWrite(t, s, "POST", "partners", object{"id": "a2", "userId": "agent2", "partnerType": "agent", "cityCode": "sh"})
	chWrite(t, s, "PUT", "stores", object{"id": store, "agentId": "a2"})
	second := chWrite(t, s, "POST", "orders/topup", object{"userId": "employee", "amountFen": "105"})
	if scalar(t, s, `SELECT amount_fen FROM keagent_commission_event WHERE order_id=$1 AND beneficiary_user_id='agent2'`, second) != 21 || scalar(t, s, `SELECT amount_fen FROM keagent_commission_event WHERE order_id=$1 AND beneficiary_user_id='agent'`, key) != 24000 {
		t.Fatal("ownership or rounding")
	}
	if _, err := s.adjustCredits(t.Context(), "employee", -1500, "super", "消费后退款测试"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`UPDATE keagent_commission_event SET billing_month='2024-01' WHERE order_id=$1`, key); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		chWrite(t, s, "POST", "orders/"+key+"/refund", object{})
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE order_id=$1 AND event_type='refund_clawback' AND billing_month=`+billingMonthSQL, key) != 3 || scalar(t, s, `SELECT sum(amount_fen) FROM keagent_commission_event WHERE order_id=$1`, key) != 0 {
		t.Fatal("refund history")
	}
	if scalar(t, s, `SELECT remaining FROM keagent_credit_lot WHERE source_ref=$1`, key) != 0 {
		t.Fatal("paid lot not reversed")
	}
	if scalar(t, s, `SELECT (metadata->>'shortfall')::bigint FROM keagent_audit WHERE action='credit.topup.refund' AND target_id=$1`, key) != 180 {
		t.Fatal("refund shortfall")
	}
	if _, err := adminCall(t, s, actor{UserID: "super"}, "POST", "/v1/admin/credits/grant", object{"ownerId": "employee", "kind": "granted", "amount": 100, "validityDays": 30, "note": "手动赠送"}); err != nil {
		t.Fatal(err)
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE event_type='topup_rev_share'`) != 6 {
		t.Fatal("manual grant created commission")
	}
	if scalar(t, s, `SELECT sum(initial_amount) FROM keagent_credit_lot WHERE source='referral_grant'`) != 51000 || scalar(t, s, `SELECT sum(amount_fen) FROM keagent_commission_event WHERE event_type='bd_signup_bonus'`) != 248800 {
		t.Fatal("signup benefits")
	}
}
func TestWave1V5ProgressiveTierAndCityQuota(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	for i := 1; i <= 6; i++ {
		store := addStore(t, s)
		want := int64(100000)
		if i == 6 {
			want = 149900
		}
		if scalar(t, s, `SELECT amount_fen FROM keagent_commission_event WHERE event_type='agent_tier_bonus' AND store_id=$1`, store) != want {
			t.Fatal("tier", i)
		}
	}
	for _, user := range []string{"agent2", "agent3"} {
		chWrite(t, s, "POST", "partners", object{"userId": user, "partnerType": "agent", "cityCode": "sh"})
	}
	_, err := adminCall(t, s, actor{UserID: "super"}, "POST", "/v1/admin/partners", object{"userId": "agent4", "partnerType": "agent", "cityCode": "sh"})
	expectExchangeStatus(t, err, 409)
}
func TestWave1V7PortalIsolation(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	store := addStore(t, s)
	other := chWrite(t, s, "POST", "stores", object{"name": "外部门店", "ownerUserId": "owner2"})
	for user, view := range map[string]string{"owner": "store_owner", "agent": "agent", "bd": "bd"} {
		for _, route := range []string{"stores", "partners", "orders/topup", "accounts/provision", "credits/grant", "resources"} {
			for _, method := range []string{"GET", "POST", "PUT"} {
				r := signedCreditsRequest(t, s, method, "/v1/admin/"+route, nil, user)
				if r.Code != 403 {
					t.Fatalf("%s %s %d", view, route, r.Code)
				}
			}
		}
		for _, method := range []string{"POST", "PUT", "DELETE"} {
			if r := signedCreditsRequest(t, s, method, "/v1/portal/overview", nil, user); r.Code != 405 {
				t.Fatal(view, r.Code)
			}
		}
		for _, path := range []string{"store-members?view=" + view + "&storeId=" + other, "commissions?view=" + view + "&beneficiaryUserId=other", "overview?view=other"} {
			if r := signedCreditsRequest(t, s, "GET", "/v1/portal/"+path, nil, user); r.Code != 403 {
				t.Fatal(user, path, r.Code, r.Body.String())
			}
		}
		r := signedCreditsRequest(t, s, "GET", "/v1/portal/stores?view="+view, nil, user)
		var stores []struct{ ID string }
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &stores) != nil || len(stores) != 1 || stores[0].ID != store {
			t.Fatal(user, r.Body.String())
		}
		for _, path := range []string{"overview", "commissions", "settlements"} {
			r = signedCreditsRequest(t, s, "GET", "/v1/portal/"+path+"?view="+view, nil, user)
			if r.Code != 200 {
				t.Fatal(user, path, r.Code, r.Body.String())
			}
		}
	}
}
