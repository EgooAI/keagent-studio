package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

type realtimeEvent struct {
	Type             string `json:"type"`
	UserID           string `json:"userId,omitempty"`
	DeviceID         string `json:"deviceId,omitempty"`
	SessionID        string `json:"sessionId,omitempty"`
	ExcludeDeviceID  string `json:"excludeDeviceId,omitempty"`
	ExcludeSessionID string `json:"excludeSessionId,omitempty"`
	Code             string `json:"code,omitempty"`
	Message          string `json:"message,omitempty"`
	Reason           string `json:"reason,omitempty"`
}

func revokedEvent(userID, code string) realtimeEvent {
	message := "会话已失效，请重新登录"
	switch code {
	case "DEVICE_REPLACED":
		message = "账号已切换到其他电脑，请重新登录"
	case "DEVICE_REVOKED":
		message = "本机设备已解绑，请重新登录"
	case "ACCOUNT_DISABLED":
		message = "账号已停用，请联系管理员"
	case "ACCOUNT_ARCHIVED":
		message = "账号已归档，请联系管理员"
	case "PASSWORD_CHANGED":
		message = "密码已修改，请重新登录"
	}
	return realtimeEvent{Type: "session.revoked", UserID: userID, Code: code, Message: message}
}

type eventSubscriber struct {
	userID, deviceID, sessionID string
	queue                       chan realtimeEvent
	done                        chan struct{}
	closing                     bool          // protected by the hub lock
	final                       realtimeEvent // written under the hub lock before done closes
}

func (sub *eventSubscriber) finishLocked(ev realtimeEvent) {
	sub.final = ev
	sub.closing = true
	close(sub.done)
}

const maxEventStreams = 2000

type eventHub struct {
	mu         sync.Mutex
	byUser     map[string][]*eventSubscriber // oldest first
	count      int
	originOnce sync.Once
	origin     string
}

func (h *eventHub) originID() string {
	h.originOnce.Do(func() { h.origin = id() })
	return h.origin
}

func (h *eventHub) subscribe(a actor) *eventSubscriber {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.count >= maxEventStreams {
		return nil
	}
	var oldest *eventSubscriber
	for _, sub := range h.byUser[a.UserID] {
		if !sub.closing && sub.deviceID == a.DeviceID {
			if oldest != nil {
				oldest.finishLocked(realtimeEvent{})
				break
			}
			oldest = sub
		}
	}
	if h.byUser == nil {
		h.byUser = make(map[string][]*eventSubscriber)
	}
	sub := &eventSubscriber{userID: a.UserID, deviceID: a.DeviceID, sessionID: a.SessionID, queue: make(chan realtimeEvent, 16), done: make(chan struct{})}
	h.byUser[a.UserID] = append(h.byUser[a.UserID], sub)
	h.count++
	return sub
}

func (h *eventHub) unsubscribe(sub *eventSubscriber) {
	h.mu.Lock()
	defer h.mu.Unlock()
	list := h.byUser[sub.userID]
	i := slices.Index(list, sub)
	if i < 0 {
		return
	}
	h.byUser[sub.userID] = slices.Delete(list, i, i+1)
	if len(list) == 1 {
		delete(h.byUser, sub.userID)
	}
	h.count--
	if !sub.closing {
		sub.finishLocked(realtimeEvent{})
	}
}

func (h *eventHub) publishLocal(ev realtimeEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	deliver := func(list []*eventSubscriber) {
		for _, sub := range list {
			if sub.closing || ev.DeviceID != "" && sub.deviceID != ev.DeviceID ||
				ev.SessionID != "" && sub.sessionID != ev.SessionID {
				continue
			}
			if (ev.ExcludeDeviceID != "" || ev.ExcludeSessionID != "") &&
				(ev.ExcludeDeviceID == "" || sub.deviceID == ev.ExcludeDeviceID) &&
				(ev.ExcludeSessionID == "" || sub.sessionID == ev.ExcludeSessionID) {
				continue
			}
			if ev.Type == "session.revoked" {
				sub.finishLocked(ev)
				continue
			}
			select {
			case sub.queue <- ev:
			default:
			}
		}
	}
	if ev.UserID == "*" {
		for _, list := range h.byUser {
			deliver(list)
		}
	} else {
		deliver(h.byUser[ev.UserID])
	}
}

