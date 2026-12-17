// Live PostgreSQL checks for the role wizard and the run-order / clash fixes.
// Runs each main path on a fresh database and again as a rerun, then checks
// the real privileges. Works on PostgreSQL 14-17 (the server's major is used).
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { generate, generateUndo, identifier as q } from "../src/generator.js";
import { generateVerification } from "../src/verification.js";
const host = process.env.PGHOST || "/tmp",
  port = process.env.PGPORT || "5544",
  user = process.env.PGUSER || "postgres";
if (!["/tmp", "localhost", "127.0.0.1"].includes(host))
  throw Error(
    "Integration tests only run against a local, disposable PostgreSQL server.",
  );
const tag = `pgw_${process.pid}`,
  db = `${tag}_appdb`,
  login = `${tag}_app_user`,
  group = `${tag}_app_rw`,
  readers = `${tag}_app_readers`,
  jane = `${tag}_jane_app`,
  team = `${tag}_report_team`,
  oldlogin = `${tag}_old_login`,
  owner = `${tag}_app_owner`;
const roles = [login, group, readers, owner, jane, team, oldlogin];
let checks = 0,
  created = false;
function psql(sql, database = db) {
  return spawnSync(
    "psql",
    [
      "-X",
      "-h",
      host,
      "-p",
      port,
      "-U",
      user,
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
      "-At",
    ],
    { input: sql, encoding: "utf8" },
  );
}
function run(sql, database = db) {
  const r = psql(sql, database);
  if (r.status !== 0) throw Error(r.stderr + "\n" + sql);
  return r.stdout.trim().split("\n").pop();
}
const check = (actual, expected, label) => {
  assert.equal(actual, expected, label);
  checks++;
};
function reset() {
  run(
    `DROP TABLE IF EXISTS sales.t_dev; ALTER SCHEMA sales OWNER TO ${q(user)};`,
  );
  for (const r of roles)
    for (const d of [db, "postgres"])
      run(
        `DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = '${r}') THEN EXECUTE 'DROP OWNED BY ${q(r).replaceAll("'", "''")}'; END IF; END $$;`,
        d,
      );
  for (const r of roles) run(`DROP ROLE IF EXISTS ${q(r)};`, "postgres");
}
let ctx;
// Fresh run, rerun, then each [label, query, expected] check.
function scenario(name, ops, expectations, pre = "") {
  reset();
  if (pre) run(pre);
  const { sql } = generate(ctx, ops);
  for (const pass of ["fresh", "rerun"]) {
    const r = psql(sql);
    assert.equal(r.status, 0, `${name} (${pass}): ${r.stderr}`);
    checks++;
  }
  for (const [label, query, expected] of expectations)
    check(run(query), expected, `${name}: ${label}`);
  // The read-only verification SQL runs cleanly against the result.
  const inspection = psql(
    "BEGIN READ ONLY;\n" + generateVerification(ctx, ops).sql + "\nROLLBACK;",
  );
  assert.equal(
    inspection.status,
    0,
    `${name} verification: ${inspection.stderr}`,
  );
  assert.doesNotMatch(inspection.stdout, /Wizard_pw/);
  checks++;
}
const role = (extra) => ({
  kind: "role",
  who: "login",
  name: login,
  password: "Wizard_pw'1\\x",
  level: "read",
  database: db,
  schemas: ["sales"],
  defaults: false,
  ...extra,
});
const has = (fn, ...args) =>
  `SELECT ${fn}(${args.map((a) => `'${a}'`).join(", ")})`;
