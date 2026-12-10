package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func douyinCall(s *server, a actor, op string, input any) (any, error) {
	raw, _ := json.Marshal(input)
	return s.douyin(context.Background(), a, op, raw)
}
func mustDouyin(t *testing.T, s *server, a actor, op string, input any) any {
	t.Helper()
	v, err := douyinCall(s, a, op, input)
	if err != nil {
		t.Fatal(op, err)
	}
	return v
}
func douyinFixture(t *testing.T) (*server, actor, douyinInput) {
	t.Helper()
	s := exchangeTestServer(t)
	if _, err := s.db.Exec(douyinSchema); err != nil {
		t.Fatal(err)
	}
	a := actor{UserID: "publishing-owner", DeviceID: "publishing-device", SessionID: "session"}
	input, _ := exchangeInputs(t, s, a)
	artifact := mustExchange(t, s, a, "/v1/artifacts/create", input).(videoArtifact)
	artifact = mustExchange(t, s, a, "/v1/artifacts/review", object{"id": artifact.ID, "expectedRevision": 1, "state": "approved"}).(videoArtifact)
	handoff := mustExchange(t, s, a, "/v1/artifact-handoffs/create", object{"requestKey": id(), "artifactId": artifact.ID, "expectedReviewRevision": artifact.Review.Revision}).(artifactHandoff)
	account := id()
	mustDouyin(t, s, a, "accounts/bind", object{"id": account, "name": "测试抖音账号", "loginStatus": "logged_in", "platformUserId": "public-platform-id"})
	return s, a, douyinInput{RequestKey: id(), HandoffID: handoff.ID, AccountID: account, Title: "平台独立标题", Description: "平台独立文案", Hashtags: []string{"房产"}}
}
func createdDouyin(t *testing.T, s *server, a actor, input douyinInput) douyinRecord {
	t.Helper()
	return mustDouyin(t, s, a, "records/create", input).(object)["record"].(douyinRecord)
}
func TestDouyinScheduledPublishRecord(t *testing.T) {
	s, a, input := douyinFixture(t)
	input.ScheduledAt = time.Now().Add(time.Hour).Truncate(time.Minute).Unix()
	_, err := douyinCall(s, a, "records/create", input)
	expectExchangeStatus(t, err, 422)
	input.ScheduledAt += 86400
	record := createdDouyin(t, s, a, input)
	if record.ScheduledAt != input.ScheduledAt {
		t.Fatal("schedule missing from created record")
	}
	changed := input
	changed.ScheduledAt += 60
	_, err = douyinCall(s, a, "records/create", changed)
	expectExchangeStatus(t, err, 409)
	record.State = "submitting"
	mustDouyin(t, s, a, "records/report", record)
	record.State, record.Progress, record.ResultSource = "accepted", 100, "platform"
	record.ExternalID, record.URL = "123456789", "https://www.douyin.com/video/123456789"
	mustDouyin(t, s, a, "records/report", record)
	workspace := mustDouyin(t, s, a, "workspace", object{"status": "scheduled"}).(object)
	if workspace["total"] != float64(1) || rows(workspace["items"])[0].(object)["scheduledAt"] != float64(input.ScheduledAt) {
		t.Fatalf("missing scheduled workspace row: %v", workspace)
	}
	retry := input
	retry.RequestKey, retry.ScheduledAt = id(), 0
	_, err = douyinCall(s, a, "records/create", retry)
	expectExchangeStatus(t, err, 409)
	_, err = douyinCall(s, a, "records/reconcile", object{"id": record.ID, "published": true, "url": "https://www.douyin.com/video/987654321"})
	expectExchangeStatus(t, err, 422)
	cancel := object{"id": record.ID, "published": false}
	for range 2 {
		result := mustDouyin(t, s, a, "records/reconcile", cancel).(douyinRecord)
		if result.State != "canceled" || result.ResultSource != "manual" || result.URL != "" {
			t.Fatalf("schedule cancellation was not recorded: %+v", result)
		}
	}
	createdDouyin(t, s, a, retry)
}

