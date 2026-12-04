-- PG role grantor | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.
-- Review before running. This app does not connect to a database or verify your grant authority. PostgreSQL can warn and apply only a subset of requested grants; inspect execution output and resulting ACLs.
-- Roles and memberships are cluster-wide. Object grants and default privileges apply in the connected database. Run each database-specific script in the correct database.
-- Access is additive through direct grants, membership, PUBLIC, ownership, and security-definer routines. Reader does not guarantee read-only access. RLS remains unchanged.
-- TABLE syntax also covers views and foreign tables. Actual operations depend on the relation kind, view rules, and foreign server support.
-- Routines normally have PUBLIC EXECUTE. A SECURITY DEFINER routine may expose more access than table grants. Use exact input argument types to select an overload; omit pure OUT arguments.
-- No creator roles listed: defaults apply only to objects later created by the role that runs this script (CURRENT_USER), not by other owner or creator roles.
-- New routines normally grant PUBLIC EXECUTE, and new types grant PUBLIC USAGE. Removing these requires a global default REVOKE per creator and separate revokes on existing objects. Routine defaults include both functions and procedures.

BEGIN;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_rw') THEN
    CREATE ROLE "app_rw" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
  ELSIF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_rw' AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit)) THEN
    RAISE EXCEPTION 'Existing group role has incompatible attributes';
  END IF;
END;
$grantor$;

GRANT CONNECT ON DATABASE "appdb" TO "app_rw";

GRANT USAGE ON SCHEMA "sales" TO "app_rw";

GRANT SELECT ON ALL TABLES IN SCHEMA "sales" TO "app_rw";

GRANT SELECT, USAGE ON ALL SEQUENCES IN SCHEMA "sales" TO "app_rw";

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "sales" TO "app_rw";

ALTER DEFAULT PRIVILEGES IN SCHEMA "sales"
  GRANT SELECT ON TABLES TO "app_rw";

ALTER DEFAULT PRIVILEGES IN SCHEMA "sales"
  GRANT SELECT, USAGE ON SEQUENCES TO "app_rw";

ALTER DEFAULT PRIVILEGES IN SCHEMA "sales"
  GRANT EXECUTE ON FUNCTIONS TO "app_rw";

ALTER DEFAULT PRIVILEGES IN SCHEMA "sales"
  GRANT USAGE ON TYPES TO "app_rw";

COMMIT;
