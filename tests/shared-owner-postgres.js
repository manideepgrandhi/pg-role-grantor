// Live checks for the Shared owner group level. Fresh run and rerun,
// then the scenario: abc owns objects in schema app, xyz must ALTER/DROP them.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { generate } from "../src/generator.js";
const host = process.env.PGHOST || "/tmp",
  port = process.env.PGPORT || "5544";
const db = "appdb";
let checks = 0;
const psql = (sql, database = db, user = "postgres") =>
  spawnSync(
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
const run = (sql, database = db, user) => {
  const r = psql(sql, database, user);
  if (r.status !== 0) throw Error(r.stderr + "\n" + sql);
  return r.stdout.trim().split("\n").pop();
};
const check = (actual, expected, label) => {
  assert.equal(actual, expected, label);
  checks++;
};
const fails = (sql, pattern, label) => {
  const r = psql(sql);
  assert.notEqual(r.status, 0, `${label}: expected an error`);
  assert.match(r.stderr, pattern, label);
  checks++;
};
const major = Number(
  run("SELECT current_setting('server_version_num')::int / 10000", "postgres"),
);
const ctx = { platform: "postgres", version: major };
const owner = (rel) =>
  run(
    `SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = '${rel}'::regclass`,
  );
function resetAll() {
  run("DROP DATABASE IF EXISTS appdb WITH (FORCE)", "postgres");
  for (const r of ["dbadmin", "app_owner", "xyz", "abc"]) {
    run(
      `DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname='${r}') THEN DROP OWNED BY ${r}; END IF; END $$;`,
      "postgres",
    );
    run(`DROP ROLE IF EXISTS ${r}`, "postgres");
  }
  run("CREATE DATABASE appdb", "postgres");
  run("CREATE ROLE abc LOGIN; CREATE ROLE xyz LOGIN;", "postgres");
  // abc owns the schema and creates a table, a view, a sequence and a function.
  run(`CREATE SCHEMA app AUTHORIZATION abc; SET ROLE abc;
    CREATE TABLE app.t1(id serial PRIMARY KEY, name text);
    CREATE TABLE app.t2(id int);
    CREATE VIEW app.v1 AS SELECT id FROM app.t1;
    CREATE SEQUENCE app.s1;
    CREATE FUNCTION app.f1() RETURNS int LANGUAGE sql AS 'SELECT 1';`);
}
const op = (extra = {}) => ({
  kind: "role",
  who: "existing",
  name: "abc",
  level: "shared",
  database: db,
  schemas: ["app"],
  ownerGroup: "app_owner",
  sharers: ["xyz"],
  owners: ["abc"],
  reassign: true,
  defaults: false,
  ...extra,
});
function applyTwice(sql, label, user) {
  for (const pass of ["fresh", "rerun"]) {
    const r = psql(sql, db, user);
    assert.equal(r.status, 0, `${label} (${pass}): ${r.stderr}`);
    checks++;
  }
}
try {
  // 1. Main scenario: REASSIGN on.
  resetAll();
  const sql = generate(ctx, [op()]).sql;
  applyTwice(sql, "abc+xyz -> app_owner");
  for (const rel of ["app.t1", "app.t2", "app.v1", "app.s1", "app.t1_id_seq"])
    check(owner(rel), "app_owner", `${rel} moved to app_owner`);
  check(
    run(
      "SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='app'",
    ),
    "app_owner",
    "schema moved",
  );
  check(
    run("SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE proname='f1'"),
    "app_owner",
    "function moved",
  );
  check(
    run("SELECT rolcanlogin FROM pg_roles WHERE rolname='app_owner'"),
    "f",
    "group is NOLOGIN",
  );
  check(
    run(
      "SELECT pg_has_role('abc','app_owner','MEMBER') AND pg_has_role('xyz','app_owner','MEMBER')",
    ),
    "t",
    "both are members",
  );
  if (major >= 16) {
    check(
      run(
        "SELECT inherit_option || ',' || set_option FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member WHERE r.rolname='app_owner' AND u.rolname='xyz'",
      ),
      "true,true",
      "membership INHERIT TRUE, SET TRUE",
    );
  }
  // xyz without SET ROLE (plain inherit; the only way on 14 without SET ROLE).
  check(
    run("SET ROLE xyz; ALTER TABLE app.t1 ADD COLUMN extra int; SELECT 'ok'"),
    "ok",
    "xyz ALTER by inheritance",
  );
  // xyz with SET ROLE app_owner: DROP, CREATE, owner check.
  check(
    run("SET ROLE xyz; SET ROLE app_owner; DROP TABLE app.t2; SELECT 'ok'"),
    "ok",
    "xyz DROP after SET ROLE app_owner",
  );
  check(
    run(
      "SET ROLE xyz; SET ROLE app_owner; CREATE TABLE app.t3(id int); SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid='app.t3'::regclass",
    ),
    "app_owner",
    "new table owned by app_owner",
  );
  check(
    run(
      "SET ROLE abc; SET ROLE app_owner; ALTER TABLE app.t3 ADD COLUMN c int; SELECT 'ok'",
    ),
    "ok",
    "abc can alter xyz's new table",
  );
  // Without SET ROLE a new table is owned by the login itself.
  run("SET ROLE xyz; CREATE TABLE app.t4(id int)");
  check(owner("app.t4"), "xyz", "without SET ROLE the creator owns it");

  // 2. REASSIGN switched off: nothing moves, so xyz cannot ALTER abc's table.
  resetAll();
  applyTwice(
    generate(ctx, [op({ reassign: false, owners: [] })]).sql,
    "REASSIGN off",
  );
  check(owner("app.t1"), "abc", "REASSIGN off: owner unchanged");
  fails(
    "SET ROLE xyz; ALTER TABLE app.t1 ADD COLUMN x int",
    /must be owner of table t1/,
    "REASSIGN off: xyz cannot ALTER",
  );

  // 3. Default privileges: a table abc creates later (no SET ROLE) is usable by the group.
  resetAll();
  applyTwice(generate(ctx, [op({ defaults: true })]).sql, "default privileges");
  run("SET ROLE abc; CREATE TABLE app.t5(id int)");
  check(
    run("SELECT has_table_privilege('app_owner','app.t5','INSERT')"),
    "t",
    "default privileges give the group INSERT",
  );
  check(
    run("SELECT has_table_privilege('xyz','app.t5','DELETE')"),
    "t",
    "xyz gets it through the group",
  );
  fails(
    "SET ROLE xyz; ALTER TABLE app.t5 ADD COLUMN x int",
    /must be owner of table t5/,
    "defaults give access, not ownership",
  );

  // 4. RDS-like: the script runs as a non-superuser admin with CREATEROLE.
  const admin = (sql) => run(sql, db, "dbadmin");
  const rdsSetup = () => {
    resetAll();
    run(
      "CREATE ROLE dbadmin LOGIN CREATEROLE; ALTER DATABASE appdb OWNER TO dbadmin;",
      "postgres",
    );
    if (major >= 16)
      run(
        "GRANT abc TO dbadmin WITH ADMIN TRUE, INHERIT TRUE, SET TRUE; GRANT xyz TO dbadmin WITH ADMIN TRUE, INHERIT TRUE, SET TRUE;",
        "postgres",
      );
    else run("GRANT abc, xyz TO dbadmin WITH ADMIN OPTION", "postgres");
  };
  rdsSetup();
  const rds = generate(ctx, [op()]).sql;
  // Only dbadmin's membership of the old owner matters: the script's own
  // GRANT of app_owner to that owner carries it to the admin.
  applyTwice(rds, "RDS-like admin, member of abc and xyz", "dbadmin");
  check(owner("app.t1"), "app_owner", "RDS-like: REASSIGN moved the table");
  // Not a member of the current owner: refused, nothing moves.
  resetAll();
  run(
    "CREATE ROLE dbadmin LOGIN CREATEROLE; ALTER DATABASE appdb OWNER TO dbadmin;",
    "postgres",
  );
  const denied = psql(rds, db, "dbadmin");
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /permission denied/);
  checks++;
  check(owner("app.t1"), "abc", "RDS-like, not a member of abc: nothing moved");
} finally {
  console.log(
    `PASS: ${checks} shared-owner PostgreSQL ${major} checks (fresh run + rerun, ALTER/DROP/CREATE as xyz, owners, REASSIGN off, default privileges, RDS-like admin).`,
  );
}
