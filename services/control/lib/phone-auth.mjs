import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import {
  APIError,
  createAuthEndpoint,
  getSessionFromCtx,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { sendPhoneSms } from "./phone-sms.mjs";

export const phoneSchema = `
CREATE TABLE IF NOT EXISTS keagent_verified_phone(user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE, phone text NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS keagent_phone_code(id uuid PRIMARY KEY, phone text NOT NULL, purpose text NOT NULL, owner_id text, session_id text,
 sent_at timestamptz NOT NULL DEFAULT now(), ready boolean NOT NULL DEFAULT false, attempts int NOT NULL DEFAULT 0, used boolean NOT NULL DEFAULT false);
ALTER TABLE keagent_phone_code ADD COLUMN IF NOT EXISTS verifier text;
CREATE INDEX IF NOT EXISTS keagent_phone_code_number_time ON keagent_phone_code(phone,sent_at);
CREATE INDEX IF NOT EXISTS keagent_phone_code_time ON keagent_phone_code(sent_at);
CREATE TABLE IF NOT EXISTS keagent_session_end(session_id text PRIMARY KEY,owner_id text NOT NULL, reason text NOT NULL,expires_at timestamptz NOT NULL);
CREATE OR REPLACE FUNCTION keagent_password_changed() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  DELETE FROM keagent_session_end WHERE expires_at<=now();
  INSERT INTO keagent_session_end SELECT id,"userId",'PASSWORD_CHANGED',"expiresAt" FROM "session" WHERE "userId"=NEW."userId" ON CONFLICT DO NOTHING;
  DELETE FROM "session" WHERE "userId"=NEW."userId";
  UPDATE keagent_phone_code SET used=true WHERE owner_id=NEW."userId" AND NOT used;
  PERFORM pg_notify('keagent_events', json_build_object('type','session.revoked','userId',NEW."userId",'code','PASSWORD_CHANGED','message','密码已修改，请重新登录')::text);
  RETURN NEW;
END;
$fn$;
CREATE OR REPLACE TRIGGER keagent_password_change AFTER UPDATE OF password ON account FOR EACH ROW
WHEN (NEW."providerId"='credential' AND OLD.password IS DISTINCT FROM NEW.password) EXECUTE FUNCTION keagent_password_changed();
`;
function codeProof(id, code) {
  return createHmac("sha256", process.env.BETTER_AUTH_SECRET)
    .update("sms:" + id + ":" + code)
    .digest();
}
const purpose = z.enum(["login", "bind", "password"]);
export const loginPhone = z
  .string()
  .trim()
  .regex(/^(?:\+86)?1[3-9]\d{9}$/, "请输入中国内地手机号")
  .transform((s) => s.slice(-11));
const invalid = () =>
  new APIError("BAD_REQUEST", { message: "验证码错误或已失效，请重新获取" });
async function transaction(pool, work) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
async function sessionFor(ctx, scene) {
  if (scene === "login") return null;
  const session = await getSessionFromCtx(ctx, { disableCookieCache: true });
  if (!session || session.user.banned)
    throw new APIError("UNAUTHORIZED", { message: "请重新登录" });
  return session;
}
export function phoneAuth(pool, sms = sendPhoneSms) {
  return {
    id: "keagent-phone",
    rateLimit: [
      { pathMatcher: (p) => p.startsWith("/phone/"), window: 60, max: 12 },
    ],
    endpoints: {
      phoneStatus: createAuthEndpoint(
        "/phone/status",
        { method: "GET" },
        async (ctx) => {
          const session = await sessionFor(ctx, "bind");
          const { rows } = await pool.query(
            "SELECT phone FROM keagent_verified_phone WHERE user_id=$1",
            [session.user.id],
          );
          const phone = rows[0]?.phone;
          return ctx.json({
            phone: phone ? phone.slice(0, 3) + "****" + phone.slice(-4) : null,
          });
        },
      ),
      phoneSend: createAuthEndpoint(
        "/phone/send",
        {
          method: "POST",
          body: z.object({
            purpose,
            phone: loginPhone.optional(),
            password: z.string().max(128).optional(),
          }),
        },
        async (ctx) => {
          const body = ctx.body,
            user = await sessionFor(ctx, body.purpose);
          let phone = body.phone,
            owner = user?.user.id;
          if (body.purpose === "password") {
            const { rows } = await pool.query(
              "SELECT phone FROM keagent_verified_phone WHERE user_id=$1",
              [owner],
            );
            phone = rows[0]?.phone;
          }
          if (!phone)
            throw new APIError("BAD_REQUEST", {
              message: "请先绑定有效手机号",
            });
          if (body.purpose === "bind") {
            const { rows } = await pool.query(
              'SELECT password FROM account WHERE "userId"=$1 AND "providerId"=\'credential\'',
              [owner],
            );
            if (
              !body.password ||
              !rows[0]?.password ||
              !(await ctx.context.password.verify({
                hash: rows[0].password,
                password: body.password,
              }))
            )
              throw new APIError("BAD_REQUEST", { message: "当前密码不正确" });
            const bound = await pool.query(
              "SELECT 1 FROM keagent_verified_phone WHERE user_id=$1 OR phone=$2",
              [owner, phone],
            );
            if (bound.rowCount)
              throw new APIError("CONFLICT", { message: "账号或手机号已绑定" });
          }
          if (body.purpose === "login") {
            const { rows } = await pool.query(
              'SELECT p.user_id FROM keagent_verified_phone p JOIN "user" u ON u.id=p.user_id WHERE phone=$1 AND NOT COALESCE(u.banned,false)',
              [phone],
            );
            owner = rows[0]?.user_id;
          }
          const id = randomUUID();
          await transaction(pool, async (db) => {
            await db.query(
              "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
              ["sms:" + phone],
            );
            const { rows } = await db.query(
              "SELECT count(*) AS total, bool_or(sent_at>now()-interval '60 seconds' AND purpose=$2) AS recent FROM keagent_phone_code WHERE phone=$1 AND sent_at>now()-interval '24 hours'",
              [phone, body.purpose],
            );
            if (rows[0].recent || Number(rows[0].total) >= 12)
              throw new APIError("TOO_MANY_REQUESTS", {
                message: "验证码发送过于频繁，请稍后重试",
              });
            await db.query(
              "DELETE FROM keagent_phone_code WHERE sent_at<now()-interval '1 day'",
            );
            await db.query(
              "INSERT INTO keagent_phone_code(id,phone,purpose,owner_id,session_id) VALUES($1,$2,$3,$4,$5)",
              [
                id,
                phone,
                body.purpose,
                owner ?? null,
                user?.session.id ?? null,
              ],
            );
          });
          if (owner) {
            let code;
            try {
              code = await sms(body.purpose, phone, id);
            } catch (error) {
              await pool.query(
                "DELETE FROM keagent_phone_code WHERE id=$1 AND NOT ready",
                [id],
              );
              throw error;
            }
            await transaction(pool, async (db) => {
              await db.query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
                ["sms:" + phone],
              );
              await db.query(
                "UPDATE keagent_phone_code SET ready=true,verifier=$2 WHERE id=$1",
                [id, codeProof(id, code).toString("hex")],
              );
              await db.query(
                "UPDATE keagent_phone_code SET used=true WHERE phone=$1 AND purpose=$2 AND ready AND NOT used AND id<>$3 AND sent_at<=(SELECT sent_at FROM keagent_phone_code WHERE id=$3)",
                [phone, body.purpose, id],
              );
            });
          }
          return ctx.json({ challengeId: id, expiresIn: 300 });
        },
      ),
      phoneVerify: createAuthEndpoint(
        "/phone/verify",
        {
          method: "POST",
          body: z.object({
            purpose,
            challengeId: z
              .string({ message: "验证码已失效，请重新获取" })
              .uuid("验证码已失效，请重新获取"),
            code: z
              .string({ message: "请输入 6 位数字验证码" })
              .regex(/^\d{6}$/, "请输入 6 位数字验证码"),
            newPassword: z
              .string()
              .min(8, "新密码需为 8–128 位字符")
              .max(128, "新密码需为 8–128 位字符")
              .optional(),
          }),
        },
        async (ctx) => {
          const { challengeId, code, purpose: scene, newPassword } = ctx.body;
          const user = await sessionFor(ctx, scene);
          if (scene === "password" && !newPassword)
            throw new APIError("BAD_REQUEST", { message: "新密码至少 8 位" });
          // Count failed checks even if verification or the downstream operation fails.
          const attempt = await pool.query(
            "UPDATE keagent_phone_code SET attempts=attempts+1 WHERE id=$1 AND purpose=$2 AND session_id IS NOT DISTINCT FROM $3 AND ready AND NOT used AND attempts<5 AND sent_at>now()-interval '5 minutes' RETURNING phone,owner_id,verifier",
            [challengeId, scene, user?.session.id ?? null],
          );
          const row = attempt.rows[0];
          if (!row?.verifier || (user && row.owner_id !== user.user.id))
            throw invalid();
          if (
            !timingSafeEqual(
              Buffer.from(row.verifier, "hex"),
              codeProof(challengeId, code),
            )
          )
            throw invalid();
          const passwordHash =
            scene === "password"
              ? await ctx.context.password.hash(newPassword)
              : null;
          // Allocate through the auth adapter before acquiring the SQL connection. The token
          // remains private until the one-time code and account checks commit.
          let login;
          if (scene === "login") {
            const adapter = ctx.context.internalAdapter;
            const identity = await adapter.findUserById(row.owner_id);
            if (!identity || identity.banned) throw invalid();
            const session = await adapter.createSession(identity.id);
            if (!session) throw invalid();
            login = { session, user: identity };
          }
          try {
            await transaction(pool, async (db) => {
              await db.query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
                ["phone-account:" + row.owner_id],
              );
              const consumed = await db.query(
                "UPDATE keagent_phone_code SET used=true WHERE id=$1 AND NOT used AND sent_at>now()-interval '5 minutes' RETURNING id",
                [challengeId],
              );
              if (!consumed.rowCount) throw invalid();
              const account = await db.query(
                'SELECT id FROM "user" WHERE id=$1 AND NOT COALESCE(banned,false)',
                [row.owner_id],
              );
              if (!account.rowCount) throw invalid();
              if (user) {
                const active = await db.query(
                  'SELECT 1 FROM "session" WHERE id=$1 AND "userId"=$2 AND "expiresAt">now()',
                  [user.session.id, row.owner_id],
                );
                if (!active.rowCount) throw invalid();
              }
              if (scene === "bind") {
                const bound = await db.query(
                  "INSERT INTO keagent_verified_phone(user_id,phone) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING user_id",
                  [row.owner_id, row.phone],
                );
                if (!bound.rowCount)
                  throw new APIError("CONFLICT", {
                    message: "账号或手机号已绑定",
                  });
              } else {
                const bound = await db.query(
                  "SELECT 1 FROM keagent_verified_phone WHERE user_id=$1 AND phone=$2",
                  [row.owner_id, row.phone],
                );
                if (!bound.rowCount) throw invalid();
                if (scene === "password") {
                  const updated = await db.query(
                    'UPDATE account SET password=$1,"updatedAt"=now() WHERE "userId"=$2 AND "providerId"=\'credential\'',
                    [passwordHash, row.owner_id],
                  );
                  if (!updated.rowCount) throw invalid();
                }
              }
            });
          } catch (error) {
            if (login)
              await pool.query('DELETE FROM "session" WHERE id=$1', [
                login.session.id,
              ]);
            throw error;
          }
          if (login) await setSessionCookie(ctx, login);
          return ctx.json({ ok: true });
        },
      ),
    },
  };
}
