package main

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"strconv"
	"time"
)

// amount measures available credits. spent measures settled consumption and
// is independent of available balance because the debit happened at reservation.
const reportMetrics = `COALESCE(sum(amount) FILTER(WHERE kind='topup'),0) topup,
 COALESCE(sum(amount) FILTER(WHERE kind='redeem'),0) redeem, COALESCE(sum(amount) FILTER(WHERE kind='supplement'),0) supplement,
 COALESCE(sum(amount) FILTER(WHERE kind='gift'),0) gift, COALESCE(sum(amount) FILTER(WHERE kind='adjust_in'),0) adjust_in,
 -COALESCE(sum(amount) FILTER(WHERE kind='adjust_out'),0) adjust_out, -COALESCE(sum(amount) FILTER(WHERE kind='hold'),0) reserved,
 COALESCE(sum(amount) FILTER(WHERE kind='release'),0) released, COALESCE(sum(spent),0) spent,
 -COALESCE(sum(amount) FILTER(WHERE kind='expire'),0) expired,-COALESCE(sum(amount) FILTER(WHERE kind='clawback'),0) clawback,
 COALESCE(sum(amount_fen) FILTER(WHERE kind='receipt'),0) receipt_fen, COALESCE(sum(amount_fen) FILTER(WHERE kind='refund'),0) refund_fen,
 COALESCE(sum(amount),0) net`

