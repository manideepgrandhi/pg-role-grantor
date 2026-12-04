-- PG role grantor | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.
-- WARNING: This script contains a login password. Statement logs, client history, and this file itself can expose it. Keep the file private and delete it after use.
-- Review before running. This app does not connect to a database or verify your grant authority. PostgreSQL can warn and apply only a subset of requested grants; inspect execution output and resulting ACLs.
-- Roles and memberships are cluster-wide. Object grants and default privileges apply in the connected database. Run each database-specific script in the correct database.
-- Access is additive through direct grants, membership, PUBLIC, ownership, and security-definer routines. Reader does not guarantee read-only access. RLS remains unchanged.
-- An existing role with LOGIN and the same safe attributes is left unchanged, including its current password. Rotate it yourself with ALTER ROLE ... PASSWORD.
-- TABLE syntax also covers views and foreign tables. Actual operations depend on the relation kind, view rules, and foreign server support.
-- Routines normally have PUBLIC EXECUTE. A SECURITY DEFINER routine may expose more access than table grants. Use exact input argument types to select an overload; omit pure OUT arguments.
-- Memberships apply across the cluster. Existing indirect memberships and grantors can preserve access after a revoke.

BEGIN;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_user') THEN
    CREATE ROLE "app_user" LOGIN PASSWORD E'change_me_Example1' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
  ELSIF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_user' AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit)) THEN
    RAISE EXCEPTION 'Existing login role has incompatible attributes';
  END IF;
END;
$grantor$;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_readers') THEN
    CREATE ROLE "app_readers" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
  ELSIF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_readers' AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit)) THEN
    RAISE EXCEPTION 'Existing group role has incompatible attributes';
  END IF;
END;
$grantor$;

GRANT CONNECT ON DATABASE "appdb" TO "app_user";

GRANT USAGE ON SCHEMA "sales" TO "app_user";

GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA "sales" TO "app_user";

GRANT SELECT, USAGE ON ALL SEQUENCES IN SCHEMA "sales" TO "app_user";

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "sales" TO "app_user";

GRANT "app_readers" TO "app_user" WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;

COMMIT;
