package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
)

func musicTestWave() []byte {
	raw := make([]byte, 44+16000)
	copy(raw, "RIFF")
	binary.LittleEndian.PutUint32(raw[4:], uint32(len(raw)-8))
	copy(raw[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(raw[16:], 16)
	binary.LittleEndian.PutUint16(raw[20:], 1)
	binary.LittleEndian.PutUint16(raw[22:], 1)
	binary.LittleEndian.PutUint32(raw[24:], 8000)
	binary.LittleEndian.PutUint32(raw[28:], 16000)
	binary.LittleEndian.PutUint16(raw[32:], 2)
	binary.LittleEndian.PutUint16(raw[34:], 16)
	copy(raw[36:], "data")
	binary.LittleEndian.PutUint32(raw[40:], 16000)
	return raw
}
func TestPublicMusicAudioValidation(t *testing.T) {
	wav := musicTestWave()
	ext, dur, e := publicAudioFormat(wav)
	if e != nil || ext != "wav" || dur != 1 {
		t.Fatal(ext, dur, e)
	}
	for _, bad := range [][]byte{wav[:80], []byte("renamed-file.mp3"), []byte("ID3\x04\x00\x00\x7f\x7f\x7f\x7f"), []byte{255, 251, 255, 255}} {
		if _, _, e := publicAudioFormat(bad); e == nil {
			t.Fatal("accepted invalid audio")
		}
	}
	entries, e := originalMusic.ReadDir("public_music")
	if e != nil {
		t.Fatal(e)
	}
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".mp3") {
			continue
		}
		data, _ := originalMusic.ReadFile("public_music/" + entry.Name())
		format, length, err := publicAudioFormat(data)
		if err != nil || format != "mp3" || length < 30 {
			t.Fatal(entry.Name(), length, err)
		}
		if _, _, e := publicAudioFormat(data[:len(data)-20]); e == nil {
			t.Fatal("incomplete MP3 accepted")
		}
	}
}

