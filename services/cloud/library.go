package main

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
)

const librarySchema = `
CREATE TABLE IF NOT EXISTS keagent_music_category(owner_id text NOT NULL,name text NOT NULL,PRIMARY KEY(owner_id,name));
CREATE TABLE IF NOT EXISTS keagent_library_item(owner_id text NOT NULL,kind text NOT NULL,item_id text NOT NULL,revision bigint NOT NULL,title text NOT NULL DEFAULT '',manifest jsonb NOT NULL DEFAULT '{}',deleted_at timestamptz,PRIMARY KEY(owner_id,kind,item_id));
ALTER TABLE keagent_library_item ADD COLUMN IF NOT EXISTS removed_property jsonb;
ALTER TABLE keagent_library_item ADD COLUMN IF NOT EXISTS total_bytes bigint;
CREATE TABLE IF NOT EXISTS keagent_library_blob(owner_id text NOT NULL,hash text NOT NULL,bytes bigint NOT NULL,md5 text NOT NULL,verified boolean NOT NULL DEFAULT false,touched_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(owner_id,hash));
ALTER TABLE keagent_library_blob ADD COLUMN IF NOT EXISTS delete_after timestamptz;
CREATE INDEX IF NOT EXISTS keagent_library_blob_age ON keagent_library_blob(touched_at);
`

type libraryFile struct {
	Path  string `json:"path"`
	Hash  string `json:"hash"`
	Bytes int64  `json:"bytes"`
	MD5   string `json:"md5"`
}
type libraryManifest struct {
	Data  json.RawMessage `json:"data"`
	Files []libraryFile   `json:"files"`
}
type libraryInput struct {
	Kind, ID, Title string
	Revision        int64
	File            libraryFile
	Changes         []struct{ Add, Remove string }
	Manifest        libraryManifest
}
type ossLibrary struct {
	client *oss.Client
	bucket string
}

