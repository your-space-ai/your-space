-- Agent access per app (spec 018). Grants and app keys outlive a kit change; only removing an app
-- retires them. Replaced first, before any data changes below.
CREATE OR REPLACE FUNCTION retire_agent_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.desired = 'removed' AND OLD.desired <> 'removed' THEN
    DELETE FROM agent_grant WHERE app_id = OLD.id;
    DELETE FROM agent_credential WHERE app_id = OLD.id;
    UPDATE agent_binding SET enabled_roles='{}', credential=NULL, kit_digest='', credential_revision=revision+1, revision=revision+1
      WHERE app_id = OLD.id;
    UPDATE agent_request SET status='stale', input=NULL, revision=revision+1
      WHERE app_id=OLD.id AND status='pending';
  ELSIF NEW.kit IS DISTINCT FROM OLD.kit OR NEW.kit_source IS DISTINCT FROM OLD.kit_source
     OR NEW.commit IS DISTINCT FROM OLD.commit OR NEW.compose IS DISTINCT FROM OLD.compose
     OR NEW.source_url IS DISTINCT FROM OLD.source_url OR NEW.images IS DISTINCT FROM OLD.images THEN
    -- A pending request was admitted under the old app; its binding revision no longer matches.
    UPDATE agent_binding SET revision=revision+1 WHERE app_id = OLD.id;
    UPDATE agent_request SET status='stale', input=NULL, revision=revision+1
      WHERE app_id=OLD.id AND status='pending';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER TABLE "agent_grant" ADD COLUMN "credential" text;--> statement-breakpoint
ALTER TABLE "agent_grant" ADD COLUMN "asks" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- Rebuild 017's usable catalog: each grant reached only enabled roles and routes that remained
-- after the legacy write routes were cut. Keep declaration order for the first route of each role.
CREATE TEMP VIEW migration_019_granted_routes AS
SELECT g.app_id, g.agent_id, role_id, route_id, position, rt
FROM agent_grant g
JOIN agent_binding b ON b.app_id = g.app_id
JOIN app a ON a.id = g.app_id
CROSS JOIN LATERAL unnest(g.roles) AS role_id
CROSS JOIN LATERAL jsonb_array_elements_text(a.kit->'agentAccess'->'roles'->role_id->'routes')
  WITH ORDINALITY AS listed(route_id, position)
CROSS JOIN LATERAL (SELECT a.kit->'agentAccess'->'routes'->route_id AS rt) AS declared
WHERE role_id = ANY(b.enabled_roles) AND (
  (rt->>'method' = 'GET' AND rt->>'effect' = 'read')
  OR (rt->>'method' IN ('POST', 'PATCH', 'PUT', 'DELETE') AND NOT (rt ? 'effect'))
);
--> statement-breakpoint
DELETE FROM agent_grant g WHERE NOT EXISTS (
  SELECT 1 FROM migration_019_granted_routes r WHERE r.app_id = g.app_id AND r.agent_id = g.agent_id
);
--> statement-breakpoint
UPDATE agent_grant g SET credential = CASE
    WHEN a.kit->'agentAccess' ? 'credential' THEN a.kit->'agentAccess'->'credential'->>'binding'
    ELSE (SELECT CASE WHEN count(DISTINCT c) = 1 THEN min(c) END FROM (
      SELECT DISTINCT ON (role_id) rt->>'credential' AS c FROM migration_019_granted_routes r
      WHERE r.app_id = g.app_id AND r.agent_id = g.agent_id ORDER BY role_id, position
    ) AS used)
  END,
  asks = COALESCE((
    SELECT jsonb_agg(DISTINCT jsonb_build_object('method', rt->>'method', 'path', regexp_replace(rt->>'path', '\{[^}/]*\}', '*', 'g')))
    FROM migration_019_granted_routes r WHERE r.app_id = g.app_id AND r.agent_id = g.agent_id
      AND COALESCE(g.overrides->>route_id, rt->>'approval', CASE WHEN rt->>'method' = 'GET' THEN 'allow' ELSE 'ask' END) = 'ask'
  ), '[]'::jsonb)
  FROM app a WHERE a.id = g.app_id;
--> statement-breakpoint
DROP VIEW migration_019_granted_routes;
--> statement-breakpoint
ALTER TABLE agent_request ADD COLUMN app_credential_id uuid;
--> statement-breakpoint
-- A request pending under 017 names a route ID; it can't be approved as a call.
UPDATE agent_request SET status='stale', input=NULL, revision=revision+1 WHERE status='pending';
