package main

import (
	"bytes"
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
)

//go:embed public_music/*.mp3 public_music/catalog.json
var originalMusic embed.FS

const publicMusicSchema = `
CREATE TABLE IF NOT EXISTS keagent_public_music(
 id text PRIMARY KEY,name text NOT NULL,style text NOT NULL,scene text NOT NULL,license text NOT NULL,
 duration double precision NOT NULL,bytes bigint NOT NULL,source_file text NOT NULL DEFAULT '',
 ready boolean NOT NULL DEFAULT false,published boolean NOT NULL DEFAULT false,revision bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS keagent_public_music_access(
 owner_id text NOT NULL,track_id text NOT NULL REFERENCES keagent_public_music(id),PRIMARY KEY(owner_id,track_id));
`
const publicMusicLimit = 50 << 20

var publicMusicID = regexp.MustCompile(`^cloud-[0-9a-f]{64}\.(mp3|wav)$`)

type musicMetadata struct {
	Name    string `json:"name"`
	Style   string `json:"style"`
	Scene   string `json:"scene"`
	License string `json:"license,omitempty"`
}

func (m *musicMetadata) validate() error {
	m.Name = strings.TrimSpace(m.Name)
	m.Style = strings.TrimSpace(m.Style)
	m.Scene = strings.TrimSpace(m.Scene)
	m.License = strings.TrimSpace(m.License)
	for _, field := range []struct {
		value string
		max   int
	}{{m.Name, 80}, {m.Style, 40}, {m.Scene, 40}, {m.License, 300}} {
		if field.value == "" || strings.ContainsAny(field.value, "\x00\r\n") || utf8.RuneCountInString(field.value) > field.max {
			return fail(422, "请填写曲名、风格、场景和商用授权来源，并检查长度")
		}
	}
	return nil
}

type publicTrack struct {
	musicMetadata
	ID        string  `json:"id"`
	Duration  float64 `json:"duration"`
	Bytes     int64   `json:"bytes"`
	Original  bool    `json:"original"`
	Published bool    `json:"published"`
	Revision  int64   `json:"revision"`
}

