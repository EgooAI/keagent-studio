package main

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
)

//go:embed governance_schema.sql
var governanceSchema string

type staffAccess struct {
	platform bool
	store    string
}

func staffScope(ctx context.Context, tx *sql.Tx, actorID string) (staffAccess, error) {
	var access staffAccess
	err := tx.QueryRowContext(ctx, `SELECT 'admin'=ANY(string_to_array(COALESCE(u.role,'user'),',')),COALESCE(s.id,'')
 FROM "user" u LEFT JOIN keagent_store_manager m ON m.user_id=u.id LEFT JOIN keagent_store s ON s.id=m.store_id AND s.status='active' AND (s.expires_at IS NULL OR s.expires_at>now())
 WHERE u.id=$1 AND NOT COALESCE(u.banned,false) AND u.keagent_archived_at IS NULL`, actorID).Scan(&access.platform, &access.store)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !access.platform && access.store == "") {
		return access, fail(403, "需要当前有效的管理员权限")
	}
	return access, err
}

const ordinaryMemberSQL = `NOT ('admin'=ANY(string_to_array(COALESCE(u.role,'user'),',')))
 AND NOT EXISTS(SELECT 1 FROM keagent_store_manager m WHERE m.user_id=u.id)
 AND NOT EXISTS(SELECT 1 FROM keagent_store os WHERE os.owner_user_id=u.id)
 AND NOT EXISTS(SELECT 1 FROM keagent_partner kp WHERE kp.user_id=u.id AND kp.status='active')`

var staffTicketID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

type staffInput struct{ UserID, StoreID, Name, Email, Ticket, Role, Reason string }