func configuredLibrary() *ossLibrary {
	bucket := os.Getenv("KEAGENT_MEDIA_OSS_BUCKET")
	if bucket == "" || os.Getenv("OSS_ACCESS_KEY_ID") == "" || os.Getenv("OSS_ACCESS_KEY_SECRET") == "" {
		return nil
	}
	region := os.Getenv("KEAGENT_MEDIA_OSS_REGION")
	if region == "" {
		region = "cn-beijing"
	}
	cfg := oss.LoadDefaultConfig().WithRegion(region).WithAdditionalHeaders([]string{"content-length"}).WithCredentialsProvider(credentials.NewEnvironmentVariableCredentialsProvider())
	return &ossLibrary{oss.NewClient(cfg), bucket}
}
func libraryKey(user, hash string) string {
	return "personal-media/v1/" + digestBytes([]byte(user)) + "/" + hash
}
func validLibraryFile(f libraryFile) bool {
	md, e := base64.StdEncoding.DecodeString(f.MD5)
	return e == nil && len(md) == 16 && f.Bytes > 0 && f.Bytes <= 5<<30 && assetHash.MatchString(f.Hash)
}
func (s *server) library(ctx context.Context, a actor, op string, body []byte) (any, error) {
	var in libraryInput
	if json.Unmarshal(body, &in) != nil {
		return nil, fail(422, "素材参数无效")
	}
	listCategories := func(q interface {
		QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	}) ([]string, error) {
		rs, e := q.QueryContext(ctx, "SELECT name FROM keagent_music_category WHERE owner_id=$1 ORDER BY name", a.UserID)
		if e != nil {
			return nil, e
		}
		defer rs.Close()
		names := []string{}
		for rs.Next() {
			var name string
			if e = rs.Scan(&name); e != nil {
				return nil, e
			}
			names = append(names, name)
		}
		return names, rs.Err()
	}
	store := s.mediaStore
	if op == "list" {
		rs, e := s.db.QueryContext(ctx, `SELECT kind,item_id,title,revision,deleted_at IS NOT NULL,COALESCE(deleted_at>now()-interval '7 days',false) AND manifest ? 'files',
			COALESCE(total_bytes,(SELECT sum((f->>'bytes')::bigint) FROM jsonb_array_elements(manifest->'files') f),0),
			COALESCE(CASE WHEN kind='music' THEN manifest#>'{data}' WHEN kind='opening' THEN manifest#>'{data,clip}' ELSE NULL END,'null'::jsonb) FROM keagent_library_item WHERE owner_id=$1 ORDER BY kind,item_id`, a.UserID)
		if e != nil {
			return nil, e
		}
		defer rs.Close()
		items := []object{}
		for rs.Next() {
			var k, i, t string
			var r, b int64
			var deleted, recoverable bool
			var preview json.RawMessage
			if e = rs.Scan(&k, &i, &t, &r, &deleted, &recoverable, &b, &preview); e != nil {
				return nil, e
			}
			items = append(items, object{"kind": k, "id": i, "title": t, "revision": r, "bytes": b, "deleted": deleted, "recoverable": recoverable, "preview": preview})
		}
		if e = rs.Err(); e != nil {
			return nil, e
		}
		names, e := listCategories(s.db)
		return object{"configured": store != nil, "items": items, "musicCategories": names}, e
	}
	if store == nil {
		return nil, fail(503, "云端素材同步暂未开通，素材仅保存在本机")
	}
	if op == "put" || op == "seal" {
		f := in.File
		if !validLibraryFile(f) {
			return nil, fail(422, "素材文件信息异常，请重试")
		}
		key := libraryKey(a.UserID, f.Hash)
		if op == "put" {
			var ready bool
			e := s.db.QueryRowContext(ctx, `INSERT INTO keagent_library_blob(owner_id,hash,bytes,md5) VALUES($1,$2,$3,$4) ON CONFLICT(owner_id,hash) DO UPDATE SET touched_at=now() WHERE keagent_library_blob.bytes=$3 AND keagent_library_blob.md5=$4 AND keagent_library_blob.delete_after IS NULL RETURNING verified`, a.UserID, f.Hash, f.Bytes, f.MD5).Scan(&ready)
			if errors.Is(e, sql.ErrNoRows) {
				return nil, fail(409, "文件信息冲突或正在清理，请稍后重试")
			}
			if e != nil {
				return nil, e
			}
			if ready {
				return object{"ready": true}, nil
			}
			p, e := store.client.Presign(ctx, &oss.PutObjectRequest{Bucket: &store.bucket, Key: &key, ContentLength: &f.Bytes, ContentMD5: &f.MD5, ForbidOverwrite: oss.Ptr("true")}, oss.PresignExpires(10*time.Minute))
			if e != nil {
				return nil, e
			}
			return object{"url": p.URL, "headers": p.SignedHeaders}, nil
		}
		head, e := store.client.HeadObject(ctx, &oss.HeadObjectRequest{Bucket: &store.bucket, Key: &key})
		if e != nil {
			return nil, fail(409, "云端尚未收到上传文件，请检查网络后重试")
		}
		md, _ := base64.StdEncoding.DecodeString(f.MD5)
		if head.ContentLength != f.Bytes || !(oss.ToString(head.ContentMD5) == f.MD5 || strings.EqualFold(strings.Trim(oss.ToString(head.ETag), "\""), hex.EncodeToString(md))) {
			return nil, fail(409, "文件上传校验失败，请检查网络后重新同步")
		}
		res, e := s.db.ExecContext(ctx, `UPDATE keagent_library_blob SET verified=true,touched_at=now() WHERE owner_id=$1 AND hash=$2 AND bytes=$3 AND md5=$4 AND delete_after IS NULL`, a.UserID, f.Hash, f.Bytes, f.MD5)
		if e != nil {
			return nil, e
		}
		n, _ := res.RowsAffected()
		if n != 1 {
			return nil, fail(409, "上传授权已失效")
		}
		return object{"ready": true}, nil
	}
	if op != "music-categories" && (!sourceTaskID.MatchString(in.ID) || (in.Kind != "property" && in.Kind != "film" && in.Kind != "opening" && in.Kind != "music")) {
		return nil, fail(422, "素材标识无效")
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	changed := realtimeEvent{Type: "library.changed", UserID: a.UserID, ExcludeDeviceID: a.DeviceID}
	var active bool
	e = tx.QueryRowContext(ctx, `SELECT true FROM keagent_active_desktop WHERE owner_id=$1 AND device_id=$2 AND session_id=$3 FOR SHARE`, a.UserID, a.DeviceID, a.SessionID).Scan(&active)
	if errors.Is(e, sql.ErrNoRows) {
		return nil, fail(403, "当前电脑登录资格已变更")
	}
	if e != nil {
		return nil, e
	}
	if _, e = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,1))", a.UserID); e != nil {
		return nil, e
	}
	if op == "music-categories" {
		for _, change := range in.Changes {
			for _, name := range []string{change.Remove, change.Add} {
				if len([]rune(name)) > 30 || strings.TrimSpace(name) != name || strings.ContainsRune(name, 0) {
					return nil, fail(422, "合集名称无效")
				}
			}
			if change.Remove != "" {
				if _, e = tx.ExecContext(ctx, "DELETE FROM keagent_music_category WHERE owner_id=$1 AND name=$2", a.UserID, change.Remove); e != nil {
					return nil, e
				}
			}
			if change.Add != "" {
				if _, e = tx.ExecContext(ctx, "INSERT INTO keagent_music_category(owner_id,name) VALUES($1,$2) ON CONFLICT DO NOTHING", a.UserID, change.Add); e != nil {
					return nil, e
				}
			}
		}
		names, e := listCategories(tx)
		if e != nil {
			return nil, e
		}
		if len(in.Changes) == 0 {
			return names, tx.Commit()
		}
		return names, s.commitEvent(ctx, tx, changed)
	}
	var rev int64
	var deleted, recoverable bool
	var raw []byte
	e = tx.QueryRowContext(ctx, `SELECT revision,deleted_at IS NOT NULL,COALESCE(deleted_at>now()-interval '7 days',false),manifest FROM keagent_library_item WHERE owner_id=$1 AND kind=$2 AND item_id=$3 FOR UPDATE`, a.UserID, in.Kind, in.ID).Scan(&rev, &deleted, &recoverable, &raw)
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return nil, e
	}
	switch op {
	case "bind":
		if in.Kind != "film" || deleted || rev == 0 {
			return nil, fail(404, "云端成片不存在")
		}
		var copies artifactAssets
		if json.Unmarshal(in.Manifest.Data, &copies) != nil {
			return nil, fail(422, "成片文件无效")
		}
		var artifactID string
		if e = tx.QueryRowContext(ctx, "SELECT id FROM keagent_video_artifact WHERE owner_id=$1 AND producer='panorama' AND task_id=$2 ORDER BY source_revision DESC LIMIT 1", a.UserID, in.ID).Scan(&artifactID); e != nil {
			return nil, fail(404, "成片尚未登记到作品库")
		}
		original, err := readExchangeArtifact(ctx, tx, a.UserID, artifactID, " FOR SHARE")
		if err != nil {
			return nil, err
		}
		for _, pair := range [][2]string{{original.Assets.Video, copies.Video}, {original.Assets.Cover, copies.Cover}, {original.Assets.Subtitle, copies.Subtitle}} {
			if pair[0] == "" && pair[1] == "" {
				continue
			}
			source, err := readExchangeAsset(ctx, tx, a.UserID, pair[0], true)
			if err != nil {
				return nil, err
			}
			copy, err := readExchangeAsset(ctx, tx, a.UserID, pair[1], true)
			if err != nil {
				return nil, err
			}
			if copy.Location.DeviceID != a.DeviceID || copy.assetMetadata != source.assetMetadata || copy.Availability.State != "available" {
				return nil, fail(409, "本机文件与原成片不一致")
			}
			if _, e = tx.ExecContext(ctx, "INSERT INTO keagent_asset_copy VALUES($1,$2,$3,$4) ON CONFLICT(owner_id,original_id,device_id) DO UPDATE SET copy_id=excluded.copy_id", a.UserID, source.ID, a.DeviceID, copy.ID); e != nil {
				return nil, e
			}
		}
		return object{"id": artifactID}, s.commitEvent(ctx, tx, changed)
	case "get":
		if rev == 0 || deleted {
			return nil, fail(404, "素材已删除或不存在")
		}
		var m libraryManifest
		if e = json.Unmarshal(raw, &m); e != nil {
			return nil, e
		}
		urls := map[string]string{}
		for _, f := range m.Files {
			if urls[f.Hash] != "" {
				continue
			}
			key := libraryKey(a.UserID, f.Hash)
			p, err := store.client.Presign(ctx, &oss.GetObjectRequest{Bucket: &store.bucket, Key: &key}, oss.PresignExpires(30*time.Minute))
			if err != nil {
				return nil, err
			}
			urls[f.Hash] = p.URL
		}
		return object{"manifest": m, "urls": urls, "revision": rev}, nil
	case "commit":
		if !deleted && rev == in.Revision+1 && len(raw) > 0 {
			var previous libraryManifest
			if json.Unmarshal(raw, &previous) == nil {
				wanted, _ := json.Marshal(in.Manifest)
				stored, _ := json.Marshal(previous)
				var same bool
				if err := tx.QueryRowContext(ctx, "SELECT $1::jsonb=$2::jsonb", wanted, stored).Scan(&same); err != nil {
					return nil, err
				}
				if same {
					return object{"revision": rev}, nil
				}
			}
		}
		if deleted || rev != in.Revision {
			return nil, fail(409, "云端版本已变化，请重新读取")
		}
		if len(in.Manifest.Files) == 0 || len(in.Manifest.Files) > 4096 || !json.Valid(in.Manifest.Data) || len(in.Title) > 600 {
			return nil, fail(422, "素材清单无效")
		}
		if in.Kind == "property" {
			var exists bool
			if e = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_workspace w,jsonb_array_elements(w.payload->'properties') p WHERE owner_id=$1 AND p->>'id'=$2)`, a.UserID, in.ID).Scan(&exists); e != nil {
				return nil, e
			}
			if !exists {
				return nil, fail(404, "房源不存在")
			}
		}
		raw, e = json.Marshal(in.Manifest)
		if e != nil {
			return nil, e
		}
		var valid bool
		e = tx.QueryRowContext(ctx, `SELECT NOT EXISTS(SELECT 1 FROM jsonb_array_elements($2::jsonb->'files') f LEFT JOIN keagent_library_blob b ON b.owner_id=$1 AND b.hash=f->>'hash' AND b.verified WHERE b.bytes IS DISTINCT FROM (f->>'bytes')::bigint OR b.md5 IS DISTINCT FROM f->>'md5')`, a.UserID, raw).Scan(&valid)
		if e != nil {
			return nil, e
		}
		if !valid {
			return nil, fail(409, "素材文件尚未全部上传")
		}
		var totalBytes int64
		for _, file := range in.Manifest.Files {
			totalBytes += file.Bytes
		}
		_, e = tx.ExecContext(ctx, `INSERT INTO keagent_library_item(owner_id,kind,item_id,title,revision,manifest,total_bytes) VALUES($1,$2,$3,$4,1,$5,$6)
			ON CONFLICT(owner_id,kind,item_id) DO UPDATE SET title=excluded.title,revision=keagent_library_item.revision+1,manifest=excluded.manifest,total_bytes=excluded.total_bytes`, a.UserID, in.Kind, in.ID, in.Title, raw, totalBytes)
	case "delete", "restore":
		if rev != in.Revision || rev == 0 {
			return nil, fail(409, "云端版本已变化")
		}
		if op == "restore" && (!deleted || !recoverable) {
			return nil, fail(409, "已超过可恢复期限")
		}
		if op == "restore" && in.Kind == "property" {
			var ok bool
			e = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_workspace w,jsonb_array_elements(w.payload->'properties') p WHERE owner_id=$1 AND p->>'id'=$2)`, a.UserID, in.ID).Scan(&ok)
			if e != nil {
				return nil, e
			}
			if !ok {
				res, err := tx.ExecContext(ctx, `UPDATE keagent_workspace w SET payload=jsonb_set(w.payload,'{properties}',coalesce(w.payload->'properties','[]'::jsonb)||jsonb_build_array(i.removed_property)) FROM keagent_library_item i WHERE w.owner_id=$1 AND i.owner_id=w.owner_id AND i.kind='property' AND i.item_id=$2 AND i.removed_property IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(w.payload->'properties') p WHERE p->>'propertyNumber'=i.removed_property->>'propertyNumber')`, a.UserID, in.ID)
				if err != nil {
					return nil, err
				}
				n, _ := res.RowsAffected()
				if n != 1 {
					return nil, fail(409, "房源档案已变更，请先处理重复的房源号")
				}
			}
		}
		_, e = tx.ExecContext(ctx, `UPDATE keagent_library_item SET revision=revision+1,deleted_at=CASE WHEN $4 THEN now() ELSE NULL END WHERE owner_id=$1 AND kind=$2 AND item_id=$3`, a.UserID, in.Kind, in.ID, op == "delete")
	default:
		return nil, fail(404, "未知的云素材操作")
	}
	if e != nil {
		return nil, e
	}
	return object{"revision": rev + 1}, s.commitEvent(ctx, tx, changed)
}

