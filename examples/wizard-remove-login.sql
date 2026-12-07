-- PG role grantor | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.
-- Review before running. This app does not connect to a database or verify your grant authority. PostgreSQL can warn and apply only a subset of requested grants; inspect execution output and resulting ACLs.
-- Roles and memberships are cluster-wide. Object grants and default privileges apply in the connected database. Run each database-specific script in the correct database.
-- Access is additive through direct grants, membership, PUBLIC, ownership, and security-definer routines. Reader does not guarantee read-only access. RLS remains unchanged.
-- Run this file with psql. Each database section starts with \connect, and the last step drops the role. Stop on the first error: psql -v ON_ERROR_STOP=1 -f file.sql
-- RDS / Aurora: the user running this script must be a member of leaver (GRANT it to your admin user first, with INHERIT and SET on PostgreSQL 16 and later), and of app_owner, or REASSIGN OWNED and DROP OWNED fail with permission denied. rds_superuser is not a superuser.
-- Every database where leaver owns objects or holds privileges needs its own section. DROP ROLE fails and names the databases that were missed. Databases listed here: appdb, otherdb.
-- REASSIGN OWNED moves every object the login owns in the database (all schemas) and any database or tablespace it owns. DROP OWNED then removes the login's remaining privileges and default privileges in that database. Once the role is dropped the removal cannot be undone from this tool.
-- Existing connections of the login keep working until they end. The first section lists them and warns.

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'leaver') THEN
    RAISE EXCEPTION E'Role leaver does not exist (already removed?)';
  END IF;
END;
$grantor$;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_owner') THEN
    RAISE EXCEPTION 'Required role does not exist';
  END IF;
END;
$grantor$;

\connect "appdb"
BEGIN;

-- 1. Active sessions. pg_stat_activity shows other users' sessions only to superusers
--    and members of pg_read_all_stats.
SELECT pid, application_name, client_addr, state, backend_start
FROM pg_catalog.pg_stat_activity WHERE usename = E'leaver';
-- To disconnect them: SELECT pg_catalog.pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity WHERE usename = E'leaver';
DO $sessions$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_catalog.pg_stat_activity WHERE usename = E'leaver';
  IF n > 0 THEN
    RAISE WARNING '% has % open session(s). Existing connections keep their rights until they end: disconnect them (see above) before you rely on the removal.', E'leaver', n;
  END IF;
END;
$sessions$;

-- 2. Revoke group memberships (cluster-wide) and its privileges on this database.
DO $memberships$
DECLARE r record;
BEGIN
  FOR r IN SELECT g.rolname FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles g ON g.oid = m.roleid JOIN pg_catalog.pg_roles u ON u.oid = m.member WHERE u.rolname = E'leaver'
  LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM %I', r.rolname, E'leaver');
  END LOOP;
END;
$memberships$;
REVOKE ALL PRIVILEGES ON DATABASE "appdb" FROM "leaver";

-- Helper view (temporary, dropped below): everything these roles own in this database.

CREATE TEMP VIEW grantor_objects AS
WITH old AS (
  SELECT oid, rolname FROM pg_catalog.pg_roles WHERE rolname = ANY(ARRAY[E'leaver']::text[])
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

-- Pre-check (read-only): what "leaver" own in this database, by schema and type.
-- moved_by_this_script = rows that change owner to "app_owner" below.
SELECT schema, type, owner, count(*) AS objects,
  count(*) AS moved_by_this_script
FROM pg_temp.grantor_objects GROUP BY schema, type, owner ORDER BY schema, type, owner;

DROP VIEW pg_temp.grantor_objects;

-- 3. Move everything "leaver" owns in this database (all schemas) to "app_owner".
SET LOCAL lock_timeout = '5s';
REASSIGN OWNED BY "leaver" TO "app_owner";

-- 4. Clear the privileges and default privileges "leaver" still holds here. It owns nothing now,
--    so this drops no objects.
DROP OWNED BY "leaver";

COMMIT;

\connect "otherdb"
BEGIN;

-- 1. Active sessions. pg_stat_activity shows other users' sessions only to superusers
--    and members of pg_read_all_stats.
SELECT pid, application_name, client_addr, state, backend_start
FROM pg_catalog.pg_stat_activity WHERE usename = E'leaver';
-- To disconnect them: SELECT pg_catalog.pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity WHERE usename = E'leaver';
DO $sessions$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_catalog.pg_stat_activity WHERE usename = E'leaver';
  IF n > 0 THEN
    RAISE WARNING '% has % open session(s). Existing connections keep their rights until they end: disconnect them (see above) before you rely on the removal.', E'leaver', n;
  END IF;
END;
$sessions$;

-- 2. Revoke its privileges on this database.
REVOKE ALL PRIVILEGES ON DATABASE "otherdb" FROM "leaver";

-- Helper view (temporary, dropped below): everything these roles own in this database.

CREATE TEMP VIEW grantor_objects AS
WITH old AS (
  SELECT oid, rolname FROM pg_catalog.pg_roles WHERE rolname = ANY(ARRAY[E'leaver']::text[])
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

-- Pre-check (read-only): what "leaver" own in this database, by schema and type.
-- moved_by_this_script = rows that change owner to "app_owner" below.
SELECT schema, type, owner, count(*) AS objects,
  count(*) AS moved_by_this_script
FROM pg_temp.grantor_objects GROUP BY schema, type, owner ORDER BY schema, type, owner;

DROP VIEW pg_temp.grantor_objects;

-- 3. Move everything "leaver" owns in this database (all schemas) to "app_owner".
SET LOCAL lock_timeout = '5s';
REASSIGN OWNED BY "leaver" TO "app_owner";

-- 4. Clear the privileges and default privileges "leaver" still holds here. It owns nothing now,
--    so this drops no objects.
DROP OWNED BY "leaver";

COMMIT;

-- 5. Cluster-wide, after every database: the role must be empty.
--    This must return no rows. A row names a database that still needs its own section above.
SELECT d.datname AS database_with_leftovers, count(*) AS dependencies
FROM pg_catalog.pg_shdepend s JOIN pg_catalog.pg_database d ON d.oid = s.dbid
WHERE s.refclassid = 'pg_catalog.pg_authid'::regclass
  AND s.refobjid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = E'leaver')
GROUP BY d.datname;
DROP ROLE "leaver";