func (s *server) governance(r *http.Request, a actor, body []byte) (any, error) {
	ctx := r.Context()
	path := strings.TrimPrefix(r.URL.Path, "/v1/governance/")
	read := r.Method == "GET"
	if !read && r.Method != "POST" {
		return nil, fail(405, "不支持此操作")
	}
	options := sql.TxOptions{}
	if read {
		options.ReadOnly = true
		options.Isolation = sql.LevelRepeatableRead
	}
	tx, err := s.db.BeginTx(ctx, &options)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if !read {
		if err = channelLock(ctx, tx, "commercial:offline"); err != nil {
			return nil, err
		}
	}
	access, err := staffScope(ctx, tx, a.UserID)
	if err != nil {
		return nil, err
	}
	if read {
		switch path {
		case "reports":
			return creditReport(ctx, tx, access, r.URL.Query())
		case "profile":
			if !access.platform {
				return nil, fail(403, "需要平台管理员权限")
			}
			rows, e := channelList(ctx, tx, `SELECT p.plan_type,p.store_id,s.name store_name,ms.name managed_name,u.keagent_archived_at archived_at FROM "user" u LEFT JOIN keagent_account_profile p ON p.user_id=u.id LEFT JOIN keagent_store s ON s.id=p.store_id LEFT JOIN keagent_store_manager m ON m.user_id=u.id LEFT JOIN keagent_store ms ON ms.id=m.store_id WHERE u.id=$1`, r.URL.Query().Get("userId"))
			if e != nil {
				return nil, e
			}
			if len(rows) == 0 {
				return nil, fail(404, "账号不存在")
			}
			return rows[0], nil
		case "directory":
			if !access.platform && r.URL.Query().Get("archived") == "true" {
				return nil, fail(403, "归档账号仅平台管理员可查看")
			}
			return channelList(ctx, tx, `SELECT u.id,u.name,`+loginContactSQL("u")+` email,COALESCE(to_jsonb(u)->>'role','user') role,COALESCE(u.banned,false) banned,
    u.keagent_archived_at archived_at,p.store_id,s.name store_name,m.store_id managed_store,ms.name managed_name
    FROM "user" u LEFT JOIN keagent_account_profile p ON p.user_id=u.id LEFT JOIN keagent_store s ON s.id=p.store_id LEFT JOIN keagent_store_manager m ON m.user_id=u.id LEFT JOIN keagent_store ms ON ms.id=m.store_id
    WHERE ($1 OR (p.store_id=$2 AND p.plan_type='enterprise' AND `+ordinaryMemberSQL+`)) AND (u.keagent_archived_at IS NOT NULL)=$3
    AND (strpos(lower(concat_ws(' ',u.name,u.email)),lower($4))>0) ORDER BY u.name,u.id`, access.platform, access.store, r.URL.Query().Get("archived") == "true", r.URL.Query().Get("q"))
		case "stores":
			return channelList(ctx, tx, "SELECT id,name FROM keagent_store WHERE $1 OR id=$2 ORDER BY name,id", access.platform, access.store)
		default:
			return nil, fail(404, "页面不存在")
		}
	}
	var in staffInput
	if err = json.Unmarshal(body, &in); err != nil {
		return nil, fail(422, "资料格式无效")
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Reason = strings.TrimSpace(in.Reason)
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	if len([]rune(in.Reason)) < 1 || len([]rune(in.Reason)) > 300 {
		return nil, fail(422, "请填写 1–300 字操作原因")
	}
	target := in.UserID
	audit := object{"reason": in.Reason, "result": "succeeded"}
	switch path {
	case "create":
		if in.Role != "member" && in.Role != "platform" && in.Role != "store" {
			return nil, fail(422, "请选择账号类型")
		}
		if !access.platform && (in.Role != "member" || in.StoreID != access.store) {
			return nil, fail(403, "仅可为本店开通普通成员")
		}
		if strings.HasPrefix(in.Email, "customer:") || in.Name == "" || len([]rune(in.Name)) > 80 || len(in.Email) > 254 || !staffTicketID.MatchString(in.Ticket) {
			return nil, fail(422, "请填写姓名和有效的账号凭据")
		}
		var hash string
		err = tx.QueryRowContext(ctx, `DELETE FROM keagent_staff_ticket WHERE id=$1 AND actor_id=$2 AND email=$3 AND expires_at>now() RETURNING password_hash`, in.Ticket, a.UserID, in.Email).Scan(&hash)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fail(409, "账号凭据已使用或到期，请刷新账号列表后重试")
		}
		if err != nil {
			return nil, err
		}
		target = id()
		role := "user"
		if in.Role == "platform" {
			role = "admin"
		}
		if err = insertCredentialUser(ctx, tx, target, in.Name, in.Email, role, hash); err != nil {
			return nil, err
		}
		if in.Role == "member" {
			policy, e := loadChannelPolicy(ctx, tx)
			if e != nil {
				return nil, e
			}
			err = saveProfile(ctx, tx, a, channelInput{UserID: target, StoreID: in.StoreID, PlanType: "enterprise"}, policy, true)
		} else if in.Role == "store" {
			err = assignManager(ctx, tx, target, in.StoreID)
		}
		audit["after"] = in.Role
		audit["storeId"] = in.StoreID
	case "access", "archive", "restore", "disable", "enable":
		if target == "" || target == a.UserID {
			return nil, fail(403, "请由其他管理员操作该账号")
		}
		if !access.platform && path != "disable" && path != "enable" {
			return nil, fail(403, "此操作需要平台管理员权限")
		}
		var role, store, managed string
		var banned, archived, ordinary bool
		err = tx.QueryRowContext(ctx, `SELECT COALESCE(u.role,'user'),COALESCE(u.banned,false),u.keagent_archived_at IS NOT NULL,COALESCE(p.store_id,''),COALESCE(m.store_id,''),`+ordinaryMemberSQL+`
  FROM "user" u LEFT JOIN keagent_account_profile p ON p.user_id=u.id LEFT JOIN keagent_store_manager m ON m.user_id=u.id WHERE u.id=$1 FOR UPDATE OF u`, target).Scan(&role, &banned, &archived, &store, &managed, &ordinary)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fail(404, "账号不存在")
		}
		if err != nil {
			return nil, err
		}
		if !access.platform && (store != access.store || !ordinary) {
			return nil, fail(403, "仅可管理本店普通成员")
		}
		if archived && path != "restore" {
			return nil, fail(409, "请先恢复已归档账号")
		}
		if path == "restore" && !archived {
			return nil, fail(409, "账号尚未归档")
		}
		before := "正常"
		if banned {
			before = "停用"
		}
		if archived {
			before = "归档"
		}
		audit["before"] = before
		if path == "access" {
			if banned {
				return nil, fail(409, "请先启用账号再调整授权")
			}
			if in.Role != "platform" && in.Role != "store" && in.Role != "member" {
				return nil, fail(422, "角色无效")
			}
			audit["before"] = role
			if managed != "" {
				audit["before"] = "门店管理员 " + managed
			}
			if _, err = tx.ExecContext(ctx, "DELETE FROM keagent_store_manager WHERE user_id=$1", target); err != nil {
				return nil, err
			}
			next := "user"
			if in.Role == "platform" {
				next = "admin"
			} else if in.Role == "store" {
				if err = assignManager(ctx, tx, target, in.StoreID); err != nil {
					return nil, err
				}
			}
			_, err = tx.ExecContext(ctx, `UPDATE "user" SET role=$2,"updatedAt"=now() WHERE id=$1`, target, next)
			audit["after"] = in.Role
			audit["storeId"] = in.StoreID
		} else {
			disable := path != "enable"
			after := "停用"
			if path == "archive" {
				after = "归档"
			} else if !disable {
				after = "正常"
			}
			_, err = tx.ExecContext(ctx, `UPDATE "user" SET banned=$2,"banReason"=CASE WHEN $2 THEN $3 ELSE NULL END,"banExpires"=NULL,
   keagent_archived_at=CASE WHEN $4='archive' THEN now() ELSE NULL END,"updatedAt"=now() WHERE id=$1`, target, disable, in.Reason, path)
			audit["after"] = after
		}
		if err == nil && path != "enable" {
			_, err = tx.ExecContext(ctx, `DELETE FROM "session" WHERE "userId"=$1`, target)
		}
	default:
		return nil, fail(404, "操作不存在")
	}
	if err != nil {
		if strings.Contains(err.Error(), "须保留至少一位") {
			return nil, fail(409, "须保留至少一位有效平台管理员")
		}
		return nil, err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "governance."+path, target, audit); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	switch path {
	case "archive":
		s.emitEvent(ctx, revokedEvent(target, "ACCOUNT_ARCHIVED"))
	case "disable", "restore": // Restoring an archived account leaves it disabled.
		s.emitEvent(ctx, revokedEvent(target, "ACCOUNT_DISABLED"))
	}
	return object{"id": target}, nil
}
func insertCredentialUser(ctx context.Context, tx *sql.Tx, target, name, email, role, hash string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt",role,banned) VALUES($1,$2,$3,false,now(),now(),$4,false)`, target, name, email, role)
	if isUniqueViolation(err) {
		return fail(409, "该登录账号已存在")
	}
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO account(id,"userId","accountId","providerId",password,"createdAt","updatedAt") VALUES($1,$2,$2,'credential',$3,now(),now())`, id(), target, hash)
	return err
}

func assignManager(ctx context.Context, tx *sql.Tx, user, store string) error {
	result, err := tx.ExecContext(ctx, `INSERT INTO keagent_store_manager(user_id,store_id) SELECT $1,id FROM keagent_store WHERE id=$2 AND status='active' AND (expires_at IS NULL OR expires_at>now())`, user, store)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		return fail(422, "请选择有效门店")
	}
	return err
}

func safeGovernanceFailure(err error) string {
	var f fault
	if errors.As(err, &f) {
		return f.message
	}
	return "操作未完成"
}

// Failed financial changes have no committed ledger entry. Keep their audit
// record after rollback and accept only the identifiers for known operations.
func (s *server) auditFailedFinance(r *http.Request, a actor, body []byte, cause error) {
	path := strings.TrimPrefix(r.URL.Path, "/v1/admin/")
	var ids struct{ OwnerID, UserID, RequestKey string }
	_ = json.Unmarshal(body, &ids)
	var action, target string
	info := object{"result": "failed", "reason": safeGovernanceFailure(cause)}
	switch {
	case path == "credits/grant":
		action, target = "credit.grant", ids.OwnerID
	case path == "credits/compensation":
		action, target = "credit.compensation", ids.RequestKey
	case path == "credits/adjust":
		action, target = "credit.adjust", ids.OwnerID
	case path == "orders/topup":
		action, target = "channel.order.activate", ids.UserID
	case strings.HasPrefix(path, "orders/") && strings.HasSuffix(path, "/refund"):
		action = "channel.order.refund"
		target = strings.TrimSuffix(strings.TrimPrefix(path, "orders/"), "/refund")
	default:
		return
	}
	if len(target) > 256 {
		return
	}
	if ids.RequestKey != "" && len(ids.RequestKey) <= 256 && path != "credits/compensation" {
		info["orderId"] = ids.RequestKey
	}
	_ = writeCreditAudit(r.Context(), s.db, a.UserID, action, target, info)
}
