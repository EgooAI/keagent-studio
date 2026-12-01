package main

import (
	"encoding/json"
	"fmt"
	"testing"
)

func settlementString(t *testing.T, s *server, query string, args ...any) string {
	t.Helper()
	var v string
	if err := s.db.QueryRow(query, args...).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestWave2MonthlySettlement(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	store := addStore(t, s)
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "employee", "planType": "enterprise", "storeId": store})
	// Freeze the original receipt in a past accounting month. Its refund later uses the real current month.
	receipt := chWrite(t, s, "POST", "orders/topup", object{"userId": "employee", "amountFen": "10000"})
	if _, err := s.db.Exec(`INSERT INTO keagent_commission_event(id,order_id,event_type,beneficiary_user_id,beneficiary_role,billing_month,amount_fen,rate_bps)
	  SELECT gen_random_uuid()::text,$1,'topup_rev_share',u,r,'2001-01',n,n
	  FROM (VALUES ('agent','agent',2000),('owner','store_owner',1500),('bd','bd',1000)) v(u,r,n)`, receipt); err != nil {
		t.Fatal(err)
	}
	admin := actor{UserID: "super", Role: "admin"}
	reject := func(method, path string, in object, code int) {
		t.Helper()
		_, err := adminCall(t, s, admin, method, "/v1/admin/settlements/"+path, in)
		expectExchangeStatus(t, err, code)
	}
	generate := func(month string) string {
		return chWrite(t, s, "POST", "settlements/generate", object{"billingMonth": month})
	}
	reject("POST", "generate", object{"billingMonth": "2001-13"}, 422)
	empty := generate("2000-12")
	reject("POST", empty+"/confirm", object{}, 409)

	// Concurrent generation of the same cut-off must return the same batch and reserve each event once.
	ids := make(chan string, 4)
	for range 4 {
		go func() {
			v, err := adminCall(t, s, admin, "POST", "/v1/admin/settlements/generate", object{"billingMonth": "2001-02"})
			if err != nil {
				ids <- "error: " + err.Error()
				return
			}
			ids <- obj(v)["id"].(string)
		}()
	}
	batch := <-ids
	for range 3 {
		if got := <-ids; got != batch {
			t.Fatal(batch, got)
		}
	}
	if scalar(t, s, "SELECT total_gross_fen FROM keagent_settlement_batch WHERE id=$1", batch) != 4500 ||
		scalar(t, s, "SELECT count(*) FROM keagent_settlement_item WHERE batch_id=$1", batch) != 3 {
		t.Fatal("incorrect carry-in or duplicate items")
	}
	item := settlementString(t, s, "SELECT id FROM keagent_settlement_item WHERE batch_id=$1 AND beneficiary_user_id='owner'", batch)
	itemPath := "settlements/items/" + item
	payout := object{"payoutStatus": "paid", "payoutNote": "转账凭证 A"}
	reject("PUT", "items/"+item, payout, 409)
	reject("PUT", "items/"+item, object{"adjustFen": "-12.5", "adjustNote": "小数"}, 422)
	reject("PUT", "items/"+item, object{"adjustFen": 2}, 422)
	reject("PUT", "items/"+item, object{"adjustFen": "9223372036854775807", "adjustNote": "合计溢出"}, 422)
	chWrite(t, s, "PUT", itemPath, object{"adjustFen": "9007199254740993", "adjustNote": "高精度"})
	if n := scalar(t, s, "SELECT total_net_fen FROM keagent_settlement_batch WHERE id=$1", batch); n != 9007199254745493 {
		t.Fatal(n)
	}
	chWrite(t, s, "PUT", itemPath, object{"adjustFen": "-23", "adjustNote": "上期补差"})
	// One late event added while drafting, followed by two refreshes, must preserve the manual adjustment.
	if _, err := s.db.Exec(`INSERT INTO keagent_commission_event(id,order_id,event_type,beneficiary_user_id,beneficiary_role,billing_month,amount_fen)
 VALUES('late','late-order','topup_rev_share','owner','store_owner','2001-02',51)`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if generate("2001-02") != batch {
			t.Fatal("changed batch id")
		}
	}
	if n := scalar(t, s, "SELECT net_fen FROM keagent_settlement_item WHERE id=$1 AND adjust_note='上期补差'", item); n != 1528 {
		t.Fatal(n)
	}
	if n := scalar(t, s, "SELECT total_net_fen FROM keagent_settlement_batch WHERE id=$1", batch); n != 4528 {
		t.Fatal(n)
	}
	detail, err := adminCall(t, s, admin, "GET", "/v1/admin/settlements/"+batch, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(obj(detail)["events"].([]channelRow)) != 4 || len(obj(detail)["items"].([]channelRow)) != 3 {
		t.Fatal(detail)
	}
	batches, err := adminCall(t, s, admin, "GET", "/v1/admin/settlements", nil)
	if err != nil || len(batches.([]channelRow)) != 2 {
		t.Fatal(batches, err)
	}
	chWrite(t, s, "POST", "settlements/"+batch+"/confirm", object{})
	reject("POST", "generate", object{"billingMonth": "2001-02"}, 409)
	reject("PUT", "items/"+item, object{"adjustFen": "99", "adjustNote": "修改锁单"}, 409)
	chWrite(t, s, "PUT", itemPath, payout)
	chWrite(t, s, "PUT", itemPath, payout)
	reject("PUT", "items/"+item, object{"payoutStatus": "paid", "payoutNote": "篡改"}, 409)
	if n := scalar(t, s, "SELECT count(*) FROM keagent_settlement_batch WHERE id=$1 AND status='confirmed' AND paid_at IS NULL", batch); n != 1 {
		t.Fatal("premature paid state")
	}
	// Mark the last two people concurrently, checking the batch transitions exactly once.
	errs := make(chan error, 2)
	for _, who := range []string{"agent", "bd"} {
		other := settlementString(t, s, "SELECT id FROM keagent_settlement_item WHERE batch_id=$1 AND beneficiary_user_id=$2", batch, who)
		go func() { _, e := adminCall(t, s, admin, "PUT", "/v1/admin/settlements/items/"+other, payout); errs <- e }()
	}
	for range 2 {
		if e := <-errs; e != nil {
			t.Fatal(e)
		}
	}
	if n := scalar(t, s, "SELECT count(*) FROM keagent_settlement_batch WHERE id=$1 AND status='paid' AND paid_at IS NOT NULL", batch); n != 1 {
		t.Fatal("batch did not close")
	}
	for _, action := range []string{"generate", "confirm", "adjust", "payout", "paid"} {
		n := scalar(t, s, "SELECT count(*) FROM keagent_audit WHERE action=$1 AND actor_id='super'", "settlement."+action)
		if n == 0 || action == "paid" && n != 1 {
			t.Fatalf("wrong %s audit count %d", action, n)
		}
	}
	chWrite(t, s, "POST", "orders/"+receipt+"/refund", object{})
	chWrite(t, s, "POST", "orders/topup", object{"userId": "employee", "amountFen": "5000"})
	// The seventh capture consumes the last 120 gifted credits and 60 purchased credits.
	for i := range 7 {
		captureTestHold(t, s, testCreditHold(t, s, "employee", "video_produce", fmt.Sprintf("settlement-video-%d", i), 180), 180)
	}
	month := settlementString(t, s, "SELECT "+billingMonthSQL)
	if _, err = s.db.Exec(`INSERT INTO keagent_commission_event(id,order_id,event_type,beneficiary_user_id,beneficiary_role,billing_month,amount_fen)
	VALUES('legacy-current','legacy-receipt','topup_rev_share','owner','store_owner',$1,750)`, month); err != nil {
		t.Fatal(err)
	}
	current := generate(month)
	if n := scalar(t, s, "SELECT gross_fen FROM keagent_settlement_item WHERE batch_id=$1 AND beneficiary_user_id='owner'", current); n != -720 {
		t.Fatalf("cross-month refund plus legacy and video shares: %d", n)
	}
	// 188800 BD agent signup + 50000 BD store signup + 100000 agent store bonus,
	// plus 90 video commission + 750 legacy commission - 4500 legacy refund.
	if n := scalar(t, s, `SELECT total_gross_fen FROM keagent_settlement_batch WHERE id=$1`, current); n != 335140 {
		t.Fatal("mixed monthly settlement", n)
	}
	for kind, want := range map[string]int64{"video_rev_share": 3, "topup_rev_share": 1, "agent_tier_bonus": 1, "bd_signup_bonus": 2, "refund_clawback": 3} {
		if n := scalar(t, s, `SELECT count(*) FROM keagent_commission_event e JOIN keagent_settlement_item i ON i.id=e.settlement_item_id WHERE i.batch_id=$1 AND e.event_type=$2`, current, kind); n != want {
			t.Fatal(kind, n)
		}
	}
	if n := scalar(t, s, "SELECT total_net_fen FROM keagent_settlement_batch WHERE id=$1", batch); n != 4528 {
		t.Fatal("refund modified prior batch")
	}
	if n := scalar(t, s, "SELECT count(*) FROM keagent_commission_event WHERE amount_fen=0 AND settlement_item_id<>''"); n != 0 {
		t.Fatal("cash settlement included points")
	}

	// A multi-role user may see only their own entries in the selected role.
	chWrite(t, s, "POST", "stores", object{"name": "第二店", "ownerUserId": "agent"})
	for _, tc := range []struct {
		user, view string
		count      int
	}{{"owner", "store_owner", 2}, {"agent", "agent", 2}, {"agent", "store_owner", 0}, {"bd", "bd", 2}} {
		r := signedCreditsRequest(t, s, "GET", "/v1/portal/settlements?view="+tc.view, nil, tc.user)
		var rows []struct{ BeneficiaryUserID, BeneficiaryRole, NetFen, AdjustNote, BatchStatus, PayoutStatus string }
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &rows) != nil || len(rows) != tc.count {
			t.Fatal(tc, r.Code, r.Body.String())
		}
		for _, i := range rows {
			if i.BeneficiaryUserID != tc.user || i.BeneficiaryRole != tc.view {
				t.Fatal("leaked item", i)
			}
		}
		if tc.user == "owner" && (rows[1].NetFen != "1528" || rows[1].AdjustNote != "上期补差" || rows[1].BatchStatus != "paid" || rows[1].PayoutStatus != "paid") {
			t.Fatal(rows)
		}
		for _, op := range [][2]string{{"GET", "settlements"}, {"GET", "settlements/" + batch}, {"POST", "settlements/generate"}, {"PUT", itemPath}, {"POST", "settlements/" + batch + "/confirm"}} {
			if r := signedCreditsRequest(t, s, op[0], "/v1/admin/"+op[1], nil, tc.user); r.Code != 403 {
				t.Fatal(tc, op, r.Code)
			}
		}
	}
	for _, tc := range []struct {
		method, query string
		code          int
	}{{"GET", "view=agent", 403}, {"GET", "view=store_owner&beneficiaryUserId=agent", 403}, {"PUT", "view=store_owner", 405}} {
		if r := signedCreditsRequest(t, s, tc.method, "/v1/portal/settlements?"+tc.query, nil, "owner"); r.Code != tc.code {
			t.Fatal(tc, r.Code)
		}
	}
}

