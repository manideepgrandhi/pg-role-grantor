// Live checks for the v13 scripts: safe move, undo, remove a login.
// Usage: PGHOST=/tmp PGPORT=5516 node tests/v13-postgres.js   (superuser)
import { spawnSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { generate, generateUndo } from "../src/generator.js";
const host = process.env.PGHOST || "/tmp",
  port = process.env.PGPORT || "5516";
let checks = 0;
const psql = (sql, db = "appdb", file = false) =>
  spawnSync(
    "psql",
    [
      "-X",
      "-h",
      host,
      "-p",
      port,
      "-U",
      "postgres",
      "-d",
      db,
      "-v",
      "ON_ERROR_STOP=1",
      "-At",
      ...(file ? ["-f", sql] : []),
    ],
    { input: file ? undefined : sql, encoding: "utf8" },
  );
const run = (sql, db) => {
  const r = psql(sql, db);
  if (r.status !== 0) throw Error(r.stderr + "\n" + sql);
  return r.stdout.trim().split("\n").pop();
};
const check = (actual, expected, label) => {
  assert.deepEqual(actual, expected, label);
  checks++;
};
const major = Number(
  run("SELECT current_setting('server_version_num')::int / 10000", "postgres"),
);
const ctx = { platform: "postgres", version: major };
const dir = `${process.env.TMPDIR || "/tmp"}/v13-${major}/`;
mkdirSync(dir, { recursive: true });
const save = (name, sql) => {
  writeFileSync(dir + name, sql);
  return dir + name;
};
const exec = (file, label, db = "appdb") => {
  const r = psql(file, db, true);
  assert.equal(r.status, 0, `${label}: ${r.stderr}`);
  checks++;
  return r.stdout + r.stderr;
};
const owner = (rel) =>
  run(
    `SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid='${rel}'::regclass`,
  );
const owned = (kind, sql) => run(`SELECT pg_get_userbyid(${kind}) FROM ${sql}`);
const proc = (name) => owned("proowner", `pg_proc WHERE proname='${name}'`);
const typ = (name) =>
  owned(
    "typowner",
    `pg_type WHERE typname='${name}' AND typnamespace='app'::regnamespace`,
  );

function reset() {
  for (const d of ["appdb", "otherdb"])
    run(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`, "postgres");
  for (const r of ["leaver", "app_owner", "xyz", "abc"]) {
    run(`DROP ROLE IF EXISTS ${r}`, "postgres");
  }
  run(
    "CREATE DATABASE appdb; CREATE DATABASE otherdb; CREATE ROLE abc LOGIN; CREATE ROLE xyz LOGIN; CREATE ROLE leaver LOGIN;",
    "postgres",
  );
  run("GRANT CREATE ON DATABASE appdb TO abc", "postgres");
  run(`CREATE SCHEMA app AUTHORIZATION abc; CREATE SCHEMA other AUTHORIZATION abc;
    SET ROLE abc;
    CREATE TABLE app.t1(id serial PRIMARY KEY, name text);
    CREATE TABLE app.t2(id int);
    CREATE VIEW app.v1 AS SELECT id FROM app.t1;
    CREATE MATERIALIZED VIEW app.mv1 AS SELECT id FROM app.t1;
    CREATE SEQUENCE app.s1;
    CREATE FUNCTION app.f1() RETURNS int LANGUAGE sql AS 'SELECT 1';
    CREATE FUNCTION app.f_definer() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 2';
    CREATE PROCEDURE app.p1() LANGUAGE sql AS 'SELECT 1';
    CREATE TYPE app.color AS ENUM ('red', 'green');
    CREATE DOMAIN app.d_pos AS int CHECK (VALUE > 0);
    CREATE TYPE app.ct AS (a int, b text);
    CREATE TABLE app.t_rls(id int); ALTER TABLE app.t_rls ENABLE ROW LEVEL SECURITY;
    CREATE TABLE other.o1(id int);`);
  // An extension whose members belong to abc: they must never be moved.
  run(`CREATE EXTENSION citext SCHEMA app; ALTER TYPE app.citext OWNER TO abc;
    ALTER FUNCTION app.citext_lt(app.citext, app.citext) OWNER TO abc;`);
}
const op = (extra = {}) => ({
  kind: "role",
  who: "existing",
  name: "abc",
  level: "shared",
  database: "appdb",
  schemas: ["app"],
  ownerGroup: "app_owner",
  sharers: ["xyz"],
  owners: ["abc"],
  reassign: true,
  defaults: false,
  move: "schemas",
  ...extra,
});
const MOVED = [
  "app.t1",
  "app.t2",
  "app.v1",
  "app.mv1",
  "app.s1",
  "app.t1_id_seq",
  "app.t_rls",
];
const ownersNow = () => ({
  rels: MOVED.map(owner),
  procs: [proc("f1"), proc("f_definer"), proc("p1")],
  types: [typ("color"), typ("d_pos"), typ("ct")],
  schema: owned("nspowner", "pg_namespace WHERE nspname='app'"),
});
const all = (v, n) => Array(n).fill(v);
try {
  // 1. Move chosen schemas: fresh run and rerun, then the xyz scenario.
  reset();
  const chosen = save(
    "shared-owner-move-chosen.sql",
    generate(ctx, [op()]).sql,
  );
  const out1 = exec(chosen, "move chosen, fresh");
  check(
    ownersNow(),
    {
      rels: all("app_owner", 7),
      procs: all("app_owner", 3),
      types: all("app_owner", 3),
      schema: "app_owner",
    },
    "all moved",
  );
  assert.match(out1, /Moved 1[0-9] object\(s\) to app_owner/);
  assert.match(out1, /WARNING:\s+SECURITY DEFINER function app\.f_definer\(\)/);
  assert.match(
    out1,
    /WARNING:\s+Row level security is on for table app\.t_rls/,
  );
  checks += 3;
  assert.match(out1, /\bapp\|table\|abc\|/); // pre-check row
  checks++;
  check(typ("citext"), "abc", "extension type stays with abc");
  check(proc("citext_lt"), "abc", "extension function stays with abc");
  check(owner("other.o1"), "abc", "other schema untouched");
  const out2 = exec(chosen, "move chosen, rerun");
  assert.match(out2, /Moved 0 object\(s\)/);
  checks++;
  // xyz: plain inherit ALTER, DROP after SET ROLE, CREATE owned by the group.
  check(
    run("SET ROLE xyz; ALTER TABLE app.t1 ADD COLUMN extra int; SELECT 'ok'"),
    "ok",
    "xyz ALTER",
  );
  check(
    run("SET ROLE xyz; SET ROLE app_owner; DROP TABLE app.t2; SELECT 'ok'"),
    "ok",
    "xyz DROP",
  );
  check(
    run(
      "SET ROLE xyz; SET ROLE app_owner; CREATE TABLE app.t3(id int); SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid='app.t3'::regclass",
    ),
    "app_owner",
    "new table owned by the group",
  );

  // 2. Undo: objects (incl. the one xyz created) go back, memberships and grants go, the empty group is dropped.
  const undoFile = save("shared-owner-undo.sql", generateUndo(ctx, [op()]).sql);
  const undoOut = exec(undoFile, "undo");
  check(owner("app.t1"), "abc", "undo: t1 back");
  check(owner("app.t3"), "abc", "undo: t3 back");
  check(
    owned("nspowner", "pg_namespace WHERE nspname='app'"),
    "abc",
    "undo: schema back",
  );
  check(proc("f_definer"), "abc", "undo: function back");
  check(
    run("SELECT count(*) FROM pg_roles WHERE rolname='app_owner'"),
    "0",
    "undo: empty group dropped",
  );
  assert.match(undoOut, /Moved back 1[0-9] object\(s\) to abc/);
  checks++;
  // The script works again after an undo.
  exec(chosen, "move chosen after undo");
  check(owner("app.t1"), "app_owner", "re-applied after undo");
  // Undo again after an undo is refused cleanly (role gone).
  exec(undoFile, "undo #1 of 2 (setup)");
  const again = psql(undoFile, "appdb", true);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /role "app_owner" does not exist/);
  checks++;

  // 3. Undo keeps a group that still owns something, with a NOTICE.
  reset();
  exec(
    save("shared-owner-move-chosen.sql", generate(ctx, [op()]).sql),
    "move for keep-case",
  );
  run(
    "CREATE TABLE other.keeps(id int); ALTER TABLE other.keeps OWNER TO app_owner",
  );
  const keep = exec(undoFile, "undo keeps busy group");
  assert.match(keep, /still owns objects or holds privileges/);
  checks++;
  check(
    run("SELECT count(*) FROM pg_roles WHERE rolname='app_owner'"),
    "1",
    "group kept",
  );

  // 4. Everything mode (REASSIGN OWNED) and its undo.
  reset();
  const everything = save(
    "shared-owner-move-everything.sql",
    generate(ctx, [op({ move: "all" })]).sql,
  );
  exec(everything, "move everything, fresh");
  exec(everything, "move everything, rerun");
  check(owner("other.o1"), "app_owner", "everything moves other schemas too");
  check(owner("app.t1"), "app_owner", "everything moves app");
  exec(
    save(
      "shared-owner-undo-everything.sql",
      generateUndo(ctx, [op({ move: "all" })]).sql,
    ),
    "undo everything",
  );
  check(owner("other.o1"), "abc", "undo everything");

  // 5. Remove a login across two databases, with an open session.
  reset();
  run("CREATE ROLE app_owner NOLOGIN", "postgres");
  run(`GRANT CONNECT ON DATABASE appdb TO leaver; GRANT CONNECT ON DATABASE otherdb TO leaver; GRANT xyz TO leaver;
    CREATE SCHEMA lv AUTHORIZATION leaver; SET ROLE leaver; CREATE TABLE lv.work(id int); CREATE VIEW lv.vw AS SELECT 1;
    RESET ROLE; GRANT SELECT ON app.t1 TO leaver; ALTER DEFAULT PRIVILEGES FOR ROLE abc IN SCHEMA app GRANT SELECT ON TABLES TO leaver;`);
  run(
    "CREATE TABLE ow(id int); ALTER TABLE ow OWNER TO leaver; GRANT SELECT ON ow TO xyz",
    "otherdb",
  );
  const off = {
    kind: "role",
    who: "remove",
    name: "leaver",
    takeover: "app_owner",
    databases: ["appdb", "otherdb"],
  };
  const offFile = save("offboard-leaver.sql", generate(ctx, [off]).sql);
  const session = spawn(
    "psql",
    [
      "-X",
      "-h",
      host,
      "-p",
      port,
      "-U",
      "leaver",
      "-d",
      "appdb",
      "-c",
      "SELECT pg_sleep(20)",
    ],
    { stdio: "ignore" },
  );
  await new Promise((r) => setTimeout(r, 800));
  const offOut = exec(offFile, "remove a login");
  session.kill();
  assert.match(offOut, /leaver has 1 open session/);
  checks++;
  check(
    run("SELECT count(*) FROM pg_roles WHERE rolname='leaver'", "postgres"),
    "0",
    "login dropped",
  );
  check(owner("lv.work"), "app_owner", "its table moved");
  check(
    owned("nspowner", "pg_namespace WHERE nspname='lv'"),
    "app_owner",
    "its schema moved",
  );
  check(
    run(
      "SELECT pg_get_userbyid(relowner) FROM pg_class WHERE relname='ow'",
      "otherdb",
    ),
    "app_owner",
    "second database moved",
  );
  check(
    run(
      "SELECT count(*) FROM pg_default_acl WHERE defaclacl::text LIKE '%leaver%'",
    ),
    "0",
    "default privileges cleared",
  );
  check(
    run(
      "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='leaver'",
      "postgres",
    ),
    "0",
    "memberships cleared",
  );
  check(
    run("SELECT has_table_privilege('xyz','ow','SELECT')", "otherdb"),
    "t",
    "other grants kept",
  );
  const rerun = psql(offFile, "appdb", true);
  assert.notEqual(rerun.status, 0);
  assert.match(
    rerun.stderr,
    /Role leaver does not exist \(already removed\?\)/,
  );
  checks++;
  // A missed database: the closing check lists it and DROP ROLE refuses.
  reset();
  run("CREATE ROLE app_owner NOLOGIN", "postgres");
  run("CREATE TABLE ow(id int); ALTER TABLE ow OWNER TO leaver", "otherdb");
  const missed = save(
    "offboard-leaver-only-appdb.sql",
    generate(ctx, [{ ...off, databases: ["appdb"] }]).sql,
  );
  const miss = psql(missed, "appdb", true);
  assert.notEqual(miss.status, 0);
  assert.match(miss.stdout + miss.stderr, /otherdb\|1/);
  assert.match(miss.stderr, /cannot be dropped/);
  checks += 2;
  // The undo tab text for a removal.
  save("offboard-leaver-undo.sql", generateUndo(ctx, [off]).sql);
} finally {
  console.log(
    `PASS: ${checks} v13 checks on PostgreSQL ${major} (safe move fresh + rerun, xyz ALTER/DROP/CREATE, undo, everything mode, remove a login across two databases).`,
  );
}
