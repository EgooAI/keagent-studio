package main

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"image/jpeg"
	"io"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"gopkg.in/yaml.v3"
)

const framecraftPackageSchema = `
CREATE TABLE IF NOT EXISTS keagent_framecraft_package (
 id text PRIMARY KEY CHECK (id ~ '^fc-[0-9a-f]{64}\.(zip|yaml|yml)$'),
 template_key text NOT NULL, kind text NOT NULL CHECK (kind IN ('pack','cover','opening','body','ending','copy')),
 name text NOT NULL, version text NOT NULL, description text NOT NULL DEFAULT '',
 filename text NOT NULL, bytes bigint NOT NULL, sha256 text NOT NULL,
 storage text NOT NULL DEFAULT 'db' CHECK (storage IN ('oss','db')), content bytea,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb, ready boolean NOT NULL DEFAULT false,
 published boolean NOT NULL DEFAULT false, revision bigint NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now());
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint
   WHERE conrelid='keagent_framecraft_package'::regclass AND conname='keagent_framecraft_package_kind_check'
     AND position('''copy''' in pg_get_constraintdef(oid)) > 0) THEN
   ALTER TABLE keagent_framecraft_package DROP CONSTRAINT IF EXISTS keagent_framecraft_package_kind_check;
   ALTER TABLE keagent_framecraft_package ADD CONSTRAINT keagent_framecraft_package_kind_check
     CHECK (kind IN ('pack','cover','opening','body','ending','copy'));
 END IF;
END $$;
ALTER TABLE keagent_framecraft_package ADD COLUMN IF NOT EXISTS oss_delete_after timestamptz;
CREATE INDEX IF NOT EXISTS keagent_framecraft_pending_delete ON keagent_framecraft_package(oss_delete_after) WHERE oss_delete_after IS NOT NULL;
CREATE TABLE IF NOT EXISTS keagent_framecraft_access (
 owner_id text NOT NULL, package_id text NOT NULL REFERENCES keagent_framecraft_package(id), PRIMARY KEY(owner_id,package_id));
`

const framecraftPackageLimit = 50 << 20
const framecraftExpandedLimit = 100 << 20

var framecraftPackageID = regexp.MustCompile(`^fc-[0-9a-f]{64}\.(zip|yaml|yml)$`)

type frameCraftPackage struct {
	UsedByCount int             `json:"usedByCount,omitempty"`
	ID          string          `json:"id"`
	TemplateKey string          `json:"templateKey"`
	Kind        string          `json:"kind"`
	Name        string          `json:"name"`
	Version     string          `json:"version"`
	Description string          `json:"description"`
	Filename    string          `json:"filename"`
	Bytes       int64           `json:"bytes"`
	SHA256      string          `json:"sha256"`
	Metadata    json.RawMessage `json:"metadata"`
	Published   bool            `json:"published"`
	Revision    int64           `json:"revision"`
}

func validFrameCraftText(value string, max int) bool {
	return strings.TrimSpace(value) != "" && utf8.ValidString(value) && !strings.ContainsAny(value, "\x00\r\n") && utf8.RuneCountInString(value) <= max
}

