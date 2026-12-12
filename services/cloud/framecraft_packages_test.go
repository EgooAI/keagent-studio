package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
)

const frameCraftTestManifest = `spec_version: '0.1' # FrameCraft
kind: pack
id: wendujia-short-tour
version: 1.0.0
name: "短视频带看"
templates:
  cover: cover.yaml
  body: builtin.body@1.0.0
`

func frameCraftTestZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for name, content := range files {
		f, err := w.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = io.WriteString(f, content); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestFrameCraftInspect(t *testing.T) {
	for _, tc := range []struct {
		name, ext string
		data      []byte
	}{
		{"pack manifest", ".zip", frameCraftTestZip(t, map[string]string{"pack.yaml": frameCraftTestManifest, "cover.yaml": "kind: cover", "assets/c.png": "image"})},
		{"unique root", "zip", frameCraftTestZip(t, map[string]string{"custom.yml": frameCraftTestManifest, "parts/cover.yaml": "kind: cover"})},
		{"standalone", ".yaml", []byte(strings.Replace(frameCraftTestManifest, "'0.1'", `"0.1"`, 1))},
		{"unquoted version", ".yml", []byte(strings.Replace(frameCraftTestManifest, "'0.1'", "0.1", 1))},
		{"json", ".yaml", []byte(`{"spec_version":0.1,"kind":"pack","id":"wendujia-short-tour","version":"1.0.0","name":"短视频带看","parts":{"cover":"cover.yaml"}}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := inspectFrameCraftPackage(tc.data, tc.ext)
			if err != nil || p.TemplateKey != "wendujia-short-tour@1.0.0" || p.Name != "短视频带看" || p.Kind != "pack" || p.Version != "1.0.0" {
				t.Fatal(p, err)
			}
			var meta object
			if err = json.Unmarshal(p.Metadata, &meta); err != nil || meta["key"] != p.TemplateKey || obj(meta["parts"])["cover"] != "cover.yaml" {
				t.Fatal(string(p.Metadata), err)
			}
		})
	}
	for _, bad := range []string{
		strings.Replace(frameCraftTestManifest, "'0.1'", "0.2", 1),
		strings.Replace(frameCraftTestManifest, "kind: pack", "kind: rule", 1),
		strings.Replace(frameCraftTestManifest, "id: wendujia-short-tour", "id: ''", 1),
		strings.Replace(frameCraftTestManifest, `"短视频带看"`, `"不合法\n名"`, 1),
		strings.Replace(frameCraftTestManifest, "version: 1.0.0", "other:\n  version: 1.0.0", 1),
	} {
		if _, err := inspectFrameCraftPackage([]byte(bad), ".yaml"); err == nil {
			t.Fatal("invalid manifest accepted", bad)
		}
	}
	for _, name := range []string{"../evil.yaml", "assets/../evil", "/absolute", "C:/drive", "C:drive", `a\..\evil`, "pack.yml"} {
		if _, err := inspectFrameCraftPackage(frameCraftTestZip(t, map[string]string{"pack.yaml": frameCraftTestManifest, name: "x"}), ".zip"); err == nil {
			t.Fatalf("unsafe or ambiguous member accepted: %s", name)
		}
	}
	corrupt := frameCraftTestZip(t, map[string]string{"pack.yaml": frameCraftTestManifest, "asset": "CHECKSUM"})
	corrupt[bytes.Index(corrupt, []byte("CHECKSUM"))] ^= 1
	for _, bad := range [][]byte{corrupt, []byte("invalid ZIP"), frameCraftTestZip(t, map[string]string{"nested/pack.yaml": frameCraftTestManifest})} {
		if _, err := inspectFrameCraftPackage(bad, ".zip"); err == nil {
			t.Fatal("invalid archive accepted")
		}
	}
	var bomb bytes.Buffer
	w := zip.NewWriter(&bomb)
	for _, name := range []string{"pack.yaml", "asset"} {
		if _, err := w.CreateRaw(&zip.FileHeader{Name: name, UncompressedSize64: framecraftExpandedLimit/2 + 1}); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := inspectFrameCraftPackage(bomb.Bytes(), ".zip"); !errors.Is(err, fail(413, "模板包解压后不能超过 100 MB")) {
		t.Fatal("expanded size limit", err)
	}
}

func TestFrameCraftOptionalPreviews(t *testing.T) {
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewGray(image.Rect(0, 0, 2, 2)), nil); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{"pack.yaml": frameCraftTestManifest, "previews/caption.jpg": photo.String()}
	p, err := inspectFrameCraftPackage(frameCraftTestZip(t, files), ".zip")
	if err != nil {
		t.Fatal(err)
	}
	var meta struct{ Previews []string }
	if err := json.Unmarshal(p.Metadata, &meta); err != nil || !slices.Equal(meta.Previews, []string{"caption.jpg"}) {
		t.Fatal(meta, err)
	}
	base := frameCraftTestZip(t, files)
	attachments := map[string][]byte{"previews/cover.jpg": photo.Bytes()}
	updated, err := frameCraftAttachPreviews(base, attachments)
	if err != nil {
		t.Fatal(err)
	}
	second, err := frameCraftAttachPreviews(base, attachments)
	if err != nil || !bytes.Equal(updated, second) {
		t.Fatal("retry changed the package", err)
	}
	replaced, err := frameCraftAttachPreviews(updated, attachments)
	if err != nil {
		t.Fatal(err)
	}
	p, err = inspectFrameCraftPackage(replaced, ".zip")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(p.Metadata, &meta); err != nil || len(meta.Previews) != 2 ||
		!slices.Contains(meta.Previews, "caption.jpg") || !slices.Contains(meta.Previews, "cover.jpg") {
		t.Fatal(meta, err)
	}
	files["previews/sample.mp4"] = "invalid video"
	if _, err := inspectFrameCraftPackage(frameCraftTestZip(t, files), ".zip"); err == nil {
		t.Fatal("invalid video accepted")
	}
}

func TestFrameCraftCatalogCoverSource(t *testing.T) {
	base := strings.Split(frameCraftTestManifest, "templates:")[0]
	cover := strings.Replace(base, "kind: pack", "kind: cover", 1)
	for _, tc := range []struct {
		source, mode string
		ms           int
		invalid      bool
	}{
		{"", "", 0, false},
		{"{mode: uploaded_image}", "uploaded_image", 0, false},
		{"{mode: timeline_frame}", "timeline_frame", 0, false},
		{"{mode: timeline_frame, at_ms: 720}", "timeline_frame", 720, false},
		{"{mode: timeline_frame, at_ms: -1}", "", 0, true},
		{"{mode: timeline_frame, offset: 500}", "", 0, true},
		{"{mode: uploaded_image, at_ms: 0}", "", 0, true},
	} {
		doc := cover
		if tc.source != "" {
			doc += "cover_source: " + tc.source + "\n"
		}
		for ext, data := range map[string][]byte{
			"yaml": []byte(doc),
			"zip": frameCraftTestZip(t, map[string]string{
				"pack.yaml": base + "templates: {cover: parts/cover.yaml}\n", "parts/cover.yaml": doc,
			}),
		} {
			p, err := inspectFrameCraftPackage(data, ext)
			if (err != nil) != tc.invalid {
				t.Fatalf("%s %s: %v", ext, tc.source, err)
			}
			if tc.invalid {
				continue
			}
			var meta object
			if err := json.Unmarshal(p.Metadata, &meta); err != nil {
				t.Fatal(err)
			}
			source := obj(meta["cover_source"])
			if str(source["mode"]) != tc.mode || (tc.mode == "timeline_frame" && source["at_ms"] != float64(tc.ms)) {
				t.Fatal(ext, tc.source, meta)
			}
		}
	}
}

func TestFrameCraftCatalogCanvas(t *testing.T) {
	const wide = "\ncanvas: {width_px: 1920, height_px: 1080}\n"
	base := strings.Split(frameCraftTestManifest, "templates:")[0]
	for _, tc := range []struct {
		name, ext string
		input     []byte
		known     bool
	}{
		{"standalone", "yaml", []byte(strings.Replace(base, "kind: pack", "kind: body", 1) + wide), true},
		{"video part overrides pack", "zip", frameCraftTestZip(t, map[string]string{
			"pack.yaml": base + "canvas: {width_px: 1080, height_px: 1920}\ntemplates:\n  body: body.yaml\n",
			"body.yaml": "kind: body\n" + wide,
		}), true},
		{"old manifest without dimensions", "yaml", []byte(base), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := inspectFrameCraftPackage(tc.input, tc.ext)
			if err != nil {
				t.Fatal(err)
			}
			var meta object
			if err := json.Unmarshal(p.Metadata, &meta); err != nil {
				t.Fatal(err)
			}
			canvas := obj(meta["canvas"])
			if tc.known {
				if canvas["width_px"] != float64(1920) || canvas["height_px"] != float64(1080) {
					t.Fatal(meta)
				}
			} else if canvas != nil {
				t.Fatal(meta)
			}
		})
	}
}

func TestFrameCraftCopyPlan(t *testing.T) {
	field := func(key string) object {
		return object{"key": key, "label": "卖点", "instruction": "概括户型", "chars": object{"min": 4, "max": 12}}
	}
	plan := object{"cover": object{"tone": "亲切", "fields": []object{field("cover_title"), field("cover_subtitle")}},
		"opening": object{"fields": []object{}}, "body": object{"fields": []object{field("body")}},
		"ending": object{"tone": "克制", "fields": []object{field("cta")}}}
	compiled, err := buildFrameCraftCopyPlan(plan)
	if err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, field := range compiled.fields {
		keys = append(keys, field.Key)
	}
	if !slices.Equal(keys, []string{"cover_title", "cover_subtitle", "body", "cta"}) || compiled.narration.Key != "body" {
		t.Fatal(keys)
	}
	for _, part := range append(slices.Clone(keys), "亲切", "克制", "概括户型", "卖点", "4–12", "开场白", "学区", "产权", "朝向", "价格") {
		if !strings.Contains(compiled.instructions, part) {
			t.Fatal("prompt missing", part)
		}
	}
	result := object{"cover_title": "窗边采光", "cover_subtitle": "两房一厅", "body": " 接着看客厅 ", "cta": "预约看房"}
	parse := func(content string) (map[string]string, error) { return compiled.parseOutput(content, compiled.fields) }
	copy, err := parse(string(mustJSON(result)))
	if err != nil || copy["body"] != "接着看客厅" || copy["cta"] != result["cta"] {
		t.Fatal(copy, err)
	}
	for _, value := range []any{" ", nil, 42} {
		result["body"] = value
		if _, err = parse(string(mustJSON(result))); err == nil {
			t.Fatalf("accepted invalid output value of type %T", value)
		}
	}
	result["body"] = strings.Repeat("字", 3000)
	if _, err = parse(string(mustJSON(result))); err != nil {
		t.Fatal(err)
	}
	result["cta"] = strings.Repeat("字", 3001)
	if _, err = parse(string(mustJSON(result))); err == nil {
		t.Fatal("oversized non-narration field accepted")
	}
	result["cta"] = "预约看房"
	result["extra"] = "unexpected"
	if _, err = parse(string(mustJSON(result))); err == nil {
		t.Fatal("extra field accepted")
	}
	for _, bad := range []string{"[]", `{"cover_title":"one"}`, "null", "not JSON"} {
		if _, err = parse(bad); err == nil {
			t.Fatal("malformed output accepted", bad)
		}
	}
	full := make([]object, 20)
	for i := range full {
		full[i] = field(strconv.Itoa(i))
	}
	if _, err := buildFrameCraftCopyPlan(object{"cover": object{"fields": full}}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []object{nil, {}, {"body": 1}, {"cover": object{"fields": append(full, field("21"))}},
		{"body": object{"fields": []object{field("a"), field("a")}}}, {"ending": object{"fields": []object{field("")}}},
		{"body": object{"fields": []object{{"key": "body", "chars": object{"min": 80, "target": 150, "max": 120}}}}}} {
		if _, err := buildFrameCraftCopyPlan(bad); err == nil {
			t.Fatal("invalid plan accepted", bad)
		}
	}
	s := &server{}
	for _, body := range []string{`{"property":{"x":1},"copyPlan":[1]}`, `{"copyPlan":{},"billingContext":{}}`} {
		if _, err := s.panorama(t.Context(), actor{}, "framecraft-copy", []byte(body)); err == nil {
			t.Fatal("invalid input admitted to billing")
		}
	}
}

func TestFrameCraftUploadRequiresBearerBeforeReading(t *testing.T) {
	for _, header := range []string{"", "Bearer invalid"} {
		body := strings.NewReader("unread multipart body")
		r := httptest.NewRequest("POST", "/v1/admin/framecraft/upload", body)
		if header != "" {
			r.Header.Set("Authorization", header)
		}
		w := httptest.NewRecorder()
		(&server{}).ServeHTTP(w, r)
		if w.Code != 401 || int64(body.Len()) != body.Size() {
			t.Fatal("upload was not rejected before reading", w.Code, body.Len())
		}
	}
}

func TestFrameCraftRemoteCatalogEventStream(t *testing.T) {
	s := &server{}
	ts := testStreamHTTP(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.serveEventStream(w, r, actor{UserID: r.Header.Get("User")})
	}), 0)
	var streams []streamReader
	for _, user := range []string{"first", "second"} {
		stream := openTestStream(t, ts, http.Header{"User": {user}})
		stream.frame(t, "ready")
		streams = append(streams, stream)
	}
	s.events.receiveNotification(`{"originId":"another-instance","type":"catalog.changed","userId":"*"}`)
	for _, stream := range streams {
		if data := stream.frame(t, "catalog.changed"); data["type"] != "catalog.changed" || len(data) != 1 {
			t.Fatal("unexpected catalog event payload", data)
		}
	}
}

func TestFrameCraftPackageLifecycle(t *testing.T) {
	for _, storage := range []string{"db", "oss"} {
		t.Run(storage, func(t *testing.T) {
			s := adminCreditServer(t)
			s.secret = "synthetic-local-test-secret"
			admin := actor{UserID: "admin", Role: "admin"}
			sub := s.events.subscribe(actor{UserID: "catalog-reader"})
			defer s.events.unsubscribe(sub)
			assertCatalogEvent := func() {
				t.Helper()
				select {
				case ev := <-sub.queue:
					if ev.Type != "catalog.changed" || ev.UserID != "*" {
						t.Fatal("unexpected catalog event", ev)
					}
				default:
					t.Fatal("missing committed catalog change")
				}
			}
			catalog := func(version string) object {
				t.Helper()
				result, err := s.panorama(t.Context(), actor{UserID: sub.userID}, "capabilities",
					mustJSON(object{"bundleCatalog": true, "catalogVersion": version}))
				if err != nil {
					t.Fatal(err)
				}
				return obj(result)
			}
			// Exercise more than one database chunk, and both download MIME types.
			data := []byte(frameCraftTestManifest + "#" + strings.Repeat("a", 1<<20))
			filename, mime := "tour.yaml", "application/x-yaml"
			puts := 0
			var gets atomic.Int32
			if storage == "oss" {
				filename, mime = "tour.zip", "application/zip"
				data = frameCraftTestZip(t, map[string]string{"pack.yaml": frameCraftTestManifest})
				key := "/private-local/framecraft-packages/v1/" + digestBytes(data) + ".zip"
				var stored []byte
				endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path != key || (r.Header.Get("Authorization") == "" && (r.Method != "GET" || r.URL.Query().Get("x-oss-signature") == "")) {
						t.Error("incorrect OSS request", r.Method, r.URL.Path)
						w.WriteHeader(403)
						return
					}
					switch r.Method {
					case "PUT":
						puts++
						if puts == 1 {
							w.WriteHeader(403)
							return
						}
						if r.Header.Get("x-oss-object-acl") != "private" {
							t.Error("missing private ACL")
						}
						stored, _ = io.ReadAll(r.Body)
					case "GET":
						gets.Add(1)
						_, _ = w.Write(stored)
					default:
						w.WriteHeader(405)
					}
				}))
				defer endpoint.Close()
				cfg := oss.LoadDefaultConfig().WithRegion("cn-beijing").WithEndpoint(endpoint.URL).WithUsePathStyle(true).WithCredentialsProvider(credentials.NewStaticCredentialsProvider("local", "test-only"))
				s.mediaStore = &ossLibrary{oss.NewClient(cfg), "private-local"}
			}
			upload := func(published string) (any, error) {
				var buf bytes.Buffer
				form := multipart.NewWriter(&buf)
				if published != "" {
					if err := form.WriteField("published", published); err != nil {
						t.Fatal(err)
					}
				}
				part, err := form.CreateFormFile("package", filename)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = part.Write(data); err != nil {
					t.Fatal(err)
				}
				if err = form.Close(); err != nil {
					t.Fatal(err)
				}
				req := httptest.NewRequest("POST", "/v1/admin/framecraft/upload", &buf)
				req.Header.Set("Content-Type", form.FormDataContentType())
				return s.admin(req, admin, nil)
			}
			list := func(isAdmin bool, count int) {
				t.Helper()
				packages, err := s.frameCraftPackages(t.Context(), isAdmin)
				if err != nil || len(packages) != count {
					t.Fatalf("list admin=%v: count=%d err=%v", isAdmin, len(packages), err)
				}
			}
			if storage == "oss" {
				if _, err := upload(""); err == nil {
					t.Fatal("failed OSS put reported success")
				}
				list(true, 0)
				if len(sub.queue) != 0 {
					t.Fatal("failed upload notified subscribers")
				}
			}
			initial := ""
			if storage == "oss" {
				initial = "false"
			}
			value, err := upload(initial)
			if err != nil {
				t.Fatal(err)
			}
			id := str(value.(object)["id"])
			if !framecraftPackageID.MatchString(id) || value.(object)["duplicate"] != false || value.(object)["published"] != (initial == "") {
				t.Fatal(value)
			}
			var dbStorage string
			var storedBytes int
			if err := s.db.QueryRow("SELECT storage,COALESCE(octet_length(content),0) FROM keagent_framecraft_package WHERE id=$1", id).Scan(&dbStorage, &storedBytes); err != nil || dbStorage != storage || (storage == "db" && storedBytes != len(data)) || (storage == "oss" && storedBytes != 0) {
				t.Fatal(dbStorage, storedBytes, err)
			}
			update := func(rev int, published bool, name string) error {
				_, err := adminCall(t, s, admin, "POST", "/v1/admin/framecraft/update", object{"id": id, "revision": rev, "name": name, "description": "新描述", "published": published})
				return err
			}
			rev := 1
			list(true, 1)
			if initial == "false" {
				list(false, 0)
				if len(sub.queue) != 0 {
					t.Fatal("draft upload notified subscribers")
				}
				if err := update(rev, true, "新名称"); err != nil {
					t.Fatal(err)
				}
				rev++
			}
			assertCatalogEvent()
			published := catalog("")
			version := str(published["catalogVersion"])
			packages, ok := published["framecraftPackages"].([]frameCraftPackage)
			if version == "" || published["library"] == nil || !ok || len(packages) != 1 || packages[0].ID != id {
				t.Fatal("published package missing from capabilities", published)
			}
			// An upgraded desktop can have the current version and library but no package list.
			cached := catalog(version)
			recovered, ok := cached["framecraftPackages"].([]frameCraftPackage)
			if cached["catalogVersion"] != version || cached["library"] != nil || !ok || len(recovered) != 1 || recovered[0].ID != id {
				t.Fatal("matching catalog version must still restore published packages", cached)
			}
			get := func(owner string, status int) {
				t.Helper()
				w := signedCreditsRequest(t, s, "GET", "/v1/framecraft/file/"+id, nil, owner)
				if w.Code != status {
					t.Fatal("file", owner, w.Code, w.Body.Len())
				}
				if status == 200 && (!bytes.Equal(w.Body.Bytes(), data) || w.Header().Get("Content-Length") != strconv.Itoa(len(data)) || w.Header().Get("Content-Type") != mime || w.Header().Get("Cache-Control") != "private, no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff") {
					t.Fatal("download mismatch", owner, w.Header())
				}
			}
			getDirect := func(owner string, status int) {
				t.Helper()
				before := gets.Load()
				w := signedCreditsRequest(t, s, "GET", "/v1/framecraft/file/"+id+"?delivery=direct", nil, owner)
				if w.Code != status || gets.Load() != before {
					t.Fatal("unexpected direct download response", w.Code)
				}
				if status != 200 {
					return
				}
				if storage == "db" {
					if !bytes.Equal(w.Body.Bytes(), data) {
						t.Fatal("database download mismatch")
					}
					return
				}
				var ticket struct{ URL string }
				if err := json.Unmarshal(w.Body.Bytes(), &ticket); err != nil {
					t.Fatal(err)
				}
				link, err := url.Parse(ticket.URL)
				if err != nil || link.Query().Get("x-oss-expires") != "600" || w.Header().Get("Cache-Control") != "no-store" {
					t.Fatal("invalid short-lived download ticket")
				}
				resp, err := http.Get(ticket.URL)
				if err != nil {
					t.Fatal("direct OSS request failed")
				}
				defer resp.Body.Close()
				got, err := io.ReadAll(resp.Body)
				if err != nil || resp.StatusCode != 200 || !bytes.Equal(got, data) {
					t.Fatal("direct OSS bytes mismatch")
				}
			}
			getDirect("old", 200)
			get("old", 200)
			w := signedCreditsRequest(t, s, "GET", "/v1/framecraft/packages", nil, "other")
			if w.Code != 200 || !strings.Contains(w.Body.String(), "wendujia-short-tour@1.0.0") || strings.Contains(w.Body.String(), `"content":`) {
				t.Fatal("public catalog", w.Code)
			}
			if err := update(rev, false, "新名称"); err != nil {
				t.Fatal(err)
			}
			assertCatalogEvent()
			removed := catalog(version)
			packages, ok = removed["framecraftPackages"].([]frameCraftPackage)
			if str(removed["catalogVersion"]) == "" || removed["catalogVersion"] == version || removed["library"] == nil || !ok || packages == nil || len(packages) != 0 {
				t.Fatal("unpublish must send a new version and an empty package list", removed)
			}
			if err := update(rev, true, "新名称"); err == nil || err.(fault).status != 409 {
				t.Fatal("stale revision", err)
			}
			if dup, err := upload("true"); err != nil || dup.(object)["duplicate"] != true || dup.(object)["published"] != false || storage == "oss" && puts != 2 {
				t.Fatal("duplicate changed package", dup, err, puts)
			}
			if len(sub.queue) != 0 {
				t.Fatal("stale edit or duplicate upload notified subscribers")
			}
			list(false, 0)
			get("new", 404)
			getDirect("new", 404)
			getDirect("old", 200)
			get("old", 200)
			w = httptest.NewRecorder()
			s.frameCraftFile(w, httptest.NewRequest("GET", "/", nil), admin, id)
			if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), data) {
				t.Fatal("admin preview", w.Code)
			}
			if err := update(rev+1, true, "重新上架"); err != nil {
				t.Fatal(err)
			}
			assertCatalogEvent()
			version = str(catalog(str(removed["catalogVersion"]))["catalogVersion"])
			if err := update(rev+2, true, "新名称"); err != nil {
				t.Fatal(err)
			}
			assertCatalogEvent()
			renamed := catalog(version)
			packages, ok = renamed["framecraftPackages"].([]frameCraftPackage)
			if renamed["catalogVersion"] == version || !ok || len(packages) != 1 || packages[0].Name != "新名称" {
				t.Fatal("renamed package missing from capabilities", renamed)
			}
			list(false, 1)
			items, err := adminCall(t, s, admin, "GET", "/v1/admin/framecraft", nil)
			if err != nil {
				t.Fatal(err)
			}
			p := items.([]frameCraftPackage)[0]
			if p.Name != "新名称" || p.Description != "新描述" || p.Revision != int64(rev+3) {
				t.Fatal("edited catalog entry", p)
			}
			for _, op := range []string{"update", "delete"} {
				if w := signedCreditsRequest(t, s, "POST", "/v1/admin/framecraft/"+op, []byte("{}"), "ordinary"); w.Code != 403 {
					t.Fatal("admin authorization", op, w.Code)
				}
			}
			for _, action := range []string{"upload", "edit", "unpublish", "publish"} {
				want := int64(1)
				if action == "publish" && initial == "false" {
					want++
				}
				if got := scalar(t, s, "SELECT count(*) FROM keagent_audit WHERE target_id=$1 AND action=$2", id, "framecraft."+action); got != want {
					t.Fatal("audit", action, got)
				}
			}
		})
	}
}

func TestFrameCraftCopyRoute(t *testing.T) {
	s := adminCreditServer(t)
	s.secret = "synthetic-local-test-secret"
	t.Setenv("AI_BASE_URL", "https://framecraft.example/v1")
	t.Setenv("AI_ALLOWED_HOSTS", "framecraft.example")
	t.Setenv("AI_API_KEY", "synthetic-test-key")
	t.Setenv("AI_MODEL", "synthetic-test-model")
	bodyText := func(n int) string { return strings.Repeat("房", n-3) + "， 🏡" }
	short := object{"min": 80, "target": 100, "max": 120}
	long := object{"min": 150, "target": 170, "max": 200}
	for i, tc := range []struct {
		name, key            string
		chars                object
		replies              []any
		forReview            bool
		resultKey, wantError string
	}{
		{"191 chars corrected to 102", "body", short, []any{bodyText(191), bodyText(102)}, true, "copy", ""},
		{"upper bound needs no rewrite", "body", short, []any{"  " + bodyText(120) + "  "}, true, "copy", ""},
		{"legacy narration key and longer template", "narration", long, []any{bodyText(149), bodyText(150)}, false, "copy", ""},
		{"range without optional target", "body", object{"min": 80, "max": 120}, []any{bodyText(149), bodyText(80)}, true, "copy", ""},
		{"second miss returns editable draft", "body", short, []any{bodyText(191), bodyText(121)}, true, "reviewCopy", ""},
		{"second miss rejected outside review", "body", short, []any{bodyText(191), bodyText(121)}, false, "", "当前 121 字，模板要求 80–120 字"},
		{"no bounds declared", "body", nil, []any{"接着去客厅看看。"}, false, "copy", ""},
		{"invalid provider output", "body", short, []any{nil}, false, "", "AI 返回的文案为空或过长"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			transport := &http.Transport{Protocols: new(http.Protocols)}
			transport.Protocols.SetHTTP1(true)
			transport.RegisterProtocol("https", commentTransport(func(r *http.Request) (*http.Response, error) {
				var payload struct {
					Messages []struct{ Role, Content string }
				}
				if calls >= len(tc.replies) || r.URL.String() != "https://framecraft.example/v1/chat/completions" || json.NewDecoder(r.Body).Decode(&payload) != nil || len(payload.Messages) != 2 {
					return nil, errors.New("unexpected provider request")
				}
				prompt := payload.Messages[0].Content
				if target, ok := tc.chars["target"].(int); ok && !strings.Contains(prompt, "目标约 "+strconv.Itoa(target)+" 字") {
					t.Error("missing template target")
				}
				var facts object
				if json.Unmarshal([]byte(payload.Messages[1].Content), &facts) != nil || obj(facts["property"])["layout"] != "两居" || facts["openingText"] != "进门看一眼。" {
					t.Error("incorrect property or opening context", facts)
				}
				reply := object{tc.key: tc.replies[calls]}
				if calls == 0 {
					if len(facts) != 2 {
						t.Error("unexpected initial input", facts)
					}
					reply["cover_title"] = "敞亮两居"
				} else if len(facts) != 3 || facts["previousNarration"] != tc.replies[0] || !strings.Contains(prompt, "只修订") || !strings.Contains(prompt, string(mustJSON([]string{tc.key}))) {
					t.Error("revision should request only the spoken field and include its first draft")
				}
				calls++
				return openCommentResponse(string(mustJSON(object{"choices": []object{{"message": object{"content": string(mustJSON(reply))}}}}))), nil
			}))
			old := providerTransport
			providerTransport = transport
			t.Cleanup(func() { providerTransport = old })
			taskID := "fc-copy-test-" + strconv.Itoa(i)
			request := object{
				"property":       object{"layout": "两居"},
				"openingText":    "进门看一眼。",
				"forReview":      tc.forReview,
				"billingContext": object{"taskId": taskID},
				"copyPlan": object{
					"cover": object{"fields": []object{{"key": "cover_title"}}},
					"body": object{
						"tone":          "自然",
						"direct_inputs": []string{"input.shots", "input.voice"},
						"fields":        []object{{"key": tc.key, "label": "口播", "instruction": "介绍客厅", "chars": tc.chars}},
					},
				},
			}
			w := signedCreditsRequest(t, s, "POST", "/v1/panorama/framecraft-copy", mustJSON(request), "u1")
			if calls != len(tc.replies) {
				t.Fatalf("provider calls = %d; response %s", calls, w.Body.String())
			}
			if got := scalar(t, s, `SELECT count(*) FROM keagent_audit WHERE action='credit.video.draft-ai' AND actor_id='u1' AND target_id=$1 AND metadata->>'stage'='framecraft-copy'`, taskID); got != 1 {
				t.Fatal("expected one draft operation including the rewrite", got)
			}
			if got := scalar(t, s, `SELECT count(*) FROM keagent_provider_usage WHERE owner_id='u1' AND task_id=$1 AND operation='framecraft_copy'`, taskID); got != int64(calls) {
				t.Fatal("expected one usage record per model call", got)
			}
			if tc.wantError != "" {
				if w.Code != 502 || !strings.Contains(w.Body.String(), tc.wantError) {
					t.Fatal(w.Code, w.Body.String())
				}
				return
			}
			var output map[string]map[string]string
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &output) != nil || len(output) != 1 {
				t.Fatal(w.Code, w.Body.String())
			}
			got := output[tc.resultKey]
			if got[tc.key] != strings.TrimSpace(tc.replies[len(tc.replies)-1].(string)) || got["cover_title"] != "敞亮两居" {
				t.Fatal("unexpected narration or changed cover", got)
			}
		})
	}
}
