package main

import (
	"net/url"
	"testing"
)

func TestUsageCostOverview(t *testing.T) {
	s := adminCreditServer(t)
	_, err := s.db.Exec(voiceSchema + `
INSERT INTO keagent_voice VALUES ('voice-a','u1','request-a','','{}',true);
INSERT INTO keagent_credit_ledger(id,owner_id,kind,amount,op,ref_id,metadata,created_at)
SELECT id,'u1',kind,0,op,ref,jsonb_build_object('spent',spent),'2026-12-02 16:00Z'
FROM (VALUES ('cap-a','capture','video_produce','video',40),('cap-b','capture','video_produce','video',60),
 ('hold','hold','video_produce','video',100),('rel','release','video_produce','video',100),
 ('cap-c','capture','voice_clone','request-a',30)) v(id,kind,op,ref,spent);
INSERT INTO keagent_provider_usage(id,owner_id,operation,task_id,batch_id,business_ref,provider,model,provider_ref,status,usage_source,unit,cost_micros,created_at)
SELECT id,owner,op,task,'','','test','model','','succeeded','provider','requests',cost,at::timestamptz FROM (VALUES
 ('api-a','u1','script_vision','video',1200,'2026-12-02 15:59Z'),
 ('api-b','u1','tts','video',NULL,'2026-12-02 16:00Z'),
 ('api-c','u2','tts','video',40000,'2026-12-03 02:00Z'),
 ('api-d','u1','voice_clone','voice-a',0,'2026-12-03 02:00Z'),
 ('api-e','u1','script_vision','',3000,'2026-12-03 02:00Z'),
 ('api-f','u1','voice_preview','voice-a',500,'2026-12-03 02:00Z')
) v(id,owner,op,task,cost,at);`)
	if err != nil {
		t.Fatal(err)
	}
	q := url.Values{"from": {"2026-12-02"}, "to": {"2026-12-03"}}
	get := func() object {
		t.Helper()
		v, err := s.usageCostOverview(t.Context(), q)
		if err != nil {
			t.Fatal(err)
		}
		return obj(v)
	}
	report := get()
	if report["total"] != 5 {
		t.Fatalf("task groups: %#v", report)
	}
	days := report["daily"].([]usageCostRow)
	if len(days) != 2 || days[0].Day != "2026-12-03" || days[0].Spent != 130 || days[0].Calls != 5 || days[0].Unpriced != 1 || *days[0].CostMicros != 43500 || days[1].Spent != 0 || *days[1].CostMicros != 1200 {
		t.Fatalf("daily: %#v", days)
	}
	q.Set("ownerId", "u1")
	q.Set("business", "video_produce")
	q.Set("taskId", "video")
	rs := get()["tasks"].([]usageCostRow)
	if len(rs) != 1 || rs[0].Spent != 100 || rs[0].Calls != 2 || rs[0].Unpriced != 1 || *rs[0].CostMicros != 1200 {
		t.Fatalf("video: %#v", rs)
	}
	q.Set("business", "voice_clone")
	q.Set("taskId", "voice-a")
	rs = get()["tasks"].([]usageCostRow)
	if len(rs) != 1 || rs[0].Spent != 30 || rs[0].Calls != 1 || rs[0].Unpriced != 0 || *rs[0].CostMicros != 0 {
		t.Fatalf("clone: %#v", rs)
	}
	detail, err := s.providerUsageReport(t.Context(), q)
	if err != nil || obj(detail)["total"] != int64(1) {
		t.Fatalf("filtered drilldown: %v %v", detail, err)
	}
	q.Set("page", "2")
	report = get()
	if report["total"] != 1 || len(report["tasks"].([]usageCostRow)) != 0 || len(report["daily"].([]usageCostRow)) != 1 {
		t.Fatalf("pagination: %#v", report)
	}
}