type pgEvent struct {
	realtimeEvent
	OriginID string `json:"originId,omitempty"`
}

func (s *server) emitEvent(ctx context.Context, ev realtimeEvent) {
	s.events.publishLocal(ev)
	if s.db == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
	defer cancel()
	payload, err := json.Marshal(pgEvent{ev, s.events.originID()})
	if err == nil {
		_, err = s.db.ExecContext(ctx, "SELECT pg_notify('keagent_events', $1)", string(payload))
	}
	if err != nil {
		log.Printf("event notification failed (%s): %T", ev.Type, err)
	}
}

func (s *server) commitEvent(ctx context.Context, tx *sql.Tx, ev realtimeEvent) error {
	if err := tx.Commit(); err != nil {
		return err
	}
	s.emitEvent(ctx, ev)
	return nil
}

func (h *eventHub) receiveNotification(payload string) {
	var msg pgEvent
	if json.Unmarshal([]byte(payload), &msg) != nil || msg.UserID == "" || msg.OriginID == h.originID() {
		return
	}
	switch msg.Type {
	case "session.revoked", "library.changed", "credits.changed", "announcements.changed", "catalog.changed", "publishing.limit.changed":
		h.publishLocal(msg.realtimeEvent)
	}
}

func (s *server) listenEvents(ctx context.Context, databaseURL string) error {
	conn, err := pgx.Connect(ctx, databaseURL)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)
	if _, err = conn.Exec(ctx, "LISTEN keagent_events"); err != nil {
		return err
	}
	for {
		notification, err := conn.WaitForNotification(ctx)
		if err != nil {
			return err
		}
		s.events.receiveNotification(notification.Payload)
	}
}

func (s *server) startEventListener(ctx context.Context, databaseURL string) {
	delays := [...]time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 15 * time.Second}
	attempt := 0
	for ctx.Err() == nil {
		started := time.Now()
		err := s.listenEvents(ctx, databaseURL)
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) >= delays[len(delays)-1] {
			attempt = 0
		}
		log.Printf("event listener disconnected (%T), retry in %s", err, delays[attempt])
		select {
		case <-ctx.Done():
			return
		case <-time.After(delays[attempt]):
		}
		attempt = min(attempt+1, len(delays)-1)
	}
}

// Reuse the session and device predicates from authenticate/checkDesktop. The
// reason is resolved in the same snapshot even when governance deleted the session.
const streamAccessSQL = `SELECT CASE
	WHEN EXISTS(SELECT 1 FROM "user" u WHERE id=$1 AND to_jsonb(u)->>'keagent_archived_at' IS NOT NULL) THEN 'ACCOUNT_ARCHIVED'
	WHEN EXISTS(SELECT 1 FROM "user" WHERE id=$1 AND banned AND ("banExpires" IS NULL OR "banExpires">now())) THEN 'ACCOUNT_DISABLED'
	WHEN NOT EXISTS(SELECT 1` + sessionFrom + `) THEN CASE WHEN EXISTS(SELECT 1 FROM keagent_session_end WHERE owner_id=$1 AND session_id=$2 AND reason='PASSWORD_CHANGED' AND expires_at>now()) THEN 'PASSWORD_CHANGED' ELSE 'SESSION_EXPIRED' END
	WHEN EXISTS(SELECT 1 FROM keagent_device WHERE id=$3 AND owner_id=$1 AND revoked) THEN 'DEVICE_REVOKED'
	WHEN ` + displacedSQL + ` THEN 'DEVICE_REPLACED'
	WHEN ` + validDeviceSQL + ` THEN ''
	WHEN EXISTS(SELECT 1 FROM keagent_active_desktop WHERE owner_id=$1 AND (device_id<>$3 OR session_id<>$2)) THEN 'DEVICE_REPLACED'
	ELSE 'DEVICE_REVOKED' END`