func frameCraftZipManifest(data []byte, collect func(string, io.Reader) error) ([]byte, error) {
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, fail(422, "无效的 ZIP 模板包")
	}
	var total uint64
	hasPreviews := false
	seen := map[string]bool{}
	var root, preferred []*zip.File
	for _, f := range z.File {
		name := strings.TrimSuffix(f.Name, "/")
		if seen[name] || !fs.ValidPath(name) || name == "." || strings.ContainsAny(name, "\\:\x00") || (!f.Mode().IsRegular() && !f.Mode().IsDir()) {
			return nil, fail(422, "模板包内含有无效的文件路径或类型")
		}
		seen[name] = true
		if strings.HasPrefix(name, "previews/") && !f.Mode().IsDir() {
			hasPreviews = true
		}
		if f.UncompressedSize64 > framecraftExpandedLimit-total {
			return nil, fail(413, "模板包解压后不能超过 100 MB")
		}
		total += f.UncompressedSize64
		if strings.Contains(name, "/") || f.Mode().IsDir() {
			continue
		}
		switch strings.ToLower(path.Ext(name)) {
		case ".yaml", ".yml":
			root = append(root, f)
			switch strings.ToLower(name) {
			case "pack.yaml", "pack.yml":
				preferred = append(preferred, f)
			}
		}
	}
	if hasPreviews && (len(z.File) > 150 || total > 64<<20) {
		return nil, fail(413, "带样板的模板包解压后不能超过 64 MiB 或 150 个条目")
	}
	if len(preferred) != 0 {
		root = preferred
	}
	if len(root) != 1 {
		return nil, fail(422, "ZIP 根目录需要一个明确的模板清单")
	}
	// Read each entry to EOF to validate its actual size and CRC, including non-manifest files.
	var manifest bytes.Buffer
	for _, f := range z.File {
		rc, err := f.Open()
		if err != nil {
			return nil, fail(422, "模板包文件无法解压")
		}
		var dst io.Writer = io.Discard
		if f == root[0] {
			dst = &manifest
		}
		reader := &io.LimitedReader{R: rc, N: int64(f.UncompressedSize64) + 1}
		if collect != nil && f != root[0] && !f.Mode().IsDir() {
			if err := collect(f.Name, reader); err != nil {
				rc.Close()
				return nil, err
			}
		}
		_, err = io.Copy(dst, reader)
		rc.Close()
		if err != nil || reader.N != 1 {
			return nil, fail(422, "模板包文件大小或校验和无效")
		}
	}
	return manifest.Bytes(), nil
}

// The catalog only consumes single-line YAML scalars. Leave the rest of the
// rendering configuration in the original file for the FrameCraft engine.
func frameCraftYAMLScalar(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", false
	}
	quoted := raw[0] == '\'' || raw[0] == '"'
	if quoted {
		for i := 1; i < len(raw); i++ {
			if raw[0] == '"' && raw[i] == '\\' {
				i++
				continue
			}
			if raw[i] != raw[0] {
				continue
			}
			if raw[0] == '\'' && i+1 < len(raw) && raw[i+1] == '\'' {
				i++
				continue
			}
			tail := strings.TrimSpace(raw[i+1:])
			if tail != "" && !strings.HasPrefix(tail, "#") {
				return "", false
			}
			if raw[0] == '\'' {
				return strings.ReplaceAll(raw[1:i], "''", "'"), true
			}
			var value string
			if json.Unmarshal([]byte(raw[:i+1]), &value) == nil {
				return value, true
			}
			value, err := strconv.Unquote(raw[:i+1])
			return value, err == nil
		}
		return "", false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] == '#' && (i == 0 || raw[i-1] == ' ' || raw[i-1] == '\t') {
			raw = strings.TrimSpace(raw[:i])
			break
		}
	}
	if raw == "" || strings.ContainsAny(raw[:1], "|>{[&*!") || raw == "~" || strings.EqualFold(raw, "null") {
		return "", false
	}
	return raw, true
}

func frameCraftYAMLFields(data []byte) (object, error) {
	fields := object{}
	rootIndent, partIndent := -1, -1
	var parts object
	for line := range strings.SplitSeq(string(data), "\n") {
		line = strings.TrimRight(line, "\r")
		keyValue := strings.TrimLeft(line, " ")
		indent := len(line) - len(keyValue)
		if strings.TrimSpace(keyValue) == "" || strings.HasPrefix(keyValue, "#") || keyValue == "---" && rootIndent < 0 {
			continue
		}
		if rootIndent == -1 {
			rootIndent = indent
		}
		key, raw, ok := strings.Cut(keyValue, ":")
		key = strings.TrimSpace(key)
		if strings.HasPrefix(key, "'") || strings.HasPrefix(key, "\"") {
			key, _ = frameCraftYAMLScalar(key)
		}
		if indent > rootIndent {
			if parts != nil && ok {
				if partIndent == -1 {
					partIndent = indent
				}
				if indent == partIndent {
					if v, ok := frameCraftYAMLScalar(raw); ok {
						parts[key] = v
					}
				}
			}
			continue
		}
		parts, partIndent = nil, -1
		if !ok {
			if strings.HasPrefix(keyValue, "- ") || keyValue == "..." {
				continue
			}
			return nil, fail(422, "模板 YAML 顶层格式无效")
		}
		switch key {
		case "templates", "parts":
			parts = object{}
			if strings.HasPrefix(strings.TrimSpace(raw), "{") {
				if err := yaml.Unmarshal([]byte(raw), &parts); err != nil {
					return nil, fail(422, "模板片段引用格式无效")
				}
			}
			fields[key] = parts
		case "spec_version", "kind", "id", "version", "name":
			if _, exists := fields[key]; exists {
				return nil, fail(422, "模板清单含有重复字段")
			}
			v, ok := frameCraftYAMLScalar(raw)
			if !ok {
				return nil, fail(422, "模板字段需要单行标量")
			}
			fields[key] = v
		}
	}
	return fields, nil
}

