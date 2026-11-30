package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/url"
	"slices"
	"strings"
)

// Old copies have no link. Use their catalog type and name until a version is saved.
const resourceFamilySQL = `COALESCE(payload->>'familyId', 'legacy:' || jsonb_build_array(payload->>'type', lower(trim(payload->>'name')))::text)`
const resourceVersionOrderSQL = `CASE WHEN payload->>'version' ~ '^[0-9]+(\.[0-9]+)*$' THEN string_to_array(payload->>'version', '.')::numeric[] END DESC NULLS LAST, payload->>'version' DESC, id`
const productionResourceSQL = `payload->>'type'='video' AND payload->'production'->>'schemaVersion' IN ('1','2')`
const managedResourceSQL = `((` + productionResourceSQL + `) OR payload ? 'definition')`
const undeletedResourceSQL = `NOT (payload ? 'deletedAt')`

func resourceAuditFields(resource object) object {
	info := pickFields(resource, "name", "type", "version")
	if kind := obj(resource["definition"])["kind"]; kind != nil {
		info["type"] = kind
	}
	return info
}

func resourceFamily(ctx context.Context, tx *sql.Tx, target, source string, input object) (string, error) {
	anchor := target
	if source != "" {
		anchor = source
	}
	var family, kind, definitionKind string
	err := tx.QueryRowContext(ctx, `SELECT `+resourceFamilySQL+`, COALESCE(payload->>'type',''), COALESCE(payload->'definition'->>'kind','') FROM keagent_resource WHERE id=$1`, anchor).Scan(&family, &kind, &definitionKind)
	if errors.Is(err, sql.ErrNoRows) {
		if source != "" {
			return "", fail(404, "来源模板版本不存在")
		}
		family = "id:" + target
	} else if err != nil {
		return "", err
	}
	if source != "" && (input["type"] != kind || str(obj(input["definition"])["kind"]) != definitionKind || input["published"] == true) {
		return "", fail(422, "更新版本须使用原模板类型并先保存草稿")
	}
	// Every write locks the family before any row, including switches across two versions.
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('keagent-resource-family:' || $1, 0))`, family); err != nil {
		return "", err
	}
	if source != "" {
		var exists bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_resource WHERE id=$1 AND `+undeletedResourceSQL+`)`, source).Scan(&exists); err != nil {
			return "", err
		}
		if !exists {
			return "", fail(404, "来源模板版本不存在")
		}
	}
	return family, nil
}

func deleteResourceFamily(ctx context.Context, tx *sql.Tx, target string) (object, error) {
	if strings.TrimSpace(target) == "" {
		return nil, fail(422, "请选择要删除的模板")
	}
	family, err := resourceFamily(ctx, tx, target, "", nil)
	if err != nil {
		return nil, err
	}
	var raw []byte
	err = tx.QueryRowContext(ctx, `SELECT payload FROM keagent_resource WHERE id=$1 AND `+managedResourceSQL, target).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fail(404, "模板不存在")
	}
	if err != nil {
		return nil, err
	}
	var resource object
	if err = json.Unmarshal(raw, &resource); err != nil {
		return nil, err
	}
	if resource["deletedAt"] != nil {
		return nil, nil
	}
	// Preserve exact version data for existing tasks and keep built-in templates from being reseeded.
	_, err = tx.ExecContext(ctx, `UPDATE keagent_resource SET payload=payload || jsonb_build_object(
		'deletedAt', now(), 'published', false,
		'publishedOnce', COALESCE(payload->>'published'='true', false) OR COALESCE(payload->>'publishedOnce'='true', false)
	) WHERE `+resourceFamilySQL+`=$1 AND `+undeletedResourceSQL, family)
	return resourceAuditFields(resource), err
}

func queryResourceVersions(ctx context.Context, db adminQuerier, id string) ([]any, error) {
	rr, err := db.QueryContext(ctx, `SELECT `+currentBundlePayloadSQL()+` FROM keagent_resource WHERE `+undeletedResourceSQL+` AND `+managedResourceSQL+` AND `+resourceFamilySQL+
		`=(SELECT `+resourceFamilySQL+` FROM keagent_resource WHERE id=$1 AND `+undeletedResourceSQL+` AND `+managedResourceSQL+`) ORDER BY `+resourceVersionOrderSQL, id)
	if err != nil {
		return nil, err
	}
	defer rr.Close()
	result := []any{}
	for rr.Next() {
		var b []byte
		var item object
		if err = rr.Scan(&b); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(b, &item); err != nil {
			return nil, err
		}
		result = append(result, publicResource(item))
	}
	if err = rr.Err(); err != nil {
		return nil, err
	}
	if len(result) == 0 {
		return nil, fail(404, "模板不存在")
	}
	return result, nil
}

func validateResource(input object) error {
	for _, field := range []struct {
		name     string
		maximum  int
		required bool
	}{
		{"name", 120, true}, {"version", 40, true}, {"description", 4000, false}, {"category", 80, false}, {"thumbnail", 2048, false},
	} {
		value, ok := input[field.name].(string)
		if (!ok && input[field.name] != nil) || len([]rune(value)) > field.maximum || (field.required && strings.TrimSpace(value) == "") {
			return fail(422, "资源字段无效："+field.name)
		}
	}
	if !slices.Contains([]string{"video", "style", "prompt", "cover", "subtitle"}, str(input["type"])) {
		return fail(422, "资源类型无效")
	}
	if input["published"] != nil {
		if _, ok := input["published"].(bool); !ok {
			return fail(422, "上下架状态必须为布尔值")
		}
	}
	if input["sizeMb"] != nil {
		size, ok := input["sizeMb"].(float64)
		if !ok || math.IsNaN(size) || math.IsInf(size, 0) || size < 0 || size > 100000 {
			return fail(422, "资源大小无效")
		}
	}
	if modes, ok := input["compatibleModes"].([]any); ok {
		if len(modes) < 1 || len(modes) > 2 {
			return fail(422, "请选择适用的视频模式")
		}
		seen := map[string]bool{}
		for _, mode := range modes {
			value := str(mode)
			if (value != "voiceover" && value != "avatar") || seen[value] {
				return fail(422, "适用视频模式无效或重复")
			}
			seen[value] = true
		}
	} else if input["compatibleModes"] != nil {
		return fail(422, "适用视频模式无效")
	}
	thumbnail := str(input["thumbnail"])
	if thumbnail != "" {
		u, err := url.Parse(thumbnail)
		local := strings.HasPrefix(thumbnail, "/media/") && !strings.Contains(thumbnail, "..") && !strings.ContainsAny(thumbnail, "\\?#")
		remote := err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && u.Fragment == ""
		if !local && !remote {
			return fail(422, "缩略图请填写公共图片地址或 /media/ 本地资源路径")
		}
	}
	if input["definition"] != nil {
		return validateCatalogTemplate(input)
	}
	if input["production"] != nil {
		return validateProduction(input)
	}
	return nil
}
