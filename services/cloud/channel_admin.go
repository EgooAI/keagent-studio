package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type channelInput struct {
	Identifier, Ticket                                        string
	ID, UserID, PlanType, StoreID, AgentID, BDID              string
	OwnerUserID, ReferrerUserID, CityCode, CityName           string
	PartnerType, ParentBDID, Name, DisplayName, Phone, Status string
	Note, PayNote, RequestKey, Reason                         string
	ExpiresAt                                                 *time.Time
	RecordOrder                                               bool
	ExpiryMode                                                string
	OwnerExpiresAt                                            *time.Time
	MonthlyTarget                                             int
	PoolEnabled                                               bool
	QuoteID, Operation                                        string
	Count                                                     int

	inheritStoreExpiry   bool
	MaxAgents, SeatLimit int
	AmountFen            int64
}

func (in *channelInput) UnmarshalJSON(data []byte) error {
	type fields channelInput
	aux := struct {
		*fields
		Fen  json.RawMessage `json:"amountFen"`
		Yuan json.RawMessage `json:"amountYuan"`
	}{fields: (*fields)(in)}
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}
	if len(aux.Yuan) > 0 {
		if len(aux.Fen) > 0 {
			return errors.New("请只提供一种金额单位")
		}
		v := strings.Trim(string(aux.Yuan), "\"")
		whole, frac, _ := strings.Cut(v, ".")
		if whole == "" || len(frac) > 2 || strings.Trim(whole+frac, "0123456789") != "" {
			return errors.New("元金额格式无效")
		}
		n, err := strconv.ParseInt(whole+frac+strings.Repeat("0", 2-len(frac)), 10, 64)
		if err != nil {
			return err
		}
		in.AmountFen = n
	}
	if len(aux.Fen) > 0 {
		n, err := strconv.ParseInt(strings.Trim(string(aux.Fen), "\""), 10, 64)
		if err != nil {
			return err
		}
		in.AmountFen = n
	}
	return nil
}

type channelPolicy map[string]int64

