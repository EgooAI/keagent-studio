package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

const desktopSessionSchema = `
CREATE TABLE IF NOT EXISTS keagent_session_end(session_id text PRIMARY KEY,owner_id text NOT NULL,reason text NOT NULL,expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS keagent_active_desktop(owner_id text PRIMARY KEY, device_id text NOT NULL, session_id text NOT NULL);
ALTER TABLE keagent_active_desktop ADD COLUMN IF NOT EXISTS pending_work boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS keagent_retired_desktop_session(owner_id text NOT NULL, session_id text NOT NULL, PRIMARY KEY(owner_id,session_id));
`

func (s *server) registerDesktop(ctx context.Context, a actor, body []byte) (any, error) {
	var in struct {
		Name, Platform, ID    string
		Takeover, PendingWork bool
	}
	if json.Unmarshal(body, &in) != nil || len(in.Name) > 100 || len(in.Platform) > 50 || len(in.ID) > 200 {
		return nil, fail(422, "设备资料无效")
	}
	if in.ID == "" {
		in.ID = id()
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	if _, e = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", a.UserID); e != nil {
		return nil, e
	}
	var retired bool
	if e = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM keagent_retired_desktop_session WHERE owner_id=$1 AND session_id=$2)", a.UserID, a.SessionID).Scan(&retired); e != nil {
		return nil, e
	}
	if retired {
		return nil, exchangeFail(403, "DEVICE_REPLACED", "账号已切换到其他电脑，请重新登录")
	}
	var device, session, name string
	var pending bool
	e = tx.QueryRowContext(ctx, `SELECT a.device_id,a.session_id,d.name,a.pending_work FROM keagent_active_desktop a JOIN keagent_device d ON d.id=a.device_id WHERE a.owner_id=$1 AND NOT d.revoked`, a.UserID).Scan(&device, &session, &name, &pending)
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return nil, e
	}
	if device != "" && device != in.ID && !in.Takeover {
		message := "账号已在「" + name + "」登录。切换后原电脑将退出，未同步的文件仍保存在原电脑。"
		if pending {
			message += " 原电脑最近报告有未完成的任务或上传。"
		}
		return nil, exchangeFail(409, "DEVICE_IN_USE", message)
	}
	if session != "" && session != a.SessionID {
		if _, e = tx.ExecContext(ctx, "INSERT INTO keagent_retired_desktop_session VALUES($1,$2) ON CONFLICT DO NOTHING", a.UserID, session); e != nil {
			return nil, e
		}
	}
	var registered string
	e = tx.QueryRowContext(ctx, `INSERT INTO keagent_device(id,owner_id,session_id,name,platform) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET seen_at=now(),session_id=EXCLUDED.session_id WHERE keagent_device.owner_id=EXCLUDED.owner_id AND NOT keagent_device.revoked RETURNING id`, in.ID, a.UserID, a.SessionID, in.Name, in.Platform).Scan(&registered)
	if errors.Is(e, sql.ErrNoRows) {
		var revoked bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_device WHERE id=$1 AND owner_id=$2 AND revoked)`, in.ID, a.UserID).Scan(&revoked); err != nil {
			return nil, err
		}
		if revoked {
			return nil, exchangeFail(403, "DEVICE_REVOKED", "本机设备已解绑，请重新登录")
		}
		return nil, fail(403, "设备不属于当前账号")
	}
	if e != nil {
		return nil, e
	}
	_, e = tx.ExecContext(ctx, `INSERT INTO keagent_active_desktop(owner_id,device_id,session_id,pending_work) VALUES($1,$2,$3,$4) ON CONFLICT(owner_id) DO UPDATE SET device_id=excluded.device_id,session_id=excluded.session_id,pending_work=excluded.pending_work`, a.UserID, in.ID, a.SessionID, in.PendingWork)
	if e != nil {
		return nil, e
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if (device != "" && device != in.ID) || (session != "" && session != a.SessionID) {
		ev := revokedEvent(a.UserID, "DEVICE_REPLACED")
		ev.ExcludeDeviceID, ev.ExcludeSessionID = in.ID, a.SessionID
		s.emitEvent(ctx, ev)
	}
	return object{"id": registered}, nil
}