func TestPublicMusicCatalogUploadWithdrawAndReplay(t *testing.T) {
	s := adminCreditServer(t)
	ctx := t.Context()
	admin := actor{UserID: "admin", Role: "admin"}
	if e := seedPublicMusic(ctx, s.db); e != nil {
		t.Fatal(e)
	}
	base, e := s.publicMusicList(ctx, false)
	if e != nil || len(base) != 6 {
		t.Fatal(len(base), e)
	}
	audio := func(a actor, id string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.publicMusicAudio(w, httptest.NewRequest("GET", "/v1/music/file/"+id, nil), a, id)
		return w
	}
	response := audio(actor{UserID: "old"}, base[0].ID)
	if response.Code != 200 || response.Header().Get("Content-Type") != "audio/mpeg" || "cloud-"+digestBytes(response.Body.Bytes())+".mp3" != base[0].ID {
		t.Fatal("seed audio mismatch")
	}

	s.db.SetMaxOpenConns(1)
	var stored []byte
	puts := 0
	rejectPut := true
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" || !strings.HasPrefix(r.URL.Path, "/private-local/public-music/v1/") {
			w.WriteHeader(403)
			return
		}
		switch r.Method {
		case "PUT":
			if s.db.Stats().InUse != 0 {
				t.Error("database connection held during music upload")
			}
			if rejectPut {
				w.WriteHeader(403)
				return
			}
			if r.Header.Get("x-oss-object-acl") != "private" {
				t.Error("missing private object ACL")
			}
			stored, _ = io.ReadAll(r.Body)
			puts++
		case "GET":
			w.Write(stored)
		default:
			w.WriteHeader(405)
		}
	}))
	defer storage.Close()
	cfg := oss.LoadDefaultConfig().WithRegion("cn-beijing").WithEndpoint(storage.URL).WithUsePathStyle(true).WithCredentialsProvider(credentials.NewStaticCredentialsProvider("local", "test-only"))
	s.mediaStore = &ossLibrary{oss.NewClient(cfg), "private-local"}
	upload := func(data []byte, allow string) (any, error) {
		var buf bytes.Buffer
		form := multipart.NewWriter(&buf)
		for k, v := range map[string]string{"name": "本机配乐", "style": "轻快", "scene": "看房", "license": "原创试音", "authorized": allow} {
			form.WriteField(k, v)
		}
		part, _ := form.CreateFormFile("audio", "track.wav")
		part.Write(data)
		form.Close()
		req := httptest.NewRequest("POST", "/v1/admin/music/upload", &buf)
		req.Header.Set("Content-Type", form.FormDataContentType())
		return s.uploadPublicMusic(req, admin)
	}
	wav := musicTestWave()
	if _, e = upload(wav, "false"); e == nil {
		t.Fatal("license check missing")
	}
	if _, e = upload([]byte("fake"), "true"); e == nil {
		t.Fatal("invalid media published")
	}
	if _, e = upload(wav, "true"); e == nil {
		t.Fatal("incomplete OSS upload was published")
	}
	if rows, _ := s.publicMusicList(ctx, false); len(rows) != 6 {
		t.Fatal("unfinished upload listed")
	}
	rejectPut = false
	result, e := upload(wav, "true")
	if e != nil {
		t.Fatal(e)
	}
	id := result.(object)["id"].(string)
	if again, e := upload(wav, "true"); e != nil || again.(object)["duplicate"] != true || puts != 1 {
		t.Fatal("retry", e, puts)
	}
	if got := audio(actor{UserID: "original-user"}, id); got.Code != 200 || !bytes.Equal(wav, got.Body.Bytes()) {
		t.Fatal("uploaded bytes changed", got.Code)
	}
	update := func(active bool, rev int) (any, error) {
		return s.updatePublicMusic(ctx, admin, mustJSON(object{"id": id, "name": "新曲名", "style": "流行", "scene": "社区", "license": "原创", "revision": rev, "published": active}))
	}
	if _, e = update(false, 1); e != nil {
		t.Fatal(e)
	}
	if _, e = update(true, 1); e == nil {
		t.Fatal("stale revision")
	}
	if rows, _ := s.publicMusicList(ctx, false); len(rows) != 6 {
		t.Fatal("withdrawn music visible")
	}
	if got := audio(actor{UserID: "new-user"}, id); got.Code != 404 {
		t.Fatal("withdrawn file exposed", got.Code)
	}
	if got := audio(actor{UserID: "original-user"}, id); got.Code != 200 {
		t.Fatal("historic access lost", got.Code)
	}
	if got := audio(admin, id); got.Code != 200 {
		t.Fatal("admin preview", got.Code)
	}
	if _, e = update(true, 2); e != nil {
		t.Fatal(e)
	}
	if rows, _ := s.publicMusicList(ctx, false); len(rows) != 7 {
		t.Fatal("republish")
	}
	// Bootstrapping must preserve an administrator's previous withdrawal of a built-in score.
	track := base[0]
	track.Published = false
	if _, e = s.updatePublicMusic(ctx, admin, mustJSON(object{"id": track.ID, "name": track.Name, "style": track.Style, "scene": track.Scene, "license": "平台原创", "revision": track.Revision, "published": false})); e != nil {
		t.Fatal(e)
	}
	if e = seedPublicMusic(ctx, s.db); e != nil {
		t.Fatal(e)
	}
	if rows, _ := s.publicMusicList(ctx, false); len(rows) != 6 {
		t.Fatal("seeding resurrected retired track")
	}
	var count int
	if e = s.db.QueryRow("SELECT count(*) FROM keagent_audit WHERE action LIKE 'music.%'").Scan(&count); e != nil || count != 4 {
		t.Fatal("audit", count, e)
	}
	s.secret = "only-for-local-signed-test-at-least-32-characters"
	if w := signedCreditsRequest(t, s, "POST", "/v1/admin/music/update", []byte("{}"), "u1"); w.Code != 403 {
		t.Fatal("ordinary user can manage music", w.Code)
	}
}
