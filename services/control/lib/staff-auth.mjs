import { randomUUID } from "node:crypto";
import {
  APIError,
  createAuthEndpoint,
  getSessionFromCtx,
} from "better-auth/api";
import { z } from "zod";
import { loginPhone } from "./phone-auth.mjs";

export const staffIdentitySchema = `
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS keagent_archived_at timestamptz;
CREATE TABLE IF NOT EXISTS keagent_staff_ticket (
 id uuid PRIMARY KEY, actor_id text NOT NULL, email text NOT NULL, password_hash text NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes');
CREATE OR REPLACE FUNCTION keagent_protect_admin() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
 IF TG_OP='UPDATE' AND NEW.keagent_archived_at IS NOT NULL AND
    (NOT COALESCE(NEW.banned,false) OR NEW."banExpires" IS NOT NULL) THEN
    RAISE EXCEPTION '归档账号须先恢复为停用状态' USING ERRCODE='23514';
 END IF;
 IF 'admin'=ANY(string_to_array(OLD.role,',')) AND NOT COALESCE(OLD.banned,false) AND
    (TG_OP='DELETE' OR COALESCE(NEW.banned,false) OR NOT ('admin'=ANY(string_to_array(COALESCE(NEW.role,''),',')))) THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('governance:platform-admin',0));
   IF NOT EXISTS(SELECT 1 FROM "user" WHERE id<>OLD.id AND 'admin'=ANY(string_to_array(role,',')) AND NOT COALESCE(banned,false) AND keagent_archived_at IS NULL) THEN
     RAISE EXCEPTION '须保留至少一位有效平台管理员' USING ERRCODE='23514';
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $guard$;
CREATE OR REPLACE TRIGGER keagent_admin_guard BEFORE UPDATE OF role,banned,"banExpires",keagent_archived_at OR DELETE ON "user"
 FOR EACH ROW EXECUTE FUNCTION keagent_protect_admin();
`;

// The business service consumes the short-lived capability in the same transaction
// as the account, store seat and opening credits. Passwords never enter its API.
export function staffAuth(pool) {
  return {
    id: "staff-onboarding",
    endpoints: {
      prepareStaffPassword: createAuthEndpoint(
        "/staff/prepare",
        {
          method: "POST",
          body: z.union([
            z.object({
              email: z
                .string()
                .trim()
                .email()
                .max(254)
                .transform((v) => v.toLowerCase()),
              password: z.string().min(8).max(128),
            }),
            z.object({
              identifier: z.union([
                loginPhone,
                z
                  .string()
                  .trim()
                  .email()
                  .max(254)
                  .toLowerCase()
                  .refine(
                    (email) => !email.endsWith("@phone.keagent.invalid"),
                    "请输入有效邮箱",
                  ),
              ]),
            }),
          ]),
        },
        async (ctx) => {
          const session = await getSessionFromCtx(ctx, {
            disableCookieCache: true,
          });
          if (!session || session.user.banned)
            throw new APIError("UNAUTHORIZED", { message: "请重新登录" });
          const actor = session.user.id;
          const customer = "identifier" in ctx.body;
          if (!(session.user.role || "").split(",").includes("admin")) {
            if (customer)
              throw new APIError("FORBIDDEN", { message: "需要平台管理员权限" });
            const assigned = await pool.query(
              "SELECT 1 FROM keagent_store_manager m JOIN keagent_store s ON s.id=m.store_id WHERE m.user_id=$1 AND s.status='active' AND (s.expires_at IS NULL OR s.expires_at>now())",
              [actor],
            );
            if (!assigned.rowCount)
              throw new APIError("FORBIDDEN", { message: "需要管理员权限" });
          }
          const hash = await ctx.context.password.hash(
            customer ? "0123456789" : ctx.body.password,
          );
          const ticket = randomUUID();
          await pool.query(
            "DELETE FROM keagent_staff_ticket WHERE expires_at<=now()",
          );
          await pool.query(
            "INSERT INTO keagent_staff_ticket(id,actor_id,email,password_hash) VALUES($1,$2,$3,$4)",
            [
              ticket,
              actor,
              customer ? "customer:" + ctx.body.identifier : ctx.body.email,
              hash,
            ],
          );
          return ctx.json({ ticket });
        },
      ),
    },
  };
}
