// Preflight checks (feature 3): a read-only script to run BEFORE the setup
// script. It answers "will this plan work here, and is anything surprising
// already true?" with one PASS / WARN / FAIL verdict per row.
import { generate } from "./generator.js";
import { expandOperation } from "./plan-review.js";
import { names, literal as l } from "./sql-input.js";

const values = (items) => items.map((value) => `(${l(value)})`).join(", ");
const aclRows = (acl) =>
  `pg_catalog.aclexplode(CASE WHEN pg_catalog.array_length(${acl},1)>0 THEN ${acl} END)`;

function collect(ctx, operations) {
  const createRoles = new Set(),
    needRoles = new Set(),
    schemas = new Set(),
    createSchemas = new Set(),
    databases = new Set();
  const add = (set, value, optional = false) =>
    names(value, optional).forEach((name) => set.add(name));
  for (const original of operations)
    for (const op of expandOperation(ctx, original)) {
      if (op.kind === "group") createRoles.add(names([op.group])[0]);
      else if (op.kind === "require") add(needRoles, op.roles);
      else if (op.kind === "membership") {
        add(needRoles, op.roles);
        add(needRoles, op.members);
      } else if (op.kind === "schemaOwner") {
        add(schemas, [op.schema]);
        add(needRoles, [op.owner]);
      } else if (op.kind === "reassign") {
        add(needRoles, op.owners);
        add(needRoles, [op.to]);
        add(schemas, op.schemas, true);
        if (op.database) add(databases, [op.database]);
      } else if (op.kind === "offboard") {
        add(needRoles, [op.login]);
        add(needRoles, [op.takeover]);
        add(databases, op.databases);
      } else if (op.kind === "fdw") {
        op.mappings.forEach((m) => needRoles.add(m.localRole));
        if (op.importAs) needRoles.add(op.importAs);
        if (op.localSchema) createSchemas.add(op.localSchema);
        add(databases, [op.localDatabase]);
      } else if (op.kind === "object" || op.kind === "default") {
        if (!op.public) add(needRoles, op.grantees);
        if (op.kind === "default") {
          add(schemas, op.schemas, true);
          add(needRoles, op.creators, true);
        } else if (op.scope === "all") add(schemas, op.schemas);
        else if (op.object === "schema") add(schemas, op.targets);
        else if (op.object === "database") add(databases, op.targets);
      }
    }
  // A role the plan creates does not need to exist yet.
  for (const role of createRoles) needRoles.delete(role);
  for (const schema of createSchemas) schemas.delete(schema);
  return { createRoles, needRoles, schemas, createSchemas, databases };
}

