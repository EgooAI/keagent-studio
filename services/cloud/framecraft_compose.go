package main

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"maps"
	"path"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"gopkg.in/yaml.v3"
)

var frameCraftRoles = []string{"cover", "opening", "body", "ending", "copy"}
var frameCraftVersion = regexp.MustCompile(`^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$`)
var frameCraftIdentifier = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$`)
var frameCraftAssetExt = regexp.MustCompile(`(?i)\.(png|jpe?g|webp|ttf|otf|ttc|wav|mp3|m4a|mp4)$`)

type frameCraftComposition struct {
	Name, Description, Version string
	Published                  *bool
	Parts                      map[string]string
}

func (s *server) composeFrameCraftPackage(ctx context.Context, a actor, body []byte) (any, error) {
	var in frameCraftComposition
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, fail(422, "组合模板参数无效")
	}
	if err := validateFrameCraftDetails(in.Name, in.Description); err != nil {
		return nil, err
	}
	in.Name, in.Description = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if in.Version == "" {
		in.Version = "1.0.0"
	}
	if !frameCraftVersion.MatchString(in.Version) {
		return nil, fail(422, "版本号须为三段数字，如 1.0.0")
	}
	if in.Parts["cover"] == "" || in.Parts["body"] == "" {
		return nil, fail(422, "请选择封面和中段片段")
	}
	for role, id := range in.Parts {
		if !slices.Contains(frameCraftRoles, role) || id != "" && !framecraftPackageID.MatchString(id) {
			return nil, fail(422, "片段槽位或编号无效")
		}
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	pack := newFrameCraftAssembly()
	from := object{}
	for _, role := range frameCraftRoles {
		id := in.Parts[role]
		if id == "" {
			continue
		}
		var p frameCraftPackage
		var storage string
		var content []byte
		err = tx.QueryRowContext(ctx, `SELECT kind,name,version,template_key,storage,bytes,CASE WHEN bytes <= $2 THEN content END
   FROM keagent_framecraft_package WHERE id=$1 AND ready AND published FOR SHARE`, id, framecraftPackageLimit).
			Scan(&p.Kind, &p.Name, &p.Version, &p.TemplateKey, &storage, &p.Bytes, &content)
		if err == sql.ErrNoRows {
			return nil, fail(409, "所选片段不存在或未启用："+role)
		}
		if err != nil {
			return nil, err
		}
		if p.Kind != role {
			return nil, fail(422, "片段类型与槽位不匹配："+role)
		}
		if p.Bytes <= 0 || p.Bytes > framecraftPackageLimit {
			return nil, fail(413, "片段大小超出限制")
		}
		if storage == "oss" {
			store := s.mediaStore
			if store == nil {
				return nil, fail(503, "模板包存储尚未配置")
			}
			key := frameCraftObjectKey(id)
			result, err := store.client.GetObject(ctx, &oss.GetObjectRequest{Bucket: &store.bucket, Key: &key})
			if err != nil {
				return nil, fail(503, "暂时无法读取云端片段，请重试")
			}
			content, err = io.ReadAll(io.LimitReader(result.Body, p.Bytes+1))
			result.Body.Close()
			if err != nil {
				return nil, fail(503, "读取云端片段失败")
			}
		}
		if int64(len(content)) != p.Bytes || "fc-"+digestBytes(content)+path.Ext(id) != id {
			return nil, fail(409, "片段内容校验失败："+role)
		}
		if err := pack.addPart(role, path.Ext(id), content); err != nil {
			return nil, err
		}
		from[role] = object{"id": id, "name": p.Name, "version": p.Version, "templateKey": p.TemplateKey}
	}
	data, err := pack.build(in, from)
	if err != nil {
		return nil, err
	}
	p, err := inspectFrameCraftPackage(data, ".zip")
	if err != nil {
		return nil, err
	}
	var meta object
	if err = json.Unmarshal(p.Metadata, &meta); err != nil {
		return nil, err
	}
	meta["source"], meta["composedFrom"] = "composed", from
	p.Metadata = mustJSON(meta)
	p.Filename = strings.SplitN(p.TemplateKey, "@", 2)[0] + ".zip"
	p.Description, p.Published = in.Description, in.Published == nil || *in.Published
	return s.saveFrameCraftPackage(ctx, tx, a, p, data, "framecraft.compose", from)
}

// RuleCatalog.install limits the entire bundle to 150 entries / 64 MiB.
type frameCraftAssembly struct {
	files  map[string][]byte
	docs   map[string]object
	keys   map[string]bool
	assets map[string]object
	rules  map[string]object
	size   int
}

func newFrameCraftAssembly() *frameCraftAssembly {
	return &frameCraftAssembly{files: map[string][]byte{}, docs: map[string]object{}, keys: map[string]bool{}, assets: map[string]object{}, rules: map[string]object{}}
}
func resourceConflict() error {
	return fail(422, "所选片段存在同名但内容冲突的资源文件")
}
func (p *frameCraftAssembly) addFile(name string, data []byte) error {
	if old, ok := p.files[name]; ok {
		if !bytes.Equal(old, data) {
			return resourceConflict()
		}
		return nil
	}
	if len(p.files) >= 150 || len(data) > 64<<20-p.size {
		return fail(413, "模板超出引擎限制（150 个文件或解压后 64 MB）")
	}
	p.files[name] = data
	p.size += len(data)
	return nil
}
func validFrameCraftNode(n *yaml.Node, depth int) bool {
	if depth > 51 || n.Anchor != "" || n.Kind == yaml.AliasNode || n.Style&yaml.TaggedStyle != 0 {
		return false
	}
	for i, child := range n.Content {
		if n.Kind == yaml.MappingNode && i%2 == 0 && (child.Kind != yaml.ScalarNode || child.Tag != "!!str") {
			return false
		}
		if !validFrameCraftNode(child, depth+1) {
			return false
		}
	}
	return true
}
func (p *frameCraftAssembly) document(data []byte, role string) (object, error) {
	var n yaml.Node
	var doc object
	if len(data) > 500000 {
		return nil, fail(422, "片段 YAML 超出引擎大小限制："+role)
	}
	dec := yaml.NewDecoder(bytes.NewReader(data))
	if dec.Decode(&n) != nil || !validFrameCraftNode(&n, 0) || n.Decode(&doc) != nil || dec.Decode(&yaml.Node{}) != io.EOF {
		return nil, fail(422, "片段 YAML 格式无效："+role)
	}
	if doc["spec_version"] != "0.1" || doc["kind"] != role || !frameCraftIdentifier.MatchString(str(doc["id"])) || !frameCraftVersion.MatchString(str(doc["version"])) || !validFrameCraftText(str(doc["name"]), 160) {
		return nil, fail(422, "片段协议、类型或标识无效："+role)
	}
	key := str(doc["id"]) + "@" + str(doc["version"])
	if p.keys[key] {
		return nil, fail(422, "包内模板编号与版本重复："+key)
	}
	p.keys[key] = true
	return doc, nil
}
func (p *frameCraftAssembly) addAsset(asset object) error {
	id, file := str(asset["id"]), str(asset["path"])
	if !frameCraftIdentifier.MatchString(id) || !strings.HasPrefix(file, "assets/") || !frameCraftAssetExt.MatchString(file) {
		return fail(422, "片段资源编号或路径无效")
	}
	for k := range asset {
		if k != "id" && k != "path" && k != "type" {
			return fail(422, "片段资源声明含有未知字段")
		}
	}
	if old, ok := p.assets[id]; ok && !reflect.DeepEqual(old, asset) {
		return resourceConflict()
	}
	p.assets[id] = asset
	return nil
}
func (p *frameCraftAssembly) addPart(role, ext string, data []byte) error {
	if ext == ".zip" {
		var err error
		data, err = frameCraftZipManifest(data, func(name string, r io.Reader) error {
			isRule := strings.HasPrefix(name, "rules/") && (path.Ext(name) == ".yaml" || path.Ext(name) == ".yml")
			if !isRule && !strings.HasPrefix(name, "assets/") {
				return nil
			}
			content, err := io.ReadAll(io.LimitReader(r, 64<<20+1))
			if err != nil {
				return fail(422, "片段资源读取失败")
			}
			if isRule {
				if _, exists := p.files[name]; !exists {
					rule, err := p.document(content, "rule")
					if err != nil {
						return err
					}
					p.rules[str(rule["id"])+"@"+str(rule["version"])] = rule
				}
			}
			return p.addFile(name, content)
		})
		if err != nil {
			return err
		}
	}
	doc, err := p.document(data, role)
	if err != nil {
		return err
	}
	if raw, ok := doc["assets"]; ok {
		assets, ok := raw.([]any)
		if !ok {
			return fail(422, "片段 assets 需要资源列表")
		}
		for _, v := range assets {
			if err := p.addAsset(obj(v)); err != nil {
				return err
			}
		}
	}
	// The engine accepts resource declarations only on the pack manifest.
	_, hasRules := doc["rules"]
	if _, hasAssets := doc["assets"]; hasAssets || hasRules {
		delete(doc, "assets")
		delete(doc, "rules")
		data, err = yaml.Marshal(doc)
		if err != nil {
			return err
		}
	}
	switch role {
	case "cover", "opening", "body", "ending":
		if _, ok := doc["layers"].([]any); !ok {
			return fail(422, "阶段模板缺少 layers 列表："+role)
		}
		if role != "cover" && len(obj(doc["duration"])) == 0 {
			return fail(422, "视频片段缺少 duration："+role)
		}
	case "copy":
		outputs, sections := obj(doc["outputs"]), obj(doc["sections"])
		if outputs == nil || len(outputs) == 0 && sections == nil && !slices.Contains(frameCraftRoles[:4], str(doc["scope"])) {
			return fail(422, "文案模板需要 outputs，空输出须声明 sections 或阶段 scope")
		}
	}
	p.docs[role] = doc
	return p.addFile(role+".yaml", data)
}

// Check dependencies against this ZIP alone, since client installations need no shared catalog.
func (p *frameCraftAssembly) checkDependencies() error {
	contracts := map[string]object{"inputs": {}, "params": {}}
	for _, doc := range p.docs {
		for namespace, merged := range contracts {
			for id, definition := range obj(doc[namespace]) {
				if prior, ok := merged[id]; ok && !reflect.DeepEqual(prior, definition) {
					return fail(422, "所选模板的同名字段定义冲突："+namespace+"."+id)
				}
				merged[id] = definition
			}
		}
	}
	var walk func(any, string, string) error
	active, checked := map[string]bool{}, map[string]bool{}
	walk = func(value any, field, target string) error {
		switch node := value.(type) {
		case []any:
			for _, item := range node {
				if err := walk(item, "", ""); err != nil {
					return err
				}
			}
		case object:
			if t := str(node["type"]); t != "" {
				target = t
			}
			for k, v := range node {
				if doc := str(node["spec_version"]); doc == "0.1" && (k == "inputs" || k == "params") {
					continue
				}
				switch {
				case k == "use" && field != "outputs":
					refs, ok := v.([]any)
					if !ok {
						refs = []any{v}
					}
					for _, item := range refs {
						ref := str(item)
						rule := p.rules[ref]
						if rule == nil || str(rule["applies_to"]) != target {
							return fail(422, "缺少匹配的包内规则："+ref)
						}
						if active[ref] {
							return fail(422, "包内规则存在循环引用："+ref)
						}
						if !checked[ref] {
							active[ref] = true
							if err := walk(rule["set"], "set", target); err != nil {
								return err
							}
							delete(active, ref)
							checked[ref] = true
						}
					}
				case k == "bind" && strings.HasPrefix(str(v), "assets."):
					id := strings.TrimPrefix(str(v), "assets.")
					if p.assets[id] == nil {
						return fail(422, "缺少片段引用的资源："+id)
					}
				case k == "source" && str(v) != "" && slices.Contains([]string{"image", "panorama", "video", "media"}, target):
					if p.assets[str(v)] == nil {
						return fail(422, "缺少片段引用的资源："+str(v))
					}
				case k == "font_id" && str(v) != "" && !slices.Contains([]string{"builtin.zh_sans", "system.simhei", "system.simsun", "system.simkai", "system.simfang"}, str(v)):
					if p.assets[str(v)] == nil {
						return fail(422, "缺少片段引用的字体："+str(v))
					}
				default:
					if err := walk(v, k, ""); err != nil {
						return err
					}
				}
			}
		}
		return nil
	}
	for _, doc := range p.docs {
		if err := walk(doc, "", ""); err != nil {
			return err
		}
	}
	for _, rule := range p.rules {
		if err := walk(rule["set"], "set", str(rule["applies_to"])); err != nil {
			return err
		}
	}
	return nil
}

func (p *frameCraftAssembly) build(in frameCraftComposition, from object) ([]byte, error) {
	seed := digestBytes(mustJSON(object{"name": in.Name, "description": in.Description, "version": in.Version, "parts": from}))
	templates := object{"opening": "builtin.blank-opening@1.0.0", "ending": "builtin.blank-ending@1.0.0"}
	for role := range p.docs {
		templates[role] = role + ".yaml"
	}
	if p.docs["copy"] == nil {
		fallback := object{"spec_version": "0.1", "kind": "copy", "id": "composed-copy-" + seed[:8], "version": "1.0.0", "name": "阶段文案", "tone": "", "language": "zh-CN", "fact_policy": "provided_facts_only",
			"context": []object{{"bind": "input.property.community"}, {"bind": "input.property.verified_facts"}}, "sections": object{}, "outputs": object{}}
		data, err := yaml.Marshal(fallback)
		if err != nil {
			return nil, err
		}
		if err = p.addPart("copy", ".yaml", data); err != nil {
			return nil, err
		}
		templates["copy"] = "copy.yaml"
	}
	canvas := object{"width_px": 1080, "height_px": 1920, "fps": 30, "background_color": "#151515", "safe_insets_px": object{"top": 240, "right": 140, "bottom": 480, "left": 65}}
	for _, role := range []string{"body", "opening", "ending", "cover"} {
		if c := obj(p.docs[role]["canvas"]); len(c) > 0 {
			canvas = c
			break
		}
	}
	cover := p.docs["cover"]["output"]
	if cover == nil {
		cover = object{"format": "jpeg", "quality": 90}
	}
	audio := p.docs["body"]["audio"]
	if audio == nil {
		audio = object{"music": object{
			"when": object{"present": "input.music"}, "source": object{"bind": "input.music"},
			"fill": "loop_to_video_end", "gain_db": -18, "fade_out_ms": 600,
			"duck": object{"under_roles": []string{"original", "narration"}, "reduction_db": 9, "attack_ms": 120, "release_ms": 350},
		}}
	}
	manifest := object{
		"spec_version": "0.1", "kind": "pack", "id": "composed-" + seed[:16], "version": in.Version, "name": in.Name,
		"templates": templates, "timeline": []string{"opening", "body", "ending"},
		"canvas": canvas, "audio": audio,
		"outputs": object{"cover": cover, "video": object{"container": "mp4", "video_codec": "h264", "audio_codec": "aac"}}}
	if err := p.collectResources(manifest); err != nil {
		return nil, err
	}
	if err := p.checkDependencies(); err != nil {
		return nil, err
	}
	raw, err := yaml.Marshal(manifest)
	if err != nil {
		return nil, err
	}
	if _, err = p.document(raw, "pack"); err != nil {
		return nil, err
	}
	if err = p.addFile("pack.yaml", raw); err != nil {
		return nil, err
	}
	return p.zipBytes()
}

func (p *frameCraftAssembly) collectResources(manifest object) error {
	declared := map[string]bool{}
	for _, a := range p.assets {
		name := str(a["path"])
		if _, ok := p.files[name]; !ok {
			return fail(422, "缺少片段声明的资源："+name)
		}
		declared[name] = true
	}
	var rules []string
	for _, name := range slices.Sorted(maps.Keys(p.files)) {
		if strings.HasPrefix(name, "rules/") {
			rules = append(rules, name)
		}
		if strings.HasPrefix(name, "assets/") && !declared[name] {
			id := strings.TrimSuffix(path.Base(name), path.Ext(name))
			if !frameCraftIdentifier.MatchString(id) {
				id = "asset-" + digestBytes([]byte(name))[:16]
			}
			if err := p.addAsset(object{"id": id, "path": name}); err != nil {
				return err
			}
		}
	}
	if len(p.assets) > 128 || len(rules) > 128 {
		return fail(422, "资源或规则超过引擎数量限制")
	}
	if len(p.assets) > 0 {
		assets := []object{}
		for _, id := range slices.Sorted(maps.Keys(p.assets)) {
			assets = append(assets, p.assets[id])
		}
		manifest["assets"] = assets
	}
	if len(rules) > 0 {
		manifest["rules"] = rules
	}
	return nil
}

func (p *frameCraftAssembly) zipBytes() ([]byte, error) {
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for _, name := range slices.Sorted(maps.Keys(p.files)) {
		f, err := w.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate})
		if err != nil {
			return nil, err
		}
		if _, err = f.Write(p.files[name]); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}
