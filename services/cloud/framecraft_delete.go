package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"log"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
)

func (s *server) deleteFrameCraftPackage(ctx context.Context, a actor, body []byte) (any, error) {
	var in struct {
		ID       string
		Revision int64
	}
	if json.Unmarshal(body, &in) != nil || !framecraftPackageID.MatchString(in.ID) || in.Revision < 1 {
		return nil, fail(422, "模板包参数无效")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var name, kind, storage string
	var ready, published bool
	var revision int64
	err = tx.QueryRowContext(ctx, `SELECT name,kind,storage,ready,published,revision FROM keagent_framecraft_package WHERE id=$1 FOR UPDATE`, in.ID).Scan(&name, &kind, &storage, &ready, &published, &revision)
	if err == sql.ErrNoRows {
		return nil, fail(404, "模板包不存在")
	}
	if err != nil {
		return nil, err
	}
	if ready && revision != in.Revision {
		return nil, fail(409, "模板包已由其他管理员更改，请刷新后再试")
	}
	if ready {
		// Keep the revision across deletion so stale actions cannot affect an identical re-upload.
		_, err = tx.ExecContext(ctx, `UPDATE keagent_framecraft_package SET ready=false,published=false,content=NULL,metadata='{}',
    revision=revision+1,oss_delete_after=CASE WHEN storage='oss' THEN now() END WHERE id=$1`, in.ID)
		if err != nil {
			return nil, err
		}
		if _, err = tx.ExecContext(ctx, `DELETE FROM keagent_framecraft_access WHERE package_id=$1`, in.ID); err != nil {
			return nil, err
		}
		if err = writeCreditAudit(ctx, tx, a.UserID, "framecraft.delete", in.ID, object{"kind": kind, "name": name, "storage": storage}); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if ready && published && kind == "pack" {
		s.emitEvent(ctx, realtimeEvent{Type: "catalog.changed", UserID: "*"})
	}
	pending := storage == "oss" && s.clearFrameCraftObject(ctx, in.ID) != nil
	return object{"id": in.ID, "cleanupPending": pending}, nil
}

// A committed tombstone survives an interrupted request or ambiguous OSS response.
// The row stays locked until OSS deletion and the cleanup acknowledgement finish.
func (s *server) clearFrameCraftObject(ctx context.Context, id string) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var keyID string
	err = tx.QueryRowContext(ctx, `SELECT id FROM keagent_framecraft_package WHERE id=$1 AND NOT ready AND oss_delete_after IS NOT NULL FOR UPDATE`, id).Scan(&keyID)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	if s.mediaStore == nil {
		return fail(503, "模板包存储尚未配置")
	}
	key := frameCraftObjectKey(keyID)
	_, removeErr := s.mediaStore.client.DeleteObject(ctx, &oss.DeleteObjectRequest{Bucket: &s.mediaStore.bucket, Key: &key})
	if _, err = tx.ExecContext(ctx, `UPDATE keagent_framecraft_package SET oss_delete_after=CASE WHEN $2 THEN now()+interval '1 minute' END WHERE id=$1`, id, removeErr != nil); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	return removeErr
}

func (s *server) frameCraftDeleteJanitor(ctx context.Context) {
	if s.mediaStore == nil {
		return
	}
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		if err := s.retryFrameCraftDeletes(ctx); err != nil && ctx.Err() == nil {
			log.Printf("FrameCraft OSS cleanup: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *server) retryFrameCraftDeletes(ctx context.Context) error {
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM keagent_framecraft_package WHERE oss_delete_after<=now() ORDER BY oss_delete_after LIMIT 50`)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if err := s.clearFrameCraftObject(ctx, id); err != nil {
			log.Printf("FrameCraft OSS cleanup pending: %s", id)
		}
	}
	return nil
}
