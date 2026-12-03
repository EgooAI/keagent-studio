package main

import (
	"context"
	"database/sql"
	"net/url"
	"strconv"
	"strings"
)

func (s *server) announcementStats(ctx context.Context, q url.Values) (any, error) {
	id := q.Get("id")
	if !staffTicketID.MatchString(id) {
		return nil, fail(422, "公告编号无效")
	}
	days := 7
	if q.Get("days") == "30" {
		days = 30
	}
	page, _ := strconv.Atoi(q.Get("page"))
	if page < 1 || page > 1000000 {
		page = 1
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var exists bool
	if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM keagent_announcement WHERE id=$1)", id).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		return nil, fail(404, "公告不存在")
	}
	// Keep historical readers when a recipient changes store or leaves the current audience.
	people := `WITH audience AS (SELECT u.id FROM "user" u CROSS JOIN keagent_announcement n
 WHERE n.id=$1 AND NOT coalesce(u.banned,false) AND to_jsonb(u)->>'keagent_archived_at' IS NULL AND ` + strings.ReplaceAll(announcementAudience, "$1", "u.id") + `),
 receipts AS (SELECT * FROM keagent_announcement_read WHERE announcement_id=$1),
 views AS (SELECT user_id,count(*) FILTER(WHERE source='auto') auto,count(*) FILTER(WHERE source='manual') manual,max(viewed_at) last_view
 FROM keagent_announcement_view WHERE announcement_id=$1 GROUP BY user_id),
 people AS (SELECT coalesce(a.id,r.user_id) user_id,a.id IS NOT NULL targeted,r.read_at,coalesce(r.muted,false) muted,
 coalesce(v.auto,0) auto,coalesce(v.manual,0) manual,coalesce(v.last_view,r.read_at) last_view
 FROM audience a FULL JOIN receipts r ON r.user_id=a.id LEFT JOIN views v ON v.user_id=r.user_id) `
	totals, err := channelList(ctx, tx, people+`SELECT count(*) FILTER(WHERE targeted) audience,count(*) FILTER(WHERE targeted AND read_at IS NOT NULL) target_read,
 count(read_at) readers,count(*) FILTER(WHERE muted) muted,coalesce(sum(auto),0) auto,coalesce(sum(manual),0) manual FROM people`, id)
	if err != nil {
		return nil, err
	}
	daily, err := channelList(ctx, tx, `WITH days AS (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date-i AS day FROM generate_series(0,$2::int-1) i),
 visits AS (SELECT (viewed_at AT TIME ZONE 'Asia/Shanghai')::date AS day,count(*) FILTER(WHERE source='auto') auto,count(*) FILTER(WHERE source='manual') manual,count(DISTINCT user_id) viewers
 FROM keagent_announcement_view WHERE announcement_id=$1 AND viewed_at>=((SELECT min(day) FROM days)::timestamp AT TIME ZONE 'Asia/Shanghai') GROUP BY 1),
 reads AS (SELECT (read_at AT TIME ZONE 'Asia/Shanghai')::date AS day,count(*) new_readers FROM keagent_announcement_read WHERE announcement_id=$1 GROUP BY 1)
 SELECT to_char(day,'YYYY-MM-DD') AS day,coalesce(auto,0) auto,coalesce(manual,0) manual,coalesce(viewers,0) viewers,coalesce(new_readers,0) new_readers FROM days LEFT JOIN visits USING(day) LEFT JOIN reads USING(day) ORDER BY day DESC`, id, days)
	if err != nil {
		return nil, err
	}
	filtered := ` FROM people p LEFT JOIN "user" u ON u.id=p.user_id
 WHERE ($2='' OR strpos(lower(concat_ws(' ',u.name,u.email,p.user_id)),lower($2))>0)
 AND ($3='' OR ($3='read' AND p.read_at IS NOT NULL) OR ($3='unread' AND p.targeted AND p.read_at IS NULL) OR ($3='muted' AND p.muted))`
	args := []any{id, strings.TrimSpace(q.Get("search")), q.Get("status")}
	var total int
	if err = tx.QueryRowContext(ctx, people+"SELECT count(*)"+filtered, args...).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := channelList(ctx, tx, people+"SELECT p.*,u.name,u.email"+filtered+" ORDER BY p.last_view DESC NULLS LAST,p.user_id LIMIT 20 OFFSET $4", append(args, (page-1)*20)...)
	if err != nil {
		return nil, err
	}
	return object{"totals": totals[0], "daily": daily, "items": rows, "total": total}, tx.Commit()
}
