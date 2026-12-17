import test from "node:test";
import assert from "node:assert/strict";
import { generate, generateUndo, checkClashes } from "../src/generator.js";
import { generateVerification } from "../src/verification.js";
import { summarize } from "../src/plan-review.js";
import { expandRole, levelGrants, LEVELS } from "../src/wizard-plan.js";
const ctx = { platform: "postgres", version: 17 };
const sql = (ops, c = ctx) => generate(c, ops).sql;
const role = (extra) => ({
  kind: "role",
  who: "login",
  name: "app_user",
  password: "Secret_123",
  level: "read",
  database: "appdb",
  schemas: ["sales"],
  defaults: false,
  ...extra,
});
const profile = (extra) => ({
  kind: "profile",
  profile: "writer",
  group: "app_rw",
  database: "appdb",
  schemas: ["sales"],
  ...extra,
});
const loginOp = (name) => ({
  kind: "group",
  group: name,
  login: true,
  password: "x",
});
const CLASH =
  /"app_rw" is a LOGIN role in step 1 and a NOLOGIN group in step 2\. A role cannot be both\. Use a different name for one of them\./;
const before = (text, a, b) => {
  assert.ok(text.includes(a), `missing ${a}`);
  assert.ok(text.includes(b), `missing ${b}`);
  assert.ok(text.indexOf(a) < text.indexOf(b), `${a} should come before ${b}`);
};

// The bug cases from the investigation (case numbers match the report).
test("case 2: Create role WITH LOGIN + Access setup with the same name is a clear clash, not a run-time error", () => {
  assert.throws(() => sql([loginOp("app_rw"), profile()]), CLASH);
});
test("case 4: Access setup then Create role WITH LOGIN with the same name is a clash", () => {
  assert.throws(
    () => sql([profile(), loginOp("app_rw")]),
    /"app_rw" is a NOLOGIN group in step 1 and a LOGIN role in step 2/,
  );
});
test("case 5: Create role NOLOGIN and Create role WITH LOGIN with the same name is a clash", () => {
  assert.throws(
    () => sql([{ kind: "group", group: "app_rw" }, loginOp("app_rw")]),
    /"app_rw" is a NOLOGIN group in step 1 and a LOGIN role in step 2/,
  );
});
test("case 7: a member created later in the plan is created before the access setup checks it", () => {
  const text = sql([profile({ members: ["app_user"] }), loginOp("app_user")]);
  before(text, 'CREATE ROLE "app_user" LOGIN', "Required role does not exist");
  before(text, 'CREATE ROLE "app_user" LOGIN', 'GRANT "app_rw" TO "app_user"');
  assert.match(text, /-- Run order: roles are created or checked first/);
});
test("cases 1, 3 and 6 keep working: same-name NOLOGIN group, login member, membership step", () => {
  const one = sql([{ kind: "group", group: "app_rw" }, profile()]);
  assert.equal(one.match(/CREATE ROLE "app_rw" NOLOGIN/g).length, 2);
  assert.doesNotMatch(one, /Run order/);
  const three = sql([loginOp("app_user"), profile({ members: ["app_user"] })]);
  before(three, 'CREATE ROLE "app_user" LOGIN', 'GRANT "app_rw" TO "app_user"');
  const six = sql([
    { kind: "group", group: "app_rw" },
    profile(),
    { kind: "membership", roles: ["app_rw"], members: ["postgres"] },
  ]);
  assert.match(six, /GRANT "app_rw" TO "postgres"/);
});
test("a plan without role steps is byte-for-byte unchanged in order", () => {
  const ops = [
    {
      kind: "object",
      object: "schema",
      targets: "s",
      privileges: ["USAGE"],
      grantees: "a",
    },
    {
      kind: "object",
      object: "database",
      targets: "d",
      privileges: ["CONNECT"],
      grantees: "a",
    },
  ];
  const text = sql(ops);
  before(text, 'ON SCHEMA "s"', 'ON DATABASE "d"');
  assert.doesNotMatch(text, /Run order/);
});