func inspectFrameCraftPackage(data []byte, ext string) (frameCraftPackage, error) {
	var p frameCraftPackage
	if len(data) > framecraftPackageLimit {
		return p, fail(413, "模板包不能超过 50 MB")
	}
	var err error
	var archive []byte
	var previews []string
	switch strings.TrimPrefix(strings.ToLower(ext), ".") {
	case "zip":
		archive = data
		data, err = frameCraftZipManifest(data, func(name string, r io.Reader) error {
			if !strings.HasPrefix(name, "previews/") {
				return nil
			}
			switch name {
			case "previews/cover.jpg", "previews/caption.jpg":
				if cfg, err := jpeg.DecodeConfig(r); err != nil || int64(cfg.Width)*int64(cfg.Height) > 48_000_000 {
					return fail(422, "封面和字幕样板需要 4800 万像素以内的 JPEG 图片")
				}
			case "previews/sample.mp4":
				var header [16]byte
				if _, err := io.ReadFull(r, header[:]); err != nil || string(header[4:8]) != "ftyp" || string(header[8:12]) == "qt  " {
					return fail(422, "样片视频需要 MP4 文件")
				}
			default:
				return fail(422, "previews 目录仅支持 cover.jpg、caption.jpg 和 sample.mp4")
			}
			previews = append(previews, path.Base(name))
			return nil
		})
		if err != nil {
			return p, err
		}
	case "yaml", "yml":
	default:
		return p, fail(422, "请选择 ZIP、YAML 或 YML 模板包")
	}
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return p, fail(422, "模板清单需要 UTF-8 文本")
	}
	var fields object
	if bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) {
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.UseNumber()
		if !json.Valid(data) || decoder.Decode(&fields) != nil {
			return p, fail(422, "模板清单 JSON 格式无效")
		}
		for _, key := range []string{"spec_version", "id", "version", "name"} {
			if v, ok := fields[key].(json.Number); ok {
				fields[key] = v.String()
			}
		}
	} else if fields, err = frameCraftYAMLFields(data); err != nil {
		return p, err
	}
	if fields["spec_version"] != "0.1" {
		return p, fail(422, "模板 spec_version 必须为 0.1")
	}
	p.Kind = str(fields["kind"])
	switch p.Kind {
	case "pack", "cover", "opening", "body", "ending", "copy":
	default:
		return p, fail(422, "模板 kind 无效")
	}
	id := str(fields["id"])
	p.Version, p.Name = str(fields["version"]), str(fields["name"])
	if !validFrameCraftText(id, 160) || !validFrameCraftText(p.Version, 64) || !validFrameCraftText(p.Name, 160) {
		return p, fail(422, "模板 id、version 或 name 无效")
	}
	p.TemplateKey = id + "@" + p.Version
	meta := object{"key": p.TemplateKey, "kind": p.Kind, "name": p.Name, "version": p.Version}
	if len(previews) != 0 {
		meta["previews"] = previews
	}
	parts := obj(fields["parts"])
	if parts == nil {
		parts = obj(fields["templates"])
	}
	if source, err := frameCraftCatalogCoverSource(data, archive, p.Kind, parts); err != nil {
		return p, err
	} else if source != nil {
		meta["cover_source"] = source
	}
	if canvas := frameCraftCatalogCanvas(data, archive, p.Kind, parts); canvas != nil {
		meta["canvas"] = canvas
	}
	if parts != nil {
		refs := object{}
		for _, part := range []string{"cover", "opening", "body", "ending", "copy"} {
			if ref := str(parts[part]); validFrameCraftText(ref, 512) {
				refs[part] = ref
			}
		}
		meta["parts"] = refs
	}
	p.Metadata = mustJSON(meta)
	return p, nil
}

