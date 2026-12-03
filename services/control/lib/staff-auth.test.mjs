import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { staffIdentitySchema } from "./staff-auth.mjs";

const connectionString = process.env.ADMIN_TEST_DATABASE_URL;
test(
  "并发停用或降权保留最后一位平台管理员，归档账号须先恢复",
  { skip: !connectionString },
  async () => {
    assert.ok(
      ["localhost", "127.0.0.1", "[::1]"].includes(
        new URL(connectionString).hostname,
      ),
    );
    const pool = new pg.Pool({ connectionString });
    const schema = "staff_test_" + randomUUID().replaceAll("-", "");
    const first = await pool.connect(),
      second = await pool.connect();
    try {
      await first.query("CREATE SCHEMA " + schema);
      for (const c of [first, second])
        await c.query("SET search_path TO " + schema);
      await first.query(
        'CREATE TABLE "user"(id text PRIMARY KEY,role text,banned boolean,"banExpires" timestamptz)',
      );
      await first.query(staffIdentitySchema);
      await first.query(
        `INSERT INTO "user"(id,role,banned) VALUES('alpha','admin',false),('beta','admin',false),('member','user',false)`,
      );
      const changes = await Promise.allSettled([
        first.query(`UPDATE "user" SET banned=true WHERE id='alpha'`),
        second.query(`UPDATE "user" SET role='user' WHERE id='beta'`),
      ]);
      assert.equal(changes.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(
        changes.find((r) => r.status === "rejected").reason.code,
        "23514",
      );
      const active = `role='admin' AND NOT banned`;
      assert.equal(
        (await first.query('SELECT id FROM "user" WHERE ' + active)).rowCount,
        1,
      );
      await assert.rejects(first.query('DELETE FROM "user" WHERE ' + active), {
        code: "23514",
      });
      await first.query(
        `UPDATE "user" SET banned=true,keagent_archived_at=now() WHERE id='member'`,
      );
      await assert.rejects(
        first.query(`UPDATE "user" SET banned=false WHERE id='member'`),
        { code: "23514" },
      );
      await first.query(
        `UPDATE "user" SET keagent_archived_at=NULL WHERE id='member'`,
      );
      assert.equal(
        (await first.query(`SELECT banned FROM "user" WHERE id='member'`))
          .rows[0].banned,
        true,
      );
    } finally {
      try {
        await first.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
      } finally {
        first.release();
        second.release();
        await pool.end();
      }
    }
  },
);
