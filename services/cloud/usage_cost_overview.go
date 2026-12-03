package main

import (
	"context"
	"net/url"
	"strconv"
	"strings"
)

const costBusinessSQL = `CASE WHEN operation IN ('video_produce','script','script_narration','script_vision','legacy_script','tts','opening')
         THEN 'video_produce' ELSE operation END`

type usageCostRow struct {
	Day        string `json:"day,omitempty"`
	OwnerID    string `json:"ownerId,omitempty"`
	OwnerName  string `json:"ownerName,omitempty"`
	TaskID     string `json:"taskId,omitempty"`
	Business   string `json:"business,omitempty"`
	Spent      int64  `json:"spent"`
	Calls      int64  `json:"calls"`
	Unpriced   int64  `json:"unpriced"`
	CostMicros *int64 `json:"costMicros"`
}

func (s *server) usageCostOverview(ctx context.Context, query url.Values) (any, error) {
	start, end, err := providerUsageDateRange(query)
	if err != nil {
		return nil, err
	}
	page := 1
	if raw := query.Get("page"); raw != "" {
		page, err = strconv.Atoi(raw)
		if err != nil || page < 1 || page > 1000000 {
			return nil, fail(422, "页码无效")
		}
	}
	owner, task, business := strings.TrimSpace(query.Get("ownerId")), strings.TrimSpace(query.Get("taskId")), query.Get("business")
	if len(owner) > 200 || len(task) > 240 || len(business) > 80 {
		return nil, fail(422, "筛选条件无效")
	}
	const pageSize = 25
	// Each capture allocation and each API invocation contributes once, even when
	// a task spans multiple days, spends from two lots, or retries a provider.
	rows, err := s.db.QueryContext(ctx, `
WITH events AS (
  SELECT l.created_at,l.owner_id,COALESCE(v.id,l.ref_id) AS task,l.op AS operation,
         (l.metadata->>'spent')::bigint AS spent,0 AS calls,NULL::bigint AS cost
  FROM keagent_credit_ledger l
  LEFT JOIN keagent_voice v ON l.op='voice_clone' AND v.owner_id=l.owner_id AND v.request_key=l.ref_id
  WHERE l.kind='capture' AND l.created_at >= $1 AND l.created_at < $2
    AND ($3='' OR l.owner_id=$3)
  UNION ALL
  SELECT created_at,owner_id,task_id,operation,0,1,`+recognizedProviderCost+`
  FROM keagent_provider_usage
  WHERE created_at >= $1 AND created_at < $2 AND ($3='' OR owner_id=$3)
), classified AS (
  SELECT *, (created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
    `+costBusinessSQL+` AS business
  FROM events WHERE ($4='' OR task=$4)
), grouped AS (
  SELECT day,owner_id,task,business,MAX(created_at) AS latest,
    COALESCE(SUM(spent),0)::bigint AS spent,SUM(calls)::bigint AS calls,
    COUNT(*) FILTER (WHERE calls=1 AND cost IS NULL) AS unpriced,SUM(cost)::bigint AS cost
  FROM classified WHERE ($5='' OR business=$5)
  GROUP BY GROUPING SETS ((day),(owner_id,task,business))
), details AS (
  SELECT * FROM grouped WHERE day IS NULL
  ORDER BY latest DESC,owner_id,task,business LIMIT $6 OFFSET $7
), combined AS (
  SELECT * FROM grouped WHERE day IS NOT NULL
  UNION ALL SELECT * FROM details
)
SELECT COALESCE(day::text,''),COALESCE(owner_id,''),COALESCE(u.name,''),COALESCE(task,''),COALESCE(business,''),
       spent,calls,unpriced,cost,(SELECT count(*) FROM grouped WHERE day IS NULL)
FROM combined LEFT JOIN "user" u ON u.id=owner_id
ORDER BY day DESC NULLS LAST,latest DESC,owner_id,task,business`, start, end, owner, task, business, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	daily, tasks := []usageCostRow{}, []usageCostRow{}
	var total int
	for rows.Next() {
		var row usageCostRow
		if err = rows.Scan(&row.Day, &row.OwnerID, &row.OwnerName, &row.TaskID, &row.Business, &row.Spent, &row.Calls, &row.Unpriced, &row.CostMicros, &total); err != nil {
			return nil, err
		}
		if row.Day != "" {
			daily = append(daily, row)
		} else {
			tasks = append(tasks, row)
		}
	}
	return object{"daily": daily, "tasks": tasks, "total": total, "pageSize": pageSize}, rows.Err()
}