// The wizard's role operation.
test("wizard: new login + Developer grants straight to the login in one run", () => {
  const text = sql([role({ level: "developer" })]);
  assert.match(
    text,
    /CREATE ROLE "app_user" LOGIN PASSWORD E'Secret_123' NOSUPERUSER/,
  );
  assert.match(
    text,
    /RAISE EXCEPTION 'Existing login role has incompatible attributes'/,
  );
  assert.doesNotMatch(text, /Existing group role/);
  assert.match(
    text,
    /GRANT CONNECT, TEMPORARY ON DATABASE "appdb" TO "app_user";/,
  );
  assert.match(text, /GRANT USAGE, CREATE ON SCHEMA "sales" TO "app_user";/);
  assert.doesNotMatch(text, /ALL TABLES|ALTER DEFAULT/);
  assert.match(text, /-- WARNING: This script contains a login password/);
  assert.match(
    text,
    /-- Developer: CREATE on a schema lets the role create objects/,
  );
  before(text, "CREATE ROLE", "GRANT CONNECT");
});
test("wizard: Developer default privileges are optional and follow the chosen types and creators", () => {
  const text = sql([
    role({
      level: "developer",
      defaults: true,
      creators: ["app_owner"],
      defaultTypes: ["table", "sequence"],
    }),
  ]);
  assert.match(
    text,
    /ALTER DEFAULT PRIVILEGES FOR ROLE "app_owner" IN SCHEMA "sales"\n  GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO "app_user";/,
  );
  assert.match(text, /GRANT SELECT, USAGE ON SEQUENCES TO "app_user";/);
  assert.doesNotMatch(text, /ON FUNCTIONS TO|ON TYPES TO/);
});
test("wizard presets: read, write, execute, owner and custom generate the documented grants", () => {
  const read = sql([
    role({ who: "group", password: undefined, name: "app_ro", defaults: true }),
  ]);
  assert.match(read, /CREATE ROLE "app_ro" NOLOGIN/);
  assert.match(
    read,
    /GRANT SELECT ON ALL TABLES IN SCHEMA "sales" TO "app_ro";/,
  );
  assert.match(
    read,
    /GRANT SELECT, USAGE ON ALL SEQUENCES IN SCHEMA "sales" TO "app_ro";/,
  );
  assert.match(
    read,
    /GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "sales" TO "app_ro";/,
  );
  assert.match(read, /GRANT USAGE ON TYPES TO "app_ro";/);
  assert.doesNotMatch(read, /INSERT/);
  const write = sql([role({ level: "write" })]);
  assert.match(
    write,
    /GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA "sales"/,
  );
  const exec = sql([
    role({
      who: "existing",
      password: undefined,
      level: "execute",
      defaults: true,
    }),
  ]);
  assert.match(exec, /RAISE EXCEPTION 'Required role does not exist'/);
  assert.doesNotMatch(exec, /CREATE ROLE/);
  assert.match(
    exec,
    /GRANT EXECUTE ON ALL ROUTINES IN SCHEMA "sales" TO "app_user";/,
  );
  assert.match(exec, /GRANT EXECUTE ON FUNCTIONS TO "app_user";/);
  assert.doesNotMatch(exec, /ON ALL TABLES/);
  const owner = sql([role({ level: "owner", ownSchema: true })]);
  assert.match(owner, /GRANT ALL PRIVILEGES ON DATABASE "appdb"/);
  assert.match(owner, /GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA "sales"/);
  assert.match(owner, /ALTER SCHEMA "sales" OWNER TO "app_user";/);
  assert.match(
    owner,
    /ALTER SCHEMA \.\.\. OWNER TO needs the role running the script/,
  );
  assert.doesNotMatch(sql([role({ level: "owner" })]), /OWNER TO "app_user"/);
  const custom = sql([
    role({
      level: "custom",
      custom: { schema: ["USAGE"], table: ["SELECT", "REFERENCES"] },
    }),
  ]);
  assert.match(custom, /GRANT USAGE ON SCHEMA "sales"/);
  assert.match(
    custom,
    /GRANT SELECT, REFERENCES ON ALL TABLES IN SCHEMA "sales"/,
  );
  assert.doesNotMatch(custom, /ON DATABASE/);
  assert.deepEqual(Object.keys(LEVELS), [
    "read",
    "write",
    "execute",
    "developer",
    "owner",
    "shared",
    "groups",
    "custom",
  ]);
  assert.deepEqual(levelGrants("developer").database, ["CONNECT", "TEMPORARY"]);
  assert.deepEqual(levelGrants("developer").schema, ["USAGE", "CREATE"]);
});
test("wizard: groups are created first, joined last, with PG16+ membership options only on 16+", () => {
  const ops = [role({ level: "write", groups: ["app_rw", "app_readers"] })];
  const v17 = sql(ops);
  before(v17, 'CREATE ROLE "app_rw" NOLOGIN', "GRANT CONNECT");
  before(
    v17,
    "GRANT SELECT, INSERT",
    'GRANT "app_rw", "app_readers" TO "app_user" WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;',
  );
  const v14 = sql(ops, { platform: "postgres", version: 14 });
  assert.match(v14, /GRANT "app_rw", "app_readers" TO "app_user";/);
  const strict = sql([role({ groups: ["app_rw"], createGroups: false })]);
  assert.doesNotMatch(strict, /CREATE ROLE "app_rw"/);
  assert.equal(strict.match(/Required role does not exist/g).length, 1);
});
test("wizard: several roles run in fixed order: all roles, then all access, then all memberships", () => {
  const text = sql([
    role({ who: "group", password: undefined, name: "app_rw", level: "write" }),
    role({ level: "developer", groups: ["app_rw"] }),
  ]);
  before(text, 'CREATE ROLE "app_user" LOGIN', "GRANT SELECT, INSERT");
  before(
    text,
    'ON SCHEMA "sales" TO "app_user"',
    'GRANT "app_rw" TO "app_user"',
  );
  assert.match(text, /Run order: roles are created or checked first/);
});
test("wizard: clash between a login and a group of the same name, in any combination", () => {
  assert.throws(
    () =>
      sql([
        role({ name: "app_rw" }),
        role({ who: "group", password: undefined, name: "app_rw" }),
      ]),
    CLASH,
  );
  assert.throws(
    () => sql([loginOp("app_rw"), role({ groups: ["app_rw"] })]),
    CLASH,
  );
  assert.throws(() => sql([role({ name: "app_rw" }), profile()]), CLASH);
  assert.throws(
    () => checkClashes([role({ name: "app_rw" }), profile()]),
    CLASH,
  );
  // An existing role has no type to clash with.
  assert.doesNotThrow(() =>
    sql([
      role({ who: "existing", password: undefined, name: "app_rw" }),
      profile(),
    ]),
  );
});
test("wizard: input checks fail closed", () => {
  const bad = [
    [{ groups: ["app_user"] }, /cannot join itself/],
    [{ name: "pg_monitor" }, /does not start with pg_, rds or aurora/],
    [{ who: "group" }, /password is accepted only for a new login user/],
    [{ level: "custom", custom: {} }, /Tick at least one Custom privilege/],
    [
      { level: "custom", custom: { table: ["DROP"] } },
      /DROP is not a Custom table privilege/,
    ],
    [{ level: "superuser" }, /Invalid access level/],
    [{ who: "admin" }, /Invalid role type/],
    [{ schemas: [] }, /Enter at least one name/],
    [{ groups: ["rds_superuser"] }, /Membership under More/],
    [
      { defaults: true, defaultTypes: ["schema"] },
      /Invalid default-privilege object type/,
    ],
  ];
  for (const [extra, message] of bad)
    assert.throws(() => sql([role(extra)]), message);
});
test("wizard: verification and plan review understand role steps", () => {
  const ops = [
    role({
      who: "existing",
      password: undefined,
      level: "owner",
      ownSchema: true,
      groups: ["app_rw"],
    }),
  ];
  const v = generateVerification(ctx, ops).sql;
  assert.match(v, /ROLE_EXISTS/);
  assert.match(v, /requested_owner/);
  assert.doesNotMatch(v, /Secret_123/);
  const [summary] = summarize(ctx, ops);
  assert.equal(
    summary.title,
    "app_user (existing role): Owner on sales in appdb; joins app_rw",
  );
  assert.ok(
    summary.details.some((d) =>
      d.startsWith("Check that role app_user already exists"),
    ),
  );
  assert.ok(
    summary.details.some((d) =>
      d.startsWith("ALTER SCHEMA sales OWNER TO app_user"),
    ),
  );
  const login = generateVerification(ctx, [role({})]).sql;
  assert.doesNotMatch(login, /Secret_123/);
  assert.match(login, /Passwords are never read/);
  // Phases: 0 = the role, 1 = database, schema and three object grants.
  assert.equal(
    expandRole(ctx, role({}))
      .map((p) => p.phase)
      .join(""),
    "011111",
  );
});

