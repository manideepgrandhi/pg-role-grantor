-- PG role grantor | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.
-- Review before running. This app does not connect to a database or verify your grant authority. PostgreSQL can warn and apply only a subset of requested grants; inspect execution output and resulting ACLs.
-- Roles and memberships are cluster-wide. Object grants and default privileges apply in the connected database. Run each database-specific script in the correct database.
-- Access is additive through direct grants, membership, PUBLIC, ownership, and security-definer routines. Reader does not guarantee read-only access. RLS remains unchanged.
-- Routines normally have PUBLIC EXECUTE. A SECURITY DEFINER routine may expose more access than table grants. Use exact input argument types to select an overload; omit pure OUT arguments.
-- No creator roles listed: defaults apply only to objects later created by the role that runs this script (CURRENT_USER), not by other owner or creator roles.
-- New routines normally grant PUBLIC EXECUTE, and new types grant PUBLIC USAGE. Removing these requires a global default REVOKE per creator and separate revokes on existing objects. Routine defaults include both functions and procedures.

BEGIN;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'report_user') THEN
    RAISE EXCEPTION 'Required role does not exist';
  END IF;
END;
$grantor$;

GRANT CONNECT ON DATABASE "appdb" TO "report_user";

GRANT USAGE ON SCHEMA "sales" TO "report_user";

GRANT EXECUTE ON ALL ROUTINES IN SCHEMA "sales" TO "report_user";

ALTER DEFAULT PRIVILEGES IN SCHEMA "sales"
  GRANT EXECUTE ON FUNCTIONS TO "report_user";

COMMIT;