// Read the policy from the selected cover document, including covers embedded by composition.
func frameCraftCatalogCoverSource(manifest, archive []byte, kind string, parts object) (object, error) {
	var reader io.Reader = bytes.NewReader(manifest)
	switch kind {
	case "pack":
		ref := str(parts["cover"])
		if ref == "" || len(archive) == 0 {
			return nil, nil
		}
		z, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
		if err != nil {
			return nil, err
		}
		f, err := z.Open(ref)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil // Built-in and external references are resolved by the engine.
		}
		if err != nil {
			return nil, err
		}
		defer f.Close()
		reader = f
	case "cover":
	default:
		return nil, nil
	}
	var doc struct {
		Source map[string]any `yaml:"cover_source"`
	}
	if err := yaml.NewDecoder(reader).Decode(&doc); err != nil {
		return nil, fail(422, "封面模板清单格式无效")
	}
	if doc.Source == nil {
		return nil, nil
	}
	for field := range doc.Source {
		if field != "mode" && field != "at_ms" {
			return nil, fail(422, "封面底图来源含有未知字段")
		}
	}
	mode := str(doc.Source["mode"])
	switch mode {
	case "timeline_frame":
		at := 0
		if value, ok := doc.Source["at_ms"]; ok {
			var valid bool
			at, valid = value.(int)
			if !valid || at < 0 {
				return nil, fail(422, "封面取帧时间须为非负整数毫秒")
			}
		}
		return object{"mode": mode, "at_ms": at}, nil
	case "uploaded_image":
		if _, ok := doc.Source["at_ms"]; !ok {
			return object{"mode": mode}, nil
		}
	}
	return nil, fail(422, "封面底图来源配置无效")
}

func frameCraftCatalogCanvas(manifest, archive []byte, kind string, parts object) object {
	readCanvas := func(reader io.Reader) object {
		var doc struct {
			Canvas struct {
				Width  int `yaml:"width_px"`
				Height int `yaml:"height_px"`
			} `yaml:"canvas"`
		}
		if yaml.NewDecoder(reader).Decode(&doc) != nil || doc.Canvas.Width <= 0 || doc.Canvas.Height <= 0 {
			return nil
		}
		return object{"width_px": doc.Canvas.Width, "height_px": doc.Canvas.Height}
	}
	if kind == "pack" {
		// FrameCraft uses the first nonblank video part's canvas before the pack default.
		for _, role := range []string{"body", "opening", "ending"} {
			ref := str(parts[role])
			if ref == "" || strings.HasPrefix(ref, "builtin.blank-") {
				continue
			}
			z, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
			if err != nil {
				return nil
			}
			f, err := z.Open(ref)
			if err != nil {
				return nil
			} // Built-in or external reference: let the installed engine resolve it.
			canvas := readCanvas(f)
			f.Close()
			if canvas != nil {
				return canvas
			}
		}
	}
	return readCanvas(bytes.NewReader(manifest))
}