func (s *server) eventStream(w http.ResponseWriter, r *http.Request) {
	if enabled := os.Getenv("KEAGENT_SSE_ENABLED"); enabled == "0" || strings.EqualFold(enabled, "false") {
		respond(w, nil, exchangeFail(503, "SSE_DISABLED", "实时事件流已关闭"))
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		respond(w, nil, fail(405, "实时事件流仅支持 GET"))
		return
	}
	a, access, err := s.authenticate(r, nil)
	if err != nil {
		respond(w, nil, err)
		return
	}
	r = monitoredRequest(s, r, a, w)
	if a.DeviceID == "" {
		respond(w, nil, fail(403, "请使用当前登录的桌面端"))
		return
	}
	if err = s.checkDesktop(r, a, access); err != nil {
		respond(w, nil, err)
		return
	}
	s.serveEventStream(w, r, a)
}

func (s *server) serveEventStream(w http.ResponseWriter, r *http.Request, a actor) {
	controller := http.NewResponseController(w)
	if err := controller.SetWriteDeadline(time.Time{}); err != nil && !errors.Is(err, http.ErrNotSupported) {
		respond(w, nil, err)
		return
	}
	sub := s.events.subscribe(a)
	if sub == nil {
		respond(w, nil, fail(503, "实时连接已满，请稍后重试"))
		return
	}
	defer s.events.unsubscribe(sub)
	write := func(frame string) bool {
		// Bound a single stalled network write while allowing idle streams to live.
		_ = controller.SetWriteDeadline(time.Now().Add(5 * time.Second))
		_, err := io.WriteString(w, frame)
		if err == nil {
			err = controller.Flush()
		}
		_ = controller.SetWriteDeadline(time.Time{})
		return err == nil
	}
	send := func(kind string, payload any) bool {
		data, err := json.Marshal(payload)
		return err == nil && write(fmt.Sprintf("event: %s\ndata: %s\n\n", kind, data))
	}
	deliver := func(ev realtimeEvent) bool {
		// Device and session identifiers are routing metadata internal to the hub.
		return send(ev.Type, realtimeEvent{Type: ev.Type, Code: ev.Code, Message: ev.Message, Reason: ev.Reason})
	}
	pingInterval, seenInterval, maxAge := s.pingInterval, s.seenInterval, s.maxStreamAge
	if pingInterval <= 0 {
		pingInterval = 25 * time.Second
	}
	if seenInterval <= 0 {
		seenInterval = 90 * time.Second
	}
	if maxAge <= 0 {
		maxAge = 4*time.Minute + 40*time.Second
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	if !send("ready", object{"serverTime": now(), "pingMs": pingInterval.Milliseconds(), "maxAgeMs": maxAge.Milliseconds()}) {
		return
	}
	ping := time.NewTicker(pingInterval)
	defer ping.Stop()
	age := time.NewTimer(maxAge)
	defer age.Stop()
	var lastSeen time.Time
	for {
		select {
		case <-sub.done:
			if sub.final.Type != "" {
				deliver(sub.final)
			}
			return
		default:
		}
		select {
		case <-r.Context().Done():
			return
		case <-sub.done:
			continue // process the terminal event ahead of the refresh queue
		case ev := <-sub.queue:
			if !deliver(ev) {
				return
			}
		case <-age.C:
			send("reconnect", object{"reason": "token_refresh"})
			return
		case <-ping.C:
			if s.db != nil {
				ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
				var code string
				err := s.db.QueryRowContext(ctx, streamAccessSQL, a.UserID, a.SessionID, a.DeviceID).Scan(&code)
				if err == nil && code == "" && time.Since(lastSeen) >= seenInterval {
					_, err = s.db.ExecContext(ctx, `UPDATE keagent_device SET seen_at=now() WHERE id=$1 AND owner_id=$2 AND NOT revoked AND seen_at < now() - interval '60 seconds'`, a.DeviceID, a.UserID)
					lastSeen = time.Now()
				}
				cancel()
				if err != nil {
					return
				}
				if code != "" {
					deliver(revokedEvent(a.UserID, code))
					return
				}
			}
			if !write(": ping\n\n") {
				return
			}
		}
	}
}