func seedPublicMusic(ctx context.Context, db *sql.DB) error {
	raw, err := originalMusic.ReadFile("public_music/catalog.json")
	if err != nil {
		return err
	}
	var tracks []struct{ ID, File, Name, Style, Scene string }
	if err = json.Unmarshal(raw, &tracks); err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, t := range tracks {
		data, err := originalMusic.ReadFile("public_music/" + t.File)
		if err != nil {
			return err
		}
		ext, duration, err := publicAudioFormat(data)
		if err != nil || t.ID != "cloud-"+digestBytes(data)+"."+ext {
			return errors.New("内置配乐文件与曲目清单不一致")
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO keagent_public_music(id,name,style,scene,license,duration,bytes,source_file,ready,published)
		VALUES($1,$2,$3,$4,'温度家原创合成配乐，供平台成片商用。',$5,$6,$7,true,true) ON CONFLICT(id) DO NOTHING`, t.ID, t.Name, t.Style, t.Scene, duration, len(data), t.File)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (s *server) publicMusicList(ctx context.Context, admin bool) ([]publicTrack, error) {
	rs, e := s.db.QueryContext(ctx, `SELECT id,name,style,scene,license,duration,bytes,source_file<>'',published,revision FROM keagent_public_music WHERE ready AND ($1 OR published) ORDER BY created_at DESC,name,id`, admin)
	if e != nil {
		return nil, e
	}
	defer rs.Close()
	list := []publicTrack{}
	for rs.Next() {
		var t publicTrack
		if e = rs.Scan(&t.ID, &t.Name, &t.Style, &t.Scene, &t.License, &t.Duration, &t.Bytes, &t.Original, &t.Published, &t.Revision); e != nil {
			return nil, e
		}
		if !admin {
			t.License = ""
		}
		list = append(list, t)
	}
	return list, rs.Err()
}
func musicObjectKey(id string) string { return "public-music/v1/" + strings.TrimPrefix(id, "cloud-") }
func musicMIME(id string) string {
	if strings.HasSuffix(id, ".mp3") {
		return "audio/mpeg"
	}
	return "audio/wav"
}

func (s *server) uploadPublicMusic(r *http.Request, a actor) (any, error) {
	if err := r.ParseMultipartForm(512 << 10); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return nil, fail(413, "音频不能超过 50 MB")
		}
		return nil, fail(422, "无效的音乐上传，请选择 50 MB 以内的音频")
	}
	defer r.MultipartForm.RemoveAll()
	meta := musicMetadata{r.FormValue("name"), r.FormValue("style"), r.FormValue("scene"), r.FormValue("license")}
	if err := meta.validate(); err != nil {
		return nil, err
	}
	if r.FormValue("authorized") != "true" {
		return nil, fail(422, "请确认已取得商用和分发授权")
	}
	if len(r.MultipartForm.File["audio"]) != 1 {
		return nil, fail(422, "请选择一首音频")
	}
	file, header, err := r.FormFile("audio")
	if err != nil {
		return nil, fail(422, "无法读取上传的音频")
	}
	defer file.Close()
	if header.Size < 1 || header.Size > publicMusicLimit {
		return nil, fail(413, "音频不能超过 50 MB")
	}
	data, err := io.ReadAll(io.LimitReader(file, publicMusicLimit+1))
	if err != nil || int64(len(data)) != header.Size {
		return nil, fail(422, "音频传输不完整")
	}
	format, duration, err := publicAudioFormat(data)
	if err != nil {
		return nil, fail(422, err.Error())
	}
	id := "cloud-" + digestBytes(data) + "." + format
	ctx := r.Context()
	if s.mediaStore == nil {
		return nil, fail(503, "请先配置私有 OSS 音乐存储")
	}
	// Reserve the immutable key before contacting OSS so interrupted writes remain recoverable by a retry.
	_, err = s.db.ExecContext(ctx, `INSERT INTO keagent_public_music(id,name,style,scene,license,duration,bytes) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`, id, meta.Name, meta.Style, meta.Scene, meta.License, duration, len(data))
	if err != nil {
		return nil, err
	}
	var ready, published bool
	if err = s.db.QueryRowContext(ctx, `SELECT ready,published FROM keagent_public_music WHERE id=$1`, id).Scan(&ready, &published); err != nil {
		return nil, err
	}
	if ready {
		return object{"id": id, "duplicate": true, "published": published}, nil
	}
	store := s.mediaStore
	key := musicObjectKey(id)
	save, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if _, err = store.client.PutObject(save, &oss.PutObjectRequest{Bucket: &store.bucket, Key: &key, Body: bytes.NewReader(data), ContentType: oss.Ptr(musicMIME(id)), Acl: oss.ObjectACLPrivate}); err != nil {
		return nil, fail(503, "音乐写入 OSS 失败，可重新上传同一文件")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = tx.QueryRowContext(ctx, `SELECT ready,published FROM keagent_public_music WHERE id=$1 FOR UPDATE`, id).Scan(&ready, &published); err != nil {
		return nil, err
	}
	if ready {
		return object{"id": id, "duplicate": true, "published": published}, nil
	}
	_, err = tx.ExecContext(ctx, `UPDATE keagent_public_music SET name=$2,style=$3,scene=$4,license=$5,ready=true,published=true WHERE id=$1`, id, meta.Name, meta.Style, meta.Scene, meta.License)
	if err != nil {
		return nil, err
	}
	if err = writeCreditAudit(ctx, tx, a.UserID, "music.upload", id, object{"name": meta.Name}); err != nil {
		return nil, err
	}
	return object{"id": id, "published": true, "duplicate": false}, tx.Commit()
}
func (s *server) updatePublicMusic(ctx context.Context, a actor, body []byte) (any, error) {
	var input struct {
		musicMetadata
		ID        string
		Revision  int64
		Published *bool
	}
	if json.Unmarshal(body, &input) != nil || !publicMusicID.MatchString(input.ID) || input.Revision < 1 || input.Published == nil {
		return nil, fail(422, "曲目参数无效")
	}
	if e := input.validate(); e != nil {
		return nil, e
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	var oldPublished bool
	var revision int64
	e = tx.QueryRowContext(ctx, `SELECT published,revision FROM keagent_public_music WHERE id=$1 AND ready FOR UPDATE`, input.ID).Scan(&oldPublished, &revision)
	if e == sql.ErrNoRows {
		return nil, fail(404, "曲目不存在")
	}
	if e != nil {
		return nil, e
	}
	if revision != input.Revision {
		return nil, fail(409, "曲目已由其他管理员更改，请刷新后再试")
	}
	_, e = tx.ExecContext(ctx, `UPDATE keagent_public_music SET name=$2,style=$3,scene=$4,license=$5,published=$6,revision=revision+1 WHERE id=$1`, input.ID, input.Name, input.Style, input.Scene, input.License, *input.Published)
	if e != nil {
		return nil, e
	}
	action := "music.edit"
	if oldPublished != *input.Published {
		if *input.Published {
			action = "music.publish"
		} else {
			action = "music.unpublish"
		}
	}
	if e = writeCreditAudit(ctx, tx, a.UserID, action, input.ID, object{"name": input.Name, "published": *input.Published}); e != nil {
		return nil, e
	}
	return object{"id": input.ID, "revision": revision + 1}, tx.Commit()
}

func (s *server) publicMusicAudio(w http.ResponseWriter, r *http.Request, a actor, id string) {
	if !publicMusicID.MatchString(id) {
		respond(w, nil, fail(404, "音乐不存在"))
		return
	}
	ctx := r.Context()
	var file string
	var size int64
	// A successful acquisition keeps existing work reproducible after a track leaves the catalog.
	admin := strings.Contains(","+a.Role+",", ",admin,")
	e := s.db.QueryRowContext(ctx, `WITH permitted AS (
	 SELECT id,source_file,bytes,published FROM keagent_public_music m WHERE id=$1 AND ready AND
	 (published OR $2 OR EXISTS(SELECT 1 FROM keagent_public_music_access WHERE owner_id=$3 AND track_id=m.id))
	), acquired AS (INSERT INTO keagent_public_music_access(owner_id,track_id) SELECT $3,id FROM permitted WHERE published ON CONFLICT DO NOTHING)
	 SELECT source_file,bytes FROM permitted`, id, admin, a.UserID).Scan(&file, &size)
	if e == sql.ErrNoRows {
		respond(w, nil, fail(404, "曲目已下架或不存在"))
		return
	}
	if e != nil {
		respond(w, nil, e)
		return
	}
	var source io.Reader
	if file != "" {
		data, err := originalMusic.ReadFile("public_music/" + file)
		if err != nil {
			respond(w, nil, err)
			return
		}
		source = bytes.NewReader(data)
	} else {
		store := s.mediaStore
		if store == nil {
			respond(w, nil, fail(503, "音乐存储尚未配置"))
			return
		}
		key := musicObjectKey(id)
		result, err := store.client.GetObject(ctx, &oss.GetObjectRequest{Bucket: &store.bucket, Key: &key})
		if err != nil {
			respond(w, nil, fail(503, "暂时无法读取云端音乐，请重试"))
			return
		}
		defer result.Body.Close()
		source = result.Body
	}
	w.Header().Set("Content-Type", musicMIME(id))
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = io.CopyN(w, source, size)
}
