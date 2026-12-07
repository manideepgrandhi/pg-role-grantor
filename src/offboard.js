// Remove a login: per database, check sessions, revoke, move what it owns to a
// new owner and clear what is left; then drop the role once, cluster-wide.
// The script uses psql \connect, one section per database.
import { identifier, literal, names, doBlock } from "./sql-input.js";
import { preCheck, lockTimeout, withObjects } from "./ownership.js";
const fail = (message) => {
  throw new Error(message);
};
const RESERVED = /^(pg_|rds|aurora)/i;
export function offboardPlan(op) {
  const login = names([op.name])[0],
    takeover = names([op.takeover])[0],
    databases = names(op.databases);
  if (RESERVED.test(login) || login === "PUBLIC")
    fail("Choose a login that does not start with pg_, rds or aurora.");
  if (RESERVED.test(takeover) || takeover === "PUBLIC")
    fail("The new owner must be your own role, not a pg_, rds or aurora role.");
  if (login === takeover) fail("The new owner must differ from the login.");
  if (op.password !== undefined)
    fail("A password is accepted only for a new login user.");
  return { login, takeover, databases };
}
const require = (name) =>
  doBlock(
    "grantor",
    `BEGIN\n  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = ${literal(name)}) THEN\n    RAISE EXCEPTION ${literal(`Role ${name} does not exist (already removed?)`)};\n  END IF;\nEND;`,
  );
function section({ login, takeover }, database, first) {
  const q = identifier(login),
    t = identifier(takeover);
  const sessions = doBlock(
    "sessions",
    `DECLARE n integer;\nBEGIN\n  SELECT count(*) INTO n FROM pg_catalog.pg_stat_activity WHERE usename = ${literal(login)};\n  IF n > 0 THEN\n    RAISE WARNING '% has % open session(s). Existing connections keep their rights until they end: disconnect them (see above) before you rely on the removal.', ${literal(login)}, n;\n  END IF;\nEND;`,
  );
  const revokeMemberships = doBlock(
    "memberships",
    `DECLARE r record;\nBEGIN\n  FOR r IN SELECT g.rolname FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles g ON g.oid = m.roleid JOIN pg_catalog.pg_roles u ON u.oid = m.member WHERE u.rolname = ${literal(login)}\n  LOOP\n    EXECUTE pg_catalog.format('REVOKE %I FROM %I', r.rolname, ${literal(login)});\n  END LOOP;\nEND;`,
  );
  return `\\connect ${identifier(database)}
BEGIN;

-- 1. Active sessions. pg_stat_activity shows other users' sessions only to superusers
--    and members of pg_read_all_stats.
SELECT pid, application_name, client_addr, state, backend_start
FROM pg_catalog.pg_stat_activity WHERE usename = ${literal(login)};
-- To disconnect them: SELECT pg_catalog.pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity WHERE usename = ${literal(login)};
${sessions}

-- 2. Revoke ${first ? "group memberships (cluster-wide) and " : ""}its privileges on this database.
${first ? revokeMemberships + "\n" : ""}REVOKE ALL PRIVILEGES ON DATABASE ${identifier(database)} FROM ${q};

${withObjects([login], preCheck([login], null, takeover))}

-- 3. Move everything ${q} owns in this database (all schemas) to ${t}.
${lockTimeout()}
REASSIGN OWNED BY ${q} TO ${t};

-- 4. Clear the privileges and default privileges ${q} still holds here. It owns nothing now,
--    so this drops no objects.
DROP OWNED BY ${q};

COMMIT;`;
}
export function offboardScript(op) {
  const plan = offboardPlan(op);
  const { login, takeover, databases } = plan;
  const warnings = [
    "Run this file with psql. Each database section starts with \\connect, and the last step drops the role. Stop on the first error: psql -v ON_ERROR_STOP=1 -f file.sql",
    `RDS / Aurora: the user running this script must be a member of ${login} (GRANT it to your admin user first, with INHERIT and SET on PostgreSQL 16 and later), and of ${takeover}, or REASSIGN OWNED and DROP OWNED fail with permission denied. rds_superuser is not a superuser.`,
    `Every database where ${login} owns objects or holds privileges needs its own section. DROP ROLE fails and names the databases that were missed. Databases listed here: ${databases.join(", ")}.`,
    "REASSIGN OWNED moves every object the login owns in the database (all schemas) and any database or tablespace it owns. DROP OWNED then removes the login's remaining privileges and default privileges in that database. Once the role is dropped the removal cannot be undone from this tool.",
    "Existing connections of the login keep working until they end. The first section lists them and warns.",
  ];
  const sql = `${require(login)}

${doBlock("grantor", `BEGIN\n  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = ${literal(takeover)}) THEN\n    RAISE EXCEPTION 'Required role does not exist';\n  END IF;\nEND;`)}

${databases.map((d, i) => section(plan, d, i === 0)).join("\n\n")}

-- 5. Cluster-wide, after every database: the role must be empty.
--    This must return no rows. A row names a database that still needs its own section above.
SELECT d.datname AS database_with_leftovers, count(*) AS dependencies
FROM pg_catalog.pg_shdepend s JOIN pg_catalog.pg_database d ON d.oid = s.dbid
WHERE s.refclassid = 'pg_catalog.pg_authid'::regclass
  AND s.refobjid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = ${literal(login)})
GROUP BY d.datname;
DROP ROLE ${identifier(login)};
`;
  return { sql, warnings };
}
export function offboardUndoNote(op) {
  const { login, takeover } = offboardPlan(op);
  return `-- Removing ${login} cannot be undone by a script: DROP ROLE deletes the role, and its privileges and memberships are gone.
-- Objects it owned now belong to ${takeover}, which keeps working.
-- To give someone the same access again, create a new login and grant it the access in a new wizard run:
--   CREATE ROLE ${identifier(login)} LOGIN PASSWORD '<new password>';
-- The old password is not recoverable and is not stored anywhere.
`;
}
