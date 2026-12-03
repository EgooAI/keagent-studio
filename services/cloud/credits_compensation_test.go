package main

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

const compensationPath = "/v1/admin/credits/compensation"

func TestCreditCompensationRecipientsAndLedger(t *testing.T) {
	s := adminCreditServer(t)
	ctx := t.Context()
	admin := actor{UserID: "operator", Role: "admin"}
	_, err := s.db.ExecContext(ctx, `ALTER TABLE "user" ADD COLUMN keagent_archived_at timestamptz;
 INSERT INTO "user"(id,role,banned,keagent_archived_at) VALUES
 ('operator','admin',false,NULL),('disabled','user',true,NULL),('archived','user',false,now());
 INSERT INTO "user"(id) SELECT 'new-'||n FROM generate_series(1,105) n;
 INSERT INTO keagent_account_profile(user_id,plan_type,store_id) VALUES('u2','enterprise','store-1')`)
	if err != nil {
		t.Fatal(err)
	}
	grantForTest(t, s, "u1", creditKindPurchased, 60, 0)
	grantForTest(t, s, "former-user", creditKindPurchased, 5, 0)
	preview, err := adminCall(t, s, admin, "GET", compensationPath, nil)
	if err != nil || obj(preview)["recipientCount"] != int64(108) {
		t.Fatalf("preview: %v %v", preview, err)
	}
	in := compensationInput{RequestKey: id(), Amount: 25, ValidityDays: 30, Note: "  版本更新补偿  ", ExpectedRecipients: 108}
	result, err := adminCall(t, s, admin, "POST", compensationPath, in)
	if err != nil || obj(result)["totalAmount"] != int64(2700) || obj(result)["recipientCount"] != int64(108) {
		t.Fatalf("receipt: %v %v", result, err)
	}
	if n := scalar(t, s, `SELECT count(*) FROM keagent_credit_lot WHERE source_ref=$1 AND kind='granted' AND remaining=25 AND expires_at BETWEEN now()+interval '29 days 23 hours' AND now()+interval '30 days 1 hour'`, in.RequestKey); n != 108 {
		t.Fatal("invalid grant lots", n)
	}
	if n := scalar(t, s, `SELECT count(*) FROM keagent_credit_lot WHERE source_ref=$1 AND owner_id IN ('disabled','archived','former-user')`, in.RequestKey); n != 0 {
		t.Fatal("ineligible recipient", n)
	}
	if n := scalar(t, s, `SELECT count(DISTINCT owner_id) FROM keagent_credit_events WHERE ref_id=$1 AND kind='gift' AND note='版本更新补偿' AND operator_id='operator' AND amount=25`, in.RequestKey); n != 108 {
		t.Fatal("missing gift entries", n)
	}
	if n := scalar(t, s, `SELECT count(*) FROM keagent_credit_events WHERE ref_id=$1 AND owner_id='u2' AND store_id='store-1'`, in.RequestKey); n != 1 {
		t.Fatal("enterprise report attribution", n)
	}
	if n := scalar(t, s, `SELECT count(*) FROM keagent_audit WHERE action='credit.compensation' AND target_id=$1 AND actor_id='operator'
 AND metadata->>'note'='版本更新补偿' AND metadata->>'recipientCount'='108' AND metadata->>'totalAmount'='2700'`, in.RequestKey); n != 1 {
		t.Fatal("missing batch audit", n)
	}
	if n := scalar(t, s, `SELECT count(*) FROM keagent_audit WHERE action='credit.lot.grant' AND metadata->>'sourceRef'=$1`, in.RequestKey); n != 108 {
		t.Fatal("missing lot audits", n)
	}
	if n := scalar(t, s, `SELECT sum(remaining) FROM keagent_credit_lot WHERE kind='purchased' AND owner_id='u1'`); n != 60 {
		t.Fatal("purchased balance", n)
	}
	s.secret = "test-secret-with-at-least-32-characters"
	w := signedCreditsRequest(t, s, "GET", "/v1/credits", nil, "new-105")
	var summary struct {
		Ledger []struct{ Metadata struct{ Note string } }
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &summary) != nil || len(summary.Ledger) != 1 || summary.Ledger[0].Metadata.Note != "版本更新补偿" {
		t.Fatalf("recipient statement: %d %s", w.Code, w.Body.String())
	}
	for _, method := range []string{"GET", "POST"} {
		if w := signedCreditsRequest(t, s, method, compensationPath, nil, "u1"); w.Code != 403 {
			t.Fatalf("non-admin %s: %d", method, w.Code)
		}
	}
	creditInvariant(t, s, "u1")
	creditInvariant(t, s, admin.UserID)
}

