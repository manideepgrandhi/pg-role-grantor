-- PG role grantor | UNDO | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.
-- Undo reverses the steps of the script above, last step first. It cannot know what existed before that script ran: a grant, membership or role that was already there is revoked or dropped too.
-- Roles are dropped only if they own nothing and hold no privileges; otherwise a NOTICE says so and the role stays.
-- Memberships apply across the cluster. Existing indirect memberships and grantors can preserve access after a revoke.

BEGIN;

REVOKE "app_rw" FROM "jane_app" RESTRICT;

DO $undo$
BEGIN
  DROP ROLE "jane_app";
EXCEPTION
  WHEN undefined_object THEN NULL;
  WHEN dependent_objects_still_exist THEN
    RAISE NOTICE 'Role % still owns objects or holds privileges, so it was not dropped.', E'jane_app';
END;
$undo$;

COMMIT;
