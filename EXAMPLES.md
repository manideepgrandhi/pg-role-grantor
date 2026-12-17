# Example plans

Every name in this file and the generated examples is a placeholder (`app_user`, `app_rw`, `appdb`, `sales`, `example_*`). Existing databases, schemas, creator roles, and member users must be supplied by you. The site never creates a connection or executes these scripts.

## Wizard: create a login and give it Developer access in one run

This is the case that used to fail with "Existing group role has incompatible attributes". In the wizard the grants go straight to the role from step 1.

| Step             | Choice                                                                   |
| ---------------- | ------------------------------------------------------------------------ |
| 1. Who           | **New login user**, name `app_user`, keep or edit the generated password |
| 2. What access   | **Developer / create objects**, database `appdb`, schema `sales`         |
| 3. Add to groups | skip                                                                     |
| 4. Review        | **Copy SQL** or **Download .sql**                                        |

Developer gives CONNECT and TEMPORARY on the database and USAGE and CREATE on the schemas. Tick the default-privileges box to also give it read-write on tables, sequences and functions that other roles create later. Sample output ([full file](examples/wizard-login-developer.sql), header comments left out):

```sql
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

GRANT CONNECT, TEMPORARY ON DATABASE "appdb" TO "app_user";

GRANT USAGE, CREATE ON SCHEMA "sales" TO "app_user";

COMMIT;
```

Rerunning it is safe: the login is created only if missing, and an existing compatible login keeps its password.

## Wizard: a read-only group

Step 1 **New group (NOLOGIN)** `app_rw`, step 2 **Read-only** on `appdb` / `sales` with default privileges ticked (the default for Read-only). Sample output ([full file](examples/wizard-group-read.sql)):

```sql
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
```

## Wizard: let an existing role run functions

Step 1 **Existing role** `report_user`, step 2 **Execute (functions)** on `appdb` / `sales`. The script stops with "Required role does not exist" instead of creating anything if the role is missing. Sample output ([full file](examples/wizard-existing-execute.sql)):

```sql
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
```

## Wizard: a read-write login that joins a group

Step 1 **New login user** `app_user`, step 2 **Read-write** on `appdb` / `sales` (default privileges unticked), step 3 add `app_readers`. The group is created first if it is missing (untick the box to require it instead), and the membership is granted last. On PostgreSQL 14–15 the last line is `GRANT "app_readers" TO "app_user";`. Sample output ([full file](examples/wizard-login-write-groups.sql)):

```sql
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
```

## Wizard: two logins share one owner group

Objects in schema `app` are owned by the login `abc`, and `xyz` needs to ALTER and DROP them. PostgreSQL only lets the owner (or a member of the owning role) do that, so the objects move to a NOLOGIN group that both logins belong to.

| Step             | Choice                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Who           | **Existing role**, `abc`                                                                                                                                   |
| 2. What access   | **Shared owner group**, database `appdb`, schema `app`, owner group `app_owner`, logins that share it `xyz`, current owner `abc`, **Move: Chosen schemas** |
| 3. Add to groups | skip                                                                                                                                                       |
| 4. Review        | tabs **Script** and **Undo**, each with **Copy** and **Download .sql**                                                                                     |

The script creates `app_owner` if missing, gives it CONNECT on the database and USAGE + CREATE on the schema, makes `abc` and `xyz` members, then moves the objects `abc` owns. On PostgreSQL 14 and 15 the membership is a plain `GRANT "app_owner" TO "abc", "xyz";`.

**Move** has two choices under the schema list:

- **Chosen schemas** (default). The script changes the owner object by object, built from the catalog when it runs: tables, views, materialized views, sequences, functions, procedures, types, domains and the schema itself, only in the schemas you listed. Extension members are skipped, and a sequence owned by a column follows its table.
- **Everything**. `REASSIGN OWNED BY "abc" TO "app_owner";` moves every object `abc` owns in the connected database, in all schemas, plus any database or tablespace it owns. Sample: [wizard-shared-owner-everything.sql](examples/wizard-shared-owner-everything.sql).

Either way the script does three things on its own, with no extra controls: it lists what the old owner owns by schema and type (the read-only pre-check, with a `moved_by_this_script` column), it sets `lock_timeout` to 5 seconds for the transaction so it fails instead of waiting behind a busy table, and it prints a WARNING at run time for each SECURITY DEFINER function and row level security table that changes owner. Sample output for PostgreSQL 17 ([full file](examples/wizard-shared-owner.sql), header comments left out, the helper view shortened):

