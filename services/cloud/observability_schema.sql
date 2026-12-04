CREATE TABLE IF NOT EXISTS keagent_monitor_start (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  started_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO keagent_monitor_start(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS keagent_service_call (
  id text PRIMARY KEY, request_id text NOT NULL, owner_id text NOT NULL, task_id text NOT NULL,
  service text NOT NULL, provider text NOT NULL, model text NOT NULL, config_version bigint,
  outcome text NOT NULL, duration_ms bigint NOT NULL, created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS keagent_service_call_time ON keagent_service_call(created_at DESC);
CREATE INDEX IF NOT EXISTS keagent_service_call_task ON keagent_service_call(task_id,created_at DESC);
CREATE INDEX IF NOT EXISTS keagent_service_call_trace ON keagent_service_call(request_id);
CREATE TABLE IF NOT EXISTS keagent_production_monitor (
  owner_id text NOT NULL, task_id text NOT NULL, revision bigint NOT NULL,
  state text NOT NULL, stage text NOT NULL, archive text NOT NULL, first_failure text NOT NULL,
  failure text NOT NULL, created_at timestamptz NOT NULL, changed_at timestamptz NOT NULL,
  PRIMARY KEY(owner_id,task_id)
);
CREATE INDEX IF NOT EXISTS keagent_production_monitor_time ON keagent_production_monitor(created_at DESC);
CREATE TABLE IF NOT EXISTS keagent_diagnostic_report (
  id text PRIMARY KEY, owner_id text NOT NULL, version text NOT NULL, window_end timestamptz NOT NULL,
  ready boolean NOT NULL DEFAULT false, checksum text NOT NULL, bytes integer NOT NULL, entries integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '30 days')
);
CREATE INDEX IF NOT EXISTS keagent_diagnostic_report_age ON keagent_diagnostic_report(expires_at);
CREATE INDEX IF NOT EXISTS keagent_diagnostic_report_owner ON keagent_diagnostic_report(owner_id,created_at DESC);
ALTER TABLE keagent_diagnostic_report ADD COLUMN IF NOT EXISTS cleanup_after timestamptz;

ALTER TABLE keagent_diagnostic_report ADD COLUMN IF NOT EXISTS action text NOT NULL DEFAULT '';
ALTER TABLE keagent_diagnostic_report ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS keagent_diagnostic_part (
  owner_id text NOT NULL, report_id text NOT NULL, ordinal integer NOT NULL,
  header_digest text NOT NULL, content bytea NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '1 day',
  PRIMARY KEY(owner_id,report_id,ordinal)
);
CREATE INDEX IF NOT EXISTS keagent_diagnostic_part_expiry ON keagent_diagnostic_part(expires_at);