try {
  const major = Number(
    run(
      "SELECT current_setting('server_version_num')::int / 10000;",
      "postgres",
    ),
  );
  assert.ok([14, 15, 16, 17].includes(major), "Supported majors are 14-17.");
  ctx = { platform: "postgres", version: major };
  run(`CREATE DATABASE ${q(db)};`, "postgres");
  created = true;
  run(
    `CREATE SCHEMA sales; CREATE SCHEMA reporting; CREATE TABLE sales.orders(id serial PRIMARY KEY, amount int); INSERT INTO sales.orders(amount) VALUES (5); CREATE FUNCTION sales.f() RETURNS int LANGUAGE sql AS 'SELECT 42';`,
  );
  scenario(
    "login + Developer",
    [role({ level: "developer" })],
    [
      [
        "LOGIN",
        `SELECT rolcanlogin FROM pg_roles WHERE rolname = '${login}'`,
        "t",
      ],
      ["CONNECT", has("has_database_privilege", login, db, "CONNECT"), "t"],
      ["TEMPORARY", has("has_database_privilege", login, db, "TEMPORARY"), "t"],
      [
        "schema USAGE",
        has("has_schema_privilege", login, "sales", "USAGE"),
        "t",
      ],
      [
        "schema CREATE",
        has("has_schema_privilege", login, "sales", "CREATE"),
        "t",
      ],
      [
        "no CREATE elsewhere",
        has("has_schema_privilege", login, "reporting", "CREATE"),
        "f",
      ],
      [
        "no table access",
        has("has_table_privilege", login, "sales.orders", "SELECT"),
        "f",
      ],
      [
        "creates tables and temp tables",
        `SET ROLE ${q(login)}; CREATE TABLE sales.t_dev(id int); CREATE TEMP TABLE tt(id int); SELECT 'ok'`,
        "ok",
      ],
    ],
  );
  scenario(
    "login + Developer + default privileges",
    [role({ level: "developer", defaults: true, creators: [owner] })],
    [
      [
        "future table DML",
        `SET ROLE ${q(owner)}; CREATE TABLE sales.t_dev(id int); RESET ROLE; ${has("has_table_privilege", login, "sales.t_dev", "INSERT")}`,
        "t",
      ],
    ],
    `CREATE ROLE ${q(owner)} NOLOGIN; GRANT USAGE, CREATE ON SCHEMA sales TO ${q(owner)};`,
  );
  scenario(
    "group + Read-only",
    [role({ who: "group", name: group, password: undefined, defaults: true })],
    [
      [
        "NOLOGIN",
        `SELECT rolcanlogin FROM pg_roles WHERE rolname = '${group}'`,
        "f",
      ],
      [
        "SELECT",
        has("has_table_privilege", group, "sales.orders", "SELECT"),
        "t",
      ],
      [
        "no INSERT",
        has("has_table_privilege", group, "sales.orders", "INSERT"),
        "f",
      ],
      [
        "sequence USAGE",
        has("has_sequence_privilege", group, "sales.orders_id_seq", "USAGE"),
        "t",
      ],
      [
        "EXECUTE",
        has("has_function_privilege", group, "sales.f()", "EXECUTE"),
        "t",
      ],
      ["reads", `SET ROLE ${q(group)}; SELECT count(*) FROM sales.orders`, "1"],
    ],
  );
  scenario(
    "existing role + Execute",
    [
      role({
        who: "existing",
        password: undefined,
        level: "execute",
        defaults: true,
      }),
    ],
    [
      [
        "EXECUTE",
        has("has_function_privilege", login, "sales.f()", "EXECUTE"),
        "t",
      ],
      [
        "no SELECT",
        has("has_table_privilege", login, "sales.orders", "SELECT"),
        "f",
      ],
      ["calls", `SET ROLE ${q(login)}; SELECT sales.f()`, "42"],
    ],
    `CREATE ROLE ${q(login)} LOGIN;`,
  );
  // An existing role that is missing stops the script.
  reset();
  assert.notEqual(
    psql(generate(ctx, [role({ who: "existing", password: undefined })]).sql)
      .status,
    0,
  );
  checks++;
  scenario(
    "login + Read-write + joins a new group",
    [role({ level: "write", groups: [readers] })],
    [
      ["member", `SELECT pg_has_role('${login}', '${readers}', 'MEMBER')`, "t"],
      [
        "group is NOLOGIN",
        `SELECT rolcanlogin FROM pg_roles WHERE rolname = '${readers}'`,
        "f",
      ],
      [
        "INSERT",
        has("has_table_privilege", login, "sales.orders", "INSERT"),
        "t",
      ],
    ],
  );
  scenario(
    "two roles: Read-write group + Developer login that joins it",
    [
      role({ who: "group", name: group, password: undefined, level: "write" }),
      role({ level: "developer", groups: [group] }),
    ],
    [
      ["member", `SELECT pg_has_role('${login}', '${group}', 'MEMBER')`, "t"],
      [
        "creates and reads through the group",
        `SET ROLE ${q(login)}; CREATE TABLE sales.t_dev(id int); SELECT count(*) FROM sales.orders`,
        "1",
      ],
    ],
  );
  scenario(
    "Owner + schema owner",
    [
      role({
        who: "group",
        name: group,
        password: undefined,
        level: "owner",
        ownSchema: true,
      }),
    ],
    [
      [
        "schema owner",
        `SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'sales'`,
        q(group).replace(/^"(.*)"$/, "$1"),
      ],
      [
        "database CREATE",
        has("has_database_privilege", group, db, "CREATE"),
        "t",
      ],
    ],
  );
  scenario(
    "Custom",
    [
      role({
        who: "group",
        name: group,
        password: undefined,
        level: "custom",
        custom: { schema: ["USAGE", "CREATE"], table: ["SELECT"] },
      }),
    ],
    [
      [
        "SELECT",
        has("has_table_privilege", group, "sales.orders", "SELECT"),
        "t",
      ],
      ["CREATE", has("has_schema_privilege", group, "sales", "CREATE"), "t"],
      [
        "no INSERT",
        has("has_table_privilege", group, "sales.orders", "INSERT"),
        "f",
      ],
    ],
  );
  // Groups only (no direct grants).
  const groupsOnly = (extra) => ({
    kind: "role",
    who: "login",
    name: jane,
    password: "Groups_pw_1",
    level: "groups",
    database: "",
    schemas: [],
    defaults: true,
    groups: [group],
    createGroups: false,
    ...extra,
  });
  const rwGroup = `CREATE ROLE ${q(group)} NOLOGIN; GRANT CONNECT ON DATABASE ${q(db)} TO ${q(group)}; GRANT USAGE ON SCHEMA sales TO ${q(group)}; GRANT SELECT, INSERT ON sales.orders TO ${q(group)};`;
  const noDirectGrants = (who) => [
    `SELECT count(*) FROM pg_database d, aclexplode(d.datacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE d.datname = '${db}' AND r.rolname = '${who}'`,
    `SELECT count(*) FROM pg_namespace n, aclexplode(n.nspacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE r.rolname = '${who}'`,
    `SELECT count(*) FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE r.rolname = '${who}'`,
  ];
  scenario(
    "groups only: new login + password joins an existing group",
    [groupsOnly()],
    [
      ["LOGIN", `SELECT rolcanlogin FROM pg_roles WHERE rolname = '${jane}'`, "t"],
      ["member", `SELECT pg_has_role('${jane}', '${group}', 'MEMBER')`, "t"],
      [
        "reads through the group",
        `SET ROLE ${q(jane)}; SELECT count(*) FROM sales.orders`,
        "1",
      ],
      ["no direct database grants", noDirectGrants(jane)[0], "0"],
      ["no direct schema grants", noDirectGrants(jane)[1], "0"],
      ["no direct table grants", noDirectGrants(jane)[2], "0"],
      [
        "password works",
        `SELECT rolpassword IS NOT NULL FROM pg_authid WHERE rolname = '${jane}'`,
        "t",
      ],
    ],
    rwGroup,
  );
  // Undo removes the membership and the login, and keeps the existing group.
  {
    const undo = psql(generateUndo(ctx, [groupsOnly()]).sql);
    assert.equal(undo.status, 0, `groups only undo: ${undo.stderr}`);
    checks++;
    check(
      run(`SELECT count(*) FROM pg_roles WHERE rolname = '${jane}'`),
      "0",
      "groups only undo: login dropped",
    );
    check(
      run(`SELECT count(*) FROM pg_roles WHERE rolname = '${group}'`),
      "1",
      "groups only undo: existing group kept",
    );
  }
  // createGroups false: a missing group stops the script and nothing is created.
  reset();
  {
    const r = psql(generate(ctx, [groupsOnly()]).sql);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Required role does not exist/);
    checks++;
    check(
      run(`SELECT count(*) FROM pg_roles WHERE rolname IN ('${jane}', '${group}')`),
      "0",
      "groups only: missing group rolls back the new login",
    );
  }
  scenario(
    "groups only: createGroups true creates the missing group",
    [groupsOnly({ createGroups: true })],
    [
      ["member", `SELECT pg_has_role('${jane}', '${group}', 'MEMBER')`, "t"],
      ["no direct table grants", noDirectGrants(jane)[2], "0"],
    ],
  );
  scenario(
    "groups only: new group (NOLOGIN)",
    [groupsOnly({ who: "group", name: team, password: undefined })],
    [
      ["NOLOGIN", `SELECT rolcanlogin FROM pg_roles WHERE rolname = '${team}'`, "f"],
      ["member", `SELECT pg_has_role('${team}', '${group}', 'MEMBER')`, "t"],
      ["no direct table grants", noDirectGrants(team)[2], "0"],
    ],
    rwGroup,
  );
  scenario(
    "groups only: existing role",
    [groupsOnly({ who: "existing", name: oldlogin, password: undefined })],
    [
      ["member", `SELECT pg_has_role('${oldlogin}', '${group}', 'MEMBER')`, "t"],
      ["no direct table grants", noDirectGrants(oldlogin)[2], "0"],
    ],
    rwGroup + ` CREATE ROLE ${q(oldlogin)} LOGIN;`,
  );
  // Investigation case 7: access setup with a member created later in the plan.
  scenario(
    "case 7: member created later in the plan",
    [
      {
        kind: "profile",
        profile: "reader",
        group,
        database: db,
        schemas: ["sales"],
        members: [login],
      },
      { kind: "group", group: login, login: true, password: "x" },
    ],
    [["member", `SELECT pg_has_role('${login}', '${group}', 'MEMBER')`, "t"]],
  );
  // Cases 2, 4 and 5 never reach the database: the generator refuses them.
  for (const ops of [
    [
      { kind: "group", group, login: true, password: "x" },
      {
        kind: "profile",
        profile: "writer",
        group,
        database: db,
        schemas: ["sales"],
      },
    ],
    [
      {
        kind: "profile",
        profile: "writer",
        group,
        database: db,
        schemas: ["sales"],
      },
      { kind: "group", group, login: true, password: "x" },
    ],
    [
      { kind: "group", group },
      { kind: "group", group, login: true, password: "x" },
    ],
  ]) {
    assert.throws(() => generate(ctx, ops), /A role cannot be both/);
    checks++;
  }
  console.log(
    `PASS: ${checks} wizard PostgreSQL ${major} checks (fresh run and rerun of every main path, real privileges, run order, clash refusal, Groups only with undo and a missing group).`,
  );
} finally {
  if (created) {
    run(`DROP DATABASE ${q(db)} WITH (FORCE);`, "postgres");
    for (const r of roles) {
      run(
        `DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = '${r}') THEN EXECUTE 'DROP OWNED BY ${q(r).replaceAll("'", "''")}'; END IF; END $$;`,
        "postgres",
      );
      run(`DROP ROLE IF EXISTS ${q(r)};`, "postgres");
    }
  }
}