func creditReport(ctx context.Context, tx *sql.Tx, access staffAccess, q url.Values) (any, error) {
	owner, store := q.Get("ownerId"), q.Get("storeId")
	if !access.platform {
		if store != "" && store != access.store {
			return nil, fail(403, "仅可查看本店流水")
		}
		store = access.store
		if owner != "" {
			var visible bool
			err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_account_profile WHERE user_id=$1 AND store_id=$2)
    OR EXISTS(SELECT 1 FROM keagent_credit_ledger WHERE owner_id=$1 AND store_at_event=$2)`, owner, store).Scan(&visible)
			if err != nil {
				return nil, err
			}
			if !visible {
				return nil, fail(403, "无权查看此用户积分")
			}
		}
	}
	if len(owner) > 256 || len(store) > 256 {
		return nil, fail(422, "筛选条件无效")
	}
	from, to := q.Get("from"), q.Get("to")
	for _, day := range []string{from, to} {
		if day != "" {
			if _, err := time.Parse(time.DateOnly, day); err != nil || day < "1900-01-01" || day > "9998-12-31" {
				return nil, fail(422, "日期格式无效")
			}
		}
	}
	if from != "" && to != "" && from > to {
		return nil, fail(422, "开始日期不能晚于结束日期")
	}
	page := 1
	if v := q.Get("page"); v != "" {
		n, e := strconv.Atoi(v)
		if e != nil || n < 1 || n > 10000000 {
			return nil, fail(422, "页码无效")
		}
		page = n
	}
	const size = 30
	restriction := ""
	if !access.platform {
		restriction = " AND kind NOT IN ('receipt','refund')"
	}
	scope := `WITH scoped AS (SELECT e.* FROM keagent_credit_events e WHERE ($1='' OR owner_id=$1) AND ($2='' OR store_id=$2 OR ($2=':unknown' AND store_id IS NULL) OR ($2=':personal' AND store_id=''))` + restriction + `),
 bounds AS (SELECT COALESCE(NULLIF($3,'')::date,(SELECT min((created_at AT TIME ZONE 'Asia/Shanghai')::date) FROM scoped), (now() AT TIME ZONE 'Asia/Shanghai')::date) lo,
 COALESCE(NULLIF($4,'')::date,(now() AT TIME ZONE 'Asia/Shanghai')::date) hi),
 dated AS (SELECT s.*,(s.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day FROM scoped s,bounds WHERE s.created_at >= (lo::timestamp AT TIME ZONE 'Asia/Shanghai') AND s.created_at < ((hi+1)::timestamp AT TIME ZONE 'Asia/Shanghai')) `
	args := []any{owner, store, from, to}
	totals, err := channelList(ctx, tx, scope+`SELECT `+reportMetrics+`,
 (SELECT COALESCE(sum(amount),0) FROM scoped,bounds WHERE created_at<lo::timestamp AT TIME ZONE 'Asia/Shanghai') opening,
 (SELECT COALESCE(sum(amount),0) FROM scoped,bounds WHERE created_at<(hi+1)::timestamp AT TIME ZONE 'Asia/Shanghai') closing,
 CASE WHEN $2='' THEN (SELECT COALESCE(sum(remaining),0) FROM keagent_credit_lot WHERE ($1='' OR owner_id=$1) AND (expires_at IS NULL OR expires_at>now()))
 ELSE (SELECT COALESCE(sum(amount),0) FROM scoped) END AS available,
 CASE WHEN $2='' THEN (SELECT COALESCE(sum(held),0) FROM keagent_credit_lot WHERE $1='' OR owner_id=$1)
 ELSE (SELECT COALESCE(-sum(e.amount),0) FROM scoped e JOIN keagent_credit_hold h ON h.id=e.hold_id AND h.state='held' WHERE e.kind='hold') END AS held FROM dated`, args...)
	if err != nil {
		return nil, err
	}
	view := q.Get("view")
	var rows []channelRow
	var total int64
	switch view {
	case "daily":
		err = tx.QueryRowContext(ctx, scope+"SELECT greatest(0,hi-lo+1) FROM bounds", args...).Scan(&total)
		if err != nil {
			return nil, err
		}
		dayQuery := scope + `, page_days AS (SELECT hi-i AS day FROM bounds CROSS JOIN generate_series($5::int,least(hi-lo,$5::int+29)) i),
  sums AS (SELECT day,` + reportMetrics + ` FROM page_days LEFT JOIN dated USING(day) GROUP BY day),
  baseline AS (SELECT COALESCE(sum(amount),0) n FROM scoped WHERE created_at < (SELECT min(day)::timestamp AT TIME ZONE 'Asia/Shanghai' FROM page_days))
  SELECT to_char(day,'YYYY-MM-DD') AS date, sums.*,(baseline.n+sum(net) OVER (ORDER BY day)-net) opening,
  (baseline.n+sum(net) OVER (ORDER BY day)) closing FROM sums,baseline ORDER BY day DESC`
		rows, err = channelList(ctx, tx, dayQuery, append(args, (page-1)*size)...)
	case "entries":
		kinds := q.Get("kind")
		op, ref := q.Get("op"), q.Get("reference")
		if len(kinds) > 32 || len(op) > 150 || len(ref) > 500 {
			return nil, fail(422, "明细筛选无效")
		}
		cond := ` AND ($5='' OR e.kind=$5) AND ($6='' OR e.op=$6) AND ($7='' OR e.hold_id=$7 OR e.ref_id=$7 OR e.task_ref=$7) `
		params := append(args, kinds, op, ref)
		err = tx.QueryRowContext(ctx, scope+"SELECT count(*) FROM dated e WHERE true"+cond, params...).Scan(&total)
		if err != nil {
			return nil, err
		}
		// Compute running balances before filtering types or dates, including historical imports.
		query := scope + `, balances AS (SELECT s.*,sum(amount) OVER(PARTITION BY owner_id ORDER BY created_at,entry_no,id ROWS UNBOUNDED PRECEDING) AS balance FROM scoped s)
  SELECT e.id,e.owner_id,COALESCE(u.name,e.owner_id) name,e.store_id,e.kind,e.op,e.amount,e.spent,e.amount_fen,e.balance,e.ref_id,e.hold_id,e.task_ref,e.note,e.operator_id,
  COALESCE(NULLIF(actor.name,''),e.operator_id,'') operator_name,e.created_at FROM balances e CROSS JOIN bounds
  LEFT JOIN "user" u ON u.id=e.owner_id LEFT JOIN "user" actor ON actor.id=e.operator_id WHERE e.created_at>=lo::timestamp AT TIME ZONE 'Asia/Shanghai' AND e.created_at<(hi+1)::timestamp AT TIME ZONE 'Asia/Shanghai'` + cond
		rows, err = channelList(ctx, tx, query+" ORDER BY e.created_at DESC,e.entry_no DESC,e.id DESC LIMIT 30 OFFSET $8", append(params, (page-1)*size)...)
	case "", "groups":
		group := q.Get("group")
		var key, label string
		switch group {
		case "", "user":
			key = "e.owner_id"
			label = "COALESCE(NULLIF(u.name,''),e.owner_id)"
		case "store":
			key = "COALESCE(NULLIF(e.store_id,''),CASE WHEN e.store_id IS NULL THEN ':unknown' ELSE ':personal' END)"
			label = "COALESCE(st.name,CASE WHEN e.store_id IS NULL THEN '历史归属待核实' ELSE '未归属门店' END)"
		case "op":
			key = "e.op"
			label = "e.op"
		default:
			return nil, fail(422, "统计维度无效")
		}
		groups := scope + fmt.Sprintf(`, grouped AS (SELECT %s key,%s label,%s FROM dated e LEFT JOIN "user" u ON u.id=e.owner_id LEFT JOIN keagent_store st ON st.id=e.store_id %s GROUP BY 1,2) `, key, label, reportMetrics, map[bool]string{true: "WHERE e.kind='capture'"}[group == "op"])
		err = tx.QueryRowContext(ctx, groups+"SELECT count(*) FROM grouped", args...).Scan(&total)
		if err != nil {
			return nil, err
		}
		rows, err = channelList(ctx, tx, groups+"SELECT * FROM grouped ORDER BY spent DESC,topup DESC,key LIMIT 30 OFFSET $5", append(args, (page-1)*size)...)
	default:
		return nil, fail(422, "报表视图无效")
	}
	if err != nil {
		return nil, err
	}
	// Cash receipts are reserved for platform administrators; scoped accounting still shows issued credits.
	if !access.platform {
		for _, row := range append(rows, totals...) {
			for _, key := range []string{"receiptFen", "refundFen", "amountFen", "note"} {
				delete(row, key)
			}
		}
	}
	return object{"items": rows, "totals": totals[0], "total": total, "pageSize": size}, nil
}
