-- PG role grantor | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.
-- RDS / Aurora: the user running this script must be a member of the current owner role(s), or REASSIGN OWNED and the grants fail with permission denied. GRANT those roles to your admin user first (with INHERIT and SET on PostgreSQL 16 and later). The admin also needs membership of app_owner: this script grants it to the logins you list, so an admin who is a member of one of them (for example the old owner) gets it through that login. rds_superuser is not a superuser.
-- Before CREATE, run SET ROLE app_owner; so new objects are owned by the group. Objects a login creates without SET ROLE stay owned by that login: default privileges only give the group access to them, not ownership.
-- Review before running. This app does not connect to a database or verify your grant authority. PostgreSQL can warn and apply only a subset of requested grants; inspect execution output and resulting ACLs.
-- Roles and memberships are cluster-wide. Object grants and default privileges apply in the connected database. Run each database-specific script in the correct database.
-- Access is additive through direct grants, membership, PUBLIC, ownership, and security-definer routines. Reader does not guarantee read-only access. RLS remains unchanged.
-- Memberships apply across the cluster. Existing indirect memberships and grantors can preserve access after a revoke.
-- Chosen schemas only: ownership changes object by object for tables, views, materialized views, sequences, functions, procedures, types, domains and the schema itself in app. Extension members, and sequences owned by a column, are skipped (a column-owned sequence follows its table). Objects in other schemas, databases, tablespaces and any other object kinds stay with the old owner. Privileges are not moved. Connect to the right database first.
-- The move takes a lock on each object. The script sets lock_timeout to 5 seconds for this transaction, so it fails and rolls back instead of waiting behind a busy table. Run it in a quiet period.
-- SECURITY DEFINER functions and row level security tables change owner with the move. The script prints a WARNING for each one at run time.

BEGIN;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'abc') THEN
    RAISE EXCEPTION 'Required role does not exist';
  END IF;
END;
$grantor$;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_owner') THEN
    CREATE ROLE "app_owner" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
  ELSIF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_owner' AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit)) THEN
    RAISE EXCEPTION 'Existing group role has incompatible attributes';
  END IF;
END;
$grantor$;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'xyz') THEN
    RAISE EXCEPTION 'Required role does not exist';
  END IF;
END;
$grantor$;

GRANT CONNECT ON DATABASE "appdb" TO "app_owner";

GRANT USAGE, CREATE ON SCHEMA "app" TO "app_owner";

GRANT "app_owner" TO "abc", "xyz" WITH INHERIT TRUE, SET TRUE;

-- Helper view (temporary, dropped below): everything these roles own in this database.

CREATE TEMP VIEW grantor_objects AS
WITH old AS (
  SELECT oid, rolname FROM pg_catalog.pg_roles WHERE rolname = ANY(ARRAY[E'abc']::text[])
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

-- Pre-check (read-only): what "abc" own in this database, by schema and type.
-- moved_by_this_script = rows that change owner to "app_owner" below.
SELECT schema, type, owner, count(*) AS objects,
  count(*) FILTER (WHERE NOT ext AND NOT dependent AND schema = ANY(ARRAY[E'app']::text[])) AS moved_by_this_script
FROM pg_temp.grantor_objects GROUP BY schema, type, owner ORDER BY schema, type, owner;

-- WARNING: SECURITY DEFINER functions run with their owner's rights, and an owner bypasses row level
-- security on its own tables (unless FORCE ROW LEVEL SECURITY is set). Moving them changes whose rights apply.
-- The block below prints each one that will change owner as a WARNING.
DO $risk$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT type, name, owner, secdef, rls FROM pg_temp.grantor_objects WHERE (secdef OR rls) AND NOT ext AND NOT dependent AND schema = ANY(ARRAY[E'app']::text[]) ORDER BY schema, name
  LOOP
    IF r.secdef THEN
      RAISE WARNING 'SECURITY DEFINER % % runs with the owner''s rights: after the move that is %, not %.', r.type, r.name, E'app_owner', r.owner;
    END IF;
    IF r.rls THEN
      RAISE WARNING 'Row level security is on for % %: the owner bypasses it unless FORCE ROW LEVEL SECURITY is set, so % will bypass its policies.', r.type, r.name, E'app_owner';
    END IF;
  END LOOP;
END;
$risk$;

SET LOCAL lock_timeout = '5s';

DO $move$
DECLARE r record; moved integer := 0;
BEGIN
  FOR r IN
    SELECT ddl, name FROM pg_temp.grantor_objects WHERE NOT ext AND NOT dependent AND schema = ANY(ARRAY[E'app']::text[])
    ORDER BY CASE ddl WHEN 'SCHEMA' THEN 2 ELSE 1 END, schema, name
  LOOP
    EXECUTE pg_catalog.format('ALTER %s %s OWNER TO %I', r.ddl, r.name, E'app_owner');
    moved := moved + 1;
  END LOOP;
  RAISE NOTICE 'Moved % object(s) to %', moved, E'app_owner';
END;
$move$;

DROP VIEW pg_temp.grantor_objects;

COMMIT;