export function generatePreflight(ctx, operations) {
  generate(ctx, operations); // same validation as the setup script
  const found = collect(ctx, operations);
  const blocks = [];
  blocks.push(`-- Check 1: are you connected to the right place, as a role that can do this?
SELECT pg_catalog.current_database() AS connected_database, CURRENT_USER AS running_as,
 ${Number(ctx.version)} AS expected_major, pg_catalog.current_setting('server_version_num')::integer / 10000 AS actual_major,
 r.rolsuper AS is_superuser, r.rolcreaterole AS can_create_roles,
 EXISTS (SELECT 1 FROM pg_catalog.pg_roles x WHERE x.rolname='rds_superuser' AND pg_catalog.pg_has_role(CURRENT_USER, x.oid, 'MEMBER')) AS member_of_rds_superuser,
 CASE WHEN pg_catalog.current_setting('server_version_num')::integer / 10000 <> ${Number(ctx.version)} THEN 'FAIL'
      WHEN r.rolsuper OR r.rolcreaterole OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles x WHERE x.rolname='rds_superuser' AND pg_catalog.pg_has_role(CURRENT_USER, x.oid, 'MEMBER')) THEN 'PASS'
      ELSE 'WARN' END AS verdict,
 CASE WHEN pg_catalog.current_setting('server_version_num')::integer / 10000 <> ${Number(ctx.version)} THEN 'Major version does not match the plan. Regenerate for this version.'
      WHEN r.rolsuper OR r.rolcreaterole OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles x WHERE x.rolname='rds_superuser' AND pg_catalog.pg_has_role(CURRENT_USER, x.oid, 'MEMBER')) THEN 'Connected as expected.'
      ELSE 'Not superuser, CREATEROLE or rds_superuser member. The script may still work if you own the objects, but role creation will fail.' END AS detail
FROM pg_catalog.pg_roles r WHERE r.rolname = CURRENT_USER;`);

  const roleRows = [
    ...[...found.createRoles].map((name) => [name, "created_or_reused"]),
    ...[...found.needRoles].map((name) => [name, "must_exist"]),
  ];
  if (roleRows.length)
    blocks.push(`-- Check 2: roles the plan creates, reuses or depends on.
SELECT wanted.name AS role_name, wanted.expectation,
 r.oid IS NOT NULL AS exists_now, r.rolcanlogin AS can_login,
 (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS elevated,
 CASE WHEN wanted.expectation='must_exist' AND r.oid IS NULL THEN 'FAIL'
      WHEN r.oid IS NOT NULL AND (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) THEN 'WARN'
      ELSE 'PASS' END AS verdict,
 CASE WHEN wanted.expectation='must_exist' AND r.oid IS NULL THEN 'Role does not exist yet. Create it first or fix the name.'
      WHEN wanted.expectation='created_or_reused' AND r.oid IS NULL THEN 'Will be created by the setup script.'
      WHEN r.oid IS NOT NULL AND (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) THEN 'Exists with elevated attributes. The setup script refuses elevated groups and leaves existing logins unchanged; check this is intended.'
      ELSE 'Exists as expected.' END AS detail
FROM (VALUES ${roleRows.map(([n, e]) => `(${l(n)}, ${l(e)})`).join(", ")}) wanted(name, expectation)
LEFT JOIN pg_catalog.pg_roles r ON r.rolname = wanted.name
ORDER BY wanted.name;`);

  const schemaRows = [
    ...[...found.schemas].map((name) => [name, "must_exist"]),
    ...[...found.createSchemas].map((name) => [name, "created_if_missing"]),
  ];
  if (schemaRows.length)
    blocks.push(`-- Check 3: schemas, their owners, and what PUBLIC can already do.
SELECT wanted.name AS schema_name, wanted.expectation,
 n.oid IS NOT NULL AS exists_now, owner.rolname AS current_owner,
 COALESCE((SELECT pg_catalog.string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type) FROM ${aclRows("n.nspacl")} a WHERE a.grantee = 0), '') AS public_privileges,
 CASE WHEN wanted.expectation='must_exist' AND n.oid IS NULL THEN 'FAIL'
      WHEN EXISTS (SELECT 1 FROM ${aclRows("n.nspacl")} a WHERE a.grantee = 0) THEN 'WARN'
      ELSE 'PASS' END AS verdict,
 CASE WHEN wanted.expectation='must_exist' AND n.oid IS NULL THEN 'Schema does not exist in this database. Wrong database, or create it first.'
      WHEN wanted.expectation='created_if_missing' AND n.oid IS NULL THEN 'Will be created by the setup script.'
      WHEN EXISTS (SELECT 1 FROM ${aclRows("n.nspacl")} a WHERE a.grantee = 0 AND a.privilege_type='CREATE') THEN 'PUBLIC can CREATE here, so every role can already create objects. Consider REVOKE CREATE ON SCHEMA from PUBLIC.'
      WHEN EXISTS (SELECT 1 FROM ${aclRows("n.nspacl")} a WHERE a.grantee = 0) THEN 'PUBLIC already has access here, so grants to one role are not the whole story.'
      ELSE 'Exists, no PUBLIC access.' END AS detail
FROM (VALUES ${schemaRows.map(([n, e]) => `(${l(n)}, ${l(e)})`).join(", ")}) wanted(name, expectation)
LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = wanted.name
LEFT JOIN pg_catalog.pg_roles owner ON owner.oid = n.nspowner
ORDER BY wanted.name;`);

  if (found.databases.size)
    blocks.push(`-- Check 4: databases named by the plan, and what PUBLIC can already do.
SELECT wanted.name AS database_name,
 d.oid IS NOT NULL AS exists_now, owner.rolname AS current_owner,
 COALESCE((SELECT pg_catalog.string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type) FROM ${aclRows("d.datacl")} a WHERE a.grantee = 0), '') AS public_privileges,
 CASE WHEN d.oid IS NULL THEN 'FAIL'
      WHEN EXISTS (SELECT 1 FROM ${aclRows("d.datacl")} a WHERE a.grantee = 0 AND a.privilege_type IN ('CREATE','TEMPORARY')) THEN 'WARN'
      ELSE 'PASS' END AS verdict,
 CASE WHEN d.oid IS NULL THEN 'Database does not exist in this cluster.'
      WHEN EXISTS (SELECT 1 FROM ${aclRows("d.datacl")} a WHERE a.grantee = 0 AND a.privilege_type IN ('CREATE','TEMPORARY')) THEN 'PUBLIC can create schemas or temp tables here. CONNECT for one role is not the whole story.'
      ELSE 'Exists as expected.' END AS detail
FROM (VALUES ${values([...found.databases])}) wanted(name)
LEFT JOIN pg_catalog.pg_database d ON d.datname = wanted.name
LEFT JOIN pg_catalog.pg_roles owner ON owner.oid = d.datdba
ORDER BY wanted.name;`);

  return {
    sql: `-- PG role grantor | READ-ONLY preflight checks | ${ctx.platform} ${ctx.version}
-- Run yourself BEFORE the setup script, in the intended database.
-- Every row carries a verdict: PASS = as expected, WARN = read the detail,
-- FAIL = fix this first or the setup script will stop or mislead.
-- SELECT only. Nothing is created, changed or granted by this script.
-- A PASS here does not guarantee the setup script succeeds: ownership of
-- individual objects, lock contention and later operations still matter.

${blocks.join("\n\n")}
`,
  };
}
