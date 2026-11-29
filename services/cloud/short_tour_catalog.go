package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

const shortTourDefaultID = "short-tour-vision-v1-1"
const shortTourLocalOpeningID = "short-tour-avatar-local"

// Keep historical recipes addressable by exact version. This one-time change
// trims the supplied catalog without filtering out future admin publications.
func simplifyShortTourCatalog(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	marker, err := tx.ExecContext(ctx, `INSERT INTO keagent_setting(id,payload) VALUES('template-library-short-tour-v3','{}') ON CONFLICT(id) DO NOTHING`)
	if err != nil {
		return err
	}
	count, err := marker.RowsAffected()
	if err != nil || count == 0 {
		return err
	}

	load := func(id string) (object, error) {
		var raw []byte
		if err := tx.QueryRowContext(ctx, `SELECT payload || jsonb_build_object('familyId', `+resourceFamilySQL+`) FROM keagent_resource WHERE id=$1`, id).Scan(&raw); err != nil {
			return nil, err
		}
		var resource object
		err := json.Unmarshal(raw, &resource)
		return resource, err
	}
	normal, err := load("bundle:" + shortTourDefaultID)
	if err != nil {
		return err
	}
	oldID := "short-tour-avatar-v1-1"
	legacy, err := load(oldID)
	if err != nil {
		return err
	}
	bundle, err := load("bundle:" + oldID)
	if err != nil {
		return err
	}
	editID := str(obj(obj(obj(bundle["definition"])["parts"])["edit"])["id"])
	edit, err := load(editID)
	if err != nil {
		return err
	}

	recipe := obj(legacy["production"])
	delete(recipe, "opening")
	legacy["id"] = shortTourLocalOpeningID
	edit["id"] = "part:edit:" + shortTourLocalOpeningID
	edit["definition"] = splitProduction(recipe)["edit"]
	bundle["id"] = "bundle:" + shortTourLocalOpeningID
	normalRefs := obj(obj(normal["definition"])["parts"])
	refs := pickFields(normalRefs, "cover", "script")
	refs["edit"] = object{"id": edit["id"], "name": edit["name"], "version": "1.2.0"}
	bundle["definition"] = object{"kind": "bundle", "parts": refs}
	for _, item := range []object{legacy, edit, bundle} {
		item["version"] = "1.2.0"
		item["description"] = "手动选择一段本机经纪人开场视频，保留原声，再接竖屏房源带看。"
		item["published"], item["publishedOnce"] = true, true
		delete(item, "deletedAt")
		delete(item, "previewSegments")
		item["previewDigest"] = productionDigest(item)
		if err := validateResource(item); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO keagent_resource(id,payload) VALUES($1,$2)`, item["id"], mustJSON(item)); err != nil {
			return err
		}
	}

	var seeds []object
	if err := json.Unmarshal(videoTemplateSeeds, &seeds); err != nil {
		return err
	}
	var retired []string
	for _, seed := range seeds {
		id := str(seed["id"])
		retired = append(retired, id, "bundle:"+id)
		for kind, definition := range splitProduction(obj(seed["production"])) {
			partID := "part:" + kind + ":" + digestBytes(mustJSON(definition))
			retired = append(retired, partID, partID+":"+id)
		}
	}
	keep := []string{shortTourDefaultID, "bundle:" + shortTourDefaultID}
	for _, kind := range partKinds {
		keep = append(keep, str(obj(normalRefs[kind])["id"]))
	}
	_, err = tx.ExecContext(ctx, `UPDATE keagent_resource SET payload=payload || jsonb_build_object(
		'deletedAt', now(), 'published', false,
		'publishedOnce', COALESCE(payload->>'published'='true', false) OR COALESCE(payload->>'publishedOnce'='true', false)
	) WHERE `+undeletedResourceSQL+` AND NOT (id = ANY($2::text[]))
	AND (id = ANY($1::text[]) OR payload->'production' ? 'opening' OR payload->'definition' ? 'opening'
		OR payload#>>'{definition,parts,edit,id}' IN (
			SELECT id FROM keagent_resource WHERE payload->'definition' ? 'opening'
		)
	)`, retired, keep)
	if err != nil {
		return err
	}
	return tx.Commit()
}

// Publish new versions only for the two supplied bundles that are still active.
func publishListingFrameCover(ctx context.Context, db *sql.DB) error {
	return publishShortTourRevision(ctx, db, "listing-frame-cover-v1", "", ":listing-frame", shortTourDefaultID, shortTourLocalOpeningID)
}

func publishShortTourQuality(ctx context.Context, db *sql.DB) error {
	return publishShortTourRevision(ctx, db, "short-tour-quality-v1", ":listing-frame", ":quality", shortTourDefaultID, shortTourLocalOpeningID)
}

func publishAgentBuyerScript(ctx context.Context, db *sql.DB) error {
	if err := publishShortTourRevision(ctx, db, "agent-buyer-script-v1", ":listing-frame:quality", ":buyer", shortTourLocalOpeningID); err != nil {
		return err
	}
	if err := publishShortTourRevision(ctx, db, "agent-buyer-script-v2", ":listing-frame:quality:buyer", ":v2", shortTourLocalOpeningID); err != nil {
		return err
	}
	return publishShortTourRevision(ctx, db, "agent-buyer-script-v3", ":listing-frame:quality:buyer:v2", ":dialogue", shortTourLocalOpeningID)
}

func publishAgentSpeechPacing(ctx context.Context, db *sql.DB) error {
	const base = ":listing-frame:quality:buyer:v2:dialogue"
	if err := publishShortTourRevision(ctx, db, "agent-speech-pacing-v1", base, ":speech", shortTourLocalOpeningID); err != nil {
		return err
	}
	return publishShortTourRevision(ctx, db, "agent-speech-pacing-v2", base+":speech", ":rate14", shortTourLocalOpeningID)
}

func publishAgentNarrationTemplates(ctx context.Context, db *sql.DB) error {
	return publishShortTourRevision(ctx, db, "agent-narration-templates-v1", ":listing-frame:quality:buyer:v2:dialogue:speech:rate14", ":narration", shortTourLocalOpeningID)
}

func agentBuyerScript() object {
	return object{
		"overall": "你是陪买家看二手房的经纪人。先通读资料、开场和全部实景，在心里挑出买家看完这套房最值得弄清的一件具体事情。先把它讲成一段能一口气说完的话，再按镜头顺序分给各段。第一句让人想听下去，中间用两处有联系的实景回答，结尾给买家一个能到现场验证的办法。说得像跟身边一个人聊天，室内和结尾共约 85–105 个汉字。每句话都应帮助听者判断这房子适不适合自己的生活。只引用房源资料和画面能支持的事实；只有明确记载才提出售动机，不能把停车条件说成随房附送车位，不能由一张图推断整套朝向、尺寸或通行宽度。",
		"opening": "一句话提出一个和已核实房源特点有关、买家真的会问的问题。",
		"scene":   "第一段把已核实的小区、面积、户型自然带进买家关心的事；开场已经讲过的就省去。开场为空或与房源不符时，直接从本套房的实际情况说起。用生活中的动作来讲，比如两个人同时用一个空间，会在哪里碰头；这样的例子必须有画面支持。每段只推进同一件事一步，可接上句、补证据或提醒一个取舍。每个给定镜头都有对应文字，普通过渡镜头可以很短。少用“再看、接下来、最后看”，不列配置，不替买家下“方便、实用、动线合理”的结论，不编业主故事。",
		"closing": "用一句当面会说的话，邀请买家在现场试一试刚讲到的具体事情。收在这个动作上，不重复小区户型和卖点，不拼接通用私信留言口号。",
	}
}

func publishShortTourRevision(ctx context.Context, db *sql.DB, markerID, predecessor, suffix string, seeds ...string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	marker, err := tx.ExecContext(ctx, `INSERT INTO keagent_setting(id,payload) VALUES($1,'{}') ON CONFLICT DO NOTHING`, markerID)
	if err != nil {
		return err
	}
	count, err := marker.RowsAffected()
	if err != nil || count == 0 {
		return err
	}

	var cover object
	if suffix == ":listing-frame" {
		def := object{"kind": "cover", "design": "short-tour", "brandColor": "#FFD700", "imageSource": "listing-frame", "titleSource": "property", "showFacts": true}
		cover, err = importTemplatePart(ctx, tx, object{"version": "1.0.0", "category": "房源带看"}, def, "listing-frame", true, true)
		if err != nil {
			return err
		}
	}
	var defaultNarration object
	if suffix == ":narration" {
		for _, preset := range []struct{ key, name string }{
			{"chat", "经纪人随口聊"}, {"owner", "聊聊业主为什么卖"}, {"tradeoff", "帮买家拿个主意"},
		} {
			rule := agentNarrationStyles[preset.key]
			def := object{"kind": "script", "language": "zh-CN", "scriptRules": object{
				"narrationOnly": true, "overall": rule, "opening": "用一句话自然引出这套房。",
				"scene": "顺着话题讲已核实的居住细节。", "closing": "顺着前文收住话题。",
			}}
			source := object{"name": preset.name, "version": "1.0.0", "category": "房源带看"}
			ref, err := importTemplatePart(ctx, tx, source, def, "agent-"+preset.key, true, true)
			if err != nil {
				return err
			}
			if preset.key == "chat" {
				defaultNarration = ref
			}
		}
	}
	for _, seed := range seeds {
		oldID := "bundle:" + seed + predecessor
		var raw []byte
		err := tx.QueryRowContext(ctx, `SELECT payload FROM keagent_resource WHERE id=$1 AND payload->>'published'='true' AND `+undeletedResourceSQL+` FOR UPDATE`, oldID).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		var bundle object
		if err := json.Unmarshal(raw, &bundle); err != nil {
			return err
		}
		// Respect versions already reserved by administrators, including drafts.
		var version string
		if err := tx.QueryRowContext(ctx, `SELECT split_part(v,'.',1)||'.'||split_part(v,'.',2)||'.'||(split_part(v,'.',3)::numeric+1)::text
      FROM (SELECT payload->>'version' v FROM keagent_resource WHERE (payload->>'familyId'=$1 OR lower(trim(payload->>'name'))=lower(trim($2)))
        AND payload#>>'{definition,kind}'='bundle' ORDER BY `+resourceVersionOrderSQL+` LIMIT 1) latest`, bundle["familyId"], bundle["name"]).Scan(&version); err != nil {
			return err
		}
		refs := obj(obj(bundle["definition"])["parts"])
		switch suffix {
		case ":quality", ":speech", ":rate14":
			var defaults object
			if err = json.Unmarshal(shortTourQualityDefaults, &defaults); err != nil {
				return err
			}
			kinds := []string{"edit", "script"}
			if suffix != ":quality" {
				kinds = []string{"edit"}
			}
			for _, kind := range kinds {
				var old object
				var body []byte
				if err = tx.QueryRowContext(ctx, `SELECT payload FROM keagent_resource WHERE id=$1`, obj(refs[kind])["id"]).Scan(&body); err != nil {
					return err
				}
				if err = json.Unmarshal(body, &old); err != nil {
					return err
				}
				def := obj(old["definition"])
				if suffix == ":rate14" {
					obj(def["config"])["rate"] = 1.4
				} else if suffix == ":speech" {
					obj(def["config"])["rate"] = 1.3
				} else if kind == "edit" {
					for key, value := range obj(defaults["config"]) {
						obj(def["config"])[key] = value
					}
				} else {
					def["scriptRules"] = defaults["scriptRules"]
				}
				old["version"] = version
				ref, err := importTemplatePart(ctx, tx, old, def, strings.TrimPrefix(str(old["familyId"]), "part:"+kind+":"), true, true)
				if err != nil {
					return err
				}
				refs[kind] = ref
			}
		case ":narration":
			refs["script"] = defaultNarration
			delete(bundle, "previewSegments")
		case ":buyer", ":v2", ":dialogue":
			source := object{"name": "经纪人带看 · 买家关心的事", "version": "1.0.0", "category": bundle["category"]}
			def := object{"kind": "script", "language": "zh-CN", "scriptRules": agentBuyerScript()}
			if suffix != ":buyer" {
				source["version"] = "1.1.0"
				def["scriptRules"] = object{
					"overall": "写一个本地经纪人介绍这套房时会主动聊起的小话题。先想：眼前这个买家，在意什么？只选一个有两处以上实景或房源资料支持的答案。整段像同一个人在跟面前的买家讲话，有好奇、有回应。先在心里写完整条口播，再依次分给镜头；每一段都接前面说过的事。开头引起兴趣，中间解释为什么，最后留个具体的看房话头。室内加结尾共约 90–110 个汉字。只用眼前看得清或资料已核实的事实，不加未核实的业主经历、价格判断、停车权益。",
					"opening": "用一句买家听得懂的口语抛出这套房的看点。",
					"scene":   "进屋第一句话就和买家搭话，可问一句，也可说一个贴近买家的观察。把已核实的小区、面积、户型放进这场对话；自然承接可信的开场，资料冲突就从本套实际情况起讲。优先找镜头之间的关系：房间相连、生活功能安排在哪里、什么空间因而留给了人。一个房间可以给前一段补个细节，转镜不用重新报房间名。举例：若房源确有独立书房，可以聊‘你在家开会的时候，家里人还能照常在客厅看电视’，后面几个镜头接着解释这个安排。请另选适合本套的具体角度。用‘你看’‘要是你平时…’这样的自然句子，少用电报式短句。禁止根据照片猜宽窄、尺寸、能否错身、碰撞、拥挤、光照时长或设备能否运转。画面没有证据就换一个有根据的观察，不必逐处挑毛病或报家具。",
					"closing": "沿着开头聊的事，以经纪人的口吻邀请买家到现场看一个明确的地方或试一段日常动线。用完整自然的一句话收住。不建议试用屋主的器具、用水或翻动物品，不说通用的私信留言口号。",
				}
			}
			if suffix == ":dialogue" {
				source["version"] = "1.2.0"
				obj(def["scriptRules"])["continuation"] = "经纪人已经出镜。现在写他会当面对买家说的一小段话。首个室内段必须提出一个具体到本套的问题，直接对‘你’发问，问句以问号结束；用已核实的小区或户型自然定位房源。选择一个后面的画面真能回答的问题，别问空泛的‘你觉得怎么样’。接下来的所有室内段合起来给出一个回答：用一处画面解释，再用另一处补充，允许一句话跨镜头。画面只是证据，别把每张图讲成物品清单。收尾必须接回最初的问题，让买家知道来现场具体看什么。写完在心里把每段连读一次，删掉不回答开头问题的句子，再输出分段。"
			}
			ref, err := importTemplatePart(ctx, tx, source, def, "agent-buyer", true, true)
			if err != nil {
				return err
			}
			if suffix != ":buyer" {
				if _, err := tx.ExecContext(ctx, `UPDATE keagent_resource SET payload=payload||'{"published":false}'::jsonb WHERE id=$1`, obj(refs["script"])["id"]); err != nil {
					return err
				}
			}
			refs["script"] = ref
		case ":listing-frame":
			refs["cover"] = cover
		}
		bundle["id"], bundle["version"] = oldID+suffix, version
		bundle["previewDigest"] = productionDigest(bundle)
		if err := validateResource(bundle); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE keagent_resource SET payload=payload||'{"published":false}'::jsonb WHERE id=$1`, oldID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO keagent_resource(id,payload) VALUES($1,$2)`, bundle["id"], mustJSON(bundle)); err != nil {
			return err
		}
	}
	if suffix == ":narration" {
		// Keep pinned parts usable in other published or saved combinations.
		_, err = tx.ExecContext(ctx, `UPDATE keagent_resource old SET payload=payload||'{"published":false}'::jsonb
			WHERE payload->>'familyId'='part:script:agent-buyer' AND payload->>'published'='true'
			AND NOT EXISTS (SELECT 1 FROM keagent_resource b WHERE b.payload#>>'{definition,parts,script,id}'=old.id AND b.payload->>'published'='true' AND NOT b.payload ? 'deletedAt')
			AND NOT EXISTS (SELECT 1 FROM keagent_factory_mix m WHERE m.saved AND m.parts#>>'{script,id}'=old.id)`)
		if err != nil {
			return err
		}
	}
	if suffix != ":listing-frame" {
		return tx.Commit()
	}
	// Historical versions still resolve the retired cover by its pinned ID.
	_, err = tx.ExecContext(ctx, `UPDATE keagent_resource old SET payload=old.payload ||
		jsonb_build_object('published',false,'deletedAt',now(),'publishedOnce',true)
		WHERE old.id=(SELECT payload#>>'{definition,parts,cover,id}' FROM keagent_resource WHERE id=$1)
		AND old.id<>$2 AND old.payload#>>'{definition,kind}'='cover' AND NOT old.payload ? 'deletedAt'
		AND NOT EXISTS (SELECT 1 FROM keagent_resource b WHERE b.payload#>>'{definition,parts,cover,id}'=old.id
			AND b.payload->>'published'='true' AND NOT b.payload ? 'deletedAt')
		AND NOT EXISTS (SELECT 1 FROM keagent_factory_mix m WHERE m.saved AND m.parts#>>'{cover,id}'=old.id)`,
		"bundle:"+shortTourDefaultID, cover["id"])
	if err != nil {
		return err
	}
	return tx.Commit()
}