func TestPublishHourlyQuota(t *testing.T) {
	s, a, input := douyinFixture(t)
	quota := func() publishQuotaStatus {
		t.Helper()
		return mustDouyin(t, s, a, "records/quota", object{"accountId": input.AccountID}).(publishQuotaStatus)
	}
	if got := quota(); got.Limit != 2 || got.RetryAt != 0 {
		t.Fatal(got)
	}
	first := createdDouyin(t, s, a, input)
	first.State = "submitting"
	mustDouyin(t, s, a, "records/report", first)
	first.State, first.ResultSource = "accepted", "platform"
	first.ExternalID, first.URL = "123456789", "https://www.douyin.com/video/123456789"
	mustDouyin(t, s, a, "records/report", first)
	input.RequestKey = id()
	second := createdDouyin(t, s, a, input)
	replay := mustDouyin(t, s, a, "records/create", input).(object)
	if replay["created"] != false {
		t.Fatal("retry created a duplicate")
	}
	second.State = "submitting"
	mustDouyin(t, s, a, "records/report", second)
	second.State = "unknown"
	mustDouyin(t, s, a, "records/report", second)
	input.RequestKey = id()
	if got := quota(); got.RetryAt < time.Now().Add(59*time.Minute).UnixMilli() {
		t.Fatal(got)
	}
	// An unresolved record for the same artifact has its own, more specific error.
	confirmed := object{"id": second.ID, "published": false}
	mustDouyin(t, s, a, "records/reconcile", confirmed)
	if got := quota(); got.RetryAt != 0 {
		t.Fatal("confirmed failure still counted", got)
	}
	set := func(limit int) error {
		_, err := s.admin(httptest.NewRequest("POST", "/v1/admin/publishing/limit", nil), a, []byte(`{"limit":`+strconv.Itoa(limit)+`}`))
		return err
	}
	if err := set(1); err != nil {
		t.Fatal(err)
	}
	_, err := douyinCall(s, a, "records/create", input)
	expectExchangeStatus(t, err, 429)
	if err = set(0); err == nil {
		t.Fatal("zero limit accepted")
	}
	if err = set(3); err != nil {
		t.Fatal(err)
	}
	if got := quota(); got.RetryAt != 0 || got.Limit != 3 {
		t.Fatal(got)
	}
	if err = set(1); err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec(`UPDATE keagent_douyin_publish SET submitted_at=now()-interval '60 minutes' WHERE id=$1`, first.ID); err != nil {
		t.Fatal(err)
	}
	createdDouyin(t, s, a, input)
}

func TestPublishLimitAcrossConcurrentBindings(t *testing.T) {
	s, first, one := douyinFixture(t)
	second := actor{UserID: "another-owner", DeviceID: "another-device", SessionID: "another-session"}
	src, _ := exchangeInputs(t, s, second)
	artifact := mustExchange(t, s, second, "/v1/artifacts/create", src).(videoArtifact)
	artifact = mustExchange(t, s, second, "/v1/artifacts/review", object{"id": artifact.ID, "expectedRevision": 1, "state": "approved"}).(videoArtifact)
	handoff := mustExchange(t, s, second, "/v1/artifact-handoffs/create", object{"requestKey": id(), "artifactId": artifact.ID, "expectedReviewRevision": artifact.Review.Revision}).(artifactHandoff)
	two := one
	two.AccountID, two.HandoffID, two.RequestKey = id(), handoff.ID, id()
	mustDouyin(t, s, second, "accounts/bind", object{"id": two.AccountID, "name": "同一平台账号", "loginStatus": "logged_in", "platformUserId": "public-platform-id"})
	if _, err := s.admin(httptest.NewRequest("POST", "/v1/admin/publishing/limit", nil), first, []byte(`{"limit":1}`)); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	submit := func(a actor, in douyinInput) { <-start; _, e := douyinCall(s, a, "records/create", in); results <- e }
	go submit(first, one)
	go submit(second, two)
	close(start)
	admitted := 0
	for range 2 {
		if e := <-results; e == nil {
			admitted++
		} else {
			expectExchangeStatus(t, e, 429)
		}
	}
	if admitted != 1 {
		t.Fatal("expected exactly one admitted record", admitted)
	}
	separate := id()
	mustDouyin(t, s, second, "accounts/bind", object{"id": separate, "name": "独立的视频号", "platform": "channels", "loginStatus": "logged_in", "platformUserId": "public-platform-id"})
	if got := mustDouyin(t, s, second, "records/quota", object{"accountId": separate}).(publishQuotaStatus); got.RetryAt != 0 {
		t.Fatal("another platform shared the limit", got)
	}
}

