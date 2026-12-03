package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/jpeg"
	"testing"
)

func TestProfileAvatarPersistence(t *testing.T) {
	s := creditTestServer(t)
	ctx := t.Context()
	owner := actor{UserID: "avatar-owner", SessionID: "first"}
	if _, err := s.db.Exec(`CREATE TABLE "user"(id text PRIMARY KEY,name text,"updatedAt" timestamptz);
INSERT INTO "user"(id,name) VALUES('avatar-owner','原昵称')`); err != nil {
		t.Fatal(err)
	}
	var data bytes.Buffer
	if err := jpeg.Encode(&data, image.NewRGBA(image.Rect(0, 0, 192, 192)), nil); err != nil {
		t.Fatal(err)
	}
	const prefix = "data:image/jpeg;base64,"
	avatar := prefix + base64.StdEncoding.EncodeToString(data.Bytes())
	update := func(patch object) error {
		_, err := s.command(ctx, owner, "updateProfile", []any{patch})
		return err
	}
	if err := update(object{"avatar": avatar}); err != nil {
		t.Fatal(err)
	}
	if err := update(object{"name": "新昵称"}); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{"https://example.invalid/image", prefix + "!!!", prefix + base64.StdEncoding.EncodeToString(data.Bytes()[:data.Len()/2])} {
		if err := update(object{"avatar": invalid, "name": "无效修改"}); err == nil {
			t.Fatal("invalid avatar accepted")
		}
	}
	owner.SessionID = "second"
	var accountName string
	if err := s.db.QueryRow(`SELECT name FROM "user" WHERE id=$1`, owner.UserID).Scan(&accountName); err != nil || accountName != "新昵称" {
		t.Fatalf("account name after rename and rejected profile changes: %q, %v", accountName, err)
	}
	w, err := s.workspace(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	if profile := obj(w["profile"]); profile["avatar"] != avatar || profile["name"] != "新昵称" {
		t.Fatal("profile did not persist across sessions")
	}
	w, err = s.workspace(ctx, actor{UserID: "another-owner"})
	if err != nil {
		t.Fatal(err)
	}
	if _, found := obj(w["profile"])["avatar"]; found {
		t.Fatal("avatar appeared in another account")
	}
}