func (s *server) frameCraftPackages(ctx context.Context, admin bool) ([]frameCraftPackage, error) {
	columns := "metadata - 'composedFrom',published,revision,0"
	filter := "WHERE ready AND published AND kind = 'pack'"
	if admin {
		columns = `metadata,published,revision,CASE WHEN p.kind = 'pack' THEN 0 ELSE
          (SELECT count(*) FROM keagent_framecraft_package pack WHERE pack.ready AND pack.kind='pack'
           AND pack.metadata->'composedFrom'->p.kind->>'id'=p.id) END`
		filter = "WHERE ready"
	}
	rows, err := s.db.QueryContext(ctx, "SELECT id,template_key,kind,name,version,description,filename,bytes,sha256,"+
		columns+" FROM keagent_framecraft_package p "+filter+" ORDER BY created_at DESC,id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []frameCraftPackage{}
	for rows.Next() {
		var p frameCraftPackage
		if err := rows.Scan(&p.ID, &p.TemplateKey, &p.Kind, &p.Name, &p.Version, &p.Description, &p.Filename, &p.Bytes, &p.SHA256, &p.Metadata, &p.Published, &p.Revision, &p.UsedByCount); err != nil {
			return nil, err
		}
		list = append(list, p)
	}
	return list, rows.Err()
}

func frameCraftObjectKey(id string) string {
	return "framecraft-packages/v1/" + strings.TrimPrefix(id, "fc-")
}
func frameCraftMIME(id string) string {
	if strings.HasSuffix(id, ".zip") {
		return "application/zip"
	}
	return "application/x-yaml"
}

func validateFrameCraftDetails(name, description string) error {
	if !validFrameCraftText(name, 160) || !utf8.ValidString(description) || strings.ContainsRune(description, 0) || utf8.RuneCountInString(description) > 2000 {
		return fail(422, "模板包名称或描述无效")
	}
	return nil
}

func (s *server) uploadFrameCraftPackage(r *http.Request, a actor) (any, error) {
	if err := r.ParseMultipartForm(512 << 10); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return nil, fail(413, "模板包不能超过 50 MB")
		}
		return nil, fail(422, "无效的模板包上传")
	}
	defer r.MultipartForm.RemoveAll()
	if len(r.MultipartForm.File["package"]) != 1 {
		return nil, fail(422, "请选择一个模板包")
	}
	file, header, err := r.FormFile("package")
	if err != nil {
		return nil, fail(422, "无法读取模板包")
	}
	defer file.Close()
	if header.Size > framecraftPackageLimit {
		return nil, fail(413, "模板包不能超过 50 MB")
	}
	filename := path.Base(strings.ReplaceAll(header.Filename, "\\", "/"))
	if !validFrameCraftText(filename, 255) {
		return nil, fail(422, "模板包文件名无效")
	}
	ext := strings.ToLower(path.Ext(filename))
	data, err := io.ReadAll(io.LimitReader(file, framecraftPackageLimit+1))
	if err != nil || int64(len(data)) != header.Size {
		return nil, fail(422, "模板包传输不完整")
	}
	attachments := map[string][]byte{}
	for _, name := range []string{"cover.jpg", "caption.jpg", "sample.mp4"} {
		files := r.MultipartForm.File[name]
		if len(files) == 0 {
			continue
		}
		if ext != ".zip" || len(files) != 1 || files[0].Size > framecraftPackageLimit {
			return nil, fail(422, "每个 ZIP 可各附一份封面、字幕和视频样板")
		}
		f, err := files[0].Open()
		if err != nil {
			return nil, err
		}
		content, err := io.ReadAll(io.LimitReader(f, framecraftPackageLimit+1))
		f.Close()
		if err != nil || int64(len(content)) != files[0].Size {
			return nil, fail(422, "样板附件传输不完整")
		}
		attachments["previews/"+name] = content
	}
	if len(attachments) > 0 {
		data, err = frameCraftAttachPreviews(data, attachments)
		if err != nil {
			return nil, err
		}
	}
	p, err := inspectFrameCraftPackage(data, ext)
	if err != nil {
		return nil, err
	}
	if name := strings.TrimSpace(r.PostFormValue("name")); name != "" {
		p.Name = name
	}
	p.Description = strings.TrimSpace(r.PostFormValue("description"))
	if err = validateFrameCraftDetails(p.Name, p.Description); err != nil {
		return nil, err
	}
	p.Published = true
	if value := r.PostFormValue("published"); value != "" {
		p.Published, err = strconv.ParseBool(value)
		if err != nil {
			return nil, fail(422, "无效的上架状态")
		}
	}
	p.Filename = filename
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	return s.saveFrameCraftPackage(ctx, tx, a, p, data, "framecraft.upload", nil)
}

// Copy the original compressed entries verbatim. Fixed order makes retries idempotent.
func frameCraftAttachPreviews(data []byte, attachments map[string][]byte) ([]byte, error) {
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, fail(422, "无效的 ZIP 模板包")
	}
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for _, f := range z.File {
		if _, replaced := attachments[f.Name]; replaced {
			continue
		}
		if err := w.Copy(f); err != nil {
			return nil, fail(422, "模板包文件无法读取")
		}
	}
	for _, name := range []string{"previews/cover.jpg", "previews/caption.jpg", "previews/sample.mp4"} {
		content, found := attachments[name]
		if !found {
			continue
		}
		f, err := w.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			return nil, err
		}
		if _, err := f.Write(content); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// Composition holds shared locks on its enabled parts until this transaction commits.