```sql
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
  ... every table, view, sequence, function, type and schema these roles own,
      with its schema, type, owner and whether it is an extension member ...;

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
```

Things to know before you run it:

- Chosen schemas leaves objects in other schemas, and any database or tablespace `abc` owns, with `abc`. Everything moves them too. Neither moves privileges granted to `abc`. Both run per database, so connect to the right database first.
- Objects either login creates later are owned by that login unless it runs `SET ROLE app_owner;` first. Tick default privileges to give the group access to objects the logins create without `SET ROLE`; that gives access, not ownership.
- On RDS and Aurora the user running the script is not a superuser. It must be a member of the current owner (`abc`) first (`GRANT abc TO admin_user` with INHERIT and SET on PostgreSQL 16 and later). Membership of `app_owner` then comes through the logins the script adds to it.
- Rerunning is safe: the group is created only if missing, the memberships repeat harmlessly, and the move finds nothing left to do.

## Wizard: create a login with a password and add it to an existing role only

Use this when the login should get its access only from a role that already exists, with no extra direct grants.

| Step             | Choice                                                                   |
| ---------------- | ------------------------------------------------------------------------ |
| 1. Who           | **New login user**, name `jane_app`, keep or edit the generated password |
| 2. What access   | **Groups only (no direct grants)** (no database or schemas to fill in)   |
| 3. Add to groups | `app_rw`; untick **Create a listed group if it does not exist yet**      |
| 4. Review        | **Copy SQL** or **Download .sql**                                        |

The script creates `jane_app` with its password, stops if `app_rw` does not exist, then runs `GRANT "app_rw" TO "jane_app"`. Nothing is granted on a database, schema or object. Sample output for PostgreSQL 17 ([full file](examples/wizard-login-groups-only.sql), header comments left out):

```sql
BEGIN;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'jane_app') THEN
    CREATE ROLE "jane_app" LOGIN PASSWORD E'change_me_Example1' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
  ELSIF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'jane_app' AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit)) THEN
    RAISE EXCEPTION 'Existing login role has incompatible attributes';
  END IF;
END;
$grantor$;

DO $grantor$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = E'app_rw') THEN
    RAISE EXCEPTION 'Required role does not exist';
  END IF;
END;
$grantor$;

GRANT "app_rw" TO "jane_app" WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;

COMMIT;
```

On PostgreSQL 14 and 15 the last grant is `GRANT "app_rw" TO "jane_app";`. The **Undo** tab reverses it ([full file](examples/wizard-login-groups-only-undo.sql), header comments left out):

```sql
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
```

Undo drops `jane_app` only if it owns nothing and holds no other privileges. `app_rw` is kept, because the script did not create it.

## Wizard: undo a script

In **Review**, the **Undo** tab shows a second script with its own **Copy undo SQL** and **Download .sql**. It reverses each step of the script, last step first: objects move back to the first listed owner, memberships and grants are revoked, default privileges are revoked, and a role the script may have created is dropped only if it owns nothing and holds no privileges (otherwise a NOTICE says it stayed). Undo for the shared owner example ([full file](examples/wizard-shared-owner-undo.sql), header comments left out):

```sql
BEGIN;

SET LOCAL lock_timeout = '5s';
-- Helper view (temporary, dropped below): everything these roles own in this database.

CREATE TEMP VIEW grantor_objects AS
  ... every table, view, sequence, function, type and schema these roles own,
      with its schema, type, owner and whether it is an extension member ...;

DO $move$ ... ALTER ... OWNER TO "abc" for each object the group owns in "app" ... $move$;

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
```

Undo cannot know what existed before the script ran, so a grant, membership or role that was already there is revoked or dropped too. Everything the group owns in the chosen schemas goes back, including objects created for the group since. With several current owners, all go back to the first. It is not meant to be run twice: the second run stops at the first revoke because the group is gone. The wizard steps are unchanged.

## Wizard: remove a login

On step 1, choose **Remove a login** beside the create options. Enter the login (`leaver`), who takes over its objects (`app_owner`) and the databases to clean up (`appdb`, `otherdb`). Steps 2 and 3 are skipped. The script has one section per database, then one `DROP ROLE` at the end because roles are cluster-wide. Run it with psql: each section starts with `\connect`. Sample output ([full file](examples/wizard-remove-login.sql), header comments left out, second database shortened):

