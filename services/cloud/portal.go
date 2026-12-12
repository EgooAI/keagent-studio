package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
)

// Keep database integers exact while translating the PostgreSQL row to the shared wire format.
// Fen amounts travel as decimal strings so browser clients can construct BigInt losslessly.
func channelFields(raw []byte) (map[string]json.RawMessage, error) {
	var row map[string]json.RawMessage
	if err := json.Unmarshal(raw, &row); err != nil {
		return nil, err
	}
	out := map[string]json.RawMessage{}
	for key, v := range row {
		parts := strings.Split(key, "_")
		name := parts[0]
		for _, p := range parts[1:] {
			if len(p) > 0 {
				name += strings.ToUpper(p[:1]) + p[1:]
			}
		}
		if strings.HasSuffix(name, "Fen") && string(v) != "null" {
			v = mustJSON(string(v))
		}
		out[name] = v
	}
	return out, nil
}

type channelRow = map[string]json.RawMessage

type channelQuerier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func channelList(ctx context.Context, db channelQuerier, query string, args ...any) ([]channelRow, error) {
	rr, err := db.QueryContext(ctx, "SELECT to_jsonb(t) FROM ("+query+") t", args...)
	if err != nil {
		return nil, err
	}
	defer rr.Close()
	result := []channelRow{}
	for rr.Next() {
		var raw []byte
		if err = rr.Scan(&raw); err != nil {
			return nil, err
		}
		row, err := channelFields(raw)
		if err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rr.Err()
}

const commercialStores = `SELECT s.*,coalesce(nullif(s.monthly_target,0),(SELECT (payload->>'storeMonthlyTarget')::int FROM keagent_setting WHERE id='channel_policy'),600) output_target,
 (SELECT coalesce(sum(remaining),0) FROM keagent_credit_lot WHERE owner_id='pool:'||s.id) pool_available,
 (SELECT coalesce(sum(held),0) FROM keagent_credit_lot WHERE owner_id='pool:'||s.id) pool_held,coalesce(nullif(rq.city_name,''),s.city_code) city_name,stats.seats_used,stats.produced_7,stats.produced_30,stats.produced_this_month,stats.published_7,stats.published_30,coalesce(topup.month_topup_fen,0) month_topup_fen FROM keagent_store s
 LEFT JOIN keagent_region_quota rq ON rq.city_code=s.city_code
 CROSS JOIN LATERAL (SELECT count(*) FILTER(WHERE NOT (p.user_id=s.owner_user_id AND coalesce((SELECT payload->>'ownerFreeSeat' FROM keagent_setting WHERE id='channel_policy'),'0')='1')) seats_used,
 COALESCE(sum(v.last_week),0) produced_7,COALESCE(sum(v.last_month),0) produced_30,COALESCE(sum(v.this_month),0) produced_this_month,
 COALESCE(sum(d.last_week),0) published_7,COALESCE(sum(d.last_month),0) published_30 FROM keagent_account_profile p
 CROSS JOIN LATERAL(SELECT count(*) FILTER(WHERE (payload->>'createdAt')::timestamptz>=now()-interval '7 days') AS last_week,count(*) FILTER(WHERE (payload->>'createdAt')::timestamptz>=now()-interval '30 days') AS last_month, count(*) FILTER(WHERE (payload->>'createdAt')::timestamptz>=date_trunc('month',now(),'Asia/Shanghai')) this_month FROM keagent_video_artifact WHERE owner_id=p.user_id AND (payload->>'createdAt')::timestamptz BETWEEN least(now()-interval '30 days',date_trunc('month',now(),'Asia/Shanghai')) AND now())v
 CROSS JOIN LATERAL(SELECT count(*) FILTER(WHERE created_at>=now()-interval '7 days') AS last_week,count(*) AS last_month FROM keagent_douyin_publish WHERE owner_id=p.user_id AND state='accepted' AND created_at>=now()-interval '30 days')d
 WHERE p.store_id=s.id AND p.plan_type='enterprise')stats
 LEFT JOIN LATERAL (SELECT coalesce(sum(o.amount_fen),0) month_topup_fen FROM keagent_order o WHERE o.status='activated' AND o.order_type IN ('credit_topup','store_topup') AND o.metadata->>'storeId'=s.id AND to_char(o.activated_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM')=` + billingMonthSQL + `)topup ON true`
const scopeStore = `(($2='store_owner' AND s.owner_user_id=$1 AND s.status='active' AND (s.expires_at IS NULL OR s.expires_at>now()) AND (s.owner_expires_at IS NULL OR s.owner_expires_at>now())) OR EXISTS(SELECT 1 FROM keagent_partner k WHERE k.user_id=$1 AND k.status='active' AND (k.expires_at IS NULL OR k.expires_at>now()) AND k.partner_type=$2 AND k.id=CASE $2 WHEN 'agent' THEN s.agent_id WHEN 'bd' THEN s.bd_id END))`

func (s *server) channelRead(ctx context.Context, path string, q url.Values) (any, error) {
	switch path {
	case "channel/offers":
		return offers(ctx, s.db)
	case "channel/quote":
		return readQuote(ctx, s.db, q.Get("user"), q.Get("store"), q.Get("fen"))
	case "channel/terms":
		return channelList(ctx, s.db, termList)
	case "channel/history":
		return channelList(ctx, s.db, `SELECT a.id,a.action,coalesce(nullif(u.name,''),a.actor_id) operator,a.metadata,a.created_at FROM keagent_audit a LEFT JOIN "user" u ON u.id=a.actor_id WHERE a.action IN ('channel.POST.channel/policy','credit.pricing.update','channel.POST.channel/offers','credit.welcome.update') ORDER BY a.created_at DESC LIMIT 200`)
	case "channel/policy":
		return loadChannelPolicy(ctx, s.db)
	case "regions":
		return channelList(ctx, s.db, `SELECT r.*,active_agents,max_agents-active_agents remaining_slots FROM keagent_region_quota r CROSS JOIN LATERAL(SELECT count(*) active_agents FROM keagent_partner WHERE city_code=r.city_code AND partner_type='agent' AND status='active' AND (expires_at IS NULL OR expires_at>now()))n ORDER BY city_name`)
	case "partners":
		return channelList(ctx, s.db, `SELECT * FROM keagent_partner ORDER BY created_at DESC`)
	case "stores":
		return channelList(ctx, s.db, commercialStores+" ORDER BY s.created_at DESC")
	case "accounts":
		return channelList(ctx, s.db, `SELECT u.id user_id,coalesce(u.name,'') name,coalesce(`+loginContactSQL("u")+`,'') email,
 coalesce(u.role,'user') role,coalesce(u.banned,false) banned,
 coalesce(p.plan_type,'personal') plan_type,coalesce(p.open_grant_done,false) open_grant_done,
 coalesce(p.store_id,'') store_id,coalesce(s.name,'') store_name,
 coalesce(p.agent_id,'') agent_id,coalesce(p.bd_id,'') bd_id,
 coalesce(nullif(bdp.display_name,''),coalesce(bdu.name,'')) bd_name,
 coalesce(p.referrer_user_id,'') referrer_user_id,p.expires_at,p.expiry_mode,s.expires_at store_until,p.created_at,
 coalesce(bal.purchased,0) purchased,coalesce(bal.granted,0) granted,
 EXISTS(SELECT 1 FROM keagent_store os WHERE os.owner_user_id=u.id) is_store_owner,
 EXISTS(SELECT 1 FROM keagent_partner kp WHERE kp.user_id=u.id AND kp.partner_type='agent' AND kp.status='active' AND (kp.expires_at IS NULL OR kp.expires_at>now())) is_agent,
 EXISTS(SELECT 1 FROM keagent_partner kp WHERE kp.user_id=u.id AND kp.partner_type='bd' AND kp.status='active' AND (kp.expires_at IS NULL OR kp.expires_at>now())) is_bd
 FROM "user" u
 LEFT JOIN keagent_account_profile p ON p.user_id=u.id
 LEFT JOIN keagent_store s ON s.id=p.store_id
 LEFT JOIN keagent_partner bdp ON bdp.id=p.bd_id
 LEFT JOIN "user" bdu ON bdu.id=bdp.user_id
 LEFT JOIN LATERAL(SELECT sum(remaining) FILTER(WHERE kind='purchased') purchased,sum(remaining) FILTER(WHERE kind='granted' AND expires_at>now()) granted FROM keagent_credit_lot WHERE owner_id=u.id) bal ON true
 WHERE to_jsonb(u)->>'keagent_archived_at' IS NULL ORDER BY u.name,u.id`)
	case "orders":
		return s.channelOrders(ctx, q)
	case "commissions":
		return s.commissions(ctx, q, q.Get("beneficiaryUserId"), q.Get("beneficiaryRole"), false)
	}
	return nil, fail(404, "页面不存在")
}
func (s *server) commissions(ctx context.Context, q url.Values, user, role string, portal bool) (any, error) {
	from := commissionNamesFrom + commissionSourceJoin
	if portal {
		from = portalCommissionNamesFrom
	}
	rows, err := channelList(ctx, s.db, `SELECT `+commissionNameColumns+`,sum(e.amount_fen) OVER() total_fen`+from+` WHERE ($1='' OR beneficiary_user_id=$1) AND ($2='' OR beneficiary_role=$2) AND ($3='' OR billing_month=$3) AND ($4='' OR event_type=$4) AND ($5='' OR e.store_id=$5) ORDER BY e.created_at DESC,e.id`, user, role, q.Get("billingMonth"), q.Get("eventType"), q.Get("storeId"))
	if err != nil {
		return nil, err
	}
	var total json.RawMessage = mustJSON("0")
	if len(rows) > 0 {
		total = rows[0]["totalFen"]
	}
	return object{"items": rows, "totalFen": total}, nil
}

type PortalMe struct {
	ManagedStores []channelRow `json:"managedStores,omitempty"`
	IsAdmin       bool         `json:"isAdmin"`
	Roles         []string     `json:"roles"`
	Agent         channelRow   `json:"agent"`
	BD            channelRow   `json:"bd"`
	OwnedStores   []channelRow `json:"ownedStores"`
}

func (s *server) portalMe(ctx context.Context, a actor) (PortalMe, error) {
	me := PortalMe{IsAdmin: strings.Contains(","+a.Role+",", ",admin,"), Roles: []string{}}
	stores, err := channelList(ctx, s.db, `SELECT id,name,seat_limit,expires_at FROM keagent_store WHERE owner_user_id=$1 AND status='active' AND (expires_at IS NULL OR expires_at>now()) AND (owner_expires_at IS NULL OR owner_expires_at>now()) ORDER BY name`, a.UserID)
	if err != nil {
		return me, err
	}
	me.ManagedStores, err = channelList(ctx, s.db, "SELECT s.id,s.name FROM keagent_store_manager m JOIN keagent_store s ON s.id=m.store_id WHERE m.user_id=$1 AND s.status='active' AND (s.expires_at IS NULL OR s.expires_at>now()) ORDER BY s.name", a.UserID)
	if err != nil {
		return me, err
	}
	me.OwnedStores = stores
	if len(stores) > 0 {
		me.Roles = append(me.Roles, "store_owner")
	}
	partners, err := channelList(ctx, s.db, `SELECT * FROM keagent_partner WHERE user_id=$1 AND status='active' AND (expires_at IS NULL OR expires_at>now()) ORDER BY partner_type`, a.UserID)
	if err != nil {
		return me, err
	}
	for _, p := range partners {
		var role string
		if err = json.Unmarshal(p["partnerType"], &role); err != nil {
			return me, err
		}
		me.Roles = append(me.Roles, role)
		if role == "agent" {
			me.Agent = p
		} else {
			me.BD = p
		}
	}
	return me, nil
}
func (s *server) portal(r *http.Request, a actor) (any, error) {
	if r.Method != "GET" {
		return nil, fail(405, "合作方后台仅支持查看")
	}
	ctx := r.Context()
	q := r.URL.Query()
	path := strings.TrimPrefix(r.URL.Path, "/v1/portal/")
	me, err := s.portalMe(ctx, a)
	if err != nil {
		return nil, err
	}
	if path == "me" {
		return me, nil
	}
	view := q.Get("view")
	if path == "store-members" && view == "" {
		for _, v := range me.Roles {
			if v != "bd" {
				var ok bool
				err = s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM keagent_store s WHERE "+scopeStore+" AND s.id=$3)", a.UserID, v, q.Get("storeId")).Scan(&ok)
				if err != nil {
					return nil, err
				}
				if ok {
					view = v
					break
				}
			}
		}
	}
	allowed := false
	for _, v := range me.Roles {
		if v == view {
			allowed = true
		}
	}
	if !allowed {
		return nil, fail(403, "无权查看该视角")
	}
	if other := q.Get("beneficiaryUserId"); other != "" && other != a.UserID {
		return nil, fail(403, "无权查看他人分润")
	}
	switch path {
	case "stores":
		return channelList(ctx, s.db, "SELECT id,name,city_code,city_name,output_target,seat_limit,seats_used,status,expires_at,produced_7,produced_30,produced_this_month,published_7,published_30,month_topup_fen FROM ("+commercialStores+" WHERE "+scopeStore+") visible ORDER BY name", a.UserID, view)
	case "developments":
		if view != "bd" {
			return nil, fail(403, "无权查看招商拓展清单")
		}
		return channelList(ctx, s.db, `WITH manager AS(SELECT id FROM keagent_partner WHERE user_id=$1 AND partner_type='bd' AND status='active')
 SELECT k.id,'agent' kind,coalesce(nullif(k.display_name,''),u.name) name,k.joined_at created_at FROM keagent_partner k JOIN manager m ON k.parent_bd_id=m.id JOIN "user" u ON u.id=k.user_id
 UNION ALL SELECT s.id,'store',s.name,s.created_at FROM keagent_store s JOIN manager m ON s.bd_id=m.id
 UNION ALL SELECT p.user_id,'personal',u.name,p.created_at FROM keagent_account_profile p JOIN manager m ON m.id=p.bd_id JOIN "user" u ON u.id=p.user_id WHERE p.plan_type='personal' ORDER BY created_at DESC`, a.UserID)
	case "store-members":
		var store string
		err = s.db.QueryRowContext(ctx, "SELECT s.id FROM keagent_store s WHERE "+scopeStore+" AND s.id=$3 AND $2 IN ('store_owner','agent')", a.UserID, view, q.Get("storeId")).Scan(&store)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fail(403, "无权查看该门店")
		}
		if err != nil {
			return nil, err
		}
		return channelList(ctx, s.db, `SELECT p.user_id,u.name,`+loginContactSQL("u")+` email,p.expires_at,(p.user_id=s.owner_user_id) is_owner,coalesce(b.purchased,0) purchased,coalesce(b.granted,0) granted,
  (SELECT count(*) FROM keagent_video_artifact WHERE owner_id=p.user_id) produced,
  (SELECT count(*) FROM keagent_video_artifact WHERE owner_id=p.user_id AND (payload->>'createdAt')::timestamptz>=date_trunc('month',now(),'Asia/Shanghai')) produced_this_month,
  (SELECT count(*) FROM keagent_douyin_publish WHERE owner_id=p.user_id AND state='accepted') published,
  (SELECT max(seen_at) FROM keagent_device WHERE owner_id=p.user_id) last_active_at
  FROM keagent_account_profile p JOIN "user" u ON u.id=p.user_id JOIN keagent_store s ON s.id=p.store_id
  LEFT JOIN LATERAL(SELECT sum(remaining) FILTER(WHERE kind='purchased') purchased,sum(remaining) FILTER(WHERE kind='granted' AND expires_at>now()) granted FROM keagent_credit_lot WHERE owner_id=p.user_id)b ON true
  WHERE `+scopeStore+` AND p.store_id=$3 AND p.plan_type='enterprise' ORDER BY (p.user_id=s.owner_user_id) DESC,u.name`, a.UserID, view, store)
	case "commissions":
		return s.commissions(ctx, q, a.UserID, view, true)
	case "settlements":
		return channelList(ctx, s.db, `SELECT i.*, b.status batch_status FROM keagent_settlement_item i JOIN keagent_settlement_batch b ON b.id=i.batch_id WHERE i.beneficiary_user_id=$1 AND i.beneficiary_role=$2 ORDER BY i.billing_month DESC`, a.UserID, view)
	case "overview":
		rows, err := channelList(ctx, s.db, `WITH stores AS (`+commercialStores+" WHERE "+scopeStore+`),
  bd_partner AS (SELECT id FROM keagent_partner WHERE user_id=$1 AND partner_type='bd' AND status='active')
  SELECT count(*) store_count,
  coalesce(sum(seats_used),0) account_count,
  coalesce(sum(produced_7),0) produced_7,
  coalesce(sum(produced_30),0) produced_30,
  coalesce(sum(produced_this_month),0) produced_this_month,
  coalesce(sum(published_7),0) published_7,
  coalesce(sum(published_30),0) published_30,
  count(*) FILTER(WHERE produced_7=0) zero_output_stores_7d,
  (SELECT coalesce(sum(amount_fen),0) FROM keagent_order o WHERE status='activated' AND order_type='credit_topup' AND (CASE $2 WHEN 'store_owner' THEN metadata->>'ownerUserId'=$1 ELSE EXISTS (SELECT 1 FROM keagent_partner k WHERE k.user_id=$1 AND k.status='active' AND (k.expires_at IS NULL OR k.expires_at>now()) AND k.partner_type=$2 AND k.id=o.metadata->>(CASE $2 WHEN 'bd' THEN 'bdId' ELSE 'agentId' END)) END) AND to_char(activated_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM')=`+billingMonthSQL+`) month_topup_fen,
  (SELECT coalesce(sum(amount_fen),0) FROM keagent_commission_event WHERE beneficiary_user_id=$1 AND beneficiary_role=$2 AND billing_month=`+billingMonthSQL+`) month_commission_fen,
  (SELECT coalesce(sum(amount_fen),0) FROM keagent_commission_event WHERE beneficiary_user_id=$1 AND beneficiary_role=$2 AND billing_month=`+billingMonthSQL+` AND event_type IN ('agent_tier_bonus','bd_signup_bonus')) month_signup_bonus_fen,
  (SELECT coalesce(sum(amount_fen),0) FROM keagent_commission_event WHERE beneficiary_user_id=$1 AND beneficiary_role=$2 AND billing_month=`+billingMonthSQL+` AND event_type IN ('video_rev_share','topup_rev_share')) month_rev_share_fen,
  (SELECT count(*) FROM keagent_commission_event WHERE beneficiary_user_id=$1 AND beneficiary_role=$2 AND billing_month=`+billingMonthSQL+` AND event_type='video_rev_share') month_paid_videos,
  (SELECT coalesce(sum(amount_fen),0) FROM keagent_commission_event WHERE beneficiary_user_id=$1 AND beneficiary_role=$2 AND settlement_item_id='') unsettled_commission_fen,
  (SELECT coalesce(sum(net_fen),0) FROM keagent_settlement_item WHERE beneficiary_user_id=$1 AND beneficiary_role=$2 AND payout_status='pending') pending_payout_fen,
  (SELECT coalesce(sum(net_fen),0) FROM keagent_settlement_item WHERE beneficiary_user_id=$1 AND beneficiary_role=$2 AND payout_status='paid') paid_fen,
  (SELECT count(*) FROM keagent_commission_event e JOIN keagent_order o ON o.id=e.order_id WHERE beneficiary_user_id=$1 AND beneficiary_role=$2 AND event_type='agent_tier_bonus' AND o.status='activated' AND billing_month=`+billingMonthSQL+`) tier_stores,
  coalesce((SELECT (payload->>'agentTierThreshold')::int FROM keagent_setting WHERE id='channel_policy'),5) tier_threshold,
  (SELECT count(*) FROM keagent_partner k JOIN bd_partner m ON k.parent_bd_id=m.id WHERE k.partner_type='agent') bd_agent_count,
  (SELECT count(*) FROM keagent_store st JOIN bd_partner m ON st.bd_id=m.id) bd_store_count,
  (SELECT count(*) FROM keagent_account_profile pr JOIN bd_partner m ON pr.bd_id=m.id WHERE pr.plan_type='personal') bd_personal_count
  FROM stores`, a.UserID, view)
		if err != nil {
			return nil, err
		}
		return rows[0], nil
	}
	return nil, fail(404, "页面不存在")
}
