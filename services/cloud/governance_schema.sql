CREATE TABLE IF NOT EXISTS keagent_store_manager (user_id text PRIMARY KEY, store_id text NOT NULL REFERENCES keagent_store(id));
CREATE INDEX IF NOT EXISTS keagent_store_manager_store_idx ON keagent_store_manager(store_id);
ALTER TABLE keagent_credit_ledger ADD COLUMN IF NOT EXISTS store_at_event text;
CREATE SEQUENCE IF NOT EXISTS keagent_credit_entry_seq;
ALTER TABLE keagent_credit_ledger ADD COLUMN IF NOT EXISTS entry_no bigint NOT NULL DEFAULT nextval('keagent_credit_entry_seq');
CREATE INDEX IF NOT EXISTS keagent_credit_ledger_report_idx ON keagent_credit_ledger(created_at,entry_no);
CREATE INDEX IF NOT EXISTS keagent_credit_ledger_store_idx ON keagent_credit_ledger(store_at_event,owner_id,created_at);
CREATE OR REPLACE FUNCTION keagent_snapshot_credit_store() RETURNS trigger LANGUAGE plpgsql AS $snapshot$
BEGIN
 SELECT COALESCE((SELECT p.store_id FROM keagent_account_profile p WHERE p.user_id=NEW.owner_id),'') INTO NEW.store_at_event;
 IF NEW.kind='adjust' AND NEW.ref_id<>'' THEN
   SELECT COALESCE((SELECT metadata->>'storeId' FROM keagent_order WHERE id=NEW.ref_id AND order_type='credit_topup'),NEW.store_at_event) INTO NEW.store_at_event;
 END IF;
 RETURN NEW;
END; $snapshot$;
CREATE OR REPLACE TRIGGER keagent_credit_store BEFORE INSERT ON keagent_credit_ledger FOR EACH ROW EXECUTE FUNCTION keagent_snapshot_credit_store();
-- Older rows are attributed only when the original receipt recorded a store.
UPDATE keagent_credit_ledger l SET store_at_event=o.metadata->>'storeId'
 FROM keagent_order o WHERE l.store_at_event IS NULL AND l.kind IN ('adjust','grant') AND o.id=l.ref_id
 AND o.order_type='credit_topup' AND o.metadata ? 'storeId' AND o.target_id=l.owner_id;

CREATE INDEX IF NOT EXISTS keagent_hold_reference_idx ON keagent_credit_hold(owner_id,op,idem_key,created_at);
CREATE OR REPLACE VIEW keagent_credit_events AS
 SELECT l.id,l.entry_no,l.owner_id,l.store_at_event AS store_id,
 CASE WHEN l.kind='grant' AND lot.source='topup_order' THEN 'topup'
      WHEN l.kind='grant' AND lot.kind='purchased' THEN 'supplement'
      WHEN l.kind='grant' THEN 'gift'
      WHEN l.kind='adjust' AND o.id IS NOT NULL THEN 'clawback'
      WHEN l.kind='adjust' AND l.amount>=0 THEN 'adjust_in'
      WHEN l.kind='adjust' THEN 'adjust_out' ELSE l.kind END AS kind,
 COALESCE(NULLIF(l.op,''),h.op,'') AS op,l.amount,
 CASE WHEN l.kind='capture' THEN COALESCE((l.metadata->>'spent')::bigint,0) ELSE 0 END AS spent,
 CASE l.kind WHEN 'hold' THEN -l.amount WHEN 'release' THEN -l.amount WHEN 'capture' THEN -COALESCE((l.metadata->>'spent')::bigint,0) ELSE 0 END AS held_delta,
 0::bigint AS amount_fen,l.ref_id,COALESCE(h.id,'') AS hold_id,COALESCE(h.ref_id,'') AS task_ref,l.operator_id,
 COALESCE(l.metadata->>'note',l.metadata->>'releaseReason','') AS note,l.created_at
 FROM keagent_credit_ledger l LEFT JOIN keagent_credit_lot lot ON lot.id=l.lot_id
 LEFT JOIN keagent_order o ON l.kind='adjust' AND o.id=l.ref_id AND o.order_type='credit_topup' AND o.target_id=l.owner_id
 LEFT JOIN LATERAL (SELECT h.id,h.ref_id,h.op FROM keagent_credit_hold h
   WHERE h.owner_id=l.owner_id AND ((l.kind='release' AND h.id=l.ref_id)
    OR (l.kind IN ('hold','capture') AND h.op=l.op AND h.idem_key=l.idem_key AND h.created_at<=l.created_at))
   ORDER BY h.created_at DESC,h.id DESC LIMIT 1) h ON true
 UNION ALL
 SELECT o.id||':'||v.kind,0::bigint,o.target_id,o.metadata->>'storeId',v.kind,'',0,0,0,o.amount_fen,o.id,'','',
 CASE WHEN v.kind='receipt' THEN o.operator_id ELSE COALESCE(o.metadata->>'refundOperator','') END,CASE WHEN v.kind='receipt' THEN o.pay_note ELSE COALESCE(o.metadata->>'refundReason','') END,v.at
 FROM keagent_order o CROSS JOIN LATERAL (VALUES ('receipt',o.activated_at),('refund',o.refunded_at)) v(kind,at)
 WHERE o.order_type='credit_topup' AND v.at IS NOT NULL;