func TestChannelsAndDouyinMayPublishSameArtifact(t *testing.T) {
	s, a, input := douyinFixture(t)
	// Wave 1 V3: subsequent platform attempts use the current enterprise plan.
	if _, err := s.db.Exec(`INSERT INTO keagent_store(id,name) VALUES('enterprise-store','门店')`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`INSERT INTO keagent_account_profile(user_id,plan_type,store_id) VALUES($1,'enterprise','enterprise-store')`, a.UserID); err != nil {
		t.Fatal(err)
	}
	before, _ := chargeBalance(t, s, a.UserID)
	failed := createdDouyin(t, s, a, input)
	if after, held := chargeBalance(t, s, a.UserID); after != before-60 || held != 60 {
		t.Fatal("publish hold", after, held)
	}
	failed.State = "failed"
	mustDouyin(t, s, a, "records/report", failed)
	if after, held := chargeBalance(t, s, a.UserID); after != before || held != 0 {
		t.Fatal("failed publish refund", after, held)
	}
	input.RequestKey = id()
	input.Batch = true
	first := createdDouyin(t, s, a, input)
	first.State = "submitting"
	mustDouyin(t, s, a, "records/report", first)
	first.State, first.Progress, first.ResultSource = "accepted", 100, "platform"
	first.ExternalID, first.URL = "123456789", "https://www.douyin.com/video/123456789"
	mustDouyin(t, s, a, "records/report", first)

	input.RequestKey, input.Platform = id(), "channels"
	_, err := douyinCall(s, a, "records/create", input)
	expectExchangeStatus(t, err, 409)
	input.AccountID = id()
	mustDouyin(t, s, a, "accounts/bind", object{"id": input.AccountID, "platform": "channels", "name": "视频号测试", "loginStatus": "logged_in"})
	mustDouyin(t, s, a, "accounts/update", object{"id": input.AccountID, "platform": "channels", "name": "视频号测试", "loginStatus": "logged_in", "platformUserId": "fixture-channels", "savedProfile": true})
	workspace := mustDouyin(t, s, a, "workspace", object{"platform": "channels", "status": "unpublished"}).(object)
	if workspace["total"] != float64(1) {
		t.Fatal("a Douyin submission hid the Channels work item")
	}
	input.Batch = false
	input.ScheduledAt = time.Now().Add(24*time.Hour).Truncate(time.Hour).Unix() + 60
	_, err = douyinCall(s, a, "records/create", input)
	expectExchangeStatus(t, err, 422)
	input.ScheduledAt, input.Batch = 0, true
	record := createdDouyin(t, s, a, input)
	record.State = "submitting"
	mustDouyin(t, s, a, "records/report", record)
	record.State, record.Progress, record.ResultSource = "accepted", 100, "platform"
	mustDouyin(t, s, a, "records/report", record)
	input.RequestKey = id()
	_, err = douyinCall(s, a, "records/create", input)
	expectExchangeStatus(t, err, 409)
	list := mustDouyin(t, s, a, "records/list", object{"platform": "channels"}).(object)
	if list["total"] != 1 {
		t.Fatalf("unexpected Channels record count %v", list["total"])
	}
	// Moving to a fresh bundled-browser profile checks out and signs back into the same binding.
	for _, old := range []struct {
		record               douyinRecord
		platform, platformID string
	}{{first, "douyin", "public-platform-id"}, {record, "channels", "fixture-channels"}} {
		update := object{"id": old.record.AccountID, "platform": old.platform, "loginStatus": "logged_out", "name": "原账号"}
		if old.platform == "douyin" {
			update["sessionPurpose"] = "publish"
		}
		mustDouyin(t, s, a, "accounts/update", update)
		update["loginStatus"], update["platformUserId"], update["savedProfile"] = "logged_in", old.platformID, true
		account := mustDouyin(t, s, a, "accounts/update", update).(object)
		history := mustDouyin(t, s, a, "records/get", object{"id": old.record.ID}).(douyinRecord)
		if account["id"] != old.record.AccountID || account["platformUserId"] != old.platformID ||
			history.AccountID != old.record.AccountID || history.State != "accepted" || history.CreatedAt != old.record.CreatedAt {
			t.Fatalf("%s relogin changed binding or published history", old.platform)
		}
	}
	if after, held := chargeBalance(t, s, a.UserID); after != before-120 || held != 0 {
		t.Fatal("two successful platforms", after, held)
	}
	var observed bool
	if err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM keagent_douyin_observation WHERE record_id=$1)`, record.ID).Scan(&observed); err != nil || observed {
		t.Fatal("Channels submission entered Douyin incident reporting", err)
	}
}

func TestChannelsCorrectAcceptedAndReschedule(t *testing.T) {
	for _, prior := range []string{"manual", "platform"} {
		t.Run(prior, func(t *testing.T) {
			s, a, input := douyinFixture(t)
			input.Platform, input.AccountID = "channels", id()
			account := object{"id": input.AccountID, "platform": "channels", "name": "视频号测试", "loginStatus": "logged_in"}
			mustDouyin(t, s, a, "accounts/bind", account)
			account["platformUserId"], account["savedProfile"] = "fixture-channels", true
			mustDouyin(t, s, a, "accounts/update", account)
			schedule := time.Now().Add(24 * time.Hour).Truncate(time.Hour).Unix()
			if prior == "manual" {
				input.ScheduledAt = schedule
			}
			record := createdDouyin(t, s, a, input)
			record.State = "submitting"
			mustDouyin(t, s, a, "records/report", record)
			record.State, record.Progress, record.ResultSource = "accepted", 100, "platform"
			mustDouyin(t, s, a, "records/report", record)
			if prior == "manual" {
				mustDouyin(t, s, a, "records/reconcile", object{"id": record.ID, "published": true})
			}
			input.RequestKey, input.ScheduledAt = id(), schedule
			_, err := douyinCall(s, a, "records/create", input)
			if fault, ok := err.(exchangeFault); !ok || fault.ErrorCode() != "ARTIFACT_ALREADY_SUBMITTED" {
				t.Fatal("expected duplicate guard", err)
			}
			correction := object{"id": record.ID, "published": false}
			_, err = douyinCall(s, a, "records/reconcile", correction)
			expectExchangeStatus(t, err, 409)
			correction["correctAccepted"] = true
			other := a
			other.DeviceID = "other-device"
			_, err = douyinCall(s, other, "records/reconcile", correction)
			expectExchangeStatus(t, err, 409)
			for range 2 {
				got := mustDouyin(t, s, a, "records/reconcile", correction).(douyinRecord)
				want := "failed"
				if record.ScheduledAt != 0 {
					want = "canceled"
				}
				if got.State != want || got.ResultSource != "manual" {
					t.Fatalf("unexpected corrected record: %+v", got)
				}
			}
			if retry := createdDouyin(t, s, a, input); retry.ID == record.ID || retry.ArtifactID != record.ArtifactID || retry.State != "running" {
				t.Fatalf("expected new attempt for the same artifact: %+v", retry)
			}
		})
	}
}

func TestInterruptedReceiptInsufficientCredits(t *testing.T) {
	s, a, input := douyinFixture(t)
	v := createdDouyin(t, s, a, input)
	if _, e := s.db.Exec("UPDATE keagent_douyin_publish SET heartbeat_at=now()-interval '2 minutes'"); e != nil {
		t.Fatal(e)
	}
	if e := s.sweepDouyin(t.Context()); e != nil {
		t.Fatal(e)
	}
	if _, e := s.db.Exec("UPDATE keagent_credit_lot SET remaining=1 WHERE owner_id=$1", a.UserID); e != nil {
		t.Fatal(e)
	}
	v.State, v.ResultSource, v.ExternalID, v.URL = "accepted", "platform", "123456789", "https://www.douyin.com/video/123456789"
	for range 2 {
		got := mustDouyin(t, s, a, "records/report", v).(douyinRecord)
		if got.URL != v.URL || got.State != "accepted" {
			t.Fatal(got)
		}
	}
	if n := scalar(t, s, "SELECT count(*) FROM keagent_audit WHERE action='credit.publish.uncollected' AND target_id=$1", v.ID); n != 1 {
		t.Fatalf("uncollected audits %d", n)
	}
}
func TestUnknownPublicationRemoteReconciliation(t *testing.T) {
	s, a, input := douyinFixture(t)
	v := createdDouyin(t, s, a, input)
	v.State = "submitting"
	mustDouyin(t, s, a, "records/report", v)
	v.State = "unknown"
	v.ErrorCode = "PUBLISH_OUTCOME_UNKNOWN"
	mustDouyin(t, s, a, "records/report", v)
	b := a
	b.DeviceID = "other"
	claim := object{"id": v.ID, "published": false}
	_, e := douyinCall(s, b, "records/reconcile", claim)
	expectExchangeStatus(t, e, 409)
	if _, e = s.db.Exec("UPDATE keagent_douyin_publish SET heartbeat_at=now()-interval '8 days'"); e != nil {
		t.Fatal(e)
	}
	if records := mustDouyin(t, s, b, "records/list", object{}).(object)["items"].([]douyinRecord); len(records) != 1 || !records[0].RemoteReconcile {
		t.Fatal(records)
	}
	if got := mustDouyin(t, s, b, "records/reconcile", claim).(douyinRecord); got.State != "failed" {
		t.Fatal(got)
	}
}
func TestDouyinConfirmPublishedWithoutLink(t *testing.T) {
	for _, scenario := range []string{"unknown", "scheduled"} {
		t.Run(scenario, func(t *testing.T) {
			s, a, input := douyinFixture(t)
			if scenario == "scheduled" {
				input.ScheduledAt = time.Now().Add(24 * time.Hour).Truncate(time.Minute).Unix()
			}
			record := createdDouyin(t, s, a, input)
			record.State = "submitting"
			mustDouyin(t, s, a, "records/report", record)
			record.State = "unknown"
			record.ErrorCode = "PUBLISH_OUTCOME_UNKNOWN"
			if scenario == "scheduled" {
				record.State, record.ResultSource, record.ErrorCode = "accepted", "platform", ""
				record.ExternalID, record.URL, record.Progress = "123456789", "https://www.douyin.com/video/123456789", 100
			}
			mustDouyin(t, s, a, "records/report", record)

			_, err := douyinCall(s, a, "records/reconcile", object{"id": record.ID})
			expectExchangeStatus(t, err, 422)
			_, err = douyinCall(s, a, "records/reconcile", object{"id": record.ID, "published": true, "url": "https://evil.test/video/123456789"})
			expectExchangeStatus(t, err, 422)
			for range 2 {
				result := mustDouyin(t, s, a, "records/reconcile", object{"id": record.ID, "published": true}).(douyinRecord)
				if result.State != "accepted" || result.ResultSource != "manual" || result.Progress != 100 || result.ErrorCode != "" ||
					result.URL != record.URL || result.ExternalID != record.ExternalID {
					t.Fatalf("unexpected manual result: %+v", result)
				}
			}
			_, err = douyinCall(s, a, "records/reconcile", object{"id": record.ID, "published": false})
			expectExchangeStatus(t, err, 409)
			workspace := mustDouyin(t, s, a, "workspace", object{"status": "accepted"}).(object)
			items := rows(workspace["items"])
			if len(items) != 1 || obj(items[0])["resultSource"] != "manual" {
				t.Fatal("manually published work missing from workspace", workspace)
			}
			input.RequestKey, input.Batch, input.ScheduledAt = id(), true, 0
			_, err = douyinCall(s, a, "records/create", input)
			if fault, ok := err.(exchangeFault); !ok || fault.ErrorCode() != "ARTIFACT_ALREADY_SUBMITTED" {
				t.Fatal("batch may repeat a known published work", err)
			}
		})
	}
}

func TestDouyinValidationAndTransitions(t *testing.T) {
	valid := douyinInput{RequestKey: id(), HandoffID: id(), AccountID: id(), Title: "😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀", Hashtags: []string{"上海"}}
	if err := validateDouyinInput(valid); err != nil {
		t.Fatal(err)
	}
	valid.Title += "😀"
	if validateDouyinInput(valid) == nil {
		t.Fatal("UTF16 title limit not enforced")
	}
	valid.Title = "标题"
	valid.Description = strings.Repeat("a", 999)
	if validateDouyinInput(valid) == nil {
		t.Fatal("caption and tags checked separately")
	}
	if !validDouyinResult("123456789", "https://www.douyin.com/video/123456789") || validDouyinResult("123456789", "https://evil.test/video/123456789") {
		t.Fatal("unsafe result URL")
	}
	prior := douyinRecord{State: "running"}
	next := douyinRecord{State: "accepted", ExternalID: "123456789", URL: "https://www.douyin.com/video/123456789", ResultSource: "platform"}
	if douyinTransition(prior, next) {
		t.Fatal("accepted without submitting boundary")
	}
	prior.State = "submitting"
	if !douyinTransition(prior, next) {
		t.Fatal("platform receipt rejected")
	}
	prior.State = "unknown"
	if !douyinTransition(prior, next) {
		t.Fatal("late platform receipt rejected")
	}
	prior.ResultSource = "manual"
	if douyinTransition(prior, next) {
		t.Fatal("late result replaced manual decision")
	}
	raw, _ := json.Marshal(douyinAdminProjection(douyinRecord{douyinInput: douyinInput{Title: "private title", Description: "private caption", CoverRef: "private local ref"}}, true, "running"))
	if strings.Contains(string(raw), "private") {
		t.Fatal("admin leaked local content")
	}
}
func TestPlatformAccountIsolation(t *testing.T) {
	s, a, input := douyinFixture(t)
	var accounts = mustDouyin(t, s, a, "accounts/list", object{}).(object)["items"].([]object)
	if len(accounts) != 1 || accounts[0]["platform"] != "douyin" {
		t.Fatal("legacy account must remain on Douyin")
	}
	retiredID := id()
	_, bindErr := douyinCall(s, a, "accounts/bind", object{"id": retiredID, "platform": "xhs", "name": "旧账号", "loginStatus": "logged_in"})
	expectExchangeStatus(t, bindErr, 422)
	_, err := s.db.Exec(`INSERT INTO keagent_douyin_account(id,owner_id,device_id,payload) VALUES($1,$2,$3,'{"platform":"xhs"}')`, retiredID, a.UserID, a.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if list := mustDouyin(t, s, a, "accounts/list", object{}).(object)["items"].([]object); len(list) != 1 {
		t.Fatal(list)
	}
	profile := object{"id": id(), "name": "视频号", "platform": "channels", "loginStatus": "logged_in", "platformUserId": "0123456789abcdef01234567"}
	mustDouyin(t, s, a, "accounts/bind", profile)
	profile["savedProfile"] = true
	mustDouyin(t, s, a, "accounts/update", profile)
	input.AccountID = profile["id"].(string)
	_, err = douyinCall(s, a, "records/create", input)
	expectExchangeStatus(t, err, 409)
	profile["platform"] = "douyin"
	_, err = douyinCall(s, a, "accounts/update", profile)
	expectExchangeStatus(t, err, 409)
	oldID := profile["id"]
	profile["id"], profile["platform"], profile["platformUserId"], profile["savedProfile"] = id(), "channels", "other-channel", false
	_, err = douyinCall(s, a, "accounts/bind", profile)
	expectExchangeStatus(t, err, 409)
	otherDevice := a
	otherDevice.DeviceID = "other-device"
	profile["id"] = id()
	mustDouyin(t, s, otherDevice, "accounts/bind", profile)
	mustDouyin(t, s, a, "accounts/unbind", object{"id": oldID, "loginStatus": "logged_out"})
	profile["id"] = id()
	mustDouyin(t, s, a, "accounts/bind", profile)
}

func TestPlatformAccountSlotMigration(t *testing.T) {
	s, a, input := douyinFixture(t)
	record := createdDouyin(t, s, a, input)
	// Recreate a pre-limit database in the fixture's isolated schema.
	if _, err := s.db.Exec("DROP INDEX keagent_douyin_account_platform_slot"); err != nil {
		t.Fatal(err)
	}
	extra := id()
	mustDouyin(t, s, a, "accounts/bind", object{"id": extra, "platform": "douyin", "name": "旧账号", "loginStatus": "logged_in"})
	for range 2 {
		if _, err := s.db.Exec(douyinSchema); err != nil {
			t.Fatal(err)
		}
	}
	accounts := mustDouyin(t, s, a, "accounts/list", object{}).(object)["items"].([]object)
	if len(accounts) != 1 || accounts[0]["id"] != input.AccountID {
		t.Fatal(accounts)
	}
	_, err := douyinCall(s, a, "accounts/update", object{"id": extra, "loginStatus": "logged_in"})
	expectExchangeStatus(t, err, 409)
	if got := mustDouyin(t, s, a, "records/get", object{"id": record.ID}).(douyinRecord); got.AccountID != input.AccountID {
		t.Fatal(got)
	}
}

func TestConcurrentPlatformAccountBind(t *testing.T) {
	s, a, _ := douyinFixture(t)
	start := make(chan struct{})
	results := make(chan error, 2)
	for range 2 {
		go func() {
			<-start
			_, err := douyinCall(s, a, "accounts/bind", object{"id": id(), "platform": "channels", "loginStatus": "logged_out"})
			results <- err
		}()
	}
	close(start)
	success := 0
	for range 2 {
		if err := <-results; err == nil {
			success++
		} else {
			expectExchangeStatus(t, err, 409)
		}
	}
	if success != 1 {
		t.Fatalf("successful simultaneous binds: %d", success)
	}
}

func TestIndependentDouyinSessionsPreserveExistingAccount(t *testing.T) {
	s, a, input := douyinFixture(t)
	update := func(purpose, status string) object {
		return mustDouyin(t, s, a, "accounts/update", object{
			"id": input.AccountID, "name": "原账号", "loginStatus": status, "sessionPurpose": purpose,
		}).(object)
	}
	// A legacy account was already logged in to the Electron comment session.
	got := update("publish", "expired")
	if got["socialLoginStatus"] != "logged_in" || got["loginStatus"] != "expired" {
		t.Fatal(got)
	}
	update("publish", "logged_in")
	got = update("social", "expired")
	if got["socialLoginStatus"] != "expired" || got["loginStatus"] != "logged_in" || got["id"] != input.AccountID {
		t.Fatal(got)
	}
}

func TestDouyinIdempotencyOwnershipAndUnknownRecovery(t *testing.T) {
	s, a, input := douyinFixture(t)
	record := createdDouyin(t, s, a, input)
	replay := mustDouyin(t, s, a, "records/create", input).(object)
	if replay["created"] != false || replay["record"].(douyinRecord).ID != record.ID {
		t.Fatal("idempotency failed")
	}
	changed := input
	changed.Title = "changed"
	_, err := douyinCall(s, a, "records/create", changed)
	expectExchangeStatus(t, err, 409)
	other := a
	other.UserID = "another-owner"
	_, err = douyinCall(s, other, "records/get", object{"id": record.ID})
	expectExchangeStatus(t, err, 404)
	other = a
	other.DeviceID = "other-device"
	record.State = "submitting"
	_, err = douyinCall(s, other, "records/report", record)
	expectExchangeStatus(t, err, 409)
	mustDouyin(t, s, a, "records/report", record)
	record.State = "unknown"
	record.ErrorCode = "PUBLISH_OUTCOME_UNKNOWN"
	mustDouyin(t, s, a, "records/report", record)
	next := input
	next.RequestKey = id()
	_, err = douyinCall(s, a, "records/create", next)
	expectExchangeStatus(t, err, 409)
	result := mustDouyin(t, s, a, "records/reconcile", object{"id": record.ID, "published": false}).(douyinRecord)
	if result.ResultSource != "manual" || result.ErrorCode != "USER_CONFIRMED_NOT_PUBLISHED" {
		t.Fatal("manual resolution missing")
	}
	if replay := mustDouyin(t, s, a, "records/reconcile", object{"id": record.ID, "published": false}).(douyinRecord); replay.ID != record.ID {
		t.Fatal("manual resolution replay failed")
	}
	record.State = "accepted"
	record.ErrorCode = ""
	record.ExternalID = "123456789"
	record.URL = "https://www.douyin.com/video/123456789"
	record.ResultSource = "platform"
	_, err = douyinCall(s, a, "records/report", record)
	expectExchangeStatus(t, err, 409)
	createdDouyin(t, s, a, next)
}
func TestDouyinReviewChangedAndAccountDeviceBlocked(t *testing.T) {
	s, a, input := douyinFixture(t)
	handoffRaw, err := s.artifactExchange(t.Context(), a, "/v1/artifact-handoffs/get", []byte(`{"id":"`+input.HandoffID+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	handoff := handoffRaw.(artifactHandoff)
	mustExchange(t, s, a, "/v1/artifacts/review", object{"id": handoff.Artifact.ID, "expectedRevision": handoff.Artifact.Review.Revision, "state": "pending"})
	_, err = douyinCall(s, a, "records/create", input)
	expectExchangeStatus(t, err, 409)
}
func TestDouyinConcurrentDeviceExecutionAndHeartbeatRecovery(t *testing.T) {
	s, a, input := douyinFixture(t)
	var wg sync.WaitGroup
	var mu sync.Mutex
	created := []douyinRecord{}
	conflicts := 0
	for n := 0; n < 2; n++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			value := input
			value.RequestKey = id()
			out, err := douyinCall(s, a, "records/create", value)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				conflicts++
				return
			}
			created = append(created, out.(object)["record"].(douyinRecord))
		}()
	}
	wg.Wait()
	if len(created) != 1 || conflicts != 1 {
		t.Fatalf("concurrent starts: %d records %d conflicts", len(created), conflicts)
	}
	record := created[0]
	record.State = "submitting"
	mustDouyin(t, s, a, "records/report", record)
	if _, err := s.db.Exec(`UPDATE keagent_douyin_publish SET heartbeat_at=now()-interval '2 minutes'`); err != nil {
		t.Fatal(err)
	}
	if err := s.sweepDouyin(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := mustDouyin(t, s, a, "records/get", object{"id": record.ID}).(douyinRecord)
	if got.State != "unknown" {
		t.Fatal("submitted interruption not unknown")
	}
	record.State = "accepted"
	record.ExternalID = "123456789"
	record.URL = "https://www.douyin.com/video/123456789"
	record.ResultSource = "platform"
	mustDouyin(t, s, a, "records/report", record)
}
func TestDouyinAlertCountingAndReadOnlyAdmin(t *testing.T) {
	s, a, input := douyinFixture(t)
	for n := 0; n < 3; n++ {
		input.RequestKey = id()
		record := createdDouyin(t, s, a, input)
		record.State = "failed"
		record.ErrorCode = "EXECUTION_FAILED"
		mustDouyin(t, s, a, "records/report", record)
		mustDouyin(t, s, a, "records/report", record)
	}
	var mails int
	if err := s.db.QueryRow(`SELECT count(*) FROM keagent_douyin_mail`).Scan(&mails); err != nil || mails != 1 {
		t.Fatal("duplicate failure alert", mails, err)
	}
	input.RequestKey = id()
	record := createdDouyin(t, s, a, input)
	record.State = "failed"
	record.ErrorCode = "LOGIN_REQUIRED"
	mustDouyin(t, s, a, "records/report", record)
	input.RequestKey = id()
	record = createdDouyin(t, s, a, input)
	record.State = "submitting"
	mustDouyin(t, s, a, "records/report", record)
	record.State = "accepted"
	record.ExternalID = "123456789"
	record.URL = "https://www.douyin.com/video/123456789"
	record.ResultSource = "platform"
	mustDouyin(t, s, a, "records/report", record)
	if err := s.db.QueryRow(`SELECT count(*) FROM keagent_douyin_mail`).Scan(&mails); err != nil || mails != 2 {
		t.Fatal("recovery alert missing", mails, err)
	}
	request := httptest.NewRequest("POST", "/v1/admin/douyin/records", nil)
	_, err := s.adminDouyin(request, a, nil)
	expectExchangeStatus(t, err, 405)
	request = httptest.NewRequest("GET", "/v1/admin/douyin/records?limit=0", nil)
	_, err = s.adminDouyin(request, a, nil)
	expectExchangeStatus(t, err, 422)
}

