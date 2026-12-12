package main

const videoShareFields = `"agentVideoShareFen":40,"storeOwnerVideoShareFen":30,"bdVideoShareFen":20`
const videoPolicySQL = `'{` + videoShareFields + `}'::jsonb || payload`

const defaultChannelPolicy = `{"accountOpenGrantCredits":1200,"accountOpenGrantValidityDays":365,"agentFeeFen":1288800,"storeDeployFeeFen":349900,"storeValidityYears":2,"storeDefaultSeatLimit":10,"personalAnnualFeeFen":44900,"personalValidityYears":1,"agentTierThreshold":5,"agentTierLowFen":100000,"agentTierHighFen":149900,"bdAgentBonusFen":188800,"bdStoreBonusFen":50000,"bdPersonalBonusFen":10000,"agentTopupShareBps":2000,"storeOwnerTopupShareBps":1500,"bdTopupShareBps":1000,` + videoShareFields + `,"referralStoreCredits":50000,"referralPersonalCredits":1000,"referralGrantValidityDays":365}`

const commissionEventTypesSQL = `'agent_tier_bonus', 'bd_signup_bonus', 'topup_rev_share', 'video_rev_share', 'referral_credits', 'refund_clawback'`

const benefitsDefaults = `{"graceDays":0,"storeMonthlyTarget":600,"seatPriceFen":0,"ownerFreeSeat":0,"personalProduceLimit":0,"personalPublishLimit":0,"enterpriseProduceLimit":0,"enterprisePublishLimit":0,"personalProduce":1,"personalPublish":1,"personalVoice":1,"personalLead":1,"enterpriseProduce":1,"enterprisePublish":1,"enterpriseVoice":1,"enterpriseLead":1}`
const channelCommercialSchema = `
-- 1. 城市区域保护配额（每城 1-3 家）
CREATE TABLE IF NOT EXISTS keagent_region_quota (
  city_code text PRIMARY KEY,
  city_name text NOT NULL,
  max_agents integer NOT NULL DEFAULT 3 CHECK (max_agents BETWEEN 1 AND 20),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. 合作方（区域代理 / 招商经理）
CREATE TABLE IF NOT EXISTS keagent_partner (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  partner_type text NOT NULL CHECK (partner_type IN ('agent', 'bd')),
  display_name text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  city_code text NOT NULL DEFAULT '',
  parent_bd_id text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  note text NOT NULL DEFAULT '',
  joined_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, partner_type)
);
CREATE INDEX IF NOT EXISTS keagent_partner_city_idx
  ON keagent_partner(city_code) WHERE partner_type = 'agent' AND status = 'active';
CREATE INDEX IF NOT EXISTS keagent_partner_parent_bd_idx
  ON keagent_partner(parent_bd_id) WHERE parent_bd_id <> '';

-- 3. 门店（3,499 元 / 2 年 / ≤10 席位）
CREATE TABLE IF NOT EXISTS keagent_store (
  id text PRIMARY KEY,
  name text NOT NULL,
  city_code text NOT NULL DEFAULT '',
  owner_user_id text NOT NULL DEFAULT '',
  agent_id text NOT NULL DEFAULT '',
  bd_id text NOT NULL DEFAULT '',
  referrer_user_id text NOT NULL DEFAULT '',
  seat_limit integer NOT NULL DEFAULT 10 CHECK (seat_limit BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'disabled', 'expired')),
  expires_at timestamptz,
  activated_at timestamptz,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS keagent_store_owner_idx ON keagent_store(owner_user_id) WHERE owner_user_id <> '';
CREATE INDEX IF NOT EXISTS keagent_store_agent_idx ON keagent_store(agent_id) WHERE agent_id <> '';
CREATE INDEX IF NOT EXISTS keagent_store_bd_idx ON keagent_store(bd_id) WHERE bd_id <> '';

-- 4. 账号商业化档案（扩展 Better Auth 原生 "user" 表）
CREATE TABLE IF NOT EXISTS keagent_account_profile (
  user_id text PRIMARY KEY,
  plan_type text NOT NULL DEFAULT 'personal' CHECK (plan_type IN ('enterprise', 'personal')),
  store_id text NOT NULL DEFAULT '',
  agent_id text NOT NULL DEFAULT '',
  bd_id text NOT NULL DEFAULT '',
  referrer_user_id text NOT NULL DEFAULT '',
  expires_at timestamptz,
  open_grant_done boolean NOT NULL DEFAULT false,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS keagent_account_profile_store_idx
  ON keagent_account_profile(store_id) WHERE store_id <> '';
CREATE INDEX IF NOT EXISTS keagent_account_profile_plan_idx
  ON keagent_account_profile(plan_type);

-- 5. 线下收款与履约订单（幂等触发发分与分润）
CREATE TABLE IF NOT EXISTS keagent_order (
  id text PRIMARY KEY,
  order_type text NOT NULL CHECK (order_type IN ('agent_fee', 'store_deploy', 'personal_annual', 'credit_topup')),
  target_type text NOT NULL CHECK (target_type IN ('partner', 'store', 'user')),
  target_id text NOT NULL,
  amount_fen bigint NOT NULL CHECK (amount_fen >= 0),
  credits_granted bigint NOT NULL DEFAULT 0 CHECK (credits_granted >= 0),
  credit_lot_id text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'activated' CHECK (status IN ('activated', 'refunded')),
  pay_note text NOT NULL DEFAULT '',
  operator_id text NOT NULL DEFAULT '',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  activated_at timestamptz NOT NULL DEFAULT now(),
  refunded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS keagent_order_target_idx ON keagent_order(target_type, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS keagent_order_type_time_idx ON keagent_order(order_type, activated_at DESC);

-- 6. 不可变分润与奖励台账（固化当时的归属与费率快照）
CREATE TABLE IF NOT EXISTS keagent_commission_event (
  id text PRIMARY KEY,
  order_id text NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    ` + commissionEventTypesSQL + `
  )),
  beneficiary_user_id text NOT NULL,
  beneficiary_role text NOT NULL CHECK (beneficiary_role IN ('agent', 'store_owner', 'bd', 'referrer')),
  billing_month text NOT NULL,          -- Asia/Shanghai YYYY-MM，如 '2026-12'
  amount_fen bigint NOT NULL DEFAULT 0, -- 现金分润/奖励（分，可为负表示冲红）
  credit_amount bigint NOT NULL DEFAULT 0, -- 转介绍积分奖励（不参与现金结佣）
  rate_bps integer NOT NULL DEFAULT 0,  -- 快照比例：2000/1500/1000
  store_id text NOT NULL DEFAULT '',
  source_user_id text NOT NULL DEFAULT '',
  settlement_item_id text NOT NULL DEFAULT '',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Older installations may have a differently named CHECK on event_type.
DO $$
DECLARE old_check name;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('commercial:schema',0));
  FOR old_check IN
    SELECT c.conname FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='event_type'
    WHERE c.conrelid='keagent_commission_event'::regclass AND c.contype='c'
      AND c.conkey=ARRAY[a.attnum] AND strpos(pg_get_constraintdef(c.oid),'video_rev_share')=0
  LOOP
    EXECUTE format('ALTER TABLE keagent_commission_event DROP CONSTRAINT %I', old_check);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='keagent_commission_event'::regclass
                 AND conname='keagent_commission_event_event_type_check') THEN
    ALTER TABLE keagent_commission_event ADD CONSTRAINT keagent_commission_event_event_type_check
      CHECK (event_type IN (` + commissionEventTypesSQL + `));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS keagent_commission_event_idem_idx
  ON keagent_commission_event(order_id, event_type, beneficiary_user_id, beneficiary_role);
CREATE INDEX IF NOT EXISTS keagent_commission_beneficiary_idx
  ON keagent_commission_event(beneficiary_user_id, billing_month DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS keagent_commission_unsettled_idx
  ON keagent_commission_event(billing_month, settlement_item_id) WHERE amount_fen <> 0;

CREATE INDEX IF NOT EXISTS keagent_commission_settlement_item_idx
  ON keagent_commission_event(settlement_item_id) WHERE settlement_item_id <> '';

-- 7. 月度结佣批次与明细（Wave 2，建议随表一起建好避免二次迁移）
CREATE TABLE IF NOT EXISTS keagent_settlement_batch (
  id text PRIMARY KEY,
  billing_month text NOT NULL UNIQUE,   -- 'YYYY-MM'
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'paid')),
  total_gross_fen bigint NOT NULL DEFAULT 0,
  total_adjust_fen bigint NOT NULL DEFAULT 0,
  total_net_fen bigint NOT NULL DEFAULT 0,
  operator_id text NOT NULL DEFAULT '',
  confirmed_at timestamptz,
  paid_at timestamptz,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS keagent_settlement_item (
  id text PRIMARY KEY,
  batch_id text NOT NULL REFERENCES keagent_settlement_batch(id) ON DELETE CASCADE,
  billing_month text NOT NULL,
  beneficiary_user_id text NOT NULL,
  beneficiary_role text NOT NULL CHECK (beneficiary_role IN ('agent', 'store_owner', 'bd')),
  gross_fen bigint NOT NULL DEFAULT 0,
  adjust_fen bigint NOT NULL DEFAULT 0,
  adjust_note text NOT NULL DEFAULT '',
  net_fen bigint NOT NULL DEFAULT 0,
  payout_status text NOT NULL DEFAULT 'pending' CHECK (payout_status IN ('pending', 'paid')),
  payout_note text NOT NULL DEFAULT '',
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch_id, beneficiary_user_id, beneficiary_role)
);
CREATE INDEX IF NOT EXISTS keagent_settlement_item_user_idx
  ON keagent_settlement_item(beneficiary_user_id, billing_month DESC);
-- Capture only the pre-upgrade population. Future unprovisioned users must stay retryable.
DO $$ BEGIN
 IF to_regclass('"user"') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM keagent_setting WHERE id='channel_migrated_v1') THEN
 INSERT INTO keagent_account_profile (user_id, plan_type, open_grant_done, note)
SELECT u.id, 'personal', true, '存量老用户默认个人版迁移'
FROM "user" u
WHERE NOT EXISTS (
  SELECT 1 FROM keagent_account_profile p WHERE p.user_id = u.id
)
AND NOT (',' || COALESCE(u.role, '') || ',' LIKE '%,admin,%');
 INSERT INTO keagent_setting VALUES ('channel_migrated_v1','true');
 INSERT INTO keagent_audit(id,actor_id,action,target_id) VALUES ('channel_migrated_v1','system','channel.migrate','account_profile');
 END IF;
END $$;
WITH seeded AS (INSERT INTO keagent_setting VALUES ('channel_policy','` + defaultChannelPolicy + `') ON CONFLICT DO NOTHING RETURNING id)
INSERT INTO keagent_audit(id,actor_id,action,target_id) SELECT gen_random_uuid()::text,'system','channel.policy.seed',id FROM seeded;
UPDATE keagent_setting SET payload=` + videoPolicySQL + `
WHERE id='channel_policy' AND NOT payload ?& ARRAY['agentVideoShareFen','storeOwnerVideoShareFen','bdVideoShareFen'];
WITH upgraded AS (INSERT INTO keagent_setting VALUES ('credit_pricing','{"version":2,"prices":{"video_produce":180,"video_publish":60,"voice_clone":0,"script":0,"tts_per_kilo_char":0,"opening":0},"personalMultiplier":1.5,"creditsPerYuan":120}')
ON CONFLICT (id) DO UPDATE SET payload=excluded.payload || jsonb_build_object('prices',(excluded.payload->'prices') ||
 jsonb_strip_nulls(jsonb_build_object('voice_clone',keagent_setting.payload->'prices'->'voice_clone')))
 WHERE NOT COALESCE(keagent_setting.payload->'prices' ? 'video_produce',false) RETURNING id)
INSERT INTO keagent_audit(id,actor_id,action,target_id) SELECT gen_random_uuid()::text,'system','credit.pricing.migrate',id FROM upgraded;

ALTER TABLE keagent_store ADD COLUMN IF NOT EXISTS expiry_mode text NOT NULL DEFAULT 'unset',
 ADD COLUMN IF NOT EXISTS owner_expires_at timestamptz,
 ADD COLUMN IF NOT EXISTS monthly_target integer NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS pool_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE keagent_partner ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE keagent_account_profile ADD COLUMN IF NOT EXISTS expiry_mode text NOT NULL DEFAULT 'unset';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM keagent_setting WHERE id='benefits_v1') THEN
  UPDATE keagent_store SET expiry_mode='fixed' WHERE expires_at IS NOT NULL;
  UPDATE keagent_account_profile SET expiry_mode='fixed' WHERE expires_at IS NOT NULL;
  UPDATE keagent_account_profile p SET expiry_mode='store' FROM keagent_store s
   WHERE p.plan_type='enterprise' AND p.store_id=s.id AND p.expires_at IS NOT DISTINCT FROM s.expires_at;
  ALTER TABLE keagent_order DROP CONSTRAINT IF EXISTS keagent_order_order_type_check;
  ALTER TABLE keagent_order ADD CONSTRAINT keagent_order_order_type_check CHECK(order_type IN ('agent_fee','personal_annual','store_deploy','credit_topup','store_renew','personal_renew','seat_purchase','store_topup'));
  INSERT INTO keagent_setting VALUES('benefits_v1','true');
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS keagent_service_receipt(
 request_key text PRIMARY KEY, actor_id text NOT NULL, operation text NOT NULL, request jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
`
