import { APIError, BASE_ERROR_CODES, betterAuth } from "@app/auth-sdk/server";
import { admin, bearer, jwt } from "@app/auth-sdk/plugins";
import { Pool } from "pg";
import { staffAuth } from "./staff-auth.mjs";
import { phoneAuth, loginPhone } from "./phone-auth.mjs";

const minPasswordLength = 8;
let instance;
export function getAuth() {
  if (instance) return instance;
  for (const key of ["DATABASE_URL", "BETTER_AUTH_SECRET"]) {
    if (!process.env[key]) throw new Error(`${key} 未配置`);
  }
  if (process.env.BETTER_AUTH_SECRET.length < 32)
    throw new Error("服务端密钥至少 32 字符");
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  });
  instance = betterAuth({
    appName: "温度家",
    database: pool,
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: process.env.BETTER_AUTH_URL || "http://127.0.0.1:18080",
    basePath: "/api/auth",
    trustedOrigins: (
      process.env.TRUSTED_ORIGINS ||
      "http://127.0.0.1:5174,http://127.0.0.1:5173"
    ).split(","),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength,
      revokeSessionsOnPasswordReset: true,
    },
    hooks: {
      async before(ctx) {
        if (
          ctx.path === "/admin/remove-user" ||
          (ctx.request &&
            (ctx.path === "/admin/set-role" ||
              (ctx.path === "/admin/update-user" &&
                Object.hasOwn(ctx.body?.data || {}, "role")) ||
              (ctx.path === "/admin/create-user" &&
                ((ctx.body?.role && ctx.body.role !== "user") ||
                  Object.hasOwn(ctx.body?.data || {}, "role")))))
        ) {
          throw new APIError("FORBIDDEN", {
            message: "请通过后台账号治理办理归档或管理员授权",
          });
        }
        if (
          ctx.path === "/sign-in/email" &&
          typeof ctx.body?.email === "string"
        ) {
          const identifier = ctx.body.email.trim();
          const phone = loginPhone.safeParse(identifier);
          if (phone.success) {
            const { rows } = await pool.query(
              'SELECT u.email FROM keagent_verified_phone p JOIN "user" u ON u.id=p.user_id WHERE p.phone=$1',
              [phone.data],
            );
            if (!rows.length) {
              if (
                typeof ctx.body.password === "string" &&
                ctx.body.password.length <= 128
              )
                await ctx.context.password.hash(ctx.body.password);
              throw APIError.from(
                "UNAUTHORIZED",
                BASE_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD,
              );
            }
            ctx.body.email = rows[0].email;
          } else if (
            identifier.toLowerCase().endsWith("@phone.keagent.invalid")
          ) {
            throw APIError.from(
              "UNAUTHORIZED",
              BASE_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD,
            );
          } else {
            ctx.body.email = identifier.toLowerCase();
          }
        }
        const password = ctx.body?.password;
        if (
          ctx.path === "/admin/create-user" &&
          typeof password === "string" &&
          [...password].length < minPasswordLength
        ) {
          throw APIError.from(
            "BAD_REQUEST",
            BASE_ERROR_CODES.PASSWORD_TOO_SHORT,
          );
        }
      },
    },
    session: { cookieCache: { enabled: false } },
    plugins: [
      phoneAuth(pool),
      staffAuth(pool),
      admin({ auditLog: true }),
      bearer({ requireSignature: true }),
      jwt({
        disableSettingJwtHeader: true,
        jwks: {
          keyPairConfig: { alg: "EdDSA", crv: "Ed25519" },
          rotationInterval: 60 * 60 * 24 * 30,
          gracePeriod: 600,
        },
        jwt: {
          issuer:
            process.env.JWT_ISSUER ||
            process.env.BETTER_AUTH_URL ||
            "http://127.0.0.1:18080",
          audience: process.env.JWT_AUDIENCE || "keagent-api",
          expirationTime: "5m",
          definePayload: ({ session }) => ({ sid: session.id }),
        },
      }),
    ],
  });
  return instance;
}

export async function identity(headers) {
  const value = await getAuth().api.getSession({
    headers,
    query: { disableCookieCache: true },
  });
  if (!value || value.user.banned) return null;
  return {
    userId: value.user.id,
    sessionId: value.session.id,
    name: value.user.name,
    email: value.user.email.replace(/^(\d{11})@phone\.keagent\.invalid$/, "$1"),
    role: value.user.role || "user",
  };
}
