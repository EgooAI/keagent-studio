package main

// Reconcile existing nicknames once, in the same upgrade transaction as the marker.
// The workspace is locked before its user row, following updateProfile's lock order.
const profileNameMigration = `
DO $migration$
BEGIN
 IF to_regclass('"user"') IS NULL THEN RETURN; END IF;
 INSERT INTO keagent_setting(id,payload) VALUES ('profile-name-sync-v1','{}') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN; END IF;
 WITH names AS MATERIALIZED (
   SELECT w.owner_id, w.payload#>>'{profile,name}' AS nickname
   FROM keagent_workspace w JOIN "user" u ON u.id=w.owner_id
   WHERE jsonb_typeof(w.payload#>'{profile,name}')='string'
     AND btrim(w.payload#>>'{profile,name}')<>''
     AND u.name IS DISTINCT FROM w.payload#>>'{profile,name}'
   FOR UPDATE OF w
 )
 UPDATE "user" u SET name=n.nickname,"updatedAt"=now()
 FROM names n WHERE u.id=n.owner_id AND u.name IS DISTINCT FROM n.nickname;

 UPDATE keagent_workspace w SET payload=jsonb_set(w.payload,'{profile,name}',to_jsonb(u.name))
 FROM "user" u WHERE w.owner_id=u.id AND jsonb_typeof(w.payload->'profile')='object'
   AND coalesce(btrim(w.payload#>>'{profile,name}'),'')='' AND coalesce(btrim(u.name),'')<>'';
END $migration$;
`