func TestWave2StoreProductionWindows(t *testing.T) {
	s := commercialFixture(t)
	store := chWrite(t, s, "POST", "stores", object{"name": "门店", "ownerUserId": "owner"})
	a := actor{UserID: "employee", DeviceID: "d"}
	chWrite(t, s, "POST", "accounts/provision", object{"userId": a.UserID, "planType": "enterprise", "storeId": store})
	in, _ := exchangeInputs(t, s, a)
	mustExchange(t, s, a, "/v1/artifacts/create", in)
	// The previous Shanghai month can overlap either rolling window, but must never count toward this month's target.
	for _, stamp := range []string{"now()", "now()-interval '8 days'", "date_trunc('month',now(),'Asia/Shanghai')-interval '1 second'", "now()-interval '32 days'"} {
		if _, err := s.db.Exec("UPDATE keagent_video_artifact SET payload=jsonb_set(payload,'{createdAt}',to_jsonb(" + stamp + "))"); err != nil {
			t.Fatal(err)
		}
		var week, rolling, month int
		if err := s.db.QueryRow("SELECT ("+stamp+">=now()-interval '7 days')::int,("+stamp+">=now()-interval '30 days')::int,("+stamp+">=date_trunc('month',now(),'Asia/Shanghai'))::int").Scan(&week, &rolling, &month); err != nil {
			t.Fatal(err)
		}
		r := signedCreditsRequest(t, s, "GET", "/v1/portal/stores?view=store_owner", nil, "owner")
		var rows []struct{ Produced7, Produced30, ProducedThisMonth int }
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &rows) != nil || len(rows) != 1 || rows[0].Produced7 != week || rows[0].Produced30 != rolling || rows[0].ProducedThisMonth != month {
			t.Fatalf("timestamp %s: %s", stamp, r.Body.String())
		}
	}
}

func TestWave2UpgradeInheritsStoreExpiry(t *testing.T) {
	s := commercialFixture(t)
	const storeExpiry = "2090-08-04T08:09:10Z"
	store := chWrite(t, s, "POST", "stores", object{"name": "门店", "expiresAt": storeExpiry})
	for _, tc := range []struct{ user, override, want string }{{"employee", "", storeExpiry}, {"old", "2091-02-03T00:20:00Z", "2091-02-03T00:20:00Z"}} {
		chWrite(t, s, "POST", "accounts/provision", object{"userId": tc.user, "planType": "personal", "expiresAt": "2030-01-01T01:01:01Z"})
		patch := object{"planType": "enterprise", "storeId": store}
		if tc.override != "" {
			patch["expiresAt"] = tc.override
		}
		path := fmt.Sprintf("accounts/%s/profile", tc.user)
		chWrite(t, s, "PUT", path, patch)
		chWrite(t, s, "PUT", path, object{"note": "保留已设置时间"})
		if scalar(t, s, "SELECT count(*) FROM keagent_account_profile WHERE user_id=$1 AND expires_at=$2::timestamptz", tc.user, tc.want) != 1 {
			t.Fatal(tc)
		}
	}
}