func loadChannelPolicy(ctx context.Context, q rowQuerier) (channelPolicy, error) {
	var raw []byte
	if err := q.QueryRowContext(ctx, `SELECT `+videoPolicySQL+` FROM keagent_setting WHERE id='channel_policy'`).Scan(&raw); err != nil {
		return nil, err
	}
	var p channelPolicy
	if err := json.Unmarshal([]byte(benefitsDefaults), &p); err != nil {
		return nil, err
	}
	err := json.Unmarshal(raw, &p)
	return p, err
}
func changeChannelPolicy(ctx context.Context, tx *sql.Tx, p channelPolicy, body []byte) error {
	var patch channelPolicy
	if json.Unmarshal(body, &patch) != nil || len(patch) == 0 {
		return fail(422, "请输入整数政策参数")
	}
	for key, n := range patch {
		if _, ok := p[key]; !ok || n < 0 || n > 1000000000000 {
			return fail(422, "政策参数无效")
		}
		switch {
		case key == "graceDays":
			if n > 365 {
				return fail(422, "宽限期最多 365 天")
			}
		case key == "ownerFreeSeat" || strings.HasSuffix(key, "Produce") || strings.HasSuffix(key, "Publish") || strings.HasSuffix(key, "Voice") || strings.HasSuffix(key, "Lead"):
			if n > 1 {
				return fail(422, "开关仅支持开启或关闭")
			}
		case key == "storeMonthlyTarget":
			if n < 1 || n > 1000000 {
				return fail(422, "月目标须为 1–1000000")
			}
		case strings.HasSuffix(key, "Bps"):
			if n > 10000 {
				return fail(422, "比例不能超过 100%")
			}
		case strings.HasSuffix(key, "Days"), strings.HasSuffix(key, "Years"), key == "storeDefaultSeatLimit", key == "agentTierThreshold":
			if n < 1 || n > 36500 || key == "storeDefaultSeatLimit" && n > 200 || strings.HasSuffix(key, "Years") && n > 100 {
				return fail(422, "有效期或数量超出范围")
			}
		}
		if key == "ownerFreeSeat" && n == 0 && p[key] == 1 {
			var overflow bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_store s WHERE (SELECT count(*) FROM keagent_account_profile WHERE store_id=s.id AND plan_type='enterprise')>s.seat_limit)`).Scan(&overflow); err != nil {
				return err
			}
			if overflow {
				return fail(409, "有门店已用满席位，请先扩容后再关闭店东免占席位")
			}
		}
		p[key] = n
	}
	_, err := tx.ExecContext(ctx, `UPDATE keagent_setting SET payload=$1 WHERE id='channel_policy'`, mustJSON(p))
	return err
}
func channelRoute(path string) bool {
	group, _, _ := strings.Cut(path, "/")
	switch group {
	case "channel", "regions", "partners", "stores", "accounts", "orders", "commissions":
		return true
	}
	return false
}
func (s *server) channelAdmin(r *http.Request, a actor, path string, body []byte) (any, error) {
	ctx := r.Context()
	if r.Method == "GET" {
		return s.channelRead(ctx, path, r.URL.Query())
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	// All offline changes share a lock so transfers, quota edits and receipts see one consistent ownership snapshot.
	if err = channelLock(ctx, tx, "commercial:offline"); err != nil {
		return nil, err
	}
	p, err := loadChannelPolicy(ctx, tx)
	if err != nil {
		return nil, err
	}
	var in channelInput
	if len(body) > 0 && json.Unmarshal(body, &in) != nil {
		return nil, fail(422, "请求参数无效，金额请使用整数分")
	}
	beforePolicy := json.RawMessage(mustJSON(p))
	originalID := in.ID
	if in.ID == "" {
		in.ID = id()
	}
	target := in.ID
	var offerAudit object
	switch {
	case path == "channel/offers" && r.Method == "POST":
		offerAudit, err = saveOffers(ctx, tx, body)
		target = "commercial_offers"
	case (path == "channel/terms" || path == "channel/benefits") && r.Method == "POST":
		replay, e := claimServiceRequest(ctx, tx, a, path, in.RequestKey, body)
		if e != nil {
			return nil, e
		}
		if replay {
			return object{"id": in.RequestKey}, nil
		}
		target = in.RequestKey
		if path == "channel/terms" {
			err = changeTerms(ctx, tx, a, in, body)
		} else {
			err = changeBenefits(ctx, tx, a, in, p)
		}
	case path == "channel/policy" && r.Method == "POST":
		err = changeChannelPolicy(ctx, tx, p, body)
		target = "channel_policy"
	case path == "regions" && r.Method == "POST":
		if in.CityCode == "" || in.CityName == "" || in.MaxAgents < 1 || in.MaxAgents > 20 {
			return nil, fail(422, "请输入城市与 1–20 的配额")
		}
		var count int
		if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM keagent_partner WHERE city_code=$1 AND partner_type='agent' AND status='active' AND (expires_at IS NULL OR expires_at>now())`, in.CityCode).Scan(&count); err != nil {
			return nil, err
		}
		if count > in.MaxAgents {
			return nil, fail(409, "配额低于现有代理数")
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO keagent_region_quota(city_code,city_name,max_agents,note) VALUES($1,$2,$3,$4) ON CONFLICT(city_code) DO UPDATE SET city_name=excluded.city_name,max_agents=excluded.max_agents,note=excluded.note,updated_at=now()`, in.CityCode, in.CityName, in.MaxAgents, in.Note)
		target = in.CityCode
	case (path == "partners" || path == "stores") && (r.Method == "POST" || r.Method == "PUT"):
		editing := r.Method == "PUT"
		if editing {
			table := "keagent_store"
			if path == "partners" {
				table = "keagent_partner"
			}
			if err = readChannelInput(ctx, tx, table, "id", originalID, &in, body); err != nil {
				return nil, err
			}
			in.RecordOrder = false
		}
		if path == "partners" {
			err = savePartner(ctx, tx, a, in, p, editing)
		} else {
			err = saveStore(ctx, tx, a, in, p, editing)
		}
	case path == "accounts/open" && r.Method == "POST":
		target, err = openCustomer(ctx, tx, a, in, p)
	case path == "accounts/provision" && r.Method == "POST":
		target = in.UserID
		err = saveProfile(ctx, tx, a, in, p, true)
	case strings.HasPrefix(path, "accounts/") && strings.HasSuffix(path, "/profile") && r.Method == "PUT":
		target = strings.TrimSuffix(strings.TrimPrefix(path, "accounts/"), "/profile")
		if err = readChannelInput(ctx, tx, "keagent_account_profile", "user_id", target, &in, body); err != nil {
			return nil, err
		}
		in.UserID = target
		err = saveProfile(ctx, tx, a, in, p, false)
	case path == "orders/topup" && r.Method == "POST":
		target, err = recordTopup(ctx, tx, a, in)
	case strings.HasPrefix(path, "orders/") && strings.HasSuffix(path, "/refund") && r.Method == "POST":
		target = strings.TrimSuffix(strings.TrimPrefix(path, "orders/"), "/refund")
		err = refundOrder(ctx, tx, a, target, in.Reason)
	default:
		return nil, fail(405, "不支持此操作")
	}
	if err != nil {
		if isUniqueViolation(err) {
			return nil, fail(409, "记录已存在，请刷新后核对")
		}
		return nil, err
	}
	details := object{"input": json.RawMessage(bodyOrObject(body))}
	if offerAudit != nil {
		details = offerAudit
	}
	if path == "channel/policy" {
		details = object{"before": beforePolicy, "after": p}
	}
	if path == "accounts/open" {
		details = object{"planType": in.PlanType, "storeId": in.StoreID}
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "channel."+r.Method+"."+path, target, details); err != nil {
		return nil, err
	}
	return object{"id": target}, tx.Commit()
}

// The auth service validates the identifier and hashes the initial password before issuing the ticket.
func openCustomer(ctx context.Context, tx *sql.Tx, a actor, in channelInput, policy channelPolicy) (string, error) {
	identifier := strings.ToLower(strings.TrimSpace(in.Identifier))
	if strings.HasPrefix(identifier, "+86") && !strings.Contains(identifier, "@") {
		identifier = strings.TrimPrefix(identifier, "+86")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = identifier
	}
	if identifier == "" || len([]rune(name)) > 254 || !staffTicketID.MatchString(in.Ticket) {
		return "", fail(422, "请提供有效的手机号或邮箱和开户凭据")
	}
	var hash string
	err := tx.QueryRowContext(ctx, `DELETE FROM keagent_staff_ticket WHERE id=$1 AND actor_id=$2 AND email=$3 AND expires_at>now() RETURNING password_hash`, in.Ticket, a.UserID, "customer:"+identifier).Scan(&hash)
	if errors.Is(err, sql.ErrNoRows) {
		return "", fail(409, "开户凭据已使用或到期，请刷新后重试")
	}
	if err != nil {
		return "", err
	}
	email := identifier
	isPhone := !strings.Contains(identifier, "@")
	if isPhone {
		email = identifier + "@phone.keagent.invalid"
	}
	target := id()
	if err = insertCredentialUser(ctx, tx, target, name, email, "user", hash); err != nil {
		return "", err
	}
	if isPhone {
		if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_verified_phone(user_id,phone) VALUES($1,$2)`, target, identifier); isUniqueViolation(err) {
			return "", fail(409, "该手机号已绑定其他账号")
		}
		if err != nil {
			return "", err
		}
	}
	in.UserID = target
	return target, saveProfile(ctx, tx, a, in, policy, true)
}

