package main

import "testing"

func TestExistingProfileNames(t *testing.T) {
	s := creditTestServer(t)
	_, err := s.db.Exec(`
CREATE TABLE "user"(id text PRIMARY KEY,name text,"updatedAt" timestamptz);
INSERT INTO "user"(id,name) VALUES('renamed','开户姓名'),('blank','保留姓名'),('new','新客户');
INSERT INTO keagent_workspace(owner_id,payload) VALUES
 ('renamed','{"profile":{"name":"旧版桌面昵称"}}'), ('blank','{"profile":{"name":""}}');
` + profileNameMigration)
	if err != nil {
		t.Fatal(err)
	}
	for owner, want := range map[string]string{"renamed": "旧版桌面昵称", "blank": "保留姓名", "new": "新客户"} {
		var name string
		if err := s.db.QueryRow(`SELECT name FROM "user" WHERE id=$1`, owner).Scan(&name); err != nil || name != want {
			t.Fatalf("account %s: got %q, want %q, error %v", owner, name, want, err)
		}
	}
	var name string
	if err := s.db.QueryRow(`SELECT payload#>>'{profile,name}' FROM keagent_workspace WHERE owner_id='blank'`).Scan(&name); err != nil || name != "保留姓名" {
		t.Fatalf("workspace with empty nickname: %q, %v", name, err)
	}
	if _, err = s.db.Exec(`UPDATE "user" SET name='后续姓名' WHERE id='renamed';` + profileNameMigration); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRow(`SELECT name FROM "user" WHERE id='renamed'`).Scan(&name); err != nil || name != "后续姓名" {
		t.Fatalf("migration reapplied on restart: %q, %v", name, err)
	}
}