```sql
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
  ... every table, view, sequence, function, type and schema these roles own,
      with its schema, type, owner and whether it is an extension member ...;

-- Pre-check (read-only): lists what "leaver" owns here, by schema and type.
SELECT schema, type, owner, count(*) AS objects, ... FROM pg_temp.grantor_objects GROUP BY ...;

DROP VIEW pg_temp.grantor_objects;

-- 3. Move everything "leaver" owns in this database (all schemas) to "app_owner".
SET LOCAL lock_timeout = '5s';
REASSIGN OWNED BY "leaver" TO "app_owner";

-- 4. Clear the privileges and default privileges "leaver" still holds here. It owns nothing now,
--    so this drops no objects.
DROP OWNED BY "leaver";

COMMIT;

\connect "otherdb"
... the same four steps for otherdb ...
COMMIT;

-- 5. Cluster-wide, after every database: the role must be empty.
--    This must return no rows. A row names a database that still needs its own section above.
SELECT d.datname AS database_with_leftovers, count(*) AS dependencies
FROM pg_catalog.pg_shdepend s JOIN pg_catalog.pg_database d ON d.oid = s.dbid
WHERE s.refclassid = 'pg_catalog.pg_authid'::regclass
  AND s.refobjid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = E'leaver')
GROUP BY d.datname;
DROP ROLE "leaver";
```

Each database section lists the login's open sessions and warns about them (existing connections keep their rights until they end; the script shows how to disconnect them), revokes its memberships and privileges on the database, moves everything it owns in that database to the new owner, and clears the privileges it still holds with `DROP OWNED BY`, which drops nothing because it owns nothing by then. The check before `DROP ROLE` must return no rows; a row names a database that needs its own section. On RDS and Aurora the user running the script must be a member of the login (and of the new owner), because `rds_superuser` is not a superuser. A removal cannot be undone by script: the Undo tab says so. Running it again after success stops at the first check, because the login is gone.

## Wizard: a name clash is stopped before you run anything

In **Review**, select **Add another role to this script**. If the second role reuses `app_rw` as a login while the first made it a NOLOGIN group, the wizard shows this instead of SQL:

```text
"app_rw" is a NOLOGIN group in step 1 and a LOGIN role in step 2. A role cannot be both. Use a different name for one of them. To create a login and give it access in one run, use the wizard's New login user.
```

The same check covers plans built in the full builder, for example Create role WITH LOGIN `app_rw` plus Access setup group `app_rw`. With several roles, the script always creates or checks every role first, then grants access, then grants group memberships.

## Full builder examples

The rest of this file uses the full builder under **More** (Operation: Access setup, Grants, Membership, Create role, FDW setup).

### Give one user read and write in one script

In **Access setup**, select **Read + write** and enter:

| Field                   | Example value    |
| ----------------------- | ---------------- |
| Group role              | `example_writer` |
| Target database         | `example_db`     |
| Schemas                 | `example_schema` |
| Future object creators  | `example_owner`  |
| Assign to users / roles | `app`            |

Creators and users are optional and start blank. Here `app` is an example existing login, not an account created by the generator. Add the setup and download the script. The script creates `example_writer` if missing and grants, on existing objects and as defaults for objects created by `example_owner`:

- SELECT, INSERT, UPDATE, DELETE, TRUNCATE on tables
- SELECT, USAGE on sequences
- EXECUTE on functions
- USAGE on future types (defaults only)

It then assigns the group to `app`. **Reader** grants the same without INSERT, UPDATE, DELETE, and TRUNCATE.

The generated PostgreSQL 17 [writer setup](examples/writer.sql) is standalone. No `role_manager.provision` installation is needed.

### Leave creators blank

If the role that runs the script also creates the objects, leave **Future object creators** blank. The defaults omit `FOR ROLE`:

```sql
ALTER DEFAULT PRIVILEGES IN SCHEMA "example_schema"
  GRANT SELECT ON TABLES TO "example_reader";
```

They apply only to objects later created by that executing role, not by other owners. Verification SQL inspects `CURRENT_USER`, so run it as the same role.

### Grant tables and sequences in one step

In **Operation**, choose **Grants** and keep **Existing objects**. Check **Table / view / foreign table** and **Sequence**, choose **All existing objects in schemas**, and check SELECT and USAGE. One **Add to script** generates:

