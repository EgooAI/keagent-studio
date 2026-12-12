package main

import (
	"testing"
	"time"
)

func TestCommercialTermsAndReversals(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	store := addStore(t, s)
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "employee", "planType": "enterprise", "storeId": store})
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "old", "planType": "enterprise", "storeId": store, "expiresAt": "2038-03-01T00:00:00Z"})
	for _, path := range []string{"channel/terms", "channel/history", "channel/offers", "stores"} {
		if _, err := adminCall(t, s, actor{UserID: "super", Role: "admin"}, "GET", "/v1/admin/"+path, nil); err != nil {
			t.Fatal(path, err)
		}
	}
	r := object{"requestKey": "renew-one", "mode": "renew", "amountFen": "1200", "count": 1, "unit": "month", "reason": "offline", "targets": []termTarget{{"store", store}}}
	for range 2 {
		chWrite(t, s, "POST", "channel/terms", r)
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_account_profile p JOIN keagent_store s ON s.id=p.store_id JOIN keagent_order o ON o.target_id=s.id WHERE p.user_id='employee' AND p.expires_at=s.expires_at AND p.expiry_mode='store' AND o.id='renew-one' AND s.expires_at=(o.metadata->'before'->>'until')::timestamptz+interval '1 month'`) != 1 || scalar(t, s, `SELECT count(*) FROM keagent_account_profile WHERE user_id='old' AND expires_at='2038-03-01T00:00:00Z'`) != 1 {
		t.Fatal("renewal did not preserve independent expiry")
	}
	r["requestKey"] = "renew-two"
	chWrite(t, s, "POST", "channel/terms", r)
	if _, err := adminCall(t, s, actor{UserID: "super", Role: "admin"}, "POST", "/v1/admin/orders/renew-one/refund", object{"reason": "old"}); err == nil {
		t.Fatal("reversed over a later renewal")
	}
	for _, key := range []string{"renew-two", "renew-one"} {
		chWrite(t, s, "POST", "orders/"+key+"/refund", object{"reason": "refund"})
	}
	if scalar(t, s, `SELECT count(*) FROM keagent_store s JOIN keagent_order o ON o.target_id=s.id WHERE o.id='renew-one' AND s.expires_at=(o.metadata->'before'->>'until')::timestamptz`) != 1 {
		t.Fatal("expiry not restored")
	}
	r["mode"] = "extend"
	r["requestKey"] = "batch001"
	r["targets"] = []termTarget{{"store", store}, {"enterprise", "employee"}}
	if _, err := adminCall(t, s, actor{UserID: "super", Role: "admin"}, "POST", "/v1/admin/channel/terms", r); err == nil || scalar(t, s, `SELECT count(*) FROM keagent_service_receipt WHERE request_key='batch001'`) > 0 {
		t.Fatal("partial batch")
	}
	end, err := addTerm(time.Date(2028, 1, 31, 0, 0, 0, 0, time.UTC), 1, "month")
	if err != nil || end.Day() != 29 {
		t.Fatal(end, err)
	}
}

func TestCommercialOfferReceiptAndRefund(t *testing.T) {
	s := commercialFixture(t)
	ctx := t.Context()
	admin := actor{UserID: "super", Role: "admin"}
	if _, err := adminCall(t, s, admin, "POST", "/v1/admin/credits/pricing", object{"creditsPerYuan": 130, "personalMultiplier": 1.25, "prices": object{}}); err != nil {
		t.Fatal(err)
	}
	p, err := effectivePricingForUser(ctx, s.db, "employee")
	if err != nil || p.CreditsPerYuan != 130 || p.Prices["video_produce"] != 225 {
		t.Fatal(p, err)
	}
	q, err := topupQuote(ctx, s.db, "employee", "", 10000)
	if err != nil {
		t.Fatal(err)
	}
	chWrite(t, s, "POST", "channel/offers", object{"enabled": true, "stores": object{}, "days": 30, "firstPercent": 20, "tiers": []bonusTier{{100, 10}, {200, 30}}})
	in := object{"userId": "employee", "requestKey": "offer-order", "amountFen": "10000", "quoteId": q.ID}
	if _, err = adminCall(t, s, admin, "POST", "/v1/admin/orders/topup", in); err == nil {
		t.Fatal("stale quote")
	}
	q, err = topupQuote(ctx, s.db, "employee", "", 10000)
	if err != nil || q.Gift != 2600 || q.Paid != 13000 {
		t.Fatal(q, err)
	}
	in["quoteId"] = q.ID
	for range 2 {
		chWrite(t, s, "POST", "orders/topup", in)
	}
	q, err = topupQuote(ctx, s.db, "employee", "", 10000)
	if err != nil || q.Gift != 1300 || q.First {
		t.Fatal(q, err)
	}
	if scalar(t, s, `SELECT sum(remaining) FROM keagent_credit_lot WHERE source_ref='offer-order'`) != 15600 {
		t.Fatal("duplicate credits")
	}
	h, err := s.holdCredits(ctx, "employee", "video_produce", "ref", 100, "activity", "v2", object{"stage": "video_produce"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec(`UPDATE keagent_credit_lot SET expires_at=now()-interval '1 hour' WHERE source='campaign'`); err != nil {
		t.Fatal(err)
	}
	if err = s.releaseHold(ctx, h.ID); err != nil {
		t.Fatal(err)
	}
	if scalar(t, s, `SELECT sum(remaining) FROM keagent_credit_lot WHERE owner_id='employee'`) != 13000 {
		t.Fatal("expired gift converted to available credits")
	}
	chWrite(t, s, "POST", "orders/offer-order/refund", object{"reason": "refund"})
	if scalar(t, s, `SELECT sum(remaining) FROM keagent_credit_lot WHERE source_ref='offer-order'`) != 0 {
		t.Fatal("credits survived refund")
	}
}

func TestCommercialSharedBalanceAndOffboard(t *testing.T) {
	s := commercialFixture(t)
	ctx := t.Context()
	chWrite(t, s, "POST", "channel/policy", object{"seatPriceFen": 1000, "accountOpenGrantCredits": 20, "enterpriseProduceLimit": 1, "graceDays": 5, "enterprisePublish": 0})
	store := chWrite(t, s, "POST", "stores", object{"name": "shared", "seatLimit": 1, "ownerUserId": "owner"})
	chWrite(t, s, "POST", "channel/benefits", object{"operation": "seat_purchase", "count": 2, "amountFen": 2000, "storeId": store, "requestKey": "purchase1"})
	chWrite(t, s, "POST", "orders/purchase1/refund", object{"reason": "refund"})
	chWrite(t, s, "POST", "channel/benefits", object{"operation": "settings", "poolEnabled": true, "storeId": store, "requestKey": "settings1"})
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "employee", "planType": "enterprise", "storeId": store})
	chWrite(t, s, "POST", "channel/offers", object{"enterpriseRate": 150, "stores": object{store: 200}, "days": 30})
	q, err := topupQuote(ctx, s.db, "", store, 200)
	if err != nil || q.Paid != 400 {
		t.Fatal(q, err)
	}
	chWrite(t, s, "POST", "channel/benefits", object{"operation": "store_topup", "quoteId": q.ID, "amountFen": 200, "storeId": store, "requestKey": "pool-order"})
	if err = requireFeature(ctx, s.db, actor{UserID: "employee"}, "Publish"); err == nil {
		t.Fatal("publish allowed")
	}
	hold := func(key string) (creditHold, error) {
		return s.holdCredits(ctx, "employee", "video_produce", "ref", 180, key, "v2", object{"stage": "video_produce"})
	}
	h, err := hold("one")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = hold("two"); err == nil {
		t.Fatal("exceeded monthly limit")
	}
	if scalar(t, s, `SELECT held FROM keagent_credit_lot WHERE source_ref='pool-order'`) != 160 {
		t.Fatal("wrong pool deduction")
	}
	if _, err = adminCall(t, s, actor{UserID: "super", Role: "admin"}, "POST", "/v1/admin/orders/pool-order/refund", object{}); err == nil {
		t.Fatal("pool refund with active hold")
	}
	if err = s.releaseHold(ctx, h.ID); err != nil {
		t.Fatal(err)
	}
	h, err = hold("two")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.captureHold(ctx, h.ID, 100); err != nil {
		t.Fatal(err)
	}
	if scalar(t, s, `SELECT remaining FROM keagent_credit_lot WHERE source_ref='pool-order'`) != 320 {
		t.Fatal("pool partial capture")
	}
	chWrite(t, s, "POST", "channel/benefits", object{"operation": "offboard", "userId": "employee", "reason": "left", "storeId": store, "requestKey": "offboard1"})
	if err = requireFeature(ctx, s.db, actor{UserID: "employee"}, "Produce"); err == nil {
		t.Fatal("offboarded member still active")
	}
	chWrite(t, s, "POST", "orders/pool-order/refund", object{"reason": "refund"})
}

func TestCommercialOwnerAndAccountGrace(t *testing.T) {
	s := commercialFixture(t)
	ctx := t.Context()
	store := chWrite(t, s, "POST", "stores", object{"name": "branch", "ownerUserId": "owner"})
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "employee", "planType": "enterprise", "storeId": store})
	chWrite(t, s, "POST", "channel/policy", object{"graceDays": 3})
	set := func(kind, key, mode, request string) {
		chWrite(t, s, "POST", "channel/terms", object{"targets": []termTarget{{kind, key}}, "mode": mode, "until": time.Now().Add(-time.Hour), "reason": "expiry", "requestKey": request})
	}
	set("owner", store, "fixed", "owner-fixed")
	scope := func() int64 {
		return scalar(t, s, `SELECT count(*) FROM keagent_store s WHERE `+scopeStore, "owner", "store_owner")
	}
	if scope() != 0 || requireFeature(ctx, s.db, actor{UserID: "employee"}, "Produce") != nil {
		t.Fatal("owner and member rights are coupled")
	}
	set("owner", store, "store", "owner-follow")
	if scope() != 1 {
		t.Fatal("owner did not follow the store")
	}
	set("store", store, "fixed", "store-fixed")
	user := actor{UserID: "employee"}
	if requireFeature(ctx, s.db, user, "Produce") != nil || requireActiveAccount(ctx, s.db, user) == nil {
		t.Fatal("grace must only cover use, not topups")
	}
	set("store", store, "permanent", "store-forever")
	if requireActiveAccount(ctx, s.db, user) != nil {
		t.Fatal("store did not reopen")
	}
}
