package main

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
)

func TestAnnouncementVisibilityAndRead(t *testing.T) {
	s := commercialFixture(t)
	const key = "93561ab0-786e-4995-9b58-59785ff2596b"
	chWrite(t, s, "POST", "announcements", object{"action": "save", "id": key, "title": "测试标题", "body": "正文", "audience": "user", "targetId": "u1", "days": 1})
	get := func(user string, want int, read bool) {
		t.Helper()
		v, err := s.userAnnouncements(httptest.NewRequest("GET", "/v1/announcements", nil), actor{UserID: user}, nil)
		if err != nil {
			t.Fatal(err)
		}
		rows := v.([]channelRow)
		if len(rows) != want || want > 0 && string(rows[0]["read"]) != map[bool]string{true: "true", false: "false"}[read] {
			t.Fatal("unexpected inbox", rows)
		}
	}
	mark := func(user string) error {
		b, _ := json.Marshal(object{"id": key})
		_, err := s.userAnnouncements(httptest.NewRequest("POST", "/v1/announcements/read", nil), actor{UserID: user}, b)
		return err
	}
	get("u1", 0, false)
	act := func(action string, rev int) error {
		_, e := adminCall(t, s, actor{UserID: "super", Role: "admin"}, "POST", "/v1/admin/announcements", object{"action": action, "revision": rev, "id": key})
		return e
	}
	if err := act("publish", 1); err != nil {
		t.Fatal(err)
	}
	get("u1", 1, false)
	get("u2", 0, false)
	if mark("u2") == nil {
		t.Fatal("receipt accepted for another audience")
	}
	for range 2 {
		if err := mark("u1"); err != nil {
			t.Fatal(err)
		}
	}
	get("u1", 1, true)
	if act("withdraw", 1) == nil {
		t.Fatal("accepted stale revision")
	}
	// Recently expired notices (within 30 days) remain visible in history with expired=true, but cannot popup.
	if _, err := s.db.Exec("UPDATE keagent_announcement SET expires_at=now()-interval '1 minute' WHERE id=$1", key); err != nil {
		t.Fatal(err)
	}
	v, err := s.userAnnouncements(httptest.NewRequest("GET", "/v1/announcements", nil), actor{UserID: "u1"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	rows := v.([]channelRow)
	if len(rows) != 1 || string(rows[0]["expired"]) != "true" {
		t.Fatalf("expected recently expired notice in history, got %v", rows)
	}
	popupBody, _ := json.Marshal(object{"id": key})
	popped, err := s.userAnnouncements(httptest.NewRequest("POST", "/v1/announcements/popup", nil), actor{UserID: "u1"}, popupBody)
	if err != nil || popped.(object)["show"] != false {
		t.Fatalf("expired notice should not popup: %v %v", popped, err)
	}
	// Notices expired more than 30 days ago drop out of history.
	if _, err := s.db.Exec("UPDATE keagent_announcement SET expires_at=now()-interval '31 days' WHERE id=$1", key); err != nil {
		t.Fatal(err)
	}
	get("u1", 0, false)
	if err := act("withdraw", 2); err != nil {
		t.Fatal(err)
	}
	if mark("u1") == nil {
		t.Fatal("acknowledged withdrawn announcement")
	}
}

func TestAnnouncementMarkAllRead(t *testing.T) {
	s := commercialFixture(t)
	ids := []string{"11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"}
	for _, id := range ids {
		chWrite(t, s, "POST", "announcements", object{"action": "save", "id": id, "title": "批量已读", "body": "正文", "audience": "all", "days": 7})
		chWrite(t, s, "POST", "announcements", object{"action": "publish", "id": id, "revision": 1})
	}
	body, _ := json.Marshal(object{"all": true})
	if _, err := s.userAnnouncements(httptest.NewRequest("POST", "/v1/announcements/read", nil), actor{UserID: "u1"}, body); err != nil {
		t.Fatal(err)
	}
	v, err := s.userAnnouncements(httptest.NewRequest("GET", "/v1/announcements", nil), actor{UserID: "u1"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	rows := v.([]channelRow)
	if len(rows) != 2 || string(rows[0]["read"]) != "true" || string(rows[1]["read"]) != "true" {
		t.Fatalf("expected all notices marked read: %v", rows)
	}
}

func TestAnnouncementStatsDistinctViews(t *testing.T) {
	s := commercialFixture(t)
	const id = "38e946d6-9b95-4a01-badd-c566d2585882"
	chWrite(t, s, "POST", "announcements", object{"action": "save", "id": id, "title": "统计", "body": "详情", "audience": "all", "days": 7})
	chWrite(t, s, "POST", "announcements", object{"action": "publish", "id": id, "revision": 1})
	call := func(user string, params object) {
		t.Helper()
		params["id"] = id
		b, _ := json.Marshal(params)
		_, err := s.userAnnouncements(httptest.NewRequest("POST", "/v1/announcements/read", nil), actor{UserID: user}, b)
		if err != nil {
			t.Fatal(err)
		}
	}
	auto := object{"source": "auto", "eventId": "99795363-3e7a-4557-a230-6da08ea74015"}
	call("u1", auto)
	call("u1", auto)
	call("u1", object{"source": "manual", "eventId": "8dd77a85-6671-4d19-b812-bc6866b266f4"})
	call("u1", object{"muted": true})
	call("u2", object{}) // Previous clients reported only their first read.
	v, err := s.announcementStats(t.Context(), url.Values{"id": {id}, "status": {"muted"}, "search": {"u1@example"}})
	if err != nil {
		t.Fatal(err)
	}
	report := v.(object)
	totals := report["totals"].(channelRow)
	for k, want := range map[string]string{"readers": "2", "targetRead": "2", "manual": "1", "auto": "1", "muted": "1"} {
		if string(totals[k]) != want {
			t.Errorf("unexpected %s: %s", k, totals[k])
		}
	}
	days := report["daily"].([]channelRow)
	if len(days) != 7 || string(days[0]["viewers"]) != "1" || string(days[0]["newReaders"]) != "2" {
		t.Fatal(days)
	}
	people := report["items"].([]channelRow)
	if report["total"] != 1 || len(people) != 1 || string(people[0]["userId"]) != "\"u1\"" {
		t.Fatal(people)
	}
}

func TestAnnouncementPopupQuotaAndPreference(t *testing.T) {
	s := commercialFixture(t)
	ids := []string{"c87358ce-80e9-4ffa-a717-65b04f54c773", "41d7bf11-fca4-452f-9f00-e7f1a7d92785"}
	for _, id := range ids {
		chWrite(t, s, "POST", "announcements", object{"action": "save", "id": id, "title": "提醒", "body": "正文", "audience": "all", "days": 1})
		chWrite(t, s, "POST", "announcements", object{"action": "publish", "id": id, "revision": 1})
	}
	call := func(user, op, id string, muted *bool) (object, error) {
		b, _ := json.Marshal(object{"id": id, "muted": muted})
		v, e := s.userAnnouncements(httptest.NewRequest("POST", "/v1/announcements/"+op, nil), actor{UserID: user}, b)
		if e != nil {
			return nil, e
		}
		return v.(object), nil
	}
	check := func(user, id string, want bool) {
		t.Helper()
		v, e := call(user, "popup", id, nil)
		if e != nil || v["show"] != want {
			t.Fatalf("popup: %v %v", v, e)
		}
	}
	mute := true
	if _, e := call("u1", "read", ids[0], &mute); e != nil {
		t.Fatal(e)
	}
	if _, e := call("u1", "read", ids[0], nil); e != nil {
		t.Fatal(e)
	}
	check("u1", ids[0], false)
	check("u2", ids[0], true)
	mute = false
	if _, e := call("u1", "read", ids[0], &mute); e != nil {
		t.Fatal(e)
	}
	var wg sync.WaitGroup
	shown := make(chan bool, 12)
	for i := 0; i < cap(shown); i++ {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			v, e := call("u1", "popup", id, nil)
			if e != nil {
				t.Error(e)
				return
			}
			shown <- v["show"].(bool)
		}(ids[i%2])
	}
	wg.Wait()
	close(shown)
	count := 0
	for ok := range shown {
		if ok {
			count++
		}
	}
	if count != 5 {
		t.Fatalf("got %d popups", count)
	}
	check("u1", ids[1], false)
	if _, e := s.db.Exec("UPDATE keagent_announcement_popup_day SET day=day-1 WHERE user_id='u1'"); e != nil {
		t.Fatal(e)
	}
	check("u1", ids[1], true)
}
