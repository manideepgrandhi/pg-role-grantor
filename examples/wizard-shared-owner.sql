-- PG role grantor | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.
-- RDS / Aurora: the user running this script must be a member of the current owner role(s), or REASSIGN OWNED and the grants fail with permission denied. GRANT those roles to your admin user first (with INHERIT and SET on PostgreSQL 16 and later). The admin also needs membership of app_owner: this script grants it to the logins you list, so an admin who is a member of one of them (for example the old owner) gets it through that login. rds_superuser is not a superuser.
-- Before CREATE, run SET ROLE app_owner; so new objects are owned by the group. Objects a login creates without SET ROLE stay owned by that login: default privileges only give the group access to them, not ownership.
-- Review before running. This app does not connect to a database or verify your grant authority. PostgreSQL can warn and apply only a subset of requested grants; inspect execution output and resulting ACLs.
-- Roles and memberships are cluster-wide. Object grants and default privileges apply in the connected database. Run each database-specific script in the correct database.
-- Access is additive through direct grants, membership, PUBLIC, ownership, and security-definer routines. Reader does not guarantee read-only access. RLS remains unchanged.
-- Memberships apply across the cluster. Existing indirect memberships and grantors can preserve access after a revoke.
-- REASSIGN OWNED runs per database and moves every object the old owner owns in the connected database (all schemas, not only the chosen ones), and any database or tablespace it owns. Privileges granted to the old owner are not moved. Connect to the right database first.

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

REASSIGN OWNED BY "abc" TO "app_owner";

COMMIT;
