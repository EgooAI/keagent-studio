package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// adminCredits 管理后台积分能力：余额与流水查询、发放、差错调整、对账收尾、
// 价目与欢迎赠送配置、兑换码批次生成与查询。所有写操作写 keagent_audit。
func (s *server) adminCredits(r *http.Request, a actor, kind string, body []byte) (any, error) {
	if kind == "credits/compensation" {
		return s.adminCreditCompensation(r, a, body)
	}
	ctx := r.Context()
	query := r.URL.Query()
	switch r.Method {
	case "GET":
		switch kind {
		case "credits/usage":
			return s.creditUsage(ctx, query, nil)
		case "credits/packs":
			return readCreditPilot(ctx, s.db)
		case "credits/pack-stats":
			return s.creditPackStatistics(ctx)
		case "credits/quote-stats":
			return s.creditPilotQuoteStats(ctx)
		case "credits/list":
			return s.adminCreditList(ctx, query)
		case "credits/holds":
			return s.adminCreditHolds(ctx)
		case "credits/pricing":
			tariff, err := loadCreditTariff(ctx, s.db)
			if err != nil {
				return nil, err
			}
			return object{"prices": tariff.Prices, "version": fmt.Sprintf("v%d", tariff.Version), "personalMultiplier": tariff.PersonalMultiplier, "creditsPerYuan": tariff.CreditsPerYuan}, nil
		case "credits/welcome":
			return adminReadSetting(ctx, s.db, "credit_welcome", object{"enabled": false, "amount": int64(0), "validityDays": 30})
		case "credit-codes":
			return s.adminCreditCodeBatches(ctx)
		}
	case "PUT", "POST":
		if kind == "credits/packs" {
			return s.updateCreditPilot(ctx, a, body)
		}
		var input object
		if json.Unmarshal(body, &input) != nil {
			return nil, fail(400, "参数无效")
		}
		switch kind {
		case "credits/pricing":
			return s.adminCreditPricingUpdate(ctx, a, input)
		case "credits/welcome":
			return s.adminCreditWelcomeUpdate(ctx, a, input)
		case "credits/grant":
			return s.adminCreditGrant(ctx, a, input)
		case "credits/adjust":
			return s.adminCreditAdjust(ctx, a, input)
		case "credits/settle":
			return s.adminCreditSettle(ctx, a, input)
		case "credit-codes":
			return s.adminCreditCodesCreate(ctx, a, input)
		}
	}
	return nil, fail(404, "管理接口不存在")
}

func adminReadSetting(ctx context.Context, db *sql.DB, settingID string, fallback object) (object, error) {
	var raw []byte
	err := db.QueryRowContext(ctx, `SELECT payload FROM keagent_setting WHERE id=$1`, settingID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return fallback, nil
	}
	if err != nil {
		return nil, err
	}
	var v object
	if json.Unmarshal(raw, &v) != nil {
		return fallback, nil
	}
	return v, nil
}

func writeCreditAudit(ctx context.Context, exec interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}, actorID, action, targetID string, metadata object) error {
	b, _ := json.Marshal(metadata)
	_, err := exec.ExecContext(ctx, `INSERT INTO keagent_audit(id,actor_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5)`, id(), actorID, action, targetID, b)
	return err
}

func requireCreditUser(ctx context.Context, tx *sql.Tx, ownerID string) error {
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM "user" WHERE id=$1)`, ownerID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return fail(404, "用户不存在")
	}
	return nil
}

func (s *server) adminCreditList(ctx context.Context, query url.Values) (any, error) {
	if ownerID := strings.TrimSpace(query.Get("ownerId")); ownerID != "" {
		return s.adminCreditOwnerDetail(ctx, ownerID)
	}
	limit, offset := 20, 0
	if v, err := strconvAtoiLimit(query.Get("limit"), 100); err == nil && v > 0 {
		limit = int(v)
	}
	if v, err := strconvAtoiLimit(query.Get("offset"), 1<<30); err == nil && v >= 0 {
		offset = int(v)
	}
	search := strings.TrimSpace(query.Get("q"))
	planType := strings.TrimSpace(query.Get("planType"))
	if planType != "" && planType != "enterprise" && planType != "personal" {
		return nil, fail(422, "版本筛选参数无效")
	}
	const fromWhere = `
