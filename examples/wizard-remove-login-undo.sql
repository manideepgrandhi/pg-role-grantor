-- PG role grantor | UNDO | PostgreSQL 17
-- Generated locally. Review permissions, target database, and execution output.
-- This app makes no connection, executes nothing, and stores no credentials.

-- Removing leaver cannot be undone by a script: DROP ROLE deletes the role, and its privileges and memberships are gone.
-- Objects it owned now belong to app_owner, which keeps working.
-- To give someone the same access again, create a new login and grant it the access in a new wizard run:
--   CREATE ROLE "leaver" LOGIN PASSWORD '<new password>';
-- The old password is not recoverable and is not stored anywhere.
