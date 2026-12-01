package main

import (
	"encoding/json"
	"net/url"
	"testing"
)

func TestChannelOrderShanghaiDateRange(t *testing.T) {
	s := commercialFixture(t)
	_, err := s.db.Exec(`UPDATE "user" SET name='林敏',email='Lin@example.test' WHERE id='employee';
 INSERT INTO keagent_store(id,name) VALUES('s','东城门店');
 INSERT INTO keagent_partner(id,user_id,partner_type,display_name,status) VALUES('a','agent','agent','东城合作方','disabled');
 INSERT INTO keagent_order(id,order_type,target_type,target_id,pay_note,activated_at,amount_fen) VALUES
 ('before','credit_topup','user','employee','','2026-11-30T15:59:59.999999Z',1),
 ('start','credit_topup','user','employee','','2026-11-30T16:00:00Z',2),
 ('during','store_deploy','store','s','票据_AX','2026-12-01T07:00:00+08:00',3),
 ('last','agent_fee','partner','a','','2026-12-01T15:59:59.999999Z',4),
 ('after','credit_topup','user','employee','','2026-12-01T16:00:00Z',5)`)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		q, want string
		count   int
	}{{"", "", 3}, {"林敏", "林敏 · Lin@example.test", 1}, {"LIN@", "林敏 · Lin@example.test", 1}, {"ployee", "林敏 · Lin@example.test", 1}, {"门店", "东城门店", 1}, {"_ax", "东城门店", 1}, {"合作方", "东城合作方", 1}, {"%", "", 0}} {
		rows, err := s.channelOrders(t.Context(), url.Values{"from": {"2026-12-01"}, "to": {"2026-12-02"}, "q": {tc.q}})
		if err != nil || len(rows) != tc.count {
			t.Fatalf("%q: %v %v", tc.q, rows, err)
		}
		if tc.q == "" && (string(rows[0]["id"]) != `"last"` || string(rows[2]["id"]) != `"start"`) {
			t.Fatal(rows)
		}
		if tc.want != "" && string(rows[0]["targetName"]) != string(mustJSON(tc.want)) {
			t.Fatal(rows)
		}
	}
	rows, err := s.channelOrders(t.Context(), url.Values{"from": {"2026-12-01T16:00:00Z"}})
	if err != nil || len(rows) != 1 || string(rows[0]["id"]) != `"after"` {
		t.Fatal(rows, err)
	}
	_, err = s.channelOrders(t.Context(), url.Values{"from": {"2026-02-30"}})
	expectExchangeStatus(t, err, 422)
}

func TestCommissionNamesRespectPortalScope(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	store := addStore(t, s)
	_, err := s.db.Exec(`UPDATE "user" SET name='林敏' WHERE id='employee';UPDATE "user" SET name='陈店东' WHERE id='owner'`)
	if err != nil {
		t.Fatal(err)
	}
	chWrite(t, s, "POST", "channel/policy", object{"accountOpenGrantCredits": 0})
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "employee", "planType": "enterprise", "storeId": store})
	chWrite(t, s, "POST", "orders/topup", object{"userId": "employee", "amountFen": "10000"})
	captureTestHold(t, s, testCreditHold(t, s, "employee", "video_produce", "owner-report", 180), 180)
	check := func(rows []channelRow, storeName, userName string) {
		t.Helper()
		if len(rows) != 1 {
			t.Fatal(rows)
		}
		r := rows[0]
		if string(r["beneficiaryName"]) != string(mustJSON("陈店东")) || string(r["storeName"]) != string(mustJSON(storeName)) || string(r["sourceUserName"]) != string(mustJSON(userName)) {
			t.Fatal(r)
		}
	}
	portal := func() []channelRow {
		t.Helper()
		r := signedCreditsRequest(t, s, "GET", "/v1/portal/commissions?view=store_owner", nil, "owner")
		var result struct{ Items []channelRow }
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &result) != nil {
			t.Fatal(r.Code, r.Body.String())
		}
		return result.Items
	}
	check(portal(), "浦东", "林敏")
	other := chWrite(t, s, "POST", "stores", object{"name": "他店", "ownerUserId": "owner2"})
	chWrite(t, s, "PUT", "accounts/employee/profile", object{"storeId": other})
	check(portal(), "浦东", "")
	chWrite(t, s, "PUT", "stores", object{"id": store, "ownerUserId": "owner2"})
	chWrite(t, s, "POST", "stores", object{"name": "另一自有门店", "ownerUserId": "owner"})
	check(portal(), "", "")
	v, err := s.channelRead(t.Context(), "commissions", url.Values{"beneficiaryUserId": {"owner"}})
	if err != nil {
		t.Fatal(err)
	}
	check(obj(v)["items"].([]channelRow), "浦东", "林敏")
	month := settlementString(t, s, "SELECT "+billingMonthSQL)
	batch := chWrite(t, s, "POST", "settlements/generate", object{"billingMonth": month})
	v, err = s.settlementDetail(t.Context(), batch)
	if err != nil {
		t.Fatal(err)
	}
	var ownerEvents []channelRow
	for _, r := range obj(v)["events"].([]channelRow) {
		if string(r["beneficiaryUserId"]) == `"owner"` {
			ownerEvents = append(ownerEvents, r)
		}
	}
	check(ownerEvents, "浦东", "林敏")
}