// Shared owner group level.
const shared = (extra) =>
  role({
    who: "existing",
    password: undefined,
    name: "abc",
    level: "shared",
    schemas: ["app"],
    ownerGroup: "app_owner",
    sharers: ["xyz"],
    owners: ["abc"],
    move: "all",
    ...extra,
  });
test("shared owner group: group, memberships (16+ options), REASSIGN last, RDS warning on top", () => {
  const v16 = sql([shared({})]);
  assert.match(v16, /CREATE ROLE "app_owner" NOLOGIN/);
  assert.match(
    v16,
    /GRANT "app_owner" TO "abc", "xyz" WITH INHERIT TRUE, SET TRUE;/,
  );
  assert.match(v16, /REASSIGN OWNED BY "abc" TO "app_owner";/);
  assert.match(v16, /GRANT USAGE, CREATE ON SCHEMA "app" TO "app_owner";/);
  assert.doesNotMatch(v16, /ALTER DEFAULT/);
  before(v16, 'GRANT "app_owner" TO', "REASSIGN OWNED BY");
  before(
    v16,
    "RDS / Aurora: the user running this script must be a member of the current owner",
    "BEGIN;",
  );
  assert.match(v16, /-- Before CREATE, run SET ROLE app_owner;/);
  const v14 = sql([shared({})], { platform: "postgres", version: 14 });
  assert.match(v14, /GRANT "app_owner" TO "abc", "xyz";/);
  assert.doesNotMatch(v14, /WITH INHERIT/);
});
test("shared owner group: REASSIGN can be switched off, defaults are optional", () => {
  const off = sql([shared({ reassign: false, owners: [] })]);
  assert.doesNotMatch(off, /REASSIGN OWNED BY/);
  const defs = sql([shared({ defaults: true })]);
  assert.match(
    defs,
    /ALTER DEFAULT PRIVILEGES FOR ROLE "abc", "xyz" IN SCHEMA "app"\n {2}GRANT ALL PRIVILEGES ON TABLES TO "app_owner";/,
  );
});
test("shared owner group: clash check and input checks still apply", () => {
  assert.throws(
    () => sql([shared({}), loginOp("app_owner")]),
    /"app_owner" is a NOLOGIN group in step 1 and a LOGIN role in step 2/,
  );
  assert.throws(
    () => sql([shared({ sharers: ["app_owner"] })]),
    /cannot also be one of the logins/,
  );
  assert.throws(
    () => sql([shared({ ownerGroup: "abc" })]),
    /must differ from the step 1 role/,
  );
  assert.throws(() => sql([shared({ owners: [] })]), /Name the current owner/);
  assert.throws(
    () => sql([shared({ who: "group" })]),
    /needs a login or an existing role/,
  );
  assert.throws(
    () => sql([shared({ owners: ["app_owner"] })]),
    /cannot start from the owner group/,
  );
  assert.throws(
    () => sql([shared({ sharers: ["rds_superuser"] })]),
    /not pg_, rds or aurora/,
  );
});

