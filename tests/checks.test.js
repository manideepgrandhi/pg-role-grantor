import test from "node:test";
import assert from "node:assert/strict";
import { generatePreflight } from "../src/preflight.js";
import { generateVerification } from "../src/verification.js";
import {
  serializePlan,
  parsePlan,
  stripSecrets,
  listTemplates,
  saveTemplate,
  loadTemplate,
  deleteTemplate,
  planFileName,
} from "../src/plan-file.js";

const ctx = { platform: "postgres", version: 16 };
const wizardOp = {
  kind: "role",
  who: "login",
  name: "app_reader",
  password: "do-not-export-me",
  level: "read",
  database: "appdb",
  schemas: ["sales"],
  defaults: true,
  creators: "app_owner",
  defaultTypes: ["table", "sequence"],
  groups: ["reporting_readers"],
  createGroups: true,
};

function readOnly(sql) {
  const code = sql
    .replace(/E?'(?:''|\\.|[^'])*'/g, "''")
    .replace(/--[^\n]*/g, "");
  for (const statement of code
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    assert.match(statement, /^(SELECT|WITH)\b/i);
  assert.doesNotMatch(
    code,
    /\b(INSERT|UPDATE|DELETE|GRANT|REVOKE|ALTER|CREATE|DROP|COPY|CALL|DO|SET|RESET|TRUNCATE|LOCK|INTO)\b/i,
  );
}

test("preflight is read-only and verdicts cover target, roles, schemas, databases", () => {
  const { sql } = generatePreflight(ctx, [wizardOp]);
  readOnly(sql);
  assert.match(sql, /READ-ONLY preflight/);
  assert.match(sql, /expected_major/);
  assert.match(sql, /member_of_rds_superuser/);
  // Created by the plan vs must already exist.
  assert.match(sql, /\(E'app_reader', E'created_or_reused'\)/);
  assert.match(sql, /\(E'reporting_readers', E'created_or_reused'\)/);
  assert.match(sql, /\(E'app_owner', E'must_exist'\)/);
  assert.match(sql, /\(E'sales', E'must_exist'\)/);
  assert.match(sql, /\(E'appdb'\)/);
  assert.match(sql, /public_privileges/);
  for (const verdict of ["'PASS'", "'WARN'", "'FAIL'"])
    assert.ok(sql.includes(verdict), verdict);
  assert.ok(!sql.includes("do-not-export-me"));
});

test("preflight rejects an invalid plan like the generator does", () => {
  assert.throws(() =>
    generatePreflight(ctx, [{ kind: "object", object: "nope" }]),
  );
});

test("verification rows carry PASS, FAIL and WARN verdicts", () => {
  const grant = generateVerification(ctx, [wizardOp]).sql;
  readOnly(grant);
  assert.match(grant, /AS verdict/);
  assert.ok(grant.includes("'PASS'"));
  assert.ok(grant.includes("'FAIL'"));
  const revoke = generateVerification(ctx, [
    {
      kind: "object",
      object: "table",
      action: "revoke",
      targets: "sales.orders",
      privileges: ["SELECT"],
      grantees: "app_reader",
    },
  ]).sql;
  // Direct ACL gone but effective access remains (group/PUBLIC/owner) is WARN.
  assert.ok(revoke.includes("'WARN'"));
  const membership = generateVerification(ctx, [
    { kind: "membership", roles: "reporting_readers", members: "app_reader" },
  ]).sql;
  assert.match(membership, /direct_membership/);
  assert.match(membership, /AS verdict/);
});

test("plan export strips passwords and round-trips through parse", () => {
  const { text, stripped } = serializePlan({
    source: "wizard",
    platform: "aurora",
    version: 16,
    name: "app reader, prod",
    payload: { roles: [], cur: { who: "login", name: "app_reader", password: "secret-1", schemas: ["sales"] } },
  });
  assert.ok(!text.includes("secret-1"));
  assert.deepEqual(stripped, ["cur.password"]);
  const plan = parsePlan(text);
  assert.equal(plan.source, "wizard");
  assert.equal(plan.platform, "aurora");
  assert.equal(plan.version, 16);
  assert.equal(plan.wizard.cur.password, "");
  assert.equal(planFileName("app reader, prod"), "app-reader-prod.plan.json");
  assert.equal(planFileName(""), "permission-plan.json");
});

test("plan import strips secrets someone pasted into the file", () => {
  const { text } = serializePlan({
    source: "builder",
    platform: "postgres",
    version: 17,
    payload: [{ kind: "group", group: "app_rw", login: true, password: "x" }],
  });
  const tampered = text.replace('"password": ""', '"password": "pasted-secret"');
  const plan = parsePlan(tampered);
  assert.equal(plan.operations[0].password, "");
  assert.deepEqual(plan.stripped, ["operations[0].password"]);
});

test("plan import rejects non-plan JSON and unsupported versions", () => {
  assert.throws(() => parsePlan("not json"), /not valid JSON/);
  assert.throws(() => parsePlan('{"format":"other"}'), /not a pg-role-grantor plan/);
  const { text } = serializePlan({
    source: "builder",
    platform: "postgres",
    version: 17,
    payload: [{ kind: "group", group: "app_rw" }],
  });
  assert.throws(
    () => parsePlan(text.replace('"planVersion": 1', '"planVersion": 99')),
    /not supported/,
  );
  assert.throws(
    () =>
      serializePlan({
        source: "builder",
        platform: "mysql",
        version: 17,
        payload: [],
      }),
    /platform/,
  );
});

test("templates save, load and delete only through explicit calls", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  const { text } = serializePlan({
    source: "wizard",
    platform: "postgres",
    version: 17,
    payload: { roles: [], cur: { who: "login", name: "app_reader", password: "secret-2" } },
  });
  assert.deepEqual(listTemplates(storage), []);
  saveTemplate(storage, "app reader, prod", text);
  assert.deepEqual(listTemplates(storage), ["app reader, prod"]);
  assert.ok(![...store.values()].join("").includes("secret-2"));
  const loaded = loadTemplate(storage, "app reader, prod");
  assert.equal(loaded.wizard.cur.name, "app_reader");
  saveTemplate(storage, "app reader, prod", text); // overwrite, no duplicate
  assert.deepEqual(listTemplates(storage), ["app reader, prod"]);
  deleteTemplate(storage, "app reader, prod");
  assert.deepEqual(listTemplates(storage), []);
  assert.throws(() => loadTemplate(storage, "missing"), /No template/);
  assert.throws(() => saveTemplate(storage, "  ", text), /name/);
});

test("stripSecrets blanks nested secret-looking fields only", () => {
  const { value, stripped } = stripSecrets({
    name: "app",
    password: "a",
    mappings: [{ localRole: "r", remotePassword: "b", token: "" }],
  });
  assert.equal(value.name, "app");
  assert.equal(value.password, "");
  assert.equal(value.mappings[0].remotePassword, "");
  assert.deepEqual(stripped, ["password", "mappings[0].remotePassword"]);
});