```sql
GRANT SELECT ON ALL TABLES IN SCHEMA "example_schema" TO "example_app";
GRANT SELECT, USAGE ON ALL SEQUENCES IN SCHEMA "example_schema" TO "example_app";
```

USAGE is skipped for tables because tables do not support it. Switch the toggle to **Future objects** to do the same for objects created later.

### Give access to one routine overload

In **Grants**, keep **Existing objects**, check only **Function** (under **More**), name `example_schema.lookup`, and enter one input type per line:

```text
integer
text[]
```

Select EXECUTE, set the recipient to `example_app`, and add the operation. It generates:

```sql
GRANT EXECUTE ON FUNCTION "example_schema"."lookup"(integer, text[]) TO "example_app";
```

A named routine requires exact input types. This grant does not revoke PUBLIC EXECUTE or change a function's security mode.

### Restrict future routine execution

In **Grants**, switch to **Future objects** and check only **All routine kinds**. Set creator `example_owner`, leave schema scope blank, target PUBLIC, choose REVOKE, and select EXECUTE.

The generated statement is global within the current database:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE "example_owner"
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC RESTRICT;
```

Add a second default operation that grants EXECUTE to `example_executor` in `example_schema`. This affects new functions and procedures created as `example_owner`. Existing routines need a separate object REVOKE. Removing PUBLIC execution may break callers that rely on it.

### Grant a subset of columns

In **Grants**, check **Table columns** under **More**. Name `example_schema.contacts`, enter columns `display_name,email`, and select SELECT. Add a separate UPDATE operation if the column set differs.

```sql
GRANT SELECT ("display_name", "email") ON TABLE "example_schema"."contacts" TO "example_app";
```

Column grants do not limit a user who already has table-level SELECT through any route.

### Remove delegation but keep access

Select REVOKE for the intended object grant. Expand **Delegation & revoke options** and select **Revoke grant option only**. RESTRICT fails when dependent grants exist. CASCADE also removes dependent grants in that grant chain.

```sql
REVOKE GRANT OPTION FOR SELECT ON TABLE "example_schema"."contacts" FROM "example_app" RESTRICT;
```

### Create a login role

In **Create role**, enter the role name and check **WITH LOGIN**. A 16-character random password fills the visible **Password** field. Select **Regenerate** for another or type your own. Leave **WITH LOGIN** unchecked for a NOLOGIN group. The setup script contains:

```sql
CREATE ROLE "example_app" LOGIN PASSWORD '...' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
```

The real script has your password as an escaped string where `'...'` is shown. Treat the downloaded file as a secret: statement logs, client history, and the file itself can expose the password. A rerun leaves an existing compatible LOGIN role, and its password, unchanged. An existing NOLOGIN or elevated role is rejected. Use **Membership** to grant groups to the new login. The plan and verification SQL only say that a password was set.

### Add a PostgreSQL monitoring role

In **Membership**, expand **Predefined PostgreSQL roles** and check `pg_monitor`. Enter the intended existing member, then review the cluster-wide scope warning. These built-in roles are not the same as scoped reader/writer templates.

```sql
GRANT "pg_monitor" TO "example_app";
```

AWS-managed roles are intentionally not offered. Aurora restrictions and the actual engine release determine what an administrator can grant.

### Set up FDW with explicit role mappings

Choose **FDW setup** and replace the example connection names. Keep **verify-full** under **TLS options** unless your reviewed environment requires another mode.

Add a mapping for each local execution role:

| Local role         | Remote user             |
| ------------------ | ----------------------- |
| `example_app`      | `example_remote_reader` |
| `example_importer` | `example_remote_reader` |

These are existing roles on their respective databases. They do not imply a group membership or an IAM role. Select `example_importer` as the import role. It receives local schema CREATE and owns the imported foreign tables. The application role receives local server USAGE, schema USAGE, and table SELECT, without needing the importer's user mapping.

Select **Import remote schema**, choose **LIMIT TO**, and enter `example_items`. Add the operation and download SQL. The [generated FDW import example](examples/fdw-import.sql) includes a separate marker for each mapping.

The server part of the generated script:

```sql
CREATE SERVER "example_server"
  FOREIGN DATA WRAPPER postgres_fdw
  OPTIONS (host E'remote.example.invalid', port E'5432', dbname E'example_remote_db',
    sslmode E'verify-full', connect_timeout '10');