FROM (
  SELECT l.owner_id,
         COALESCE(u.name,'') AS name,
         COALESCE(u.email,'') AS email,
         COALESCE(p.plan_type,'personal') AS plan_type,
         COALESCE(st.name,'') AS store_name,
         COALESCE(SUM(CASE WHEN l.kind='purchased' AND (l.expires_at IS NULL OR l.expires_at>now()) THEN l.remaining ELSE 0 END),0) AS purchased_available,
         COALESCE(SUM(CASE WHEN l.kind='purchased' THEN l.held ELSE 0 END),0) AS purchased_held,
         COALESCE(SUM(CASE WHEN l.kind='granted' AND (l.expires_at IS NULL OR l.expires_at>now()) THEN l.remaining ELSE 0 END),0) AS granted_available,
         COALESCE(SUM(CASE WHEN l.kind='granted' THEN l.held ELSE 0 END),0) AS granted_held,
         MIN(CASE WHEN l.kind='granted' AND l.remaining>0 AND l.expires_at>now() THEN l.expires_at END) AS next_expiry
  FROM keagent_credit_lot l
  LEFT JOIN "user" u ON u.id=l.owner_id
  LEFT JOIN keagent_account_profile p ON p.user_id=l.owner_id
  LEFT JOIN keagent_store st ON st.id=p.store_id
  GROUP BY l.owner_id, u.name, u.email, p.plan_type, st.name
) summary
WHERE ($1='' OR strpos(lower(concat_ws(' ', summary.name, summary.email, summary.store_name, summary.owner_id)), lower($1))>0)
  AND ($2='' OR summary.plan_type=$2)`
	var total int64
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) `+fromWhere, search, planType).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `
SELECT owner_id, name, email, plan_type, store_name,
       purchased_available, purchased_held, granted_available, granted_held, next_expiry`+fromWhere+`
ORDER BY (purchased_available + granted_available) DESC, owner_id LIMIT $3 OFFSET $4`, search, planType, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []any{}
	for rows.Next() {
		var ownerID, name, email, pType, storeName string
		var purchasedAvailable, purchasedHeld, grantedAvailable, grantedHeld int64
		var nextExpiry sql.NullTime
		if err = rows.Scan(&ownerID, &name, &email, &pType, &storeName, &purchasedAvailable, &purchasedHeld, &grantedAvailable, &grantedHeld, &nextExpiry); err != nil {
			return nil, err
		}
		item := object{
			"ownerId": ownerID, "name": name, "email": email,
			"planType": pType, "storeName": storeName,
			"purchasedAvailable": purchasedAvailable, "purchasedHeld": purchasedHeld,
			"grantedAvailable": grantedAvailable, "grantedHeld": grantedHeld,
		}
		if nextExpiry.Valid {
			item["nextExpiry"] = nextExpiry.Time.UTC().Format(time.RFC3339)
		}
		items = append(items, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return object{"items": items, "total": total, "limit": limit, "offset": offset}, nil
}

func (s *server) adminCreditOwnerDetail(ctx context.Context, ownerID string) (any, error) {
	detail := object{"ownerId": ownerID}
	var name, email, planType, storeName string
	err := s.db.QueryRowContext(ctx, `
SELECT COALESCE(u.name,''), COALESCE(u.email,''), COALESCE(p.plan_type,'personal'), COALESCE(st.name,'')
FROM "user" u
LEFT JOIN keagent_account_profile p ON p.user_id=u.id
LEFT JOIN keagent_store st ON st.id=p.store_id
WHERE u.id=$1`, ownerID).Scan(&name, &email, &planType, &storeName)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	detail["name"] = name
	detail["email"] = email
	detail["planType"] = planType
	detail["storeName"] = storeName
	lotRows, err := s.db.QueryContext(ctx, `
SELECT id, kind, initial_amount, remaining, held, expires_at, source, created_at
FROM keagent_credit_lot WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 100`, ownerID)
	if err != nil {
		return nil, err
	}
	lots := []any{}
	for lotRows.Next() {
		var lotID, kind, source string
		var initialAmount, remaining, held int64
		var expires sql.NullTime
		var createdAt time.Time
		if err = lotRows.Scan(&lotID, &kind, &initialAmount, &remaining, &held, &expires, &source, &createdAt); err != nil {
			lotRows.Close()
			return nil, err
		}
		lot := object{"id": lotID, "kind": kind, "initialAmount": initialAmount, "remaining": remaining, "held": held, "source": source, "createdAt": createdAt.UTC().Format(time.RFC3339)}
		if expires.Valid {
			lot["expiresAt"] = expires.Time.UTC().Format(time.RFC3339)
		}
		lots = append(lots, lot)
	}
	lotRows.Close()
	if err = lotRows.Err(); err != nil {
		return nil, err
	}
	detail["lots"] = lots

	holdRows, err := s.db.QueryContext(ctx, `
SELECT id, op, ref_id, amount, state, idem_key, created_at, settled_at
FROM keagent_credit_hold WHERE owner_id=$1
ORDER BY created_at DESC LIMIT 50`, ownerID)
	if err != nil {
		return nil, err
	}
	holds := []any{}
	for holdRows.Next() {
		var holdID, op, refID, state, idemKey string
		var amount int64
		var createdAt time.Time
		var settled sql.NullTime
		if err = holdRows.Scan(&holdID, &op, &refID, &amount, &state, &idemKey, &createdAt, &settled); err != nil {
			holdRows.Close()
			return nil, err
		}
		hold := object{"id": holdID, "op": op, "refId": refID, "amount": amount, "state": state, "idemKey": idemKey, "createdAt": createdAt.UTC().Format(time.RFC3339)}
		if settled.Valid {
			hold["settledAt"] = settled.Time.UTC().Format(time.RFC3339)
		}
		holds = append(holds, hold)
	}
	holdRows.Close()
	if err = holdRows.Err(); err != nil {
		return nil, err
	}
	detail["holds"] = holds

	ledgerRows, err := s.db.QueryContext(ctx, `
SELECT id, kind, amount, op, ref_id, operator_id, metadata, created_at
FROM keagent_credit_ledger WHERE owner_id=$1
ORDER BY created_at DESC, id DESC LIMIT 50`, ownerID)
	if err != nil {
		return nil, err
	}
	ledger := []any{}
	for ledgerRows.Next() {
		var ledgerID, kind, op, refID, operatorID string
		var amount int64
		var metadataRaw []byte
		var createdAt time.Time
		if err = ledgerRows.Scan(&ledgerID, &kind, &amount, &op, &refID, &operatorID, &metadataRaw, &createdAt); err != nil {
			ledgerRows.Close()
			return nil, err
		}
		meta := object{}
		_ = json.Unmarshal(metadataRaw, &meta)
		ledger = append(ledger, object{"id": ledgerID, "kind": kind, "amount": amount, "op": op, "refId": refID, "operatorId": operatorID, "metadata": meta, "createdAt": createdAt.UTC().Format(time.RFC3339)})
	}
	ledgerRows.Close()
	if err = ledgerRows.Err(); err != nil {
		return nil, err
	}
	detail["ledger"] = ledger
	return detail, nil
}

func (s *server) adminCreditHolds(ctx context.Context) (any, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT h.id, h.owner_id, u.name, u.email, h.op, h.ref_id, h.amount, h.idem_key, h.price_version, h.created_at
FROM keagent_credit_hold h LEFT JOIN "user" u ON u.id=h.owner_id
WHERE h.state='held' ORDER BY h.created_at DESC LIMIT 100`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []any{}
	for rows.Next() {
		var holdID, ownerID, op, refID, idemKey, priceVersion string
		var name, email sql.NullString
		var amount int64
		var createdAt time.Time
		if err = rows.Scan(&holdID, &ownerID, &name, &email, &op, &refID, &amount, &idemKey, &priceVersion, &createdAt); err != nil {
			return nil, err
		}
		items = append(items, object{
			"id": holdID, "ownerId": ownerID, "name": name.String, "email": email.String,
			"op": op, "refId": refID, "amount": amount, "idemKey": idemKey,
			"priceVersion": priceVersion, "createdAt": createdAt.UTC().Format(time.RFC3339),
		})
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

func (s *server) adminCreditGrant(ctx context.Context, a actor, input object) (any, error) {
	ownerID, kind := str(input["ownerId"]), str(input["kind"])
	amount := int64(number(input["amount"]))
	days := int(number(input["validityDays"]))
	note := strings.TrimSpace(str(input["note"]))
	if ownerID == "" || note == "" {
		return nil, fail(422, "发放必须指定用户并填写备注")
	}
	if kind != creditKindPurchased && kind != creditKindGranted {
		return nil, fail(422, "积分类别无效")
	}
	if amount <= 0 || amount > 10_000_000 {
		return nil, fail(422, "发放数额无效")
	}
	var expires *time.Time
	if kind == creditKindGranted {
		if days <= 0 || days > 3650 {
			return nil, fail(422, "赠送积分必须设置 1–3650 天有效期")
		}
		at := time.Now().AddDate(0, 0, days)
		expires = &at
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = requireCreditUser(ctx, tx, ownerID); err != nil {
		return nil, err
	}
	lotID, err := grantCredits(ctx, tx, ownerID, kind, amount, "admin_grant", "", expires, a.UserID, note)
	if err != nil {
		return nil, err
	}
	var balance int64
	if err = tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(remaining),0) FROM keagent_credit_lot WHERE owner_id=$1 AND (expires_at IS NULL OR expires_at>now())`, ownerID).Scan(&balance); err != nil {
		return nil, err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "credit.grant", ownerID, object{"result": "succeeded", "kind": kind, "amount": amount, "validityDays": days, "note": note, "lotId": lotID, "balanceBefore": balance - amount, "balanceAfter": balance}); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return object{"lotId": lotID, "balance": balance}, nil
}