// Tombstones survive expiration so an offline installation cannot resurrect an old item.
func (s *server) libraryJanitor(ctx context.Context) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		if store := s.mediaStore; store != nil {
			_, _ = s.db.ExecContext(ctx, `UPDATE keagent_library_item SET manifest='{}',removed_property=NULL,total_bytes=0 WHERE deleted_at<now()-interval '7 days' AND (manifest<>'{}' OR removed_property IS NOT NULL)`)
			for i := 0; i < 500; i++ {
				if !s.removeUnusedLibraryBlob(ctx, store) {
					break
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (s *server) removeUnusedLibraryBlob(ctx context.Context, store *ossLibrary) bool {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return false
	}
	defer tx.Rollback()
	var owner, hash string
	e = tx.QueryRowContext(ctx, `SELECT owner_id,hash FROM keagent_library_blob b WHERE (delete_after IS NULL OR delete_after<=now()) AND touched_at<now()-interval '8 days' AND NOT EXISTS(SELECT 1 FROM keagent_library_item i WHERE i.owner_id=b.owner_id AND i.manifest->'files' @> jsonb_build_array(jsonb_build_object('hash',b.hash))) LIMIT 1 FOR UPDATE SKIP LOCKED`).Scan(&owner, &hash)
	if e != nil {
		return false
	}
	// Serialize final reachability check with manifest commits.
	if _, e = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,1))", owner); e != nil {
		return false
	}
	var used bool
	if e = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM keagent_library_item WHERE owner_id=$1 AND manifest->'files' @> jsonb_build_array(jsonb_build_object('hash',$2::text)))`, owner, hash).Scan(&used); e != nil {
		return false
	}
	if used {
		return true
	}
	if _, e = tx.ExecContext(ctx, `UPDATE keagent_library_blob SET verified=false,delete_after=now()+interval '1 hour' WHERE owner_id=$1 AND hash=$2`, owner, hash); e != nil {
		return false
	}
	if e = tx.Commit(); e != nil {
		return false
	}
	key := libraryKey(owner, hash)
	if _, e = store.client.DeleteObject(ctx, &oss.DeleteObjectRequest{Bucket: &store.bucket, Key: &key}); e != nil {
		return true
	}
	_, e = s.db.ExecContext(ctx, "DELETE FROM keagent_library_blob WHERE owner_id=$1 AND hash=$2 AND delete_after IS NOT NULL", owner, hash)
	return e == nil
}