```

Before running, replace every full credential marker in your private SQL file, including the preflight occurrence. Use only the UTF-8 hex encoding of each remote password, not raw password text. Hex is reversible, not encryption. Do not enter passwords into this site. Unmodified scripts fail before any mutation. Guarded mapping blocks also prevent a partially edited script from storing an unresolved password marker.

Configure the remote users' CONNECT, schema USAGE, and table SELECT separately. Local grants do not grant remote access. For read-write access, both local and remote users need the matching write permissions.

### Define a foreign table with a remote column alias

In **FDW setup**, select **Define one foreign table**. Enter local table `example_items` and remote schema and table `example_remote.example_items` using their separate fields.

Add these structured columns:

| Local column  | Type      | Remote column        |
| ------------- | --------- | -------------------- |
| `id`          | `integer` | blank, meaning `id`  |
| `description` | `text`    | `remote_description` |

The generated [manual FDW example](examples/fdw-manual.sql) quotes the remote column as an option string. It does not accept a raw `CREATE FOREIGN TABLE` fragment. Its types must match your real remote columns.

```sql
CREATE FOREIGN TABLE "example_foreign"."example_items" (
  "id" integer,
  "description" text OPTIONS (column_name E'remote_description')
) SERVER "example_manual_server"
  OPTIONS (schema_name E'example_remote', table_name E'example_items');

GRANT SELECT ON TABLE "example_foreign"."example_items" TO "example_app";
```

Existing server and mapping definitions are not overwritten. Choose reviewed new object names or manage existing configuration separately. See the [FDW reference](docs/fdw.md) for role identity, TLS, credentials, collision behavior, and Aurora restrictions.

### Review a writer plan before downloading

1. Add the writer setup above to the script plan.
2. Expand its item under **Script plan**.
3. Check the group name, database CONNECT, schema USAGE, table SELECT/INSERT/UPDATE/DELETE/TRUNCATE, sequence SELECT/USAGE, function EXECUTE, and future type USAGE.
4. Check the future-object creators and the existing member role. On PostgreSQL 16–17, writer setup requests ADMIN false, INHERIT true, and SET false.
5. Select **Download .sql** to save the reviewed script.

The end of the reviewed script, with the member assignment:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE "example_owner" IN SCHEMA "example_schema"
  GRANT USAGE ON TYPES TO "example_writer";

GRANT "example_writer" TO "app" WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;
```

Only queued operations appear in the summary. Edits still in a form do not change an already queued request. Remove an operation and add its replacement when needed.

### Inspect permissions after setup

1. Keep the same plan after downloading setup SQL.
2. Run the reviewed setup yourself in the intended database.
3. Expand **Verification SQL** under the preview and download `permission-verification.sql`.
4. Run that SELECT-only script in the same database, with the same search path and matching major version.
5. Compare each requested operation with its JSON evidence.

Each requested step becomes one SELECT that returns JSON evidence, for example:

```sql
-- Operation 1: CREATE or reuse compatible NOLOGIN group example_writer; NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS, INHERIT
SELECT pg_catalog.jsonb_build_object('requested', E'{...}'::pg_catalog.jsonb, 'evidence', ...) AS inspection
FROM (
SELECT wanted.name AS role_name, CASE WHEN r.oid IS NULL THEN 'MISSING_ROLE' ELSE 'INSPECT_ROLE_ATTRIBUTES' END AS status, ...
```

For the writer group, inspect direct table ACLs and sequence SELECT and USAGE. For the member application role, inspect the membership row and inherited role usage. For each creator, inspect the default-ACL scope and privileges. A configured default does not prove that a future deployment uses that creator role.

After a grant-option-only revoke, inspect `explicit_acl_grant_option` separately from `explicit_acl_privilege`. Effective access can remain true through another grant path. A per-schema default REVOKE can leave `global_or_builtin_privilege` true because global defaults are additive.

For FDW, inspect mapping presence and the local foreign-table inventory. Verification never queries remote data or mapping credentials. Mapping presence does not prove that the remote user, password, TLS, column mapping, or remote permissions are correct. The inventory cannot prove that every eligible remote table was imported.

Missing resources produce missing-status evidence rather than a PASS. Large objects report explicit ACLs without an effective-access calculation. See the [verification limits](README.md#review-requests-and-inspect-the-result) before interpreting results.
