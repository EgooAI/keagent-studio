package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"
)

const announcementSchema = `
CREATE TABLE IF NOT EXISTS keagent_announcement (
 id text PRIMARY KEY, title text NOT NULL, body text NOT NULL,
 audience text NOT NULL CHECK (audience IN ('all','personal','enterprise','store','user')),
 target_id text NOT NULL DEFAULT '', days integer NOT NULL CHECK (days BETWEEN 1 AND 90),
 state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','published','withdrawn')),
 revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
 published_at timestamptz, expires_at timestamptz
);
CREATE TABLE IF NOT EXISTS keagent_announcement_read (
 announcement_id text NOT NULL REFERENCES keagent_announcement(id),
 user_id text NOT NULL, read_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(announcement_id,user_id)
);
ALTER TABLE keagent_announcement_read ADD COLUMN IF NOT EXISTS muted boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS keagent_announcement_popup_day (
 user_id text PRIMARY KEY, day date NOT NULL, shown integer NOT NULL CHECK(shown BETWEEN 1 AND 5)
);
CREATE TABLE IF NOT EXISTS keagent_announcement_view (
 event_id uuid PRIMARY KEY, announcement_id text NOT NULL REFERENCES keagent_announcement(id),
 user_id text NOT NULL, source text NOT NULL CHECK(source IN ('auto','manual')), viewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS keagent_announcement_view_notice ON keagent_announcement_view(announcement_id,viewed_at);`

// Apply the same audience checks across listing, popup, and read receipts.
// Active notices (expires_at > now()) can trigger popups; notices expired within 30 days remain readable in history.
const visibleAnnouncement = `n.state='published' AND n.expires_at>now() AND ` + announcementAudience
const readableAnnouncement = `n.state='published' AND n.expires_at>now()-interval '30 days' AND ` + announcementAudience
const announcementAudience = `(
 n.audience='all' OR (n.audience='user' AND n.target_id=$1)
 OR EXISTS (SELECT 1 FROM keagent_account_profile p WHERE p.user_id=$1 AND
 (p.plan_type=n.audience OR (n.audience='store' AND p.store_id=n.target_id)))
 OR (n.audience='store' AND (EXISTS(SELECT 1 FROM keagent_store_manager m WHERE m.user_id=$1 AND m.store_id=n.target_id)
 OR EXISTS(SELECT 1 FROM keagent_store s WHERE s.owner_user_id=$1 AND s.id=n.target_id))))`

func (s *server) userAnnouncements(r *http.Request, a actor, body []byte) (any, error) {
	ctx := r.Context()
	if r.URL.Path == "/v1/announcements" && r.Method == http.MethodGet {
		return channelList(ctx, s.db, `SELECT n.id,n.title,n.body,n.published_at,n.expires_at,(n.expires_at<=now()) AS expired,r.read_at IS NOT NULL AS "read",COALESCE(r.muted,false) AS muted
 FROM keagent_announcement n LEFT JOIN keagent_announcement_read r ON r.announcement_id=n.id AND r.user_id=$1
 WHERE `+readableAnnouncement+` ORDER BY (n.expires_at<=now()) ASC,n.published_at DESC,n.id`, a.UserID)
	}
	popup := r.URL.Path == "/v1/announcements/popup"
	if (!popup && r.URL.Path != "/v1/announcements/read") || r.Method != http.MethodPost {
		return nil, fail(405, "不支持此操作")
	}
	var in struct {
		ID              string
		Muted           *bool
		EventID, Source string
		All             bool
	}
	if json.Unmarshal(body, &in) != nil {
		return nil, fail(422, "公告编号无效")
	}
	if !popup && in.All {
		_, err := s.db.ExecContext(ctx, `INSERT INTO keagent_announcement_read(announcement_id,user_id,muted)
 SELECT n.id,$1,false FROM keagent_announcement n WHERE `+readableAnnouncement+`
 ON CONFLICT(announcement_id,user_id) DO NOTHING`, a.UserID)
		return object{"ok": true}, err
	}
	if !staffTicketID.MatchString(in.ID) {
		return nil, fail(422, "公告编号无效")
	}
	if popup {
		// The conditional upsert serializes concurrent entries for the same account.
		var show bool
		err := s.db.QueryRowContext(ctx, `WITH granted AS (
 INSERT INTO keagent_announcement_popup_day AS d(user_id,day,shown)
 SELECT $1,(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date,1
 FROM keagent_announcement n WHERE n.id=$2 AND `+visibleAnnouncement+`
 AND NOT EXISTS(SELECT 1 FROM keagent_announcement_read r WHERE r.user_id=$1 AND r.announcement_id=n.id AND r.muted)
 ON CONFLICT(user_id) DO UPDATE SET day=excluded.day,shown=CASE WHEN d.day=excluded.day THEN d.shown+1 ELSE 1 END
 WHERE d.day<excluded.day OR (d.day=excluded.day AND d.shown<5) RETURNING 1
 ) SELECT EXISTS(SELECT 1 FROM granted)`, a.UserID, in.ID).Scan(&show)
		return object{"show": show}, err
	}
	var visible bool
	if (in.Source != "" || in.EventID != "") && ((in.Source != "auto" && in.Source != "manual") || !staffTicketID.MatchString(in.EventID)) {
		return nil, fail(422, "公告查看记录无效")
	}
	err := s.db.QueryRowContext(ctx, `WITH visible AS (SELECT id FROM keagent_announcement n WHERE id=$2 AND `+readableAnnouncement+`),
 marked AS (INSERT INTO keagent_announcement_read AS r(announcement_id,user_id,muted) SELECT id,$1,COALESCE($3::boolean,false) FROM visible
 ON CONFLICT(announcement_id,user_id) DO UPDATE SET muted=excluded.muted WHERE $3 IS NOT NULL AND r.muted<>excluded.muted),
 viewed AS (INSERT INTO keagent_announcement_view(event_id,announcement_id,user_id,source)
 SELECT NULLIF($4,'')::uuid,id,$1,$5 FROM visible WHERE $4<>'' ON CONFLICT DO NOTHING)
 SELECT EXISTS(SELECT 1 FROM visible)`, a.UserID, in.ID, in.Muted, in.EventID, in.Source).Scan(&visible)
	if err != nil {
		return nil, err
	}
	if !visible {
		return nil, fail(404, "公告已下线或不可见")
	}
	return object{"ok": true}, nil
}