// v13: safe move, undo, offboard.
test("move chosen schemas is the default: pre-check, lock timeout, catalog-driven ALTER OWNER, no REASSIGN", () => {
  const out = sql([shared({ move: undefined })]);
  assert.doesNotMatch(out, /REASSIGN OWNED BY "abc"/);
  assert.match(out, /SET LOCAL lock_timeout = '5s';/);
  assert.match(out, /-- Pre-check \(read-only\)/);
  assert.match(out, /ALTER %s %s OWNER TO %I/);
  assert.match(out, /d\.deptype = 'e'/);
  assert.match(out, /schema = ANY\(ARRAY\[E'app'\]::text\[\]\)/);
  assert.match(out, /RAISE WARNING 'SECURITY DEFINER/);
  before(out, "SET LOCAL lock_timeout", "DO $move$");
  before(out, 'GRANT "app_owner" TO', "DO $move$");
  const all = sql([shared({ move: "all" })]);
  assert.match(all, /REASSIGN OWNED BY "abc" TO "app_owner";/);
  assert.match(all, /SET LOCAL lock_timeout/);
  assert.throws(() => sql([shared({ move: "x" })]), /Invalid move choice/);
});
test("undo reverses the steps last first and drops roles only if empty", () => {
  const out = generateUndo(ctx, [
    shared({ defaults: true, move: "schemas" }),
  ]).sql;
  before(out, "Moved back", 'REVOKE "app_owner" FROM "abc", "xyz"');
  before(out, 'REVOKE "app_owner" FROM', "REVOKE CONNECT ON DATABASE");
  before(out, "REVOKE CONNECT ON DATABASE", "DROP ROLE");
  assert.match(out, /WHEN dependent_objects_still_exist/);
  assert.match(
    out,
    /ALTER DEFAULT PRIVILEGES FOR ROLE .* REVOKE ALL PRIVILEGES ON TABLES/s,
  );
  assert.doesNotMatch(out, /CREATE ROLE/);
  const everything = generateUndo(ctx, [shared({ move: "all" })]).sql;
  assert.match(everything, /REASSIGN OWNED BY "app_owner" TO "abc";/);
  const wiz = generateUndo(ctx, [role({})]).sql;
  assert.match(wiz, /DROP ROLE "app_user"/);
  assert.match(
    generateUndo(ctx, [offboard()]).sql,
    /cannot be undone by a script/,
  );
});
const offboard = (extra) => ({
  kind: "role",
  who: "remove",
  name: "leaver",
  takeover: "app_owner",
  databases: ["appdb", "otherdb"],
  ...extra,
});
test("remove a login: per database sections, DROP OWNED, DROP ROLE last", () => {
  const out = sql([offboard()]);
  before(out, '\\connect "appdb"', '\\connect "otherdb"');
  before(out, "pg_stat_activity", 'REASSIGN OWNED BY "leaver" TO "app_owner"');
  before(out, "REASSIGN OWNED BY", 'DROP OWNED BY "leaver"');
  before(out, '\\connect "otherdb"', 'DROP ROLE "leaver";');
  assert.equal(out.split('\nDROP ROLE "leaver";').length, 2);
  assert.match(out, /psql/);
  assert.throws(() => sql([offboard({ takeover: "leaver" })]), /must differ/);
  assert.throws(
    () => sql([offboard({ databases: [] })]),
    /Enter at least one name/,
  );
  assert.throws(() => sql([offboard(), role({})]), /its own script/);
  assert.throws(() => sql([offboard({ name: "pg_monitor" })]), /pg_/);
  assert.match(
    generateVerification(ctx, [offboard()]).sql,
    /role_still_exists/,
  );
});

// Groups only (no direct grants): create or check the role, then join groups.
const groupsOnly = (extra) => ({
  kind: "role",
  who: "login",
  name: "jane_app",
  password: "Example_Pw_123",
  level: "groups",
  database: "",
  schemas: [],
  defaults: true,
  groups: ["app_rw"],
  createGroups: false,
  ...extra,
});
const engines = [
  { platform: "postgres", version: 14 },
  { platform: "postgres", version: 15 },
  { platform: "postgres", version: 16 },
  { platform: "postgres", version: 17 },
  { platform: "aurora", version: 14 },
  { platform: "aurora", version: 16 },
  { platform: "aurora", version: 17 },
];
const noDirect = (text) => {
  assert.doesNotMatch(text, /ON DATABASE|ON SCHEMA|IN SCHEMA|DEFAULT PRIVILEGES/);
  assert.doesNotMatch(text.replaceAll("undefined_object", ""), /undefined/);
  assert.ok(!text.includes('""'), "no empty quoted names");
  assert.doesNotMatch(text.replaceAll("THEN NULL;", ""), /\bNULL\b/);
};
test("groups only: level is listed with plain help text", () => {
  assert.equal(LEVELS.groups.title, "Groups only (no direct grants)");
  assert.match(LEVELS.groups.help, /no extra direct grants/);
});
test("groups only: new login with password joins an existing role, no direct grants (PG 14-17, Aurora)", () => {
  for (const c of engines) {
    const ops = [groupsOnly()];
    const out = sql(ops, c);
    assert.match(out, /CREATE ROLE "jane_app" LOGIN PASSWORD E'Example_Pw_123'/);
    assert.match(out, /Required role does not exist/);
    assert.doesNotMatch(out, /CREATE ROLE "app_rw"/);
    assert.match(
      out,
      c.version >= 16
        ? /GRANT "app_rw" TO "jane_app" WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;/
        : /GRANT "app_rw" TO "jane_app";/,
    );
    before(out, 'CREATE ROLE "jane_app"', "Required role does not exist");
    before(out, "Required role does not exist", 'GRANT "app_rw" TO "jane_app"');
    noDirect(out);
    const parts = expandRole(c, ops[0]);
    assert.deepEqual(
      parts.map((p) => [p.phase, p.kind]),
      [
        [0, "group"],
        [0, "require"],
        [2, "membership"],
      ],
    );
    const back = generateUndo(c, ops).sql;
    assert.match(back, /REVOKE "app_rw" FROM "jane_app"/);
    assert.match(back, /DROP ROLE "jane_app";/);
    assert.doesNotMatch(back, /DROP ROLE "app_rw";/);
    before(back, 'REVOKE "app_rw" FROM "jane_app"', 'DROP ROLE "jane_app";');
    noDirect(back);
    const v = generateVerification(c, ops).sql;
    assert.match(v, /jane_app/);
    assert.match(v, /app_rw/);
    assert.doesNotMatch(v, /undefined|Example_Pw_123/);
    assert.doesNotMatch(v, /ON DATABASE|IN SCHEMA/);
  }
});
test("groups only: createGroups true creates a missing group, and Undo drops it", () => {
  const ops = [groupsOnly({ createGroups: true, groups: ["app_rw", "app_readers"] })];
  const out = sql(ops);
  assert.match(out, /CREATE ROLE "app_rw" NOLOGIN NOSUPERUSER/);
  assert.match(out, /CREATE ROLE "app_readers" NOLOGIN NOSUPERUSER/);
  assert.match(out, /GRANT "app_rw", "app_readers" TO "jane_app"/);
  noDirect(out);
  const back = generateUndo(ctx, ops).sql;
  assert.match(back, /DROP ROLE "app_rw";/);
  assert.match(back, /DROP ROLE "app_readers";/);
});
test("groups only: new group (NOLOGIN) and existing role in step 1", () => {
  const g = sql([
    groupsOnly({ who: "group", name: "report_team", password: undefined }),
  ]);
  assert.match(g, /CREATE ROLE "report_team" NOLOGIN NOSUPERUSER/);
  assert.doesNotMatch(g, /LOGIN PASSWORD/);
  assert.match(g, /GRANT "app_rw" TO "report_team"/);
  noDirect(g);
  const e = sql([groupsOnly({ who: "existing", password: undefined })]);
  assert.doesNotMatch(e, /CREATE ROLE/);
  assert.equal(e.split("Required role does not exist").length, 3);
  assert.match(e, /GRANT "app_rw" TO "jane_app"/);
  noDirect(e);
  const back = generateUndo(ctx, [
    groupsOnly({ who: "existing", password: undefined }),
  ]).sql;
  assert.match(back, /REVOKE "app_rw" FROM "jane_app"/);
  assert.doesNotMatch(back, /DROP ROLE/);
});
test("groups only: input checks and review title", () => {
  assert.throws(() => sql([groupsOnly({ groups: [] })]), /at least one group/);
  assert.throws(
    () => sql([groupsOnly({ groups: ["jane_app"] })]),
    /cannot join itself/,
  );
  assert.throws(
    () => sql([groupsOnly({ groups: ["pg_read_all_data"] })]),
    /your own NOLOGIN groups/,
  );
  assert.throws(
    () => sql([groupsOnly({ who: "existing", password: "x" })]),
    /password/,
  );
  assert.match(
    JSON.stringify(summarize(ctx, [groupsOnly()])),
    /jane_app \(new login user\): Groups only \(no direct grants\); joins app_rw/,
  );
  assert.doesNotMatch(JSON.stringify(summarize(ctx, [groupsOnly()])), /on  in|schemas/);
});
test("groups only: mixed with another role in the same script keeps run order", () => {
  const ops = [
    groupsOnly(),
    role({ who: "group", name: "app_rw", password: undefined, level: "write", groups: [] }),
  ];
  const out = sql(ops);
  before(out, 'CREATE ROLE "jane_app"', 'GRANT SELECT, INSERT');
  before(out, 'GRANT SELECT, INSERT', 'GRANT "app_rw" TO "jane_app"');
});
