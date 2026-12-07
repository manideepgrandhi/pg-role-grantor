-- PG role grantor | UNDO | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.
-- Undo reverses the steps of the script above, last step first. It cannot know what existed before that script ran: a grant, membership or role that was already there is revoked or dropped too.
-- Roles are dropped only if they own nothing and hold no privileges; otherwise a NOTICE says so and the role stays.
-- Memberships apply across the cluster. Existing indirect memberships and grantors can preserve access after a revoke.
-- Every object app_owner owns in app goes back to abc, including objects created for the group since the script ran.

BEGIN;

SET LOCAL lock_timeout = '5s';
-- Helper view (temporary, dropped below): everything these roles own in this database.

CREATE TEMP VIEW grantor_objects AS
WITH old AS (
  SELECT oid, rolname FROM pg_catalog.pg_roles WHERE rolname = ANY(ARRAY[E'app_owner']::text[])
), objs AS (
  SELECT n.nspname AS schema, o.rolname AS owner,
    CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view'
      WHEN 'S' THEN 'sequence' ELSE 'foreign table' END AS type,
    CASE c.relkind WHEN 'r' THEN 'TABLE' WHEN 'p' THEN 'TABLE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
      WHEN 'S' THEN 'SEQUENCE' ELSE 'FOREIGN TABLE' END AS ddl,
    pg_catalog.format('%I.%I', n.nspname, c.relname) AS name,
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e') AS ext,
    c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.deptype IN ('a', 'i')) AS dependent,
    false AS secdef, c.relrowsecurity AS rls
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN old o ON o.oid = c.relowner
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
  UNION ALL
  SELECT n.nspname, o.rolname, CASE p.prokind WHEN 'p' THEN 'procedure' WHEN 'a' THEN 'aggregate' ELSE 'function' END,
    CASE p.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END,
    p.oid::pg_catalog.regprocedure::text,
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'),
    false, p.prosecdef, false
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace JOIN old o ON o.oid = p.proowner
  UNION ALL
  SELECT n.nspname, o.rolname, CASE t.typtype WHEN 'e' THEN 'enum type' WHEN 'd' THEN 'domain' WHEN 'r' THEN 'range type' ELSE 'composite type' END,
    CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END,
    pg_catalog.format('%I.%I', n.nspname, t.typname),
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e'),
    false, false, false
  FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace JOIN old o ON o.oid = t.typowner
  WHERE t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_catalog.pg_class k WHERE k.oid = t.typrelid AND k.relkind = 'c'))
  UNION ALL
  SELECT n.nspname, o.rolname, 'schema', 'SCHEMA', pg_catalog.quote_ident(n.nspname),
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_namespace'::regclass AND d.objid = n.oid AND d.deptype = 'e'),
    false, false, false
  FROM pg_catalog.pg_namespace n JOIN old o ON o.oid = n.nspowner
  WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
)
SELECT * FROM objs;

DO $move$
DECLARE r record; moved integer := 0;
BEGIN
  FOR r IN
    SELECT ddl, name FROM pg_temp.grantor_objects WHERE NOT ext AND NOT dependent AND schema = ANY(ARRAY[E'app']::text[])
    ORDER BY CASE ddl WHEN 'SCHEMA' THEN 0 ELSE 1 END, schema, name
  LOOP
    EXECUTE pg_catalog.format('ALTER %s %s OWNER TO %I', r.ddl, r.name, E'abc');
    moved := moved + 1;
  END LOOP;
  RAISE NOTICE 'Moved back % object(s) to %', moved, E'abc';
END;
$move$;

DROP VIEW pg_temp.grantor_objects;

REVOKE "app_owner" FROM "abc", "xyz" RESTRICT;

REVOKE USAGE, CREATE ON SCHEMA "app" FROM "app_owner" RESTRICT;

REVOKE CONNECT ON DATABASE "appdb" FROM "app_owner" RESTRICT;

DO $undo$
BEGIN
  DROP ROLE "app_owner";
EXCEPTION
  WHEN undefined_object THEN NULL;
  WHEN dependent_objects_still_exist THEN
    RAISE NOTICE 'Role % still owns objects or holds privileges, so it was not dropped.', E'app_owner';
END;
$undo$;

COMMIT;