func TestPaidVideoReportsAfterAgentTransfer(t *testing.T) {
	s := commercialFixture(t)
	preparePartners(t, s)
	store := addStore(t, s)
	// The same user also has a store-owner view with no paid videos.
	chWrite(t, s, "POST", "stores", object{"name": "第二店", "ownerUserId": "agent"})
	chWrite(t, s, "POST", "channel/policy", object{"accountOpenGrantCredits": 0})
	chWrite(t, s, "POST", "accounts/provision", object{"userId": "employee", "planType": "enterprise", "storeId": store})
	chWrite(t, s, "POST", "orders/topup", object{"userId": "employee", "amountFen": 10000})
	old := testCreditHold(t, s, "employee", "video_produce", "before", 180)
	captureTestHold(t, s, old, 180)
	next := testCreditHold(t, s, "employee", "video_produce", "after", 180)
	chWrite(t, s, "POST", "partners", object{"id": "a2", "partnerType": "agent", "userId": "agent2", "cityCode": "sh"})
	chWrite(t, s, "PUT", "stores", object{"id": store, "agentId": "a2"})
	chWrite(t, s, "POST", "channel/policy", object{"agentVideoShareFen": 55})
	captureTestHold(t, s, next, 180)
	if _, err := s.db.Exec(`INSERT INTO keagent_commission_event(id,order_id,event_type,beneficiary_user_id,beneficiary_role,billing_month,amount_fen) VALUES('old','old-receipt','topup_rev_share','agent','agent',` + billingMonthSQL + `,2000)`); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		user, role, rev, hold string
		count                 int
	}{
		{"agent", "agent", "2040", old.ID, 1}, {"agent2", "agent", "55", next.ID, 1},
		{"agent", "store_owner", "0", "", 0}, {"owner", "store_owner", "60", "", 2}, {"bd", "bd", "40", "", 2},
	} {
		r := signedCreditsRequest(t, s, "GET", "/v1/portal/overview?view="+tc.role, nil, tc.user)
		var overview struct {
			MonthPaidVideos  int
			MonthRevShareFen string
		}
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &overview) != nil || overview.MonthPaidVideos != tc.count || overview.MonthRevShareFen != tc.rev {
			t.Fatal(tc, r.Code, r.Body.String())
		}
		r = signedCreditsRequest(t, s, "GET", "/v1/portal/commissions?eventType=video_rev_share&view="+tc.role, nil, tc.user)
		var result struct {
			Items []struct{ OrderID, BeneficiaryUserID, BeneficiaryRole, StoreName, SourceUserName string }
		}
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &result) != nil || len(result.Items) != tc.count {
			t.Fatal(tc, r.Code, r.Body.String())
		}
		for _, row := range result.Items {
			if row.BeneficiaryUserID != tc.user || row.BeneficiaryRole != tc.role || tc.hold != "" && row.OrderID != "hold:"+tc.hold {
				t.Fatal(tc, row)
			}
			if tc.user == "agent" && (row.StoreName != "" || row.SourceUserName != "") {
				t.Fatal("former agent saw transferred store names", row)
			}
		}
	}
}