func (s *server) saveFrameCraftPackage(ctx context.Context, tx *sql.Tx, a actor, p frameCraftPackage, data []byte, action string, composedFrom object) (any, error) {
	p.SHA256 = digestBytes(data)
	p.ID = "fc-" + p.SHA256 + strings.ToLower(path.Ext(p.Filename))
	p.Bytes = int64(len(data))
	response := func(duplicate bool) object {
		return object{"id": p.ID, "duplicate": duplicate, "published": p.Published, "templateKey": p.TemplateKey, "name": p.Name, "version": p.Version}
	}
	// Reserve the content-addressed ID before touching its OSS key. Uploads,
	// deletes and cleanup all serialize on this row, including re-uploads.
	storage, content := "db", data
	if s.mediaStore != nil {
		storage, content = "oss", nil
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO keagent_framecraft_package AS p
		(id,template_key,kind,name,version,description,filename,bytes,sha256,storage,content,metadata,ready,published)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,$13)
		ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,filename=excluded.filename,
		storage=excluded.storage,content=excluded.content,metadata=excluded.metadata,ready=true,published=excluded.published,
		revision=p.revision+1,created_at=now(),oss_delete_after=NULL
		WHERE NOT p.ready AND p.oss_delete_after IS NULL`,
		p.ID, p.TemplateKey, p.Kind, p.Name, p.Version, p.Description, p.Filename, p.Bytes, p.SHA256, storage, content, p.Metadata, p.Published)
	if err != nil {
		return nil, err
	}
	inserted, err := result.RowsAffected()
	if err != nil {
		return nil, err
	}
	if inserted == 0 {
		var ready bool
		if err = tx.QueryRowContext(ctx, `SELECT ready,published,name FROM keagent_framecraft_package WHERE id=$1`, p.ID).Scan(&ready, &p.Published, &p.Name); err != nil {
			return nil, err
		}
		if !ready {
			return nil, fail(409, "同一模板的 OSS 文件正在清理，请稍后重试")
		}
		return response(true), nil
	}
	if store := s.mediaStore; store != nil {
		key := frameCraftObjectKey(p.ID)
		save, cancel := context.WithTimeout(ctx, 2*time.Minute)
		_, err = store.client.PutObject(save, &oss.PutObjectRequest{Bucket: &store.bucket, Key: &key, Body: bytes.NewReader(data), ContentType: oss.Ptr(frameCraftMIME(p.ID)), Acl: oss.ObjectACLPrivate})
		cancel()
		if err != nil {
			return nil, fail(503, "模板包写入 OSS 失败，可重试")
		}
	}
	audit := object{"name": p.Name, "published": p.Published}
	if composedFrom != nil {
		audit["composedFrom"] = composedFrom
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, action, p.ID, audit); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if p.Kind == "pack" && p.Published {
		s.emitEvent(ctx, realtimeEvent{Type: "catalog.changed", UserID: "*"})
	}
	return response(false), nil
}

func (s *server) updateFrameCraftPackage(ctx context.Context, a actor, body []byte) (any, error) {
	var in struct {
		ID, Name, Description string
		Revision              int64
		Published             *bool
	}
	if json.Unmarshal(body, &in) != nil || !framecraftPackageID.MatchString(in.ID) || in.Published == nil || in.Revision < 1 {
		return nil, fail(422, "模板包参数无效")
	}
	in.Name, in.Description = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if err := validateFrameCraftDetails(in.Name, in.Description); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var published bool
	var revision int64
	var kind, name, description string
	err = tx.QueryRowContext(ctx, `SELECT published,revision,kind,name,description FROM keagent_framecraft_package WHERE id=$1 AND ready FOR UPDATE`, in.ID).Scan(&published, &revision, &kind, &name, &description)
	if err == sql.ErrNoRows {
		return nil, fail(404, "模板包不存在")
	}
	if err != nil {
		return nil, err
	}
	if revision != in.Revision {
		return nil, fail(409, "模板包已由其他管理员更改，请刷新后再试")
	}
	_, err = tx.ExecContext(ctx, `UPDATE keagent_framecraft_package SET name=$2,description=$3,published=$4,revision=revision+1 WHERE id=$1`, in.ID, in.Name, in.Description, *in.Published)
	if err != nil {
		return nil, err
	}
	action := "framecraft.edit"
	if published != *in.Published {
		if *in.Published {
			action = "framecraft.publish"
		} else {
			action = "framecraft.unpublish"
		}
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, action, in.ID, object{"name": in.Name, "published": *in.Published}); err != nil {
		return nil, err
	}
	result := object{"id": in.ID, "revision": revision + 1}
	if kind == "pack" && (published != *in.Published || published && (in.Name != name || in.Description != description)) {
		return result, s.commitEvent(ctx, tx, realtimeEvent{Type: "catalog.changed", UserID: "*"})
	}
	return result, tx.Commit()
}

func (s *server) frameCraftFile(w http.ResponseWriter, r *http.Request, a actor, id string) {
	if !framecraftPackageID.MatchString(id) {
		respond(w, nil, fail(404, "模板包不存在"))
		return
	}
	const chunkSize = 1 << 20
	ctx := r.Context()
	admin := strings.Contains(","+a.Role+",", ",admin,")
	var storage string
	var size int64
	var chunk []byte
	// Acquire against the same publication snapshot used to authorize this download.
	err := s.db.QueryRowContext(ctx, `WITH permitted AS (
		SELECT id,published,kind,storage,bytes,substring(content FROM 1 FOR $4) AS chunk
		FROM keagent_framecraft_package p WHERE id=$1 AND ready AND ($2 OR kind='pack' AND (published OR EXISTS
		(SELECT 1 FROM keagent_framecraft_access WHERE owner_id=$3 AND package_id=p.id))) FOR SHARE
	), acquired AS (INSERT INTO keagent_framecraft_access(owner_id,package_id) SELECT $3,id FROM permitted WHERE published AND kind='pack' ON CONFLICT DO NOTHING)
	SELECT storage,bytes,chunk FROM permitted`, id, admin, a.UserID, chunkSize).Scan(&storage, &size, &chunk)
	if err == sql.ErrNoRows {
		respond(w, nil, fail(404, "模板包已下架或不存在"))
		return
	}
	if err != nil {
		respond(w, nil, err)
		return
	}
	var source io.ReadCloser
	if storage == "oss" {
		store := s.mediaStore
		if store == nil {
			respond(w, nil, fail(503, "模板包存储尚未配置"))
			return
		}
		key := frameCraftObjectKey(id)
		if r.URL.Query().Get("delivery") == "direct" {
			link, err := store.client.Presign(ctx, &oss.GetObjectRequest{Bucket: &store.bucket, Key: &key}, oss.PresignExpires(10*time.Minute))
			if err != nil {
				respond(w, nil, fail(503, "无法生成模板下载地址"))
				return
			}
			respond(w, object{"url": link.URL}, nil)
			return
		}
		result, err := store.client.GetObject(ctx, &oss.GetObjectRequest{Bucket: &store.bucket, Key: &key})
		if err != nil {
			respond(w, nil, fail(503, "暂时无法读取云端模板包，请重试"))
			return
		}
		source = result.Body
		defer source.Close()
	}
	w.Header().Set("Content-Type", frameCraftMIME(id))
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if source != nil {
		_, _ = io.CopyN(w, source, size)
		return
	}
	// Fetch immutable bytea slices independently, releasing the DB connection between client writes.
	for offset := int64(0); offset < size; {
		if len(chunk) == 0 {
			return
		}
		n, err := w.Write(chunk)
		offset += int64(n)
		if err != nil || n != len(chunk) || offset >= size {
			return
		}
		if err = s.db.QueryRowContext(ctx, `SELECT substring(content FROM $2 FOR $3) FROM keagent_framecraft_package WHERE id=$1`, id, offset+1, chunkSize).Scan(&chunk); err != nil {
			return
		}
	}
}