func TestDouyinMailQueueFailureAndRetry(t *testing.T) {
	s, a, input := douyinFixture(t)
	for n := 0; n < 3; n++ {
		input.RequestKey = id()
		v := createdDouyin(t, s, a, input)
		v.State = "failed"
		v.ErrorCode = "EXECUTION_FAILED"
		mustDouyin(t, s, a, "records/report", v)
	}
	if _, err := s.db.Exec(`INSERT INTO keagent_setting(id,payload) VALUES('douyin-alerts','{"operationsEmail":"ops@example.test"}')`); err != nil {
		t.Fatal(err)
	}
	broken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer broken.Close()
	go func() {
		connection, err := broken.Accept()
		if err == nil {
			connection.Close()
		}
	}()
	t.Setenv("DOUYIN_SMTP_HOST", "127.0.0.1")
	t.Setenv("DOUYIN_SMTP_PORT", strconv.Itoa(broken.Addr().(*net.TCPAddr).Port))
	t.Setenv("DOUYIN_SMTP_FROM", "test@example.test")
	t.Setenv("DOUYIN_SMTP_TLS", "none")
	t.Setenv("DOUYIN_SMTP_USERNAME", "")
	t.Setenv("DOUYIN_SMTP_PASSWORD", "")
	if err = s.deliverDouyinMail(t.Context()); err == nil {
		t.Fatal("SMTP failure not surfaced")
	}
	var attempts int
	var delayed bool
	if err = s.db.QueryRow(`SELECT attempts,next_at>now() FROM keagent_douyin_mail`).Scan(&attempts, &delayed); err != nil || attempts != 1 || !delayed {
		t.Fatal("retry delay missing", attempts, delayed, err)
	}
	if err = s.deliverDouyinMail(t.Context()); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	messages := make(chan string, 1)
	mailErrors := make(chan error, 1)
	go serveDouyinTestSMTP(listener, messages, mailErrors)
	t.Setenv("DOUYIN_SMTP_PORT", strconv.Itoa(listener.Addr().(*net.TCPAddr).Port))
	if _, err = s.db.Exec(`UPDATE keagent_douyin_mail SET next_at=now()-interval '1 second'`); err != nil {
		t.Fatal(err)
	}
	if err = s.deliverDouyinMail(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-messages:
	case err := <-mailErrors:
		t.Fatal(err)
	case <-time.After(2 * time.Second):
		t.Fatal("mail not delivered to local SMTP fixture")
	}
	var sent bool
	if err = s.db.QueryRow(`SELECT attempts,sent_at IS NOT NULL FROM keagent_douyin_mail`).Scan(&attempts, &sent); err != nil || attempts != 2 || !sent {
		t.Fatal("delivery acknowledgment missing", attempts, sent, err)
	}
	if err = s.deliverDouyinMail(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestPublishWorkspaceAndBatchDuplicateGuard(t *testing.T) {
	s, a, input := douyinFixture(t)
	first := mustDouyin(t, s, a, "workspace", object{"status": "unpublished", "limit": 1}).(object)
	if first["total"] != float64(1) || len(rows(first["items"])) != 1 {
		t.Fatal("approved artifact missing from workspace", first)
	}
	row := obj(rows(first["items"])[0])
	if row["deviceReady"] != true || row["title"] == "" || row["script"] != nil {
		t.Fatal("incorrect or excessive workspace fields", row)
	}
	record := createdDouyin(t, s, a, input)
	record.State = "submitting"
	mustDouyin(t, s, a, "records/report", record)
	record.State, record.ResultSource, record.ExternalID = "accepted", "platform", "123456789"
	record.URL, record.Progress = "https://www.douyin.com/video/123456789", 100
	mustDouyin(t, s, a, "records/report", record)
	empty := mustDouyin(t, s, a, "workspace", object{"status": "unpublished"}).(object)
	if empty["total"] != float64(0) || obj(empty["counts"])["accepted"] != float64(1) {
		t.Fatal("status buckets should count beyond the current filter", empty)
	}
	other := a
	other.UserID = "different-owner"
	if list := mustDouyin(t, s, other, "workspace", object{}).(object); list["total"] != float64(0) {
		t.Fatal("other owner should not see this artifact", list)
	}
	input.Batch, input.RequestKey = true, id()
	_, err := douyinCall(s, a, "records/create", input)
	if fault, ok := err.(exchangeFault); !ok || fault.ErrorCode() != "ARTIFACT_ALREADY_SUBMITTED" {
		t.Fatal("batch may repeat an accepted submission", err)
	}
}

func TestAdminPublishingReport(t *testing.T) {
	s, a, input := douyinFixture(t)
	base := createdDouyin(t, s, a, input)
	if again := createdDouyin(t, s, a, input); again.ID != base.ID {
		t.Fatal("request was not idempotent")
	}
	start := "2026-11-01T00:00:00Z"
	end := "2026-11-02T00:00:00Z"
	if _, err := s.db.Exec(`UPDATE keagent_douyin_publish SET payload=payload-'platform',created_at=$1 WHERE id=$2`, start, base.ID); err != nil {
		t.Fatal(err)
	}
	var scheduledID string
	for _, c := range []struct {
		platform, state, source string
		schedule                int64
		at                      string
	}{
		{"channels", "accepted", "platform", 1794700800, start},
		{"channels", "accepted", "manual", 1794700800, start},
		{"douyin", "submitting", "", 0, start},
		{"channels", "failed", "", 0, start},
		{"douyin", "unknown", "", 0, start},
		{"channels", "canceled", "manual", 1794700800, start},
		{"douyin", "accepted", "platform", 0, end},
	} {
		v := base
		v.ID, v.Platform, v.State, v.ResultSource, v.ScheduledAt = id(), c.platform, c.state, c.source, c.schedule
		if c.state == "failed" {
			v.ErrorCode = "LOGIN_REQUIRED"
		}
		if c.source == "platform" && c.schedule != 0 {
			scheduledID = v.ID
		}
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		_, err = s.db.Exec(`INSERT INTO keagent_douyin_publish(id,owner_id,device_id,artifact_id,handoff_id,request_key,fingerprint,state,payload,created_at)
		VALUES($1,$2,$3,$4,$5,$1,'test',$6,$7,$8)`, v.ID, v.OwnerID, v.DeviceID, v.ArtifactID, v.HandoffID, v.State, raw, c.at)
		if err != nil {
			t.Fatal(err)
		}
	}
	get := func(op string) object {
		t.Helper()
		v, err := s.admin(httptest.NewRequest("GET", "/v1/admin/publishing/"+op, nil), a, nil)
		if err != nil {
			t.Fatal(err)
		}
		return v.(object)
	}
	rangeQuery := "?from=" + start + "&to=" + end
	summary := get("summary" + rangeQuery)
	states := summary["states"].(map[string]int)
	if summary["total"] != 7 || states["running"] != 2 || states["accepted"] != 1 || states["scheduled"] != 1 || states["canceled"] != 1 || states["failed"] != 1 || states["unknown"] != 1 {
		t.Fatal(summary)
	}
	groups := summary["platforms"].(map[string]map[string]int)
	if groups["channels"]["scheduled"] != 1 || groups["douyin"]["running"] != 2 {
		t.Fatal(groups)
	}
	for platform, counts := range groups {
		for state, count := range counts {
			list := get("records" + rangeQuery + "&platform=" + platform + "&state=" + state)
			if list["total"] != count || len(list["items"].([]object)) != count {
				t.Fatal(list)
			}
		}
	}
	empty := get("summary" + rangeQuery + "&ownerId=absent")
	if empty["total"] != 0 || len(empty["platforms"].(map[string]map[string]int)) != 2 {
		t.Fatal(empty)
	}
	detail := get("detail?id=" + scheduledID)
	if detail["platform"] != "channels" || detail["reportState"] != "scheduled" || detail["scheduledAt"] != int64(1794700800) || detail["title"] != nil {
		t.Fatal(detail)
	}
	if legacy := get("detail?id=" + base.ID); legacy["platform"] != "douyin" {
		t.Fatal(legacy)
	}
}
func TestDouyinConfirmedPreSubmitFailure(t *testing.T) {
	prior := douyinRecord{State: "submitting"}
	prior.Platform = "douyin"
	for _, code := range []string{"DESKTOP_ACK_TIMEOUT", "PUBLISH_TEXT_MISMATCH", "SCHEDULE_TIME_MISMATCH", "PUBLISH_CLICK_TIMEOUT"} {
		next := prior
		next.State, next.ErrorCode = "failed", code
		if got := douyinTransition(prior, next); got != (code != "PUBLISH_CLICK_TIMEOUT") {
			t.Fatalf("unexpected failed transition for %s: %t", code, got)
		}
	}
}
