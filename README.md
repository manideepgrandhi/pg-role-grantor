# PG role grantor

Live site: [manideepgrandhi.github.io/pg-role-grantor](https://manideepgrandhi.github.io/pg-role-grantor/)

A browser-only SQL generator for PostgreSQL and Aurora PostgreSQL. Build a role and privilege plan, inspect the SQL, then copy or download one standalone script.

No database connections, stored secrets, login screens, execution, analytics, external fonts, or runtime package dependencies. Form values and plans stay in memory and reloading clears them, unless you explicitly save a named template (passwords are never stored) or download a plan file. A service worker caches application files for offline use after the first successful visit.

## Run locally

No install or build step is needed. Clone the repository, then serve the
folder with Python 3:

```sh
git clone https://github.com/manideepgrandhi/pg-role-grantor.git
cd pg-role-grantor
python3 -m http.server 8080 --bind 127.0.0.1
```

Open `http://127.0.0.1:8080` in your browser. Stop the server with
`Ctrl+C`. If port 8080 is busy, use another port, for example
`python3 -m http.server 8090 --bind 127.0.0.1`, and open that port instead.
With Node.js instead of Python, `npm run serve` does the same thing; there
are no packages to install first.

Everything runs in your browser: the local server only serves the static
files, and no database connection is made. Opening `index.html` directly
with `file://` is not supported, because the page uses ES modules, which
browsers block from `file://`. Clipboard access and the offline service
worker work on `localhost` / `127.0.0.1` and on HTTPS.

The command above binds to `127.0.0.1`, so only your own machine can reach
it. Binding to `0.0.0.0` would expose the page to your network; the tool
itself stores nothing, but anyone who can open it could generate scripts,
so only do that on a network you trust.

## Build a script

The page opens on a four-step wizard. Each role gets its grants directly, so you can create a login and give it access in one run.

1. **Who.** Pick **New login user**, **New group (NOLOGIN)** or **Existing role**, and enter the name. A login gets a 16-character random password that you can edit or regenerate. For an existing role, the script stops with "Required role does not exist" if it is missing.
2. **What access.** Pick a level, the database and one or more schemas (Enter or **Add**; `sales` and `public` are one-click suggestions). The levels are **Read-only**, **Read-write**, **Execute (functions)**, **Developer / create objects**, **Owner**, **Shared owner group**, **Groups only (no direct grants)** and **Custom** (see [Wizard access levels](#wizard-access-levels)). The default-privileges box covers objects created later. **Default privileges options** holds the future-object creators and the object types.
3. **Add to groups (optional).** List NOLOGIN groups to join. A missing group is created first, unless you untick that box to require it instead. With **Groups only**, this step is required: add at least one group.
4. **Review.** Read the summary, then use **Copy SQL** or **Download .sql**. **Preflight SQL** (read-only, run before setup), **Verification SQL** (read-only, run after, with a PASS / FAIL verdict per row), **Plan file & templates**, and **Before you run this** notes are under the SQL. **Add another role to this script** starts the wizard again for a second role in the same script. **Start over** clears the wizard.

Engine (PostgreSQL or Aurora PostgreSQL) and major version (14–17, default 17) sit at the top right and apply to the wizard and the full builder.

**Run order and clashes.** Every script runs in a fixed order: create or check roles, then grant access, then grant group memberships, whatever order the steps were added in. If one name is a LOGIN role in one step and a NOLOGIN group in another, the wizard and the full builder both stop with a clear message such as `"app_rw" is a LOGIN role in step 1 and a NOLOGIN group in step 2. A role cannot be both.` The DO-block check in the script still refuses an existing role with the wrong LOGIN setting or elevated attributes.

**Theme.** **Auto / Light / Dark** in the header. The choice is stored under the shared `mg-theme` key, so it carries across the other sites on `manideepgrandhi.github.io`.

### Full builder (under More)

Everything that was on the page before is unchanged under the collapsed **More** section. Open it with a click or the `#more` link. It holds the **Operation** dropdown (Access setup, Grants, Membership, Create role, FDW setup), the script plan, **Generated SQL**, **Preflight SQL**, **Verification SQL**, **Plan file & templates**, **Before you run this**, and **Permission coverage & boundaries**. Use it for grants on any object type, PUBLIC, WITH GRANT OPTION, REVOKE, column grants, membership REVOKE and ADMIN / INHERIT / SET options, predefined `pg_*` roles, and FDW setup.

1. In **Operation**, keep **Access setup** for a reader, read-write, or routine-executor group. Replace every `example_` value with your own name.
2. Enter the database and schemas. **Assign to users / roles** is optional and starts blank. **Future object creators** is under the collapsed **Advanced options**.
3. Select **Add to script**.
4. Pick another operation (**Grants**, **Membership**, **Create role**, or **FDW setup**) to add more. Remove an operation to replace it.
5. Expand items in **Script plan** and read **Before you run this**.
6. Select **Copy SQL** or **Download .sql**. Run the script yourself in the intended database using an account with the required authority.

Optional fields show a grey placeholder instead of an example value. Required fields keep `example_` values to replace.

**Common options up front, the rest under Advanced (v10).** Each form shows only what most scripts need. Rarely used settings sit in a collapsed **Advanced options** block that shows a count such as "(2 set)" when something inside differs from its default:

- **Access setup:** Advanced holds *Future object creators*.
- **Grants:** Advanced holds *WITH GRANT OPTION*, *Revoke the grant option only* and *Dependent grants*. On the **Future objects** side it also holds *Future object creators* and *Schema scope*.
- **Membership:** *Predefined PostgreSQL roles* stays its own collapsed block. Advanced holds the ADMIN / INHERIT / SET options for GRANT, or the revoke scope and dependent grants for REVOKE.
- **FDW setup:** three numbered steps (*Remote server*, *Role mappings*, *Tables & permissions*). Advanced holds the TLS options.

Field explanations are behind a small **?** button next to each label. Select it to show or hide the text. Screen readers still get the text as the field's description. Nothing was removed in v10: every field, option, and generated statement is still there, and the generated SQL, verification SQL, and review notes are byte-for-byte the same as v9.

**Create role** makes a reusable NOLOGIN group by default. Check **WITH LOGIN** to create a role that can sign in instead. A visible **Password** field appears with a 16-character random password (letters, digits, `!@#$%^&*_-`) generated in your browser with `crypto.getRandomValues`. Edit it or select **Regenerate**. Each check of **WITH LOGIN** starts with a new password, and unchecking removes the field and the `PASSWORD` clause. The password lives only in page memory: it is never saved, sent, or logged by the site, and reloading or **Reset form** clears it. It does appear in the form and in the copied or downloaded setup SQL, because that is the script you run. The script header then warns that statement logs, client history, and the file itself can expose it. The plan, review, and verification SQL say only that a password was set. Verification never reads `rolpassword` or `pg_authid`.

A LOGIN role gets the same conservative attributes as a group: `LOGIN PASSWORD '...' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT`. On reruns an existing compatible LOGIN role is left unchanged, including its current password; rotate it yourself with `ALTER ROLE ... PASSWORD`. An existing NOLOGIN, elevated, or NOINHERIT role is rejected, and so is an existing LOGIN role when you create a NOLOGIN group. Empty passwords and control characters are rejected. **Access setup** groups never get LOGIN or a password.

The **FDW setup** operation also generates extension, foreign-server, explicit local-role-to-remote-user mappings, optional schema import or a structured foreign table, and required local grants. Passwords are placeholders only, with blocking preflight guards. Private substitutions accept UTF-8 hex only, never raw passwords in this site. See the [FDW reference](docs/fdw.md).

The app does not discover objects or verify names, creator roles, ownership, or grant authority. PostgreSQL can issue warnings and grant only a subset of the requested privileges. Inspect server output and resulting ACLs, even after a successful transaction.

Changing the platform or major version revalidates the entire plan. Export is disabled if any operation becomes incompatible. Each operation, and each side of the **Grants** toggle, keeps its form draft in memory. Changing the target or reloading the page resets those drafts. Operations already added to the plan remain until removed, cleared, or the page reloads.

**Reset form** restores only the current form (for **Grants**, only the visible Existing or Future side) to its initial values and clears its validation messages. It keeps the script plan, selected platform and version, and other drafts. **Clear plan** asks for confirmation when the plan contains operations. Cancel keeps everything unchanged. Confirm removes only queued SQL, not the current form or target.

## Grant existing or future objects

**Grants** has a toggle bar:

- **Existing objects** generates GRANT or REVOKE on objects that exist now, by name or as `ALL ... IN SCHEMA`.
- **Future objects** generates `ALTER DEFAULT PRIVILEGES`. Creators and schema scope are optional. A blank schema scope is database-wide. Schema defaults are always database-wide.

Object types are checkboxes. Table, schema, database, sequence, and routine are shown first. The rest are under **More**. Tables, views, and foreign tables are one type because PostgreSQL grants them all with `TABLE` syntax.

Check several types to grant them in one step. One **Add to script** creates one statement per type, and each type gets only the checked permissions it supports. For example, Table and Sequence with SELECT and USAGE in schema scope generate:

```sql
GRANT SELECT ON ALL TABLES IN SCHEMA "example_schema" TO "example_app";
GRANT SELECT, USAGE ON ALL SEQUENCES IN SCHEMA "example_schema" TO "example_app";
```

Every checked type must receive at least one checked permission. Otherwise the form shows an error, for example when only USAGE is checked with Table. A permission that no checked type supports is also an error. **ALL PRIVILEGES** is applied per type. Named objects apply the same names to each type, so schema-wide scope is usually better when types differ. Columns, large objects, and parameters need their own fields and are always granted one type at a time. Checking one clears the other types. Named functions, procedures, and routines also need their own operation to identify an exact overload.

## Choose multiple permissions or roles

**Grants** uses checkbox groups for permissions. **Select all** checks every listed individual permission. **Clear all** unchecks the group. The separate **ALL PRIVILEGES** checkbox generates PostgreSQL's `ALL PRIVILEGES` syntax and cannot stay checked with individual permissions.

Changing the object types keeps only shared individual selections. It clears **ALL PRIVILEGES** rather than applying broad access to another object type. If no selections remain, choose permissions before adding the operation.

**Membership** combines the **Roles to grant** text list with roles checked under the collapsed **Predefined PostgreSQL roles** section. Duplicate names appear once in the generated membership statement. No predefined roles are checked automatically, and the text list starts empty. Enter a role or check a predefined role. **Select all** includes every available predefined role, including powerful roles on PostgreSQL. Review the role descriptions and generated warnings before adding the operation. Unavailable roles stay disabled for the selected platform and major version.

Single-choice settings stay as dropdowns or profile buttons. Schema, object, creator, and custom role names remain text inputs because the site does not connect to a database.

## Review requests and inspect the result

**Script plan** lists queued requests in their original order. Expand each item to see recipients, privileges, object or schema scope, grant options, creators, and memberships. Profiles expand into group creation, existing-object grants, future defaults, and membership. Multi-type grants list one line per type. Blank creators are shown as "no creators listed", meaning only objects created by the role that runs the script (`CURRENT_USER`). FDW items include role mappings, import or manual-table intent, and local grants. Form drafts are not included.

The summary describes intent, not verified database state or a calculated final ACL. Duplicate and conflicting requests remain visible. A later REVOKE can supersede an earlier GRANT.

**Copy SQL** and **Download .sql** export the setup script, `permission-plan.sql`. The site never runs any script itself.

**Preflight SQL** (`permission-preflight.sql`, v15) is a read-only script to run *before* the setup script, in the intended database. Each row carries a verdict: **PASS** as expected, **WARN** read the detail, **FAIL** fix this first. It checks the connected database and major version, whether you run as superuser / CREATEROLE / `rds_superuser` member, every role the plan creates or depends on (missing, LOGIN, elevated attributes), every schema and database named (existence, owner), and what PUBLIC can already do there. A PASS does not guarantee the setup script succeeds: ownership of individual objects and lock contention still matter.

**Verification SQL** (`permission-verification.sql`) is the read-only script to run *after* setup. Since v15 every evidence row carries a **verdict**: PASS means the intent holds, FAIL means it does not, WARN means the direct ACL matches but effective access differs (inherited through a group, PUBLIC, ownership, or not evaluable, as for large objects). Overall PASS means no FAIL and no WARN rows. Verification consists only of SELECT queries against local catalogs and built-in privilege inquiry functions. It does not execute target routines, create future test objects, retrieve mapping credentials, or contact foreign servers.

**Plan files and templates** (v15). **Download plan JSON** saves the wizard plan or the full-builder plan as a readable JSON file (`permission-plan.json`) with the engine and version, so a reviewer can check exactly what will be generated, and **Import plan** reloads it later or on another machine. Passwords and other secrets are stripped on export and stripped again on import; loading a wizard plan with a login generates a fresh password, which you should check in step 1 before running. A wizard plan imports in the wizard Review step and a full-builder plan imports in the full builder. **Save template** stores the same password-free plan under a name in this browser's local storage, only when you click it; **Load** and **Delete** manage saved templates. Nothing is saved automatically.

Each inspection result contains the requested operation and JSON evidence. Compare these fields yourself:

- `explicit_acl_privilege` and `explicit_acl_grant_option` describe stored direct ACL entries for the exact recipient. A null ACL has no explicit entries, even when PostgreSQL grants built-in access.
- `effective_privilege` and `effective_grant_option` separately include PostgreSQL's effective access rules. Inherited roles, PUBLIC, owners, and superusers can retain access after a direct revoke. These functions do not prove row access through RLS or that a view or foreign table supports the requested operation.
- Default-ACL evidence distinguishes explicit global and per-schema rows, global or built-in privileges, and their additive combination for the exact creator and recipient. With blank creators, it inspects `CURRENT_USER`, so run it as the role that ran the setup. It reports configured defaults, not a live test of future object creation or inherited access.
- Membership evidence includes direct rows and grantors, ADMIN, indirect membership, and immediately inherited role usage. PostgreSQL 16–17 also report per-membership INHERIT and SET. Versions 14–15 report the member role's INHERIT attribute instead.
- FDW evidence includes extension/server presence, mapping presence, local foreign-table inventories, owners, column types, nullability, and local ACLs. It selects only mapping identifiers from `pg_user_mappings`, never `umoptions`. Remote usernames, passwords, connection options, TLS, remote authority, column mapping options, and import completeness are not verified.

There are no automatic PASS verdicts. Missing roles, columns, or named objects produce missing-status rows. An empty all-in-schema inventory reports no matching objects or a missing schema. Large objects expose explicit ACL evidence only, with effective-access columns null. CASCADE effects on unrelated grantees are not audited.

Run verification in the intended database, with the same `search_path` and selected PostgreSQL major version. The first query reports the connected database, inspecting role, and actual major. Catalog permissions or visibility can limit results. No Aurora runtime validation is implied. Use the same unchanged plan to generate both files.

## Coverage

The catalog supports upstream PostgreSQL majors **14, 15, 16, and 17**. It does not claim support for 18 or later. Aurora mode uses the selected upstream major's SQL grammar and displays managed-service restrictions. It does not certify every Aurora engine minor release or regional availability.

| Object level                 | Grantable permissions                                                         |
| ---------------------------- | ----------------------------------------------------------------------------- |
| Database                     | CONNECT, CREATE, TEMPORARY                                                    |
| Schema                       | USAGE, CREATE                                                                 |
| Table, view, foreign table   | SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER; MAINTAIN on 17 |
| Column                       | SELECT, INSERT, UPDATE, REFERENCES                                            |
| Sequence                     | USAGE, SELECT, UPDATE                                                         |
| Function, procedure, routine | EXECUTE                                                                       |
| Type, domain                 | USAGE                                                                         |
| Language                     | USAGE                                                                         |
| Foreign data wrapper         | USAGE                                                                         |
| Foreign server               | USAGE                                                                         |
| Tablespace                   | CREATE                                                                        |
| Large object                 | SELECT, UPDATE                                                                |
| Configuration parameter      | SET, ALTER SYSTEM on 15 and later                                             |

Each object category supports GRANT, REVOKE, ALL PRIVILEGES, grant options, grant-option-only revocation, and RESTRICT or CASCADE where the SQL grammar permits them. TEMPORARY is the canonical spelling of TEMP.

- Named objects are supported for every listed class. SQL `TABLE` syntax also covers views and foreign tables. Their actual capabilities depend on the relation kind and foreign server.
- `ALL ... IN SCHEMA` is offered only for tables, sequences, functions, procedures, and routines. It affects existing objects, not future ones.
- Column operations use one column set for each selected permission. Add another operation for a different column set.
- Routine overloads use one routine name and explicit input argument types per operation. Leave argument types blank for a zero-argument routine. Omit pure OUT arguments. Unusual signatures must be reviewed and adapted manually.
- Default privileges support future tables, sequences, routines, types including domains, and schemas. Defaults for schemas must be database-global, without `IN SCHEMA`.
- Routine defaults use `ON FUNCTIONS`, which includes both functions and procedures for all supported majors. Default privileges cannot separate functions from procedures.
- Multiple creator roles, recipient roles, and schema names are supported. Creators are optional. Without creators, `FOR ROLE` is omitted and defaults apply only to objects later created by the role that runs the script.

PostgreSQL predefined roles appear separately in **Membership**. The list follows the selected major. `pg_database_owner` is disabled because membership is implicit. Server-file and server-program roles are disabled for Aurora. Other Aurora built-in assignments require release-specific availability and grant authority. AWS-managed `rds*` and `aurora*` roles are not generated.

## Wizard access levels

| Level | Database | Schemas | Existing objects (`ALL ... IN SCHEMA`) | Default privileges (optional) |
| ----- | -------- | ------- | -------------------------------------- | ----------------------------- |
| Read-only | CONNECT | USAGE | SELECT on tables; SELECT, USAGE on sequences; EXECUTE on functions | same, plus USAGE on types (on by default) |
| Read-write | CONNECT | USAGE | Read-only plus INSERT, UPDATE, DELETE, TRUNCATE on tables | same (on by default) |
| Execute (functions) | CONNECT | USAGE | EXECUTE on routines | EXECUTE on functions (on by default) |
| **Developer / create objects** (new) | CONNECT, TEMPORARY | USAGE, CREATE | none | read-write on tables, SELECT + USAGE on sequences, EXECUTE, type USAGE (off by default) |
| Owner | ALL PRIVILEGES | ALL PRIVILEGES | ALL PRIVILEGES on tables, sequences, routines | ALL PRIVILEGES (off by default); optional `ALTER SCHEMA ... OWNER TO` |
| **Shared owner group** (new) | CONNECT, to the group | USAGE, CREATE, to the group | moves the current owner(s)' objects to the group (optional, on by default): chosen schemas object by object, or `REASSIGN OWNED BY` for everything | ALL PRIVILEGES for the group on tables, sequences, routines, types (off by default) |
| **Groups only (no direct grants)** (new) | none | none | none | none |
| Custom | ticked | ticked | ticked table / sequence / routine privileges | the same object privileges |

Developer lets the role create tables, views and functions in the schemas, which it then owns, and create temporary tables. It does not read tables other roles created. Tick default privileges, or add the role to a read-write group in step 3, for that. Owner's schema takeover needs the role running the script to be a member of the new owner; on RDS and Aurora, GRANT the role to your admin user first. Objects inside the schema keep their owners.

Shared owner group is for several logins that must ALTER and DROP the same objects, for example objects owned by `abc` that `xyz` has to manage. It creates a NOLOGIN group (a name you choose, such as `app_owner`), makes the step 1 role and the extra logins members (`WITH INHERIT TRUE, SET TRUE` on PostgreSQL 16 and later, a plain GRANT on 14 and 15), and moves the objects. **Move** has two choices: **Chosen schemas** (default) changes the owner of tables, views, materialized views, sequences, functions, procedures, types, domains and the schema itself in the schemas you list, one object at a time, built from the catalog when the script runs and skipping extension members; **Everything** runs `REASSIGN OWNED BY <current owners> TO <group>`, which moves every object the old owner owns in the connected database (all schemas) plus any database or tablespace it owns. Neither moves privileges. Both run per database. The script also lists what the old owner owns by schema and type first, sets a 5 second `lock_timeout` for the transaction, and prints a WARNING for each SECURITY DEFINER function and row level security table that changes owner. Run `SET ROLE <group>;` before CREATE so new objects are owned by the group; objects created without it stay owned by the login. On RDS and Aurora the user running the script must be a member of the current owner role(s), because `rds_superuser` is not a superuser.

**Groups only (no direct grants)** creates the step 1 role (a new login gets its password, a new group is NOLOGIN, an existing role is only checked) and adds it to the groups you list in step 3. It grants nothing on any database, schema or object, so step 2 asks for no database or schemas, and the role gets its access only through those groups. Step 3 needs at least one group. Untick **Create a listed group if it does not exist yet** so the script stops if a group is missing, instead of creating it. See [EXAMPLES.md](EXAMPLES.md) for a new login added to an existing role.

**Undo.** The Review step has a **Script | Undo** tab pair. Undo has its own Copy and Download and reverses each step, last step first: objects move back to the first listed owner, memberships, default privileges and grants are revoked, and roles the script may have created are dropped only if they own nothing. It cannot know what existed before the script ran, so a grant that was already there is revoked too.

**Remove a login.** Step 1 has a fourth choice, **Remove a login**: pick the login, who takes over its objects (for example `app_owner`) and the databases to clean up. Steps 2 and 3 are skipped. The script (run it with psql) has one section per database that warns about active sessions (`pg_stat_activity`), revokes the login's memberships and privileges, moves everything it owns to the new owner (`REASSIGN OWNED`), and clears what is left with `DROP OWNED BY`; then one `DROP ROLE` at the end, because roles are cluster-wide. On RDS and Aurora the admin must be a member of the login. It cannot be undone by script. See [EXAMPLES.md](EXAMPLES.md).

## Access profiles (full builder)

- **Reader** grants database CONNECT and schema USAGE, plus, on existing objects and as future defaults in the selected schemas:
  - SELECT on tables, views, and foreign tables
  - SELECT and USAGE on sequences
  - EXECUTE on functions. Existing grants use `ALL FUNCTIONS` (not procedures). Defaults use `ON FUNCTIONS`, which PostgreSQL also applies to future procedures.
  - USAGE on types, as a future default only. PostgreSQL has no `GRANT ... ON ALL TYPES IN SCHEMA`, so add a named type grant for existing types.
- **Read + write** includes everything in Reader, plus INSERT, UPDATE, DELETE, and TRUNCATE on tables. It does not add sequence UPDATE/setval or schema CREATE.
- **Routine executor** grants database CONNECT, schema USAGE, and EXECUTE on all existing and future routines in the selected schemas. Use named routines in **Grants** instead if not every routine is suitable.

Sequence USAGE allows `nextval`, which increments sequences. EXECUTE on all functions in a schema includes functions that write data or run as SECURITY DEFINER. Use **Grants** with named objects if that is too broad.

The setup creates a NOLOGIN group with conservative attributes. On reruns it rejects an existing LOGIN, SUPERUSER, CREATEDB, CREATEROLE, REPLICATION, BYPASSRLS, or NOINHERIT group. It does not silently convert existing roles. Compatible existing groups may still own objects or have extra permissions and memberships. The script adds access without resetting these.

Listed creator roles and member users must already exist. Leave creators blank to cover only objects created by the role that runs the script. Access setup never creates logins or takes passwords; use **Create role** with **WITH LOGIN** for that. On PostgreSQL 16–17, setup grants membership with `ADMIN FALSE, INHERIT TRUE, SET FALSE`. On 14–15, automatic inheritance follows the member role's INHERIT attribute, and membership allows SET ROLE. The setup does not change user-wide attributes on those versions.

## Security boundaries

Roles and memberships are cluster-wide. Most object grants and all default privileges are database-specific. Database and tablespace grants name cluster objects. Run each script in its intended database and repeat database-local configuration for other databases.

Defaults follow the role actually creating an object, not merely its schema owner or a role it belongs to. Configure every creator or use `SET ROLE` consistently during deployment. Blank creators configure only the role that runs the script, not other owner or creator roles.

Per-schema defaults add to global defaults. A per-schema REVOKE cannot cancel global grants or built-in PUBLIC permissions. PostgreSQL normally grants PUBLIC EXECUTE on new routines and PUBLIC USAGE on new types. Restricting that access needs a global default REVOKE for each creator and separate revokes on existing objects. Revocation can break dependent applications.

Privileges are additive through PUBLIC, direct grants, memberships, and ownership. A role named reader is not a read-only guarantee. RLS, views, SECURITY DEFINER routines, existing grants, and other memberships can change effective access. The tool does not edit RLS policies, privileged role attributes, AWS IAM, parameter groups, or host configuration. Ownership changes only where you explicitly choose them: the Owner level schema takeover, the Shared owner group move, and the Remove a login takeover.

Aurora `rds_superuser` is not a PostgreSQL superuser. Managed host operations, tablespaces, extensions, language support, and parameter changes have AWS restrictions. In particular, normal `ALTER SYSTEM` administration is replaced by managed parameter groups. A syntactically valid GRANT is not evidence that AWS permits the operation.

Names are entered without SQL quoting and quoted by the generator. Lists use commas or newlines. Qualified objects use `schema.name`. Names containing literal dots or list delimiters cannot be represented by these controls. Internal double quotes are escaped, control characters and names longer than 63 UTF-8 bytes are rejected, and SQL-like name text remains a quoted identifier. Routine argument types use a restricted grammar rather than raw SQL. No free-form SQL editor is exposed.

Generated scripts use a transaction, with no automatic execution. Transactions do not convert PostgreSQL's partial-grant warnings into errors. Scripts are additive except where you explicitly select REVOKE, use the Undo tab, or choose Remove a login. CASCADE can affect other users' dependent grants. `DROP ROLE` and `DROP OWNED BY` are generated only by Remove a login, which warns about active sessions first and cannot be undone by script. Ownership changes only in the Owner level schema takeover, the Shared owner group move, and the Remove a login takeover, each of which you select explicitly.

## Test

Node.js 22 or later runs the dependency-free generator tests:

```sh
npm test
```

The local integration test creates a uniquely named disposable database and roles, executes generated SQL, asserts effective access, and cleans up its own objects. It requires a local PostgreSQL 17 superuser. It refuses nonlocal hosts. Do not point it at a production server.

```sh
PGHOST=/tmp PGPORT=5544 PGUSER=postgres npm run test:postgres
```

The browser suite uses `puppeteer-core` and a local Chrome or Chromium executable. Install the test-only dependency without changing the app:

```sh
npm install --no-save --package-lock=false puppeteer-core
python3 -m http.server 8086 --bind 127.0.0.1
# In a second terminal:
SITE_URL=http://127.0.0.1:8086/ CHROME_BIN=/usr/bin/google-chrome npm run test:ui
```

Set `ARTIFACTS` to change the screenshot and download output directory. The default is `/workspace/pg-role-grantor-artifacts`. The browser suite verifies the actual clipboard, downloaded bytes, offline reload, the operation dropdown, the Grants toggle, placeholders, keyboard controls, validation, and both responsive layouts. It also rejects unexpected external HTTP requests and browser errors.

**Role wizard tests (v11, shared owner group in v12, safe move / undo / remove a login in v13).** `npm test` also runs `tests/wizard.test.js`: the investigation cases (Create role WITH LOGIN plus Access setup with the same name, the reverse order, NOLOGIN plus LOGIN with the same name, and a member created later in the plan), every wizard level, run order, clashes and input checks. The live suite runs every main wizard path on a fresh database and again as a rerun, checks the real privileges, runs the read-only verification SQL, and confirms the clash cases never reach the server. It works on PostgreSQL 14–17:

```sh
PGHOST=/tmp PGPORT=5544 PGUSER=postgres npm run test:wizard-postgres
PGHOST=/tmp PGPORT=5544 npm run test:shared-owner-postgres
PGHOST=/tmp PGPORT=5544 npm run test:v13-postgres
SITE_URL=http://127.0.0.1:8086/ CHROME_BIN=/usr/bin/google-chrome npm run test:wizard-ui
```

The older browser suites open the full builder through `#more`. GitHub Actions (`.github/workflows/ci.yml`) runs `npm test`, the live wizard, shared-owner and v13 (safe move, undo, remove a login) suites on PostgreSQL 14, 16 and 17 (plus `tests/postgres.js` on 17), and all seven browser suites on every pull request and push to `main`.

Verified in the v13 build (2026-12-07): 109 generator, password, review and wizard tests; 60 live wizard, 30 (PostgreSQL 14.25) or 31 (16.16, 17.12) shared-owner and 47 v13 checks (safe move fresh and rerun, ALTER / DROP / CREATE as the second login, undo, Everything mode, remove a login across two databases) on each of PostgreSQL 14.25, 16.16 and 17.12 (embedded-postgres); 106 + 151 PostgreSQL 17 integration checks and 52 + 41 FDW checks; and 132 wizard, 79 general, 38 layout, 87 review, 149 reset, 201 checkbox and 27 FDW browser checks on Chrome 156.0.8078.47. No Aurora cluster was used.

Earlier, verified in the v12 build (2026-12-04): 106 generator, password, review and wizard tests; 60 live wizard checks and 30 (PostgreSQL 14.25) or 31 (16.16, 17.12) live shared-owner checks on each of PostgreSQL 14.25, 16.16 and 17.12 (embedded-postgres); 106 + 151 PostgreSQL 17 integration checks and 52 + 41 FDW checks; and 83 wizard, 79 general, 38 layout, 87 review, 149 reset, 201 checkbox and 27 FDW browser checks on Chrome 156.0.8078.47. No Aurora cluster was used. The RDS-like check uses a non-superuser CREATEROLE admin on a local server.

Earlier, verified in the v11 build (2026-12-04): 103 generator, password, review and wizard tests; 60 live wizard checks on each of PostgreSQL 14.25, 16.16 and 17.12 (embedded-postgres); 106 + 151 PostgreSQL 17 integration checks and 52 + 41 FDW checks; and 61 wizard, 79 general, 38 layout, 87 review, 149 reset, 201 checkbox and 27 FDW browser checks on Chrome 156.0.8078.47. No Aurora cluster was used.

Earlier, verified in v8 (2026-11-11): 89 generator, password, and review tests, and 79 general browser checks, 27 FDW browser checks, 149 reset browser checks, 201 checkbox browser checks, and 87 summary and verification browser checks on Chrome **156.0.8078.47**. The generated LOGIN SQL was syntax-checked with the PostgreSQL 17 parser (libpg-query) using fixed fixture passwords. The PostgreSQL integration suites do not yet cover WITH LOGIN and were not rerun in this build, because no local PostgreSQL server was available. They last passed on PostgreSQL **17.5** before the v7 change. Majors 14–16 have catalog and generator tests, not live-engine tests. No Aurora cluster was used.

Run the reset browser suite against the same local server:

```sh
SITE_URL=http://127.0.0.1:8086/ CHROME_BIN=/usr/bin/google-chrome npm run test:reset-ui
```

It checks every operation and both Grants sides, preserved drafts and queued SQL, version-aware defaults, FDW rows and modes, validation cleanup, keyboard activation and focus, Clear plan cancellation and confirmation, and mobile width. Set `SITE_URL` to the deployed HTTPS URL to run browser checks against the public site.

Run the multi-selection browser suite with the same server and test dependency:

```sh
SITE_URL=http://127.0.0.1:8086/ CHROME_BIN=/usr/bin/google-chrome npm run test:checkbox-ui
```

It checks multi-type, multi-permission, and multi-role SQL, the More disclosure, exclusive single-type kinds, Existing / Future drafts, Select all and Clear all, ALL PRIVILEGES exclusivity, empty-choice validation, version and platform restrictions, Reset form, preserved queued SQL and other drafts, keyboard controls, offline generation, and desktop and mobile layouts.

Run the summary and verification browser suite with the same server:

```sh
SITE_URL=http://127.0.0.1:8086/ CHROME_BIN=/usr/bin/google-chrome npm run test:review-ui
```

This suite checks every operation, the expandable script plan, blank-creator wording, the Verification SQL disclosure, actual clipboard and downloaded bytes, draft preservation, reset, version restrictions, keyboard controls, mobile layout, and offline generation. The local PostgreSQL suites also execute the generated inspection queries in read-only transactions before and after permission changes.

Run the simplified-layout suite (Advanced options, **?** hints, FDW steps) with the same server:

```sh
SITE_URL=http://127.0.0.1:8086/ CHROME_BIN=/usr/bin/google-chrome npm run test:simplify-ui
```

## Test native FDW setup

The FDW suite creates and destroys its own temporary local PostgreSQL cluster. It needs PostgreSQL 17 server binaries with `postgres_fdw` installed, plus `psql` in PATH. Run it as a non-root OS user:

```sh
PG_BIN=/path/to/postgresql/bin npm run test:fdw
```

It creates two disposable databases, ephemeral SCRAM credentials, and loopback-only connections. It tests full import, LIMIT TO, EXCEPT, manual definitions, real reads and writes through distinct local sessions, remote authorization failures, the group-mapping caveat, quote escaping, guards, scoped grants, and collision rollback. Credentials never enter source files, screenshots, or exported examples. The temporary cluster is removed afterward. No external database is contacted. Live TLS certificate verification and Aurora are not tested.

With the local site server and test-only Puppeteer dependency available, run:

```sh
SITE_URL=http://127.0.0.1:8086/ CHROME_BIN=/usr/bin/google-chrome npm run test:fdw-ui
```

This suite checks mapping and column rows, mode selection, duplicate mapping validation, downloaded SQL, mobile labels and width, and FDW generation after an offline reload.

## Host as a static site

The public site is [manideepgrandhi.github.io/pg-role-grantor](https://manideepgrandhi.github.io/pg-role-grantor/).

Publish these static files to any HTTPS static host. GitHub Pages can serve the repository root from the `main` branch with `.nojekyll`. No build command or environment variables are needed. Relative module and asset paths support a project subpath such as `/pg-role-grantor/`.

Publishing is a separate action from generating SQL. A local build does not prove a public site is deployed. Verify the live URL and browser behavior after deployment. When releasing changed application files, bump the service-worker cache version in `sw.js`.

## Changelog

See also the [What's new page](https://manideepgrandhi.github.io/pg-role-grantor/whats-new.html).

- **v15** (2026-12-19) **Preflight SQL** with PASS / WARN / FAIL verdicts to run before setup (connected database and version, running role authority, roles/schemas/databases the plan depends on, PUBLIC exposure), **verification verdicts** on every evidence row (PASS / FAIL, WARN when direct ACLs match but effective access differs), and **plan files & templates**: download/import a password-free plan JSON for review or reuse, and save named templates in this browser only on explicit Save. Service-worker cache `pg-role-grantor-v15`.
- **v14** (2026-12-19) New **Groups only (no direct grants)** wizard level: create or check a role and add it to existing groups, with no direct database, schema, or object grants. Release fixes: the offline service worker now caches every script the page imports (`src/offboard.js` and `src/ownership.js` were missing, so offline use was broken), the cache version is bumped, What's new and this changelog cover v11-v14 with release dates, the security-boundaries section matches the Shared owner and Remove a login behaviour, an MIT `LICENSE` is included, and `package.json` version matches the site version. A release test now checks that the service worker caches every file in `src/` and that the version is consistent across `sw.js`, `package.json`, this changelog, and What's new. Service-worker cache `pg-role-grantor-v14`.
- **v13** (2026-12-07) Shared owner group: new **Move** choice (**Chosen schemas** per object, or **Everything** with `REASSIGN OWNED`), with a pre-check, 5 second lock timeout and SECURITY DEFINER / RLS warnings. Review has **Script | Undo** tabs. Step 1 has **Remove a login** (per database, then `DROP ROLE`). Cache `pg-role-grantor-v13`.
- **v12** (2026-12-05) New **Shared owner group** level in the wizard, for several logins that must ALTER and DROP the same objects (for example objects owned by `abc` that `xyz` has to manage). It creates a NOLOGIN owner group, makes the step 1 role and the extra logins members, and by default moves the current owner's objects with `REASSIGN OWNED BY ... TO` the group (untick it to only create the group). `REASSIGN OWNED` runs per database, moves every object the old owner owns in the connected database, and does not move privileges. The generated SQL starts with an RDS / Aurora warning (the admin must be a member of the current owner role) and a `SET ROLE` note. Optional default privileges for the group. New live test on PostgreSQL 14, 16 and 17, wired into CI. Service-worker cache `pg-role-grantor-v12`.
- **v11** (2026-12-04) Four-step role wizard (Who, What access, Add to groups, Review) replaces Create role, Access setup and Membership as the main flow. Grants go straight to the role from step 1, so creating a login and giving it access in one run no longer fails with "Existing group role has incompatible attributes". A plan-level clash check stops one name being both a LOGIN role and a NOLOGIN group, in the wizard and the full builder. Every script now runs roles first, then access, then memberships, which also fixes an access setup whose member was created later in the plan. New **Developer / create objects** level: CONNECT and TEMPORARY on the database, USAGE and CREATE on the schemas, optional default privileges. Owner level with optional schema takeover, and Custom level. Light / dark / auto theme on the shared `mg-theme` key. The previous builder is unchanged under **More**. GitHub Actions CI. Service-worker cache `pg-role-grantor-v11`.

- **v10** (2026-11-19) Simpler UI, nothing removed: **Operation** comes first, then the engine and version. Rarely used settings moved into collapsed **Advanced options** with an "(N set)" count (future-object creators, grant and revoke options, membership options, FDW TLS). Field hints sit behind a **?** button. FDW setup is split into three numbered steps. The generated SQL is unchanged. Service-worker cache `pg-role-grantor-v10`.
- **v9** (2026-11-12) Footer adds a **More tools** list of the other live sites (home, DB Cheat Sheet, pg-commands, Paisa Diary, Office Days, and the three RDS compliance What's new pages). Generator behaviour is unchanged. Service-worker cache `pg-role-grantor-v9`.
- **v8** (2026-11-11) **Create role** adds an optional **WITH LOGIN** checkbox. Checking it shows a visible Password field with a 16-character random password from `crypto.getRandomValues` (unbiased, letters, digits, `!@#$%^&*_-`), editable, with **Regenerate**. The SQL becomes `CREATE ROLE ... LOGIN PASSWORD ...` with the same conservative attributes. Reruns leave an existing compatible LOGIN role and its password unchanged, and reject NOLOGIN or elevated roles. The password stays in memory only. It appears in the setup SQL, with a header warning, but never in the plan, review, or verification SQL. Default Create role, Access setup, and FDW are unchanged. Service-worker cache `pg-role-grantor-v8`.
- **v7** (2026-11-11) Simpler UI: one **Operation** dropdown replaces the tabs, engine and version sit on one line, and the intro and badges are gone. **Grants** merges object grants and defaults with an Existing / Future toggle and multi-select object types (one statement per type, unsupported permissions skipped). Script plan and Permission summary are one expandable list. Verification SQL moved into its own disclosure. Future object creators are optional: blank omits `FOR ROLE`. Optional fields start blank with placeholders. Reader now adds sequence SELECT + USAGE, function EXECUTE, and future type USAGE. Writer adds TRUNCATE. Service-worker cache `pg-role-grantor-v7`.

## License

MIT. See [LICENSE](LICENSE).

## References

Run `npm run examples` to regenerate the standalone SQL examples from `examples/generate.js`. The test suite checks them against the current generator.

The checked-in [versioned catalog evidence](docs/catalog-evidence.json) records the official synopsis for each supported major. [Design choices](docs/architecture.md) describe the stateless operation plan. [Examples](EXAMPLES.md) show common workflows.

- [PostgreSQL 14 GRANT](https://www.postgresql.org/docs/14/sql-grant.html), [15 GRANT](https://www.postgresql.org/docs/15/sql-grant.html), [16 GRANT](https://www.postgresql.org/docs/16/sql-grant.html), [17 GRANT](https://www.postgresql.org/docs/17/sql-grant.html)
- [PostgreSQL default privileges](https://www.postgresql.org/docs/17/sql-alterdefaultprivileges.html)
- [PostgreSQL REVOKE](https://www.postgresql.org/docs/17/sql-revoke.html)
- [PostgreSQL predefined roles](https://www.postgresql.org/docs/17/predefined-roles.html)
- [Aurora role restrictions](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Appendix.PostgreSQL.CommonDBATasks.Roles.rds_superuser.html)