func (s *server) adminAnnouncements(r *http.Request, a actor, body []byte) (any, error) {
	ctx := r.Context()
	if r.Method == http.MethodGet {
		return channelList(ctx, s.db, `SELECT n.*, COALESCE(u.name,st.name,'') AS target_name,
 (SELECT count(*) FROM keagent_announcement_read ar WHERE ar.announcement_id=n.id) AS read_count,
 (n.expires_at IS NOT NULL AND n.expires_at<=now()) AS expired
 FROM keagent_announcement n LEFT JOIN "user" u ON n.audience='user' AND u.id=n.target_id
 LEFT JOIN keagent_store st ON n.audience='store' AND st.id=n.target_id ORDER BY n.updated_at DESC,n.id`)
	}
	if r.Method != http.MethodPost {
		return nil, fail(405, "不支持此操作")
	}
	var in struct {
		ID, Action, Title, Body, Audience, TargetID string
		Days, Revision                              int
	}
	if json.Unmarshal(body, &in) != nil || !staffTicketID.MatchString(in.ID) {
		return nil, fail(422, "公告编号无效")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var count int64
	var notifyUser string
	switch in.Action {
	case "save":
		in.Title = strings.TrimSpace(in.Title)
		in.Body = strings.TrimSpace(in.Body)
		if in.Title == "" || in.Body == "" || utf8.RuneCountInString(in.Title) > 80 || utf8.RuneCountInString(in.Body) > 3000 || in.Days < 1 || in.Days > 90 {
			return nil, fail(422, "请填写标题（最多 80 字）、正文（最多 3000 字）和有效天数（1–90 天）")
		}
		switch in.Audience {
		case "store", "user":
			check := `SELECT EXISTS(SELECT 1 FROM keagent_store WHERE id=$1)`
			if in.Audience == "user" {
				check = `SELECT EXISTS(SELECT 1 FROM "user" WHERE id=$1)`
			}
			var ok bool
			if err = tx.QueryRowContext(ctx, check, in.TargetID).Scan(&ok); err != nil {
				return nil, err
			}
			if !ok {
				return nil, fail(422, "请选择有效的接收对象")
			}
		case "all", "personal", "enterprise":
			in.TargetID = ""
		default:
			return nil, fail(422, "请选择接收范围")
		}
		query := `UPDATE keagent_announcement SET title=$2,body=$3,audience=$4,target_id=$5,days=$6,revision=revision+1,updated_at=now() WHERE id=$1 AND revision=$7 AND state='draft'`
		args := []any{in.ID, in.Title, in.Body, in.Audience, in.TargetID, in.Days}
		if in.Revision == 0 {
			query = `INSERT INTO keagent_announcement(id,title,body,audience,target_id,days) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`
		} else {
			args = append(args, in.Revision)
		}
		result, e := tx.ExecContext(ctx, query, args...)
		if e != nil {
			return nil, e
		}
		count, err = result.RowsAffected()
	case "publish", "withdraw":
		query := `UPDATE keagent_announcement SET state='published',published_at=now(),expires_at=now()+days*interval '1 day',revision=revision+1,updated_at=now() WHERE id=$1 AND state='draft' AND revision=$2`
		if in.Action == "withdraw" {
			query = `UPDATE keagent_announcement SET state='withdrawn',revision=revision+1,updated_at=now() WHERE id=$1 AND state='published' AND revision=$2`
		}
		err = tx.QueryRowContext(ctx, query+" RETURNING CASE WHEN audience='user' THEN target_id ELSE '*' END", in.ID, in.Revision).Scan(&notifyUser)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fail(409, "公告已变更，请刷新后重试")
		}
		count = 1
	default:
		return nil, fail(422, "公告操作无效")
	}
	if err != nil {
		return nil, err
	}
	if count != 1 {
		return nil, fail(409, "公告已变更，请刷新后重试")
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "announcement."+in.Action, in.ID, object{}); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if notifyUser != "" {
		s.emitEvent(ctx, realtimeEvent{Type: "announcements.changed", UserID: notifyUser})
	}
	return object{"id": in.ID}, nil
}