func (s *server) adminCreditAdjust(ctx context.Context, a actor, input object) (any, error) {
	ownerID := str(input["ownerId"])
	delta := int64(number(input["delta"]))
	note := strings.TrimSpace(str(input["note"]))
	if ownerID == "" {
		return nil, fail(422, "调整必须指定用户")
	}
	var exists bool
	if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM "user" WHERE id=$1)`, ownerID).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		return nil, fail(404, "用户不存在")
	}
	return s.adjustCredits(ctx, ownerID, delta, a.UserID, note)
}

func (s *server) adminCreditSettle(ctx context.Context, a actor, input object) (any, error) {
	holdID := str(input["holdId"])
	action := str(input["action"])
	if holdID == "" || (action != "capture" && action != "release") {
		return nil, fail(422, "对账必须指定冻结单和操作（capture/release）")
	}
	var ownerID, state string
	var amount int64
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `SELECT owner_id, amount, state FROM keagent_credit_hold WHERE id=$1 FOR UPDATE`, holdID).Scan(&ownerID, &amount, &state)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fail(404, "冻结单不存在")
	}
	if err != nil {
		return nil, err
	}
	if state != creditStateHeld {
		return nil, fail(409, "冻结单已收尾，无需处理")
	}
	if action == "capture" {
		err = captureHoldTx(ctx, tx, holdID, amount)
	} else {
		err = releaseHoldWithReasonTx(ctx, tx, holdID, "manual")
	}
	if err != nil {
		return nil, err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "credit.settle."+action, ownerID, object{"holdId": holdID, "amount": amount}); err != nil {
		return nil, err
	}
	return object{"holdId": holdID, "state": map[string]string{"capture": creditStateCaptured, "release": creditStateReleased}[action]}, tx.Commit()
}

var creditCodeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

func newCreditCode() string {
	raw := make([]byte, 16)
	for i := range raw {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(creditCodeAlphabet))))
		if err != nil {
			panic(err)
		}
		raw[i] = creditCodeAlphabet[n.Int64()]
	}
	groups := make([]string, 4)
	for i := range groups {
		groups[i] = string(raw[i*4 : i*4+4])
	}
	return "KECODE-" + strings.Join(groups, "-")
}

func (s *server) adminCreditCodesCreate(ctx context.Context, a actor, input object) (any, error) {
	packID := str(input["packId"])
	amount := int64(number(input["amount"]))
	count := int(number(input["count"]))
	days := int(number(input["validityDays"]))
	note := strings.TrimSpace(str(input["note"]))
	if packID == "" && (amount <= 0 || amount > 10_000_000) {
		return nil, fail(422, "兑换码面额无效")
	}
	if count <= 0 || count > 500 {
		return nil, fail(422, "单批生成 1–500 个兑换码")
	}
	var expires any
	if days > 0 {
		if days > 3650 {
			return nil, fail(422, "兑换截止须为 1–3650 天")
		}
		expires = time.Now().AddDate(0, 0, days)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	batchID := id()
	audit := object{"count": count, "amount": amount, "validityDays": days, "note": note}
	if packID != "" {
		pilot, err := readCreditPilot(ctx, tx)
		if err != nil {
			return nil, err
		}
		pack, err := pilot.availablePack(packID)
		if err != nil {
			return nil, err
		}
		amount = pack.Credits
		if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_credit_pack_batch(batch_id,pack_id,price_fen) VALUES($1,$2,$3)`, batchID, pack.ID, pack.PriceFen); err != nil {
			return nil, err
		}
		audit["packId"], audit["amount"], audit["priceFen"] = pack.ID, amount, pack.PriceFen
	}
	codes := make([]string, 0, count)
	for range count {
		code := newCreditCode()
		sum := sha256.Sum256([]byte(code))
		if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_credit_code(batch_id, code_hash, amount, expires_at, note) VALUES($1,$2,$3,$4,$5)`, batchID, hex.EncodeToString(sum[:]), amount, expires, note); err != nil {
			return nil, err
		}
		codes = append(codes, code)
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "credit.code.create", batchID, audit); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	result := object{"batchId": batchID, "codes": codes, "amount": amount}
	if days > 0 {
		result["expiresAt"] = time.Now().AddDate(0, 0, days).UTC().Format(time.RFC3339)
	}
	return result, nil
}

func (s *server) adminCreditCodeBatches(ctx context.Context) (any, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT batch_id, amount, note, MAX(created_at), MIN(expires_at), COUNT(*),
       COUNT(CASE WHEN used_by<>'' THEN 1 END), b.pack_id, b.price_fen
 FROM keagent_credit_code c LEFT JOIN keagent_credit_pack_batch b USING (batch_id)
 GROUP BY batch_id, amount, note, b.pack_id, b.price_fen
ORDER BY MAX(created_at) DESC LIMIT 100`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []any{}
	for rows.Next() {
		var batchID, note string
		var amount, total, used int64
		var createdAt time.Time
		var expires sql.NullTime
		var packID sql.NullString
		var priceFen sql.NullInt64
		if err = rows.Scan(&batchID, &amount, &note, &createdAt, &expires, &total, &used, &packID, &priceFen); err != nil {
			return nil, err
		}
		item := object{"batchId": batchID, "amount": amount, "note": note, "total": total, "used": used, "createdAt": createdAt.UTC().Format(time.RFC3339)}
		if packID.Valid {
			item["packId"] = packID.String
		}
		if priceFen.Valid {
			item["priceFen"] = priceFen.Int64
		}
		if expires.Valid {
			item["expiresAt"] = expires.Time.UTC().Format(time.RFC3339)
		}
		items = append(items, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

func (s *server) adminCreditPricingUpdate(ctx context.Context, a actor, input object) (any, error) {
	pricesInput := obj(input["prices"])
	if pricesInput == nil && input["creditsPerYuan"] == nil && input["personalMultiplier"] == nil {
		return nil, fail(422, "价目配置必须包含 prices")
	}
	patch := make(map[string]int64, len(pricesInput))
	for key, value := range pricesInput {
		if _, known := defaultCreditPrices[key]; !known {
			return nil, fail(422, "未知计费键 "+key)
		}
		price, ok := value.(float64)
		if !ok || price < 0 || price > 1_000_000 || price != float64(int64(price)) {
			return nil, fail(422, "计费键 "+key+" 的单价须为 0 至 1000000 的整数")
		}
		patch[key] = int64(price)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `INSERT INTO keagent_setting(id,payload) VALUES('credit_pricing','{}') ON CONFLICT(id) DO NOTHING`); err != nil {
		return nil, err
	}
	var raw []byte
	if err = tx.QueryRowContext(ctx, `SELECT payload FROM keagent_setting WHERE id='credit_pricing' FOR UPDATE`).Scan(&raw); err != nil {
		return nil, err
	}
	stored := struct {
		Version int64            `json:"version"`
		Prices  map[string]int64 `json:"prices"`
	}{}
	_ = json.Unmarshal(raw, &stored)
	if stored.Prices == nil {
		stored.Prices = map[string]int64{}
	}
	if price, included := patch["opening"]; included {
		previous, exists := stored.Prices["opening"]
		if !exists || previous < 0 {
			previous = defaultCreditPrices["opening"]
		}
		if price != previous {
			return nil, fail(410, "MiniMax 开场已停用，历史单价不可修改")
		}
		delete(patch, "opening")
	}
	if v, ok := input["version"]; ok && v != fmt.Sprintf("v%d", stored.Version) {
		return nil, fail(409, "价目已更新，请刷新后再修改")
	}
	extra := object{}
	if rawRate, ok := input["creditsPerYuan"]; ok {
		n, valid := rawRate.(float64)
		if !valid || n < 1 || n > 1000000 || float64(int64(n)) != n {
			return nil, fail(422, "每元积分须为 1 至 1000000 的整数")
		}
		extra["creditsPerYuan"] = int64(n)
	}
	if rawMultiplier, ok := input["personalMultiplier"]; ok {
		n, valid := rawMultiplier.(float64)
		if !valid || n < 0.01 || n > 100 || float64(int64(n*100+0.5))/100 != n {
			return nil, fail(422, "个人版倍率须为 0.01 至 100，最多两位小数")
		}
		extra["personalMultiplier"] = n
	}
	if len(patch) == 0 && len(extra) == 0 {
		prices, version, err := readCreditPricing(ctx, tx)
		return object{"prices": prices, "version": version}, err
	}
	for key, price := range patch {
		stored.Prices[key] = price
	}
	next := object{"version": stored.Version + 1, "prices": stored.Prices}
	for k, v := range extra {
		next[k] = v
	}
	if _, err = tx.ExecContext(ctx, `UPDATE keagent_setting SET payload=payload || $1::jsonb WHERE id='credit_pricing'`, mustJSON(next)); err != nil {
		return nil, err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "credit.pricing.update", "credit_pricing", object{"before": json.RawMessage(raw), "after": next}); err != nil {
		return nil, err
	}
	prices, version, err := readCreditPricing(ctx, tx)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return object{"prices": prices, "version": version}, nil
}

func (s *server) adminCreditWelcomeUpdate(ctx context.Context, a actor, input object) (any, error) {
	enabled := input["enabled"] == true
	amount := int64(number(input["amount"]))
	days := int(number(input["validityDays"]))
	if amount < 0 || amount > 1_000_000 {
		return nil, fail(422, "赠送数额无效")
	}
	if days <= 0 || days > 3650 {
		return nil, fail(422, "赠送有效期须为 1–3650 天")
	}
	next := object{"enabled": enabled, "amount": amount, "validityDays": days}
	b, _ := json.Marshal(next)
	if _, err := s.db.ExecContext(ctx, `INSERT INTO keagent_setting(id,payload) VALUES('credit_welcome',$1) ON CONFLICT (id) DO UPDATE SET payload=$1`, b); err != nil {
		return nil, err
	}
	if err := writeCreditAudit(ctx, s.db, a.UserID, "credit.welcome.update", "credit_welcome", next); err != nil {
		return nil, err
	}
	return next, nil
}

func strconvAtoiLimit(raw string, maxValue int64) (int64, error) {
	if raw == "" {
		return 0, errors.New("空值")
	}
	var value int64
	if _, err := fmt.Sscanf(raw, "%d", &value); err != nil || value < 0 || value > maxValue {
		return 0, errors.New("范围外")
	}
	return value, nil
}
