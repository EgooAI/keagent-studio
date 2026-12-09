package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
	"gopkg.in/yaml.v3"
)

const testFrameCraftCover = `spec_version: '0.1'
kind: cover
id: test-cover
version: 1.0.0
name: 测试封面
output: {format: jpeg, quality: 85}
layers: []
`
const testFrameCraftBody = `spec_version: '0.1'
kind: body
id: test-body
version: 1.0.0
name: 测试中段
canvas: {width_px: 320, height_px: 180, fps: 24}
duration: {fixed_ms: 500}
layers: []
`
const testFrameCraftRule = `spec_version: '0.1'
kind: rule
id: red-shape
version: 1.0.0
name: 红色
applies_to: shape
set: {fill: '#FF0000'}
`

func TestFrameCraftComposeSidecarFixture(t *testing.T) {
	cover := strings.Replace(testFrameCraftCover, "layers: []", "layers: [{id: bg, type: shape, shape: rect, box: full_canvas, use: red-shape@1.0.0}]", 1)
	coverZip := frameCraftTestZip(t, map[string]string{"cover.yaml": cover, "rules/red.yaml": testFrameCraftRule})
	build := func() []byte {
		assembly := newFrameCraftAssembly()
		from := object{}
		for _, part := range []struct {
			role, ext string
			data      []byte
		}{{"cover", ".zip", coverZip}, {"body", ".yaml", []byte(testFrameCraftBody)}} {
			if err := assembly.addPart(part.role, part.ext, part.data); err != nil {
				t.Fatal(err)
			}
			doc := assembly.docs[part.role]
			from[part.role] = object{"id": "fc-" + digestBytes(part.data) + part.ext, "name": doc["name"], "version": doc["version"], "templateKey": str(doc["id"]) + "@" + str(doc["version"])}
		}
		data, err := assembly.build(frameCraftComposition{Name: "组合测试", Version: "1.0.0"}, from)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	data := build()
	if !bytes.Equal(data, build()) {
		t.Fatal("composition must be byte deterministic")
	}
	p, err := inspectFrameCraftPackage(data, ".zip")
	if err != nil {
		t.Fatal(err)
	}
	var meta object
	if json.Unmarshal(p.Metadata, &meta) != nil || p.Kind != "pack" || obj(meta["parts"])["opening"] != "builtin.blank-opening@1.0.0" || obj(meta["canvas"])["width_px"] != float64(320) {
		t.Fatal(p, string(p.Metadata))
	}
	// The Electron integration test previews these exact bytes with the real engine.
	if dir := os.Getenv("FRAMECRAFT_TEST_FIXTURE_DIR"); dir != "" {
		if err = os.WriteFile(filepath.Join(dir, "pack.zip"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFrameCraftComposeResources(t *testing.T) {
	cover := testFrameCraftCover + "assets: [{id: logo, path: assets/logo.png}]\n"
	pack := newFrameCraftAssembly()
	part := func(manifest, asset, rule string) []byte {
		return frameCraftTestZip(t, map[string]string{"stage.yaml": manifest, "assets/logo.png": asset, "rules/style.yaml": rule})
	}
	if err := pack.addPart("cover", ".zip", part(cover, "logo", testFrameCraftRule)); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ file, rule string }{{"different", testFrameCraftRule}, {"logo", testFrameCraftRule + "\n"}} {
		if err := pack.addPart("body", ".zip", part(testFrameCraftBody, tc.file, tc.rule)); err != resourceConflict() {
			t.Fatalf("expected resource conflict, got %v", err)
		}
	}
	if err := pack.addPart("body", ".zip", part(testFrameCraftBody, "logo", testFrameCraftRule)); err != nil {
		t.Fatal(err)
	}
	data, err := pack.build(frameCraftComposition{Name: "资源", Version: "1.2.3"}, object{})
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	read := func(name string) object {
		f, err := z.Open(name)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		var doc object
		if yaml.NewDecoder(f).Decode(&doc) != nil {
			t.Fatal(name)
		}
		return doc
	}
	manifest := read("pack.yaml")
	if read("cover.yaml")["assets"] != nil || len(manifest["assets"].([]any)) != 1 || manifest["rules"].([]any)[0] != "rules/style.yaml" || obj(obj(manifest["outputs"])["cover"])["quality"] != 85 || obj(obj(manifest["audio"])["music"])["gain_db"] != -18 {
		t.Fatal(manifest)
	}
	copyDoc := read("copy.yaml")
	if obj(copyDoc["sections"]) == nil || obj(copyDoc["outputs"]) == nil {
		t.Fatal(copyDoc)
	}
	bad := newFrameCraftAssembly()
	if err := bad.addPart("cover", ".yaml", []byte(cover)); err != nil {
		t.Fatal(err)
	}
	if _, err := bad.build(frameCraftComposition{Name: "资源", Version: "1.0.0"}, nil); err == nil {
		t.Fatal("missing declared file accepted")
	}
	if err := bad.addPart("body", ".yaml", []byte(strings.Replace(testFrameCraftBody, "test-body", "test-cover", 1))); err == nil {
		t.Fatal("duplicate id@version accepted")
	}
	for _, file := range []string{"../escape", "assets/../../outside"} {
		if err := newFrameCraftAssembly().addPart("cover", ".zip", frameCraftTestZip(t, map[string]string{"stage.yaml": cover, file: "x"})); err == nil {
			t.Fatal("unsafe path accepted", file)
		}
	}
}

func TestFrameCraftComposeInvalidRequest(t *testing.T) {
	valid := "fc-" + strings.Repeat("a", 64) + ".yaml"
	for _, input := range []object{
		{"name": "组合", "parts": object{"cover": valid}},
		{"name": "组合", "parts": object{"cover": valid, "body": "invalid"}},
		{"name": "组合", "parts": object{"cover": valid, "body": valid, "extra": valid}},
		{"name": "组合", "version": "1.0", "parts": object{"cover": valid, "body": valid}},
		{"name": "", "parts": object{"cover": valid, "body": valid}},
	} {
		_, err := (&server{}).composeFrameCraftPackage(t.Context(), actor{}, mustJSON(input))
		if err == nil || err.(fault).status != 422 {
			t.Fatal(input, err)
		}
	}
}

func TestFrameCraftComposeLifecycle(t *testing.T) {
	s := adminCreditServer(t)
	ctx := t.Context()
	admin := actor{UserID: "admin", Role: "admin"}
	events := s.events.subscribe(actor{UserID: "viewer"})
	defer s.events.unsubscribe(events)
	// Exercise the migration against the old constraint, including a repeated startup.
	_, err := s.db.ExecContext(ctx, `ALTER TABLE keagent_framecraft_package DROP CONSTRAINT keagent_framecraft_package_kind_check;
 ALTER TABLE keagent_framecraft_package ADD CONSTRAINT keagent_framecraft_package_kind_check CHECK (kind IN ('pack','cover','opening','body','ending'));`+framecraftPackageSchema+framecraftPackageSchema)
	if err != nil {
		t.Fatal(err)
	}
	objects := map[string][]byte{}
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case "PUT":
			objects[r.URL.Path], _ = io.ReadAll(r.Body)
		case "GET":
			data, ok := objects[r.URL.Path]
			if !ok {
				w.WriteHeader(404)
				return
			}
			w.Write(data)
		default:
			w.WriteHeader(405)
		}
	}))
	defer endpoint.Close()
	cfg := oss.LoadDefaultConfig().WithRegion("cn-beijing").WithEndpoint(endpoint.URL).WithUsePathStyle(true).WithCredentialsProvider(credentials.NewStaticCredentialsProvider("local", "test-only"))
	add := func(raw string) string {
		p, err := inspectFrameCraftPackage([]byte(raw), ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		p.Published = true
		p.Filename = p.Kind + ".yaml"
		res, err := s.saveFrameCraftPackage(ctx, tx, admin, p, []byte(raw), "framecraft.upload", nil)
		if err != nil {
			t.Fatal(err)
		}
		return str(obj(res)["id"])
	}
	cover := add(testFrameCraftCover)
	s.mediaStore = &ossLibrary{oss.NewClient(cfg), "test"}
	body := add(testFrameCraftBody)
	copyID := add("spec_version: '0.1'\nkind: copy\nid: custom-copy\nversion: 1.0.0\nname: 文案\ntone: ''\nlanguage: zh-CN\nfact_policy: provided_facts_only\ncontext: []\nsections: {}\noutputs: {}\n")
	edit := func(id string, revision int, on bool) {
		_, err := adminCall(t, s, admin, "POST", "/v1/admin/framecraft/update", object{"id": id, "revision": revision, "name": "已编辑", "published": on})
		if err != nil {
			t.Fatal(err)
		}
	}
	edit(body, 1, false)
	parts := object{"cover": cover, "body": body, "copy": copyID}
	compose := func() (any, error) {
		return adminCall(t, s, admin, "POST", "/v1/admin/framecraft/compose", object{"name": "组合", "parts": parts})
	}
	if _, err := compose(); err == nil || err.(fault).status != 409 {
		t.Fatal("disabled part accepted", err)
	}
	edit(body, 2, true)
	parts["body"] = cover
	if _, err := compose(); err == nil || err.(fault).status != 422 {
		t.Fatal("wrong role accepted", err)
	}
	parts["body"] = body
	if len(events.queue) != 0 {
		t.Fatal("internal library emitted public event")
	}
	list, err := s.frameCraftPackages(ctx, false)
	if err != nil || len(list) != 0 {
		t.Fatal(list, err)
	}
	res, err := compose()
	if err != nil {
		t.Fatal(err)
	}
	id := str(obj(res)["id"])
	if len(events.queue) != 1 || obj(res)["duplicate"] != false || obj(res)["published"] != true || obj(res)["version"] != "1.0.0" {
		t.Fatal(res, len(events.queue))
	}
	if dup, err := compose(); err != nil || obj(dup)["duplicate"] != true || obj(dup)["id"] != id || len(events.queue) != 1 {
		t.Fatal(dup, err)
	}
	if got := scalar(t, s, "SELECT count(*) FROM keagent_audit WHERE action='framecraft.compose' AND metadata->'composedFrom'->'body'->>'id'=$1", body); got != 1 {
		t.Fatal("compose audit", got)
	}
	list, err = s.frameCraftPackages(ctx, true)
	if err != nil || len(list) != 4 {
		t.Fatal(list, err)
	}
	for _, p := range list {
		if p.Kind != "pack" && p.UsedByCount != 1 {
			t.Fatal(p)
		}
	}
	list, err = s.frameCraftPackages(ctx, false)
	if err != nil || len(list) != 1 || list[0].ID != id || bytes.Contains(list[0].Metadata, []byte(cover)) {
		t.Fatal(list, err)
	}
	get := func(a actor, id string, status int) {
		w := httptest.NewRecorder()
		s.frameCraftFile(w, httptest.NewRequest("GET", "/", nil), a, id)
		if w.Code != status {
			t.Fatalf("file %s: %d", id, w.Code)
		}
		if id == str(obj(res)["id"]) && status == 200 {
			p, err := inspectFrameCraftPackage(w.Body.Bytes(), ".zip")
			if err != nil || p.TemplateKey != obj(res)["templateKey"] {
				t.Fatal(p, err)
			}
		}
	}
	user := actor{UserID: "ordinary"}
	get(admin, cover, 200)
	get(user, cover, 404)
	if got := scalar(t, s, "SELECT count(*) FROM keagent_framecraft_access WHERE package_id=$1", cover); got != 0 {
		t.Fatal("granted access to fragment")
	}
	if _, err = s.db.ExecContext(ctx, "INSERT INTO keagent_framecraft_access VALUES ($1,$2)", user.UserID, cover); err != nil {
		t.Fatal(err)
	}
	get(user, cover, 404)
	get(user, id, 200)
	edit(id, 1, false)
	get(user, id, 200)
	get(actor{UserID: "new"}, id, 404)
}