func bodyOrObject(b []byte) []byte {
	if len(b) == 0 {
		return []byte("{}")
	}
	return b
}
func readChannelInput(ctx context.Context, tx *sql.Tx, table, column, key string, in *channelInput, patch []byte) error {
	var raw []byte
	err := tx.QueryRowContext(ctx, "SELECT to_jsonb(t) FROM "+table+" t WHERE "+column+"=$1 FOR UPDATE", key).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return fail(404, "记录不存在")
	}
	if err != nil {
		return err
	}
	fields, err := channelFields(raw)
	if err != nil {
		return err
	}
	// Preserve an explicit override, but discard the previous personal expiry on conversion.
	if table == "keagent_account_profile" && string(fields["planType"]) == `"personal"` && in.PlanType == "enterprise" && in.ExpiresAt == nil {
		in.inheritStoreExpiry = true
		delete(fields, "expiresAt")
	}
	if err = json.Unmarshal(mustJSON(fields), in); err != nil {
		return err
	}
	if err := json.Unmarshal(patch, in); err != nil {
		return err
	}
	var changed map[string]json.RawMessage
	if err := json.Unmarshal(patch, &changed); err != nil {
		return err
	}
	if _, ok := changed["expiresAt"]; ok && changed["expiryMode"] == nil {
		in.ExpiryMode = "fixed"
	}
	if in.inheritStoreExpiry && changed["expiryMode"] == nil {
		in.ExpiryMode = "store"
	}
	return nil
}
func checkChannelRefs(ctx context.Context, tx *sql.Tx, in channelInput) error {
	for _, user := range []string{in.OwnerUserID, in.ReferrerUserID, in.UserID} {
		if user != "" {
			if err := requireCreditUser(ctx, tx, user); err != nil {
				return err
			}
		}
	}
	for _, ref := range [][2]string{{in.AgentID, "agent"}, {in.BDID, "bd"}, {in.ParentBDID, "bd"}} {
		if ref[0] != "" {
			var ok bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_partner WHERE id=$1 AND partner_type=$2 AND status='active' AND (expires_at IS NULL OR expires_at>now()))`, ref[0], ref[1]).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return fail(422, "合作方不存在或已停用")
			}
		}
	}
	return nil
}
func savePartner(ctx context.Context, tx *sql.Tx, a actor, in channelInput, p channelPolicy, editing bool) error {
	if err := checkChannelRefs(ctx, tx, in); err != nil {
		return err
	}
	if in.Status == "" {
		in.Status = "active"
	}
	if in.UserID == "" || (in.PartnerType != "bd" && in.PartnerType != "agent") || (in.Status != "active" && in.Status != "disabled") {
		return fail(422, "请选择合作方账号、类型和状态")
	}
	if in.PartnerType == "agent" && in.Status == "active" {
		var available bool
		err := tx.QueryRowContext(ctx, `SELECT max_agents>(SELECT count(*) FROM keagent_partner WHERE city_code=$1 AND partner_type='agent' AND status='active' AND (expires_at IS NULL OR expires_at>now()) AND id<>$2) FROM keagent_region_quota WHERE city_code=$1 FOR UPDATE`, in.CityCode, in.ID).Scan(&available)
		if errors.Is(err, sql.ErrNoRows) {
			return fail(422, "请先设置城市配额")
		}
		if err != nil {
			return err
		}
		if !available {
			return fail(409, "城市代理配额已满")
		}
	}
	var err error
	if editing {
		var result sql.Result
		result, err = tx.ExecContext(ctx, `UPDATE keagent_partner SET display_name=$2,phone=$3,city_code=$4,parent_bd_id=$5,status=$6,note=$7,updated_at=now() WHERE id=$1 AND user_id=$8 AND partner_type=$9`, in.ID, in.DisplayName, in.Phone, in.CityCode, in.ParentBDID, in.Status, in.Note, in.UserID, in.PartnerType)
		if err == nil {
			n, _ := result.RowsAffected()
			if n != 1 {
				return fail(422, "合作方身份不可更改")
			}
		}
	} else {
		_, err = tx.ExecContext(ctx, `INSERT INTO keagent_partner(id,user_id,partner_type,display_name,phone,city_code,parent_bd_id,status,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, in.ID, in.UserID, in.PartnerType, in.DisplayName, in.Phone, in.CityCode, in.ParentBDID, in.Status, in.Note)
	}
	if in.RecordOrder && (in.PartnerType != "agent" || in.Status != "active") {
		return fail(422, "代理费收款单只能用于有效区域代理")
	}
	if err == nil && in.RecordOrder && in.PartnerType == "agent" && in.Status == "active" {
		err = signupOrder(ctx, tx, a, in, p, "agent_fee")
	}
	return err
}
func saveStore(ctx context.Context, tx *sql.Tx, a actor, in channelInput, p channelPolicy, editing bool) error {
	if err := checkChannelRefs(ctx, tx, in); err != nil {
		return err
	}
	if strings.TrimSpace(in.Name) == "" {
		return fail(422, "请输入门店名称")
	}
	if in.RecordOrder {
		in.Status = "active"
	}
	if in.ExpiryMode == "permanent" {
		in.ExpiresAt = nil
	} else if in.ExpiresAt != nil {
		in.ExpiryMode = "fixed"
	} else if !editing {
		in.ExpiryMode = "fixed"
	} else {
		in.ExpiryMode = "unset"
	}
	if in.MonthlyTarget < 0 || in.MonthlyTarget > 1000000 {
		return fail(422, "出片目标超出范围")
	}
	if in.SeatLimit == 0 {
		in.SeatLimit = int(p["storeDefaultSeatLimit"])
	}
	if in.Status == "" {
		in.Status = "active"
	}
	switch in.Status {
	case "active", "pending", "disabled", "expired":
	default:
		return fail(422, "门店状态无效")
	}
	if in.SeatLimit < 1 || in.SeatLimit > 200 {
		return fail(422, "席位数无效")
	}
	var err error
	if editing {
		var n int
		if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM keagent_account_profile WHERE store_id=$1 AND plan_type='enterprise' AND NOT ($2 AND user_id=$3)`, in.ID, p["ownerFreeSeat"] == 1, in.OwnerUserID).Scan(&n); err != nil {
			return err
		}
		if n > in.SeatLimit {
			return fail(409, "席位低于在店账号数")
		}
		_, err = tx.ExecContext(ctx, `UPDATE keagent_store SET name=$2,city_code=$3,owner_user_id=$4,agent_id=$5,bd_id=$6,referrer_user_id=$7,expires_at=$8,status=$9,note=$10,seat_limit=$11,expiry_mode=$12,owner_expires_at=CASE WHEN owner_user_id<>$4 THEN NULL ELSE owner_expires_at END,monthly_target=$13,pool_enabled=$14,updated_at=now() WHERE id=$1`, in.ID, in.Name, in.CityCode, in.OwnerUserID, in.AgentID, in.BDID, in.ReferrerUserID, in.ExpiresAt, in.Status, in.Note, in.SeatLimit, in.ExpiryMode, in.MonthlyTarget, in.PoolEnabled)
	} else {
		_, err = tx.ExecContext(ctx, `INSERT INTO keagent_store(id,name,city_code,owner_user_id,agent_id,bd_id,referrer_user_id,seat_limit,status,note,expires_at,activated_at,expiry_mode,monthly_target,pool_enabled) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $13='permanent' THEN NULL ELSE COALESCE($11::timestamptz,now()+make_interval(years=>$12)) END,now(),$13,$14,$15)`, in.ID, in.Name, in.CityCode, in.OwnerUserID, in.AgentID, in.BDID, in.ReferrerUserID, in.SeatLimit, in.Status, in.Note, in.ExpiresAt, p["storeValidityYears"], in.ExpiryMode, in.MonthlyTarget, in.PoolEnabled)
	}
	if err == nil && editing {
		err = syncStoreExpiry(ctx, tx, in.ID)
	}
	if err == nil && in.RecordOrder {
		err = signupOrder(ctx, tx, a, in, p, "store_deploy")
	}
	return err
}
func saveProfile(ctx context.Context, tx *sql.Tx, a actor, in channelInput, p channelPolicy, provision bool) error {
	if in.UserID == "" {
		return fail(422, "请选择账号")
	}
	if err := checkChannelRefs(ctx, tx, in); err != nil {
		return err
	}
	if provision {
		var done bool
		err := tx.QueryRowContext(ctx, `SELECT open_grant_done FROM keagent_account_profile WHERE user_id=$1 FOR UPDATE`, in.UserID).Scan(&done)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if done {
			return nil
		}
	}
	switch in.PlanType {
	case "enterprise":
		var seats, used int
		var expiry *time.Time
		var active, free bool
		err := tx.QueryRowContext(ctx, `SELECT seat_limit,expires_at,status='active' AND (expires_at IS NULL OR expires_at>now()),(SELECT count(*) FROM keagent_account_profile WHERE store_id=s.id AND plan_type='enterprise' AND user_id<>$2 AND NOT($3 AND user_id=s.owner_user_id)),($3 AND s.owner_user_id=$2) FROM keagent_store s WHERE id=$1 FOR UPDATE`, in.StoreID, in.UserID, p["ownerFreeSeat"] == 1).Scan(&seats, &expiry, &active, &used, &free)
		if errors.Is(err, sql.ErrNoRows) {
			return fail(422, "请选择有效门店")
		}
		if err != nil {
			return err
		}
		if !active || (!free && used >= seats) {
			return fail(409, "门店未启用、已到期或席位已满")
		}
		if in.ExpiryMode == "store" || (in.ExpiresAt == nil && in.ExpiryMode != "permanent" && (provision || in.inheritStoreExpiry || in.ExpiryMode == "fixed")) {
			in.ExpiryMode = "store"
			in.ExpiresAt = expiry
		}
	case "personal":
		in.StoreID = ""
		if provision && in.ExpiresAt == nil && in.ExpiryMode != "permanent" {
			expiry := time.Now().AddDate(int(p["personalValidityYears"]), 0, 0)
			in.ExpiresAt = &expiry
		}
	default:
		return fail(422, "请选择账号版本")
	}
	if in.PlanType != "enterprise" || in.ExpiryMode != "store" {
		if in.ExpiryMode == "suspended" && in.ExpiresAt != nil {
			// Editing unrelated customer fields must not re-enable a suspended service.
		} else if in.ExpiryMode == "permanent" {
			in.ExpiresAt = nil
		} else if in.ExpiresAt != nil {
			in.ExpiryMode = "fixed"
		} else {
			in.ExpiryMode = "unset"
		}
	}
	var oldStore string
	if e := tx.QueryRowContext(ctx, "SELECT store_id FROM keagent_account_profile WHERE user_id=$1 FOR UPDATE", in.UserID).Scan(&oldStore); e != nil && !errors.Is(e, sql.ErrNoRows) {
		return e
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO keagent_account_profile(user_id,plan_type,store_id,agent_id,bd_id,referrer_user_id,expires_at,open_grant_done,note,expiry_mode) VALUES($1,$2,$3,$4,$5,$6,$7,true,$8,$10) ON CONFLICT(user_id) DO UPDATE SET expiry_mode=$10,plan_type=$2,store_id=$3,agent_id=$4,bd_id=$5,referrer_user_id=$6,expires_at=$7,open_grant_done=keagent_account_profile.open_grant_done OR $9,note=$8,updated_at=now()`, in.UserID, in.PlanType, in.StoreID, in.AgentID, in.BDID, in.ReferrerUserID, in.ExpiresAt, in.Note, provision, in.ExpiryMode)
	if err == nil && !provision && oldStore != in.StoreID {
		reason := strings.TrimSpace(in.Reason)
		if reason == "" {
			reason = "调整商业归属"
		}
		err = writeCreditAudit(ctx, tx, a.UserID, "governance.transfer", in.UserID, object{"before": oldStore, "after": in.StoreID, "reason": reason, "result": "succeeded"})
	}
	if err != nil || !provision {
		return err
	}
	if n := p["accountOpenGrantCredits"]; n > 0 {
		exp := time.Now().AddDate(0, 0, int(p["accountOpenGrantValidityDays"]))
		if _, err = grantCredits(ctx, tx, in.UserID, "granted", n, "account_open_grant", in.UserID, &exp, a.UserID, "开号赠送"); err != nil {
			return err
		}
	}
	if in.PlanType == "personal" && in.RecordOrder {
		return signupOrder(ctx, tx, a, in, p, "personal_annual")
	}
	return nil
}
