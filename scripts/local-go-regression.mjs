import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import pg from "pg";

if (
  process.env.GITHUB_ACTIONS === "true" ||
  /^(1|true)$/i.test(process.env.CI ?? "")
)
  throw new Error("数据库回归仅在本机运行。");
const local = existsSync(".env.local")
  ? parseEnv(readFileSync(".env.local", "utf8"))
  : {};
const configured = process.env.ADMIN_TEST_DATABASE_URL;
const connection = configured || process.env.DATABASE_URL || local.DATABASE_URL;
if (!connection)
  throw new Error(
    "请为本机 PostgreSQL 设置 DATABASE_URL 或 ADMIN_TEST_DATABASE_URL。",
  );
const url = new URL(connection);
if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  throw new Error("请提供本机 PostgreSQL 测试连接。");
if (
  configured &&
  [local.DATABASE_URL, process.env.DATABASE_URL]
    .filter(Boolean)
    .some(
      (raw) =>
        new URL(raw).pathname === url.pathname &&
        (new URL(raw).port || "5432") === (url.port || "5432"),
    )
)
  throw new Error("测试库与业务库相同，请使用独立测试库。");
let maintenance;
const database = "keagent_test_" + randomUUID().replaceAll("-", "");
let created = false;
try {
  if (!configured) {
    url.pathname = "/postgres";
    maintenance = new pg.Client({
      connectionString: url.href,
      connectionTimeoutMillis: 5000,
    });
    await maintenance.connect();
    await maintenance.query("CREATE DATABASE " + database);
    created = true;
    url.pathname = "/" + database;
  }
  const localGo = path.resolve("output/tools/go/bin/go.exe");
  const result = spawnSync(
    existsSync(localGo) ? localGo : "go",
    ["test", "-v", "-count=1", "./..."],
    {
      cwd: "services/cloud",
      env: { ...process.env, ADMIN_TEST_DATABASE_URL: url.href },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (process.exitCode === 0) {
    const guard = spawnSync(
      process.execPath,
      ["--test", "services/control/lib/staff-auth.test.mjs"],
      {
        env: { ...process.env, ADMIN_TEST_DATABASE_URL: url.href },
        stdio: "inherit",
        windowsHide: true,
      },
    );
    if (guard.error) throw guard.error;
    process.exitCode = guard.status ?? 1;
  }
} finally {
  if (maintenance) {
    try {
      if (created) await maintenance.query("DROP DATABASE " + database);
    } finally {
      await maintenance.end();
    }
  }
}
