import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { once } from "node:events";
import pg from "pg";
import { getMigrations } from "@app/auth-sdk/migrations";
import { localSmsServer } from "../../../scripts/local-sms.mjs";
import { getAuth } from "./auth.mjs";
import { phoneSchema } from "./phone-auth.mjs";

test("bound phone login uses the original account, limits OTP use, and revokes sessions on password change", async (t) => {
  assert.notEqual(process.env.GITHUB_ACTIONS, "true");
  const configured =
    process.env.DATABASE_URL ||
    parseEnv(
      readFileSync(new URL("../../../.env.local", import.meta.url), "utf8"),
    ).DATABASE_URL;
  const url = new URL(configured);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  url.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  const dbName = "keagent_phone_test_" + randomUUID().replaceAll("-", "");
  await admin.query("CREATE DATABASE " + dbName);
  url.pathname = "/" + dbName;
  const sms = localSmsServer();
  sms.listen(0, "127.0.0.1");
  await once(sms, "listening");
  const port = sms.address().port,
    origin = "http://127.0.0.1:18080";
  Object.assign(process.env, {
    NODE_ENV: "development",
    DATABASE_URL: url.href,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    KEAGENT_LOCAL_SMS_PORT: String(port),
  });
  const auth = getAuth(),
    db = auth.options.database;
  t.after(async () => {
    sms.closeAllConnections();
    await new Promise((r) => sms.close(r));
    await db.end();
    await admin.query("DROP DATABASE " + dbName);
    await admin.end();
  });
  await (await getMigrations(auth.options)).runMigrations();
  await db.query(phoneSchema);
  const email = randomUUID() + "@local.invalid",
    password = randomBytes(12).toString("hex"),
    newPassword = randomBytes(12).toString("hex"),
    phone = "139" + randomInt(10000000, 99999999);
  const account = await auth.api.createUser({
    body: { email, password, name: "本机回归" },
  });
  const post = (route, body, token) =>
    auth.handler(
      new Request(origin + "/api/auth/" + route, {
        method: "POST",
        headers: {
          origin,
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  const initial = await post("sign-in/email", { email, password }),
    token = initial.headers.get("set-auth-token");
  assert.ok(token);
  async function send(scene, extra = {}, authenticated) {
    const result = await post(
      "phone/send",
      { purpose: scene, ...extra },
      authenticated,
    );
    const data = await result.json();
    assert.equal(result.status, 200, JSON.stringify(data));
    const inbox = await (await fetch("http://127.0.0.1:" + port)).text();
    return {
      purpose: scene,
      challengeId: data.challengeId,
      code: inbox.match(/<b>(\d{6})<\/b>/)?.[1],
    };
  }
  assert.equal(
    (
      await post(
        "phone/send",
        { purpose: "bind", phone, password: "incorrect" },
        token,
      )
    ).status,
    400,
  );
  process.env.KEAGENT_LOCAL_SMS_PORT = "invalid";
  assert.equal(
    (await post("phone/send", { purpose: "bind", phone, password }, token))
      .status,
    503,
  );
  process.env.KEAGENT_LOCAL_SMS_PORT = String(port);
  const binding = await send("bind", { phone, password }, token);
  assert.match(binding.code, /^\d{6}$/);
  assert.equal(
    (await post("phone/send", { purpose: "bind", phone, password }, token))
      .status,
    429,
  );
  assert.equal(
    (await post("phone/verify", { ...binding, purpose: "login" })).status,
    400,
  );
  assert.equal(
    (
      await post(
        "phone/verify",
        { ...binding, code: binding.code === "000000" ? "111111" : "000000" },
        token,
      )
    ).status,
    400,
  );
  await db.query(
    "UPDATE keagent_phone_code SET sent_at=now()-interval '70 seconds' WHERE id=$1",
    [binding.challengeId],
  );
  process.env.KEAGENT_LOCAL_SMS_PORT = "invalid";
  assert.equal(
    (await post("phone/send", { purpose: "bind", phone, password }, token))
      .status,
    503,
  );
  assert.equal(
    Number(
      (
        await db.query(
          "SELECT count(*) FROM keagent_phone_code WHERE phone=$1 AND purpose='bind'",
          [phone],
        )
      ).rows[0].count,
    ),
    1,
  );
  process.env.KEAGENT_LOCAL_SMS_PORT = String(port);
  assert.equal((await post("phone/verify", binding, token)).status, 200);
  assert.equal((await post("phone/verify", binding, token)).status, 400);
  const login = await send("login", { phone });
  const logged = await post("phone/verify", login);
  assert.equal(logged.status, 200);
  const phoneToken = logged.headers.get("set-auth-token");
  assert.ok(phoneToken);
  const query = (token) =>
    auth.api.getSession({ headers: { Authorization: "Bearer " + token } });
  assert.equal((await query(phoneToken)).user.id, account.user.id);
  const passwordLogin = await post("sign-in/email", {
    email: "+86" + phone,
    password,
  });
  assert.equal(passwordLogin.status, 200);
  assert.equal(
    (await query(passwordLogin.headers.get("set-auth-token"))).user.id,
    account.user.id,
  );
  assert.equal(
    (await post("sign-in/email", { email: phone, password: "incorrect" }))
      .status,
    401,
  );
  const expired = await send("password", {}, token);
  await db.query(
    "UPDATE keagent_phone_code SET sent_at=now()-interval '6 minutes' WHERE id=$1",
    [expired.challengeId],
  );
  assert.equal(
    (await post("phone/verify", { ...expired, newPassword }, token)).status,
    400,
  );
  const attempts = await send("password", {}, token);
  const incorrect = attempts.code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) {
    assert.equal(
      (
        await post(
          "phone/verify",
          { ...attempts, code: incorrect, newPassword },
          token,
        )
      ).status,
      400,
    );
  }
  assert.equal(
    (await post("phone/verify", { ...attempts, newPassword }, token)).status,
    400,
  );
  await db.query(
    "UPDATE keagent_phone_code SET sent_at=now()-interval '61 seconds' WHERE id=$1",
    [attempts.challengeId],
  );
  const reset = await send("password", {}, token);
  assert.equal(
    (await post("phone/verify", { ...reset, newPassword }, phoneToken)).status,
    400,
  );
  assert.equal(
    (await post("phone/verify", { ...reset, newPassword }, token)).status,
    200,
  );
  assert.equal(await query(token), null);
  assert.equal(await query(phoneToken), null);
  assert.equal((await post("sign-in/email", { email, password })).status, 401);
  assert.equal(
    (await post("sign-in/email", { email, password: newPassword })).status,
    200,
  );
  assert.equal(
    (await post("sign-in/email", { email: phone, password })).status,
    401,
  );
  assert.equal(
    (await post("sign-in/email", { email: phone, password: newPassword }))
      .status,
    200,
  );
  const unavailable = await post("phone/send", {
    purpose: "login",
    phone: "138" + randomInt(10000000, 99999999),
  });
  assert.equal(unavailable.status, 200);
  assert.equal(
    (
      await post("phone/verify", {
        purpose: "login",
        challengeId: (await unavailable.json()).challengeId,
        code: "000000",
      })
    ).status,
    400,
  );
});
