package main

import (
	"context"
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

func TestCustomerOpeningRollsBackWhenStoreIsFull(t *testing.T) {
	s := commercialFixture(t)
	ctx := t.Context()
	_, err := s.db.ExecContext(ctx, `
ALTER TABLE "user" ADD COLUMN "emailVerified" boolean, ADD COLUMN "createdAt" timestamptz, ADD COLUMN "updatedAt" timestamptz;
CREATE UNIQUE INDEX users_email_unique ON "user"(email);
CREATE TABLE account(id text PRIMARY KEY,"userId" text,"accountId" text,"providerId" text,password text,"createdAt" timestamptz,"updatedAt" timestamptz);
CREATE TABLE keagent_verified_phone(user_id text PRIMARY KEY,phone text UNIQUE);
CREATE TABLE keagent_staff_ticket(id uuid PRIMARY KEY, actor_id text,email text,password_hash text,expires_at timestamptz);
INSERT INTO keagent_store(id,name,seat_limit) VALUES('one-seat','门店',1);
INSERT INTO keagent_account_profile(user_id,plan_type,store_id) VALUES('employee','enterprise','one-seat') ON CONFLICT(user_id) DO UPDATE SET plan_type='enterprise',store_id='one-seat';`)
	if err != nil {
		t.Fatal(err)
	}
	var ticket string
	if err = s.db.QueryRowContext(ctx, `INSERT INTO keagent_staff_ticket VALUES(gen_random_uuid(),'super','customer:13900000001','test-digest',now()+interval '1 minute') RETURNING id`).Scan(&ticket); err != nil {
		t.Fatal(err)
	}
	input := object{"identifier": "+8613900000001", "ticket": ticket, "planType": "enterprise", "storeId": "one-seat"}
	_, err = adminCall(t, s, actor{UserID: "super", Role: "admin"}, "POST", "/v1/admin/accounts/open", input)
	if f, ok := err.(fault); !ok || f.status != 409 {
		t.Fatalf("expected a full store conflict, got %v", err)
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_verified_phone`) != 0 || scalar(t, s, "SELECT count(*) FROM account") != 0 {
		t.Fatal("failed opening left credentials behind")
	}
	if _, err = s.db.Exec("UPDATE keagent_store SET seat_limit=2 WHERE id='one-seat'"); err != nil {
		t.Fatal(err)
	}
	owner := chWrite(t, s, "POST", "accounts/open", input)
	if scalar(t, s, "SELECT count(*) FROM keagent_verified_phone WHERE user_id=$1 AND phone='13900000001'", owner) != 1 || scalar(t, s, "SELECT count(*) FROM keagent_credit_lot WHERE owner_id=$1 AND source='account_open_grant'", owner) != 1 {
		t.Fatal("phone and credits must belong to the same member")
	}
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
	chWrite(t, s, "POST", "orders/topup", object{"userId": "old", "amountFen": 10000})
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
func TestReviewConfirmationReservesAfterFreeScript(t *testing.T) {
	s := commercialFixture(t)
	a := actor{UserID: "employee", DeviceID: "d"}
	store := chWrite(t, s, "POST", "stores", object{"name": "本机测试门店"})
	chWrite(t, s, "POST", "accounts/provision", object{"userId": a.UserID, "planType": "enterprise", "storeId": store})
	ctx, err := withBillingTask(t.Context(), object{"billingContext": object{"taskId": "review-one"}}, "script")
	if err != nil {
		t.Fatal(err)
	}
	before, _ := chargeBalance(t, s, a.UserID)
	run := func(context.Context) (any, error) { return "ok", nil }
	if _, err = s.chargedScript(ctx, a, object{}, run); err != nil {
		t.Fatal(err)
	}
	if n, held := chargeBalance(t, s, a.UserID); n != before || held != 0 {
		t.Fatal(n, held)
	}
	_, err = s.reserveVideoHold(ctx, a, []byte(`{"taskId":"review-one","estimatedCredits":1,"estimateVersion":"v1"}`))
	requireCoded(t, err, 409, "VIDEO_PRICE_CHANGED")
	if n, held := chargeBalance(t, s, a.UserID); n != before || held != 0 {
		t.Fatal(n, held)
	}
	for range 2 {
		if _, err = s.reserveVideoHold(ctx, a, []byte(`{"taskId":"review-one","estimatedCredits":180,"estimateVersion":"v1"}`)); err != nil {
			t.Fatal(err)
		}
	}
	if n, held := chargeBalance(t, s, a.UserID); n != before-180 || held != 180 {
		t.Fatal(n, held)
	}
	if _, err = s.adjustCredits(ctx, a.UserID, -(before - 180), "super", "本机余额测试"); err != nil {
		t.Fatal(err)
	}
	ctx, err = withBillingTask(ctx, object{"billingContext": object{"taskId": "review-two"}}, "script")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.chargedScript(ctx, a, object{}, run); err != nil {
		t.Fatal(err)
	}
	_, err = s.reserveVideoHold(ctx, a, []byte(`{"taskId":"review-two","estimatedCredits":180,"estimateVersion":"v1"}`))
	requireCoded(t, err, 402, "CREDITS_INSUFFICIENT")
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
		if _, err = s.releaseVideoHold(cancelCtx, a, []byte(`{"taskId":"cancelled","releaseId":"first-cancel"}`)); err != nil {
			t.Fatal(err)
		}
	}
	if n, held := chargeBalance(t, s, a.UserID); n != 1020 || held != 180 {
		t.Fatal("release failed", n, held)
	}
	if err = s.ensureVideoProduceHold(cancelCtx, a); err != nil {
		t.Fatal(err)
	}
	if _, err = s.releaseVideoHold(cancelCtx, a, []byte(`{"taskId":"cancelled","releaseId":"first-cancel"}`)); err != nil {
		t.Fatal(err)
	}
	if _, held := chargeBalance(t, s, a.UserID); held != 360 {
		t.Fatal("a delayed retry released a new hold", held)
	}
	if _, err = s.releaseVideoHold(cancelCtx, a, []byte(`{"taskId":"cancelled","releaseId":"second-cancel"}`)); err != nil {
		t.Fatal(err)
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
	if scalar(t, s, `SELECT count(*) FROM keagent_order WHERE id=$1 AND order_type='credit_topup' AND credits_granted=144000
	  AND metadata @> jsonb_build_object('storeId',$2::text,'agentId','a','bdId','b','ownerUserId','owner')`, key, store) != 1 ||
		scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE order_id=$1`, key) != 0 {
		t.Fatal("top-up should record the receipt and store attribution without commission")
	}
	if _, err := s.adjustCredits(t.Context(), "employee", -1500, "super", "消费后退款测试"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		chWrite(t, s, "POST", "orders/"+key+"/refund", object{})
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE order_id=$1`, key) != 0 ||
		scalar(t, s, `SELECT count(*) FROM keagent_order WHERE id=$1 AND status='refunded'`, key) != 1 {
		t.Fatal("unexpected events or status after refund")
	}
	if scalar(t, s, `SELECT remaining FROM keagent_credit_lot WHERE source_ref=$1`, key) != 0 {
		t.Fatal("paid lot not reversed")
	}
	if scalar(t, s, `SELECT (metadata->>'recovered')::bigint FROM keagent_audit WHERE action='credit.topup.refund' AND target_id=$1`, key) != 143820 ||
		scalar(t, s, `SELECT (metadata->>'shortfall')::bigint FROM keagent_audit WHERE action='credit.topup.refund' AND target_id=$1`, key) != 180 {
		t.Fatal("refund shortfall")
	}
	if _, err := adminCall(t, s, actor{UserID: "super"}, "POST", "/v1/admin/credits/grant", object{"ownerId": "employee", "kind": "granted", "amount": 100, "validityDays": 30, "note": "手动赠送"}); err != nil {
		t.Fatal(err)
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE event_type='topup_rev_share'`) != 0 {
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

func testCreditHold(t *testing.T, s *server, owner, op, task string, amount int64) creditHold {
	t.Helper()
	h, err := s.holdCredits(t.Context(), owner, op, task, amount, task, "v2", nil)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func captureTestHold(t *testing.T, s *server, h creditHold, actual int64) {
	t.Helper()
	if err := s.captureHold(t.Context(), h.ID, actual); err != nil {
		t.Fatal(err)
	}
}

func TestVideoShareCreditMixAndReplay(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	store := addStore(t, s)
	const user = "employee"
	chWrite(t, s, "POST", "accounts/provision", object{"userId": user, "planType": "enterprise", "storeId": store})
	count := func() int64 {
		return scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE event_type='video_rev_share'`)
	}
	for i := 1; i <= 6; i++ {
		h := testCreditHold(t, s, user, "video_produce", fmt.Sprintf("granted-%d", i), 180)
		captureTestHold(t, s, h, 180)
	}
	if n, held := chargeBalance(t, s, user); n != 120 || held != 0 || count() != 0 {
		t.Fatalf("gift-only videos: available=%d held=%d events=%d", n, held, count())
	}
	receipt := chWrite(t, s, "POST", "orders/topup", object{"userId": user, "amountFen": 120000})
	// A capture of zero may release both kinds of credits without earning a commission.
	free := testCreditHold(t, s, user, "video_produce", "free", 180)
	captureTestHold(t, s, free, 0)
	if count() != 0 {
		t.Fatal("zero capture earned commission")
	}
	mixed := testCreditHold(t, s, user, "video_produce", "mixed", 180)
	if _, err := adminCall(t, s, actor{UserID: "super"}, "POST", "/v1/admin/credits/settle", object{"holdId": mixed.ID, "action": "capture"}); err != nil {
		t.Fatal(err)
	}
	checkVideo := func(task string, purchased, granted int64) {
		t.Helper()
		for _, b := range []struct {
			user, role string
			fen        int64
		}{{"owner", "store_owner", 30}, {"agent", "agent", 40}, {"bd", "bd", 20}} {
			if scalar(t, s, `SELECT count(*) FROM keagent_commission_event e JOIN keagent_credit_hold h ON e.order_id='hold:'||h.id
			WHERE h.idem_key=$1 AND e.source_user_id=$2 AND e.store_id=$3 AND e.event_type='video_rev_share'
			  AND e.beneficiary_user_id=$4 AND e.beneficiary_role=$5 AND e.amount_fen=$6 AND e.rate_bps=0
			  AND e.metadata @> jsonb_build_object('holdId',h.id,'taskId',h.ref_id,'idemKey',h.idem_key,
			      'purchasedSpent',$7::bigint,'grantedSpent',$8::bigint,'mixed',$8::bigint>0)`, task, user, store, b.user, b.role, b.fen, purchased, granted) != 1 {
				t.Fatalf("wrong %s share for %s", b.role, task)
			}
		}
	}
	checkVideo("mixed", 60, 120)
	a := actor{UserID: user, DeviceID: "d"}
	in, _ := exchangeInputs(t, s, a)
	in.Source.Producer = "panorama"
	in.BillingTaskID = "pure-purchased"
	artifact := mustExchange(t, s, a, "/v1/artifacts/create", in).(videoArtifact)
	mustExchange(t, s, a, "/v1/artifacts/create", in)
	checkVideo("pure-purchased", 180, 0)

	artifact = mustExchange(t, s, a, "/v1/artifacts/review", object{"id": artifact.ID, "expectedRevision": 1, "state": "approved"}).(videoArtifact)
	handoff := mustExchange(t, s, a, "/v1/artifact-handoffs/create", object{"requestKey": id(), "artifactId": artifact.ID, "expectedReviewRevision": artifact.Review.Revision}).(artifactHandoff)
	for _, platform := range []string{"douyin", "channels"} {
		account := id()
		profile := object{"id": account, "platform": platform, "name": "发布测试", "loginStatus": "logged_in", "platformUserId": platform + "-test"}
		mustDouyin(t, s, a, "accounts/bind", profile)
		if platform == "channels" {
			profile["savedProfile"] = true
			mustDouyin(t, s, a, "accounts/update", profile)
		}
		record := createdDouyin(t, s, a, douyinInput{RequestKey: id(), HandoffID: handoff.ID, AccountID: account, Platform: platform, Title: "测试视频", Hashtags: []string{"房产"}})
		record.State = "submitting"
		mustDouyin(t, s, a, "records/report", record)
		record.State, record.Progress, record.ResultSource = "accepted", 100, "platform"
		if platform == "douyin" {
			record.ExternalID, record.URL = "123456789", "https://www.douyin.com/video/123456789"
		}
		mustDouyin(t, s, a, "records/report", record)
		if n := scalar(t, s, `SELECT count(*) FROM keagent_credit_hold WHERE op='video_publish' AND ref_id=$1 AND state='captured' AND amount=60`, record.ID); n != 1 {
			t.Fatal("publish capture missing", platform)
		}
	}
	failed := testCreditHold(t, s, user, "video_produce", "failed", 180)
	if err := s.releaseHold(t.Context(), failed.ID); err != nil {
		t.Fatal(err)
	}
	chWrite(t, s, "POST", "orders/"+receipt+"/refund", object{})
	if count() != 6 || scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE event_type='refund_clawback'`) != 0 {
		t.Fatal("a replay, publish, release or top-up refund changed video commissions")
	}
}

func TestVideoShareCaptureBoundaries(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	store := addStore(t, s)
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "employee", "planType": "enterprise", "storeId": store})
	chWrite(t, s, "POST", "orders/topup", object{"userId": "employee", "amountFen": 10000})
	h := testCreditHold(t, s, "employee", "video_produce", "partial", 1500)
	captureTestHold(t, s, h, 1200) // The purchased portion of this hold was released.
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE event_type='video_rev_share'`) != 0 {
		t.Fatal("released paid allocation counted")
	}
	chWrite(t, s, "POST", "channel/policy", object{"storeOwnerVideoShareFen": 0, "agentVideoShareFen": 73})
	chWrite(t, s, "PUT", "partners", object{"id": "b", "status": "disabled"})
	h = testCreditHold(t, s, "employee", "video_produce", "paid", 180)
	lock, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Rollback()
	if err = channelLock(t.Context(), lock, "commercial:offline"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if err = s.captureHold(ctx, h.ID, 180); err != nil {
		t.Fatal(err)
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE event_type='video_rev_share'`) != 1 ||
		scalar(t, s, `SELECT amount_fen FROM keagent_commission_event WHERE order_id=$1 AND beneficiary_user_id='agent'`, "hold:"+h.ID) != 73 {
		t.Fatal("disabled or zero-rate beneficiary paid, or custom policy ignored")
	}
	if _, err = s.db.Exec(`DELETE FROM keagent_setting WHERE id='channel_policy'; DROP TABLE keagent_store_manager, keagent_store`); err != nil {
		t.Fatal(err)
	}
	h = testCreditHold(t, s, "employee", "video_produce", "unseeded", 180)
	captureTestHold(t, s, h, 180)
	if scalar(t, s, `SELECT count(*) FROM keagent_commission_event WHERE order_id=$1`, "hold:"+h.ID) != 0 {
		t.Fatal("unseeded policy")
	}
}

func TestVideoShareSchemaUpgrade(t *testing.T) {
	s := commercialFixture(t)
	_, err := s.db.Exec(`ALTER TABLE keagent_commission_event DROP CONSTRAINT keagent_commission_event_event_type_check,
	 ADD CONSTRAINT old_type_guard CHECK (event_type IN ('agent_tier_bonus','bd_signup_bonus','topup_rev_share','referral_credits','refund_clawback'));
	 UPDATE keagent_setting SET payload=(payload-'agentVideoShareFen'-'bdVideoShareFen') || '{"storeOwnerVideoShareFen":0}' WHERE id='channel_policy';
	 INSERT INTO keagent_commission_event(id,order_id,event_type,beneficiary_role,beneficiary_user_id,billing_month) VALUES ('historical','order','topup_rev_share','bd','bd','2000-01')`)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := loadChannelPolicy(t.Context(), s.db)
	if err != nil || policy["agentVideoShareFen"] != 40 || policy["bdVideoShareFen"] != 20 || policy["storeOwnerVideoShareFen"] != 0 {
		t.Fatal(policy, err)
	}
	for range 2 {
		if _, err = s.db.Exec(channelCommercialSchema); err != nil {
			t.Fatal(err)
		}
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_setting WHERE id='channel_policy' AND payload @> '{"agentVideoShareFen":40,"bdVideoShareFen":20,"storeOwnerVideoShareFen":0}'`) != 1 {
		t.Fatal("policy migration")
	}
	if _, err = s.db.Exec(`INSERT INTO keagent_commission_event(id,order_id,event_type,beneficiary_role,beneficiary_user_id,billing_month) VALUES ('new','hold:1','video_rev_share','bd','bd','2000-01')`); err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec(`UPDATE keagent_commission_event SET event_type='invalid'`); err == nil {
		t.Fatal("event constraint missing")
	}
}
