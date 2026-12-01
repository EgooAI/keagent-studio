package main

import (
	"context"
	"net/url"
	"strings"
	"time"
)

// Date pickers submit civil dates. Keep fully specified timestamps and the exclusive end bound.
func orderDateBoundary(value string) (string, error) {
	if len(value) != len(time.DateOnly) {
		return value, nil
	}
	at, err := time.ParseInLocation(time.DateOnly, value, time.FixedZone("Asia/Shanghai", 8*60*60))
	if err != nil {
		return "", fail(422, "订单筛选日期无效")
	}
	return at.Format(time.RFC3339), nil
}

func (s *server) channelOrders(ctx context.Context, q url.Values) ([]channelRow, error) {
	from, err := orderDateBoundary(q.Get("from"))
	if err != nil {
		return nil, err
	}
	to, err := orderDateBoundary(q.Get("to"))
	if err != nil {
		return nil, err
	}
	return channelList(ctx, s.db, `SELECT * FROM (
  SELECT o.*, CASE o.target_type
   WHEN 'user' THEN coalesce(nullif(concat_ws(' · ',nullif(u.name,''),nullif(u.email,'')),''),'未知用户')
   WHEN 'store' THEN coalesce(nullif(s.name,''),'未知门店')
   WHEN 'partner' THEN coalesce(nullif(p.display_name,''),nullif(pu.name,''),'未知合作方')
  END target_name
  FROM keagent_order o
  LEFT JOIN "user" u ON o.target_type='user' AND u.id=o.target_id
  LEFT JOIN keagent_store s ON o.target_type='store' AND s.id=o.target_id
  LEFT JOIN keagent_partner p ON o.target_type='partner' AND p.id=o.target_id
  LEFT JOIN "user" pu ON pu.id=p.user_id
  WHERE ($1='' OR o.order_type=$1) AND ($2='' OR o.status=$2) AND ($3='' OR o.target_id=$3)
    AND (nullif($4,'') IS NULL OR o.activated_at>=nullif($4,'')::timestamptz)
    AND (nullif($5,'') IS NULL OR o.activated_at<nullif($5,'')::timestamptz)
 ) named WHERE $6='' OR strpos(lower(target_name),lower($6))>0 OR strpos(lower(target_id),lower($6))>0 OR strpos(lower(pay_note),lower($6))>0
 ORDER BY activated_at DESC,id`, q.Get("orderType"), q.Get("status"), q.Get("targetId"), from, to, strings.TrimSpace(q.Get("q")))
}

const commissionNameColumns = `e.*,coalesce(nullif(b.name,''),'未知收款人') beneficiary_name,
 coalesce(s.name,'') store_name,coalesce(src.name,'') source_user_name`
const commissionNamesFrom = ` FROM keagent_commission_event e
 LEFT JOIN "user" b ON b.id=e.beneficiary_user_id
 LEFT JOIN keagent_store s ON s.id=e.store_id`
const commissionSourceJoin = ` LEFT JOIN "user" src ON src.id=e.source_user_id`

// Historical events stay visible to their beneficiary. Current names are resolved only within the active view.
const portalCommissionNamesFrom = commissionNamesFrom + " AND " + scopeStore + commissionSourceJoin + ` AND
 (src.id=$1 OR EXISTS (SELECT 1 FROM keagent_account_profile p WHERE p.user_id=src.id AND
  ((p.plan_type='enterprise' AND p.store_id=s.id) OR (p.plan_type='personal' AND e.store_id='' AND $2='bd' AND EXISTS
   (SELECT 1 FROM keagent_partner k WHERE k.id=p.bd_id AND k.partner_type='bd' AND k.status='active' AND k.user_id=$1)))))`
