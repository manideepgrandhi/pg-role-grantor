// SQL for moving object ownership safely: a read-only pre-check, a catalog-driven
// ALTER ... OWNER TO loop limited to chosen schemas, and run-time warnings.
// Pure text builders, no browser or database dependencies.
import { identifier, literal, names, doBlock } from "./sql-input.js";
const list = (items) => `ARRAY[${items.map(literal).join(", ")}]::text[]`;
// Every object kind a role can own in one database that this tool knows how to
// move one by one. `ext` = member of an extension (never moved), `dependent` =
// sequence owned by a column or identity (moves with its table).
const OBJECTS = "pg_temp.grantor_objects";
const objectsView = (owners) => `CREATE TEMP VIEW grantor_objects AS
WITH old AS (
  SELECT oid, rolname FROM pg_catalog.pg_roles WHERE rolname = ANY(${list(owners)})
), objs AS (
  SELECT n.nspname AS schema, o.rolname AS owner,
    CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view'
      WHEN 'S' THEN 'sequence' ELSE 'foreign table' END AS type,
    CASE c.relkind WHEN 'r' THEN 'TABLE' WHEN 'p' THEN 'TABLE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
      WHEN 'S' THEN 'SEQUENCE' ELSE 'FOREIGN TABLE' END AS ddl,
    pg_catalog.format('%I.%I', n.nspname, c.relname) AS name,
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e') AS ext,
    c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.deptype IN ('a', 'i')) AS dependent,
    false AS secdef, c.relrowsecurity AS rls
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN old o ON o.oid = c.relowner
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
  UNION ALL
  SELECT n.nspname, o.rolname, CASE p.prokind WHEN 'p' THEN 'procedure' WHEN 'a' THEN 'aggregate' ELSE 'function' END,
    CASE p.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END,
    p.oid::pg_catalog.regprocedure::text,
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'),
    false, p.prosecdef, false
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace JOIN old o ON o.oid = p.proowner
  UNION ALL
  SELECT n.nspname, o.rolname, CASE t.typtype WHEN 'e' THEN 'enum type' WHEN 'd' THEN 'domain' WHEN 'r' THEN 'range type' ELSE 'composite type' END,
    CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END,
    pg_catalog.format('%I.%I', n.nspname, t.typname),
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e'),
    false, false, false
  FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace JOIN old o ON o.oid = t.typowner
  WHERE t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_catalog.pg_class k WHERE k.oid = t.typrelid AND k.relkind = 'c'))
  UNION ALL
  SELECT n.nspname, o.rolname, 'schema', 'SCHEMA', pg_catalog.quote_ident(n.nspname),
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_namespace'::regclass AND d.objid = n.oid AND d.deptype = 'e'),
    false, false, false
  FROM pg_catalog.pg_namespace n JOIN old o ON o.oid = n.nspowner
  WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
)
SELECT * FROM objs;`;
// Creates the helper view, runs the steps that read it, then drops it again.
export const withObjects = (owners, ...steps) =>
  [
    "-- Helper view (temporary, dropped below): everything these roles own in this database.",
    objectsView(owners),
    ...steps,
    `DROP VIEW ${OBJECTS};`,
  ].join("\n\n");
// Rows this script moves: inside the chosen schemas, not extension members,
// not a sequence that moves with its table. `schemas` null = everything.
const movable = (schemas) =>
  `NOT ext AND NOT dependent${schemas ? ` AND schema = ANY(${list(schemas)})` : ""}`;
export function preCheck(owners, schemas, to) {
  const inScope = movable(schemas);
  return `-- Pre-check (read-only): what ${owners.map(identifier).join(", ")} own in this database, by schema and type.
-- moved_by_this_script = rows that change owner to ${identifier(to)} below.
SELECT schema, type, owner, count(*) AS objects${schemas ? `,\n  count(*) FILTER (WHERE ${inScope}) AS moved_by_this_script` : ",\n  count(*) AS moved_by_this_script"}
FROM ${OBJECTS} GROUP BY schema, type, owner ORDER BY schema, type, owner;`;
}
// Static comment warnings plus a run-time list of the actual objects.
export function riskNotice(owners, schemas, to) {
  const where = schemas ? ` AND ${movable(schemas)}` : "";
  const body = `DECLARE r record;
BEGIN
  FOR r IN
    SELECT type, name, owner, secdef, rls FROM ${OBJECTS} WHERE (secdef OR rls)${where} ORDER BY schema, name
  LOOP
    IF r.secdef THEN
      RAISE WARNING 'SECURITY DEFINER % % runs with the owner''s rights: after the move that is %, not %.', r.type, r.name, ${literal(to)}, r.owner;
    END IF;
    IF r.rls THEN
      RAISE WARNING 'Row level security is on for % %: the owner bypasses it unless FORCE ROW LEVEL SECURITY is set, so % will bypass its policies.', r.type, r.name, ${literal(to)};
    END IF;
  END LOOP;
END;`;
  return `-- WARNING: SECURITY DEFINER functions run with their owner's rights, and an owner bypasses row level
-- security on its own tables (unless FORCE ROW LEVEL SECURITY is set). Moving them changes whose rights apply.
-- The block below prints each one that will change owner as a WARNING.
${doBlock("risk", body)}`;
}
// ALTER ... OWNER TO for each qualifying object, built from the catalog at run time.
export function moveChosen(
  owners,
  schemas,
  to,
  label = "Moved",
  schemaFirst = false,
) {
  const body = `DECLARE r record; moved integer := 0;
BEGIN
  FOR r IN
    SELECT ddl, name FROM ${OBJECTS} WHERE ${movable(schemas)}
    ORDER BY CASE ddl WHEN 'SCHEMA' THEN ${schemaFirst ? 0 : 2} ELSE 1 END, schema, name
  LOOP
    EXECUTE pg_catalog.format('ALTER %s %s OWNER TO %I', r.ddl, r.name, ${literal(to)});
    moved := moved + 1;
  END LOOP;
  RAISE NOTICE '${label} % object(s) to %', moved, ${literal(to)};
END;`;
  return doBlock("move", body);
}
export function lockTimeout() {
  return "SET LOCAL lock_timeout = '5s';";
}
// The whole ownership move for one `reassign` operation.
export function ownershipMove(op, warnings) {
  const owners = names(op.owners),
    to = names([op.to])[0];
  const everything = op.move === "all";
  const schemas = everything ? null : names(op.schemas);
  warnings.push(
    everything
      ? "REASSIGN OWNED runs per database and moves every object the old owner owns in the connected database (all schemas, not only the chosen ones), and any database or tablespace it owns. Privileges granted to the old owner are not moved. Connect to the right database first."
      : `Chosen schemas only: ownership changes object by object for tables, views, materialized views, sequences, functions, procedures, types, domains and the schema itself in ${schemas.join(", ")}. Extension members, and sequences owned by a column, are skipped (a column-owned sequence follows its table). Objects in other schemas, databases, tablespaces and any other object kinds stay with the old owner. Privileges are not moved. Connect to the right database first.`,
    "The move takes a lock on each object. The script sets lock_timeout to 5 seconds for this transaction, so it fails and rolls back instead of waiting behind a busy table. Run it in a quiet period.",
    "SECURITY DEFINER functions and row level security tables change owner with the move. The script prints a WARNING for each one at run time.",
  );
  return withObjects(
    owners,
    preCheck(owners, schemas, to),
    riskNotice(owners, schemas, to),
    lockTimeout(),
    everything
      ? `REASSIGN OWNED BY ${owners.map(identifier).join(", ")} TO ${identifier(to)};`
      : moveChosen(owners, schemas, to),
  );
}