func TestCreditCompensationConcurrentReplayAndNewBatch(t *testing.T) {
	s := adminCreditServer(t)
	admin := actor{UserID: "operator", Role: "admin"}
	in := compensationInput{RequestKey: id(), Amount: 10, ValidityDays: 7, Note: "活动赠送", ExpectedRecipients: 2}
	start := make(chan struct{})
	outcomes := make(chan error, 6)
	for i := 0; i < cap(outcomes); i++ {
		go func() {
			<-start
			_, err := adminCall(t, s, admin, "POST", compensationPath, in)
			outcomes <- err
		}()
	}
	close(start)
	for i := 0; i < cap(outcomes); i++ {
		if err := <-outcomes; err != nil {
			t.Error(err)
		}
	}
	if t.Failed() {
		return
	}
	if _, err := s.db.ExecContext(t.Context(), `INSERT INTO "user"(id) VALUES('later')`); err != nil {
		t.Fatal(err)
	}
	in.ExpectedRecipients = 3
	replay, err := adminCall(t, s, admin, "POST", compensationPath, in)
	if err != nil || obj(replay)["recipientCount"] != int64(2) || obj(replay)["totalAmount"] != int64(20) {
		t.Fatalf("replay: %v %v", replay, err)
	}
	for _, mutate := range []func(*compensationInput){
		func(v *compensationInput) { v.Note = "其他原因" },
		func(v *compensationInput) { v.Amount++ },
		func(v *compensationInput) { v.ValidityDays++ },
	} {
		other := in
		mutate(&other)
		_, err = adminCall(t, s, admin, "POST", compensationPath, other)
		var f fault
		if !errors.As(err, &f) || f.status != 409 {
			t.Fatalf("reused key accepted: %v", err)
		}
	}
	if n := scalar(t, s, `SELECT count(*) FROM keagent_credit_lot WHERE source_ref=$1`, in.RequestKey); n != 2 {
		t.Fatal("duplicated grant", n)
	}
	in.RequestKey = id()
	again, err := adminCall(t, s, admin, "POST", compensationPath, in)
	if err != nil || obj(again)["totalAmount"] != int64(30) {
		t.Fatalf("new batch: %v %v", again, err)
	}
}

func TestCreditCompensationRollbackAndValidation(t *testing.T) {
	s := adminCreditServer(t)
	admin := actor{UserID: "operator", Role: "admin"}
	in := compensationInput{RequestKey: id(), Amount: 30, ValidityDays: 7, Note: "活动赠送", ExpectedRecipients: 1}
	_, err := adminCall(t, s, admin, "POST", compensationPath, in)
	var audienceErr exchangeFault
	if !errors.As(err, &audienceErr) || audienceErr.code != "COMPENSATION_AUDIENCE_CHANGED" {
		t.Fatalf("stale audience: %v", err)
	}
	for _, field := range []struct {
		key   string
		value any
	}{
		{"amount", 0}, {"amount", 1.5}, {"amount", 10_000_001}, {"validityDays", 0}, {"validityDays", 1.5}, {"validityDays", 3651}, {"note", " \n "}, {"note", strings.Repeat("字", 301)}, {"expectedRecipients", 0}, {"requestKey", ""},
	} {
		values := object{"amount": 30, "validityDays": 7, "note": "补偿", "requestKey": in.RequestKey, "expectedRecipients": 2}
		values[field.key] = field.value
		_, err = adminCall(t, s, admin, "POST", compensationPath, values)
		var f fault
		if !errors.As(err, &f) || f.status != 422 {
			t.Errorf("accepted %s=%v: %v", field.key, field.value, err)
		}
	}
	// Fail the ledger after lots have been inserted. The same request can safely retry.
	_, err = s.db.ExecContext(t.Context(), `ALTER TABLE keagent_credit_ledger ADD CONSTRAINT reject_test_grant CHECK (owner_id<>'u2')`)
	if err != nil {
		t.Fatal(err)
	}
	in.ExpectedRecipients = 2
	if _, err = adminCall(t, s, admin, "POST", compensationPath, in); err == nil {
		t.Fatal("expected posting failure")
	}
	for _, table := range []string{"keagent_credit_lot", "keagent_credit_ledger"} {
		if n := scalar(t, s, "SELECT count(*) FROM "+table); n != 0 {
			t.Fatal("partial posting", table, n)
		}
	}
	if n := scalar(t, s, `SELECT count(*) FROM keagent_audit WHERE action IN ('credit.compensation','credit.lot.grant')`); n != 0 {
		t.Fatal("uncommitted receipt", n)
	}
	if _, err = s.db.ExecContext(t.Context(), `ALTER TABLE keagent_credit_ledger DROP CONSTRAINT reject_test_grant`); err != nil {
		t.Fatal(err)
	}
	if _, err = adminCall(t, s, admin, "POST", compensationPath, in); err != nil {
		t.Fatal("retry:", err)
	}
	if _, err = s.db.ExecContext(t.Context(), `UPDATE "user" SET banned=true`); err != nil {
		t.Fatal(err)
	}
	empty, err := adminCall(t, s, admin, "GET", compensationPath, nil)
	if err != nil || obj(empty)["recipientCount"] != int64(0) {
		t.Fatalf("empty: %v %v", empty, err)
	}
}
