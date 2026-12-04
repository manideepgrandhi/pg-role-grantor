// The role wizard: one role (who), one access level (what), optional groups.
// expandRole turns a wizard role into ordinary operations, each tagged with a
// run phase: 0 = roles, 1 = access, 2 = group membership. The generator emits
// phases in that order, so a role always exists before it is granted anything.
import { names } from "./sql-input.js";
const fail = (message) => {
  throw new Error(message);
};
export const WHO = {
  login: "New login user",
  group: "New group (NOLOGIN)",
  existing: "Existing role",
};
export const LEVELS = {
  read: {
    title: "Read-only",
    help: "Connect, see the schemas, SELECT on tables, SELECT + USAGE on sequences, run functions.",
  },
  write: {
    title: "Read-write",
    help: "Read-only plus INSERT, UPDATE, DELETE, TRUNCATE on tables.",
  },
  execute: {
    title: "Execute (functions)",
    help: "Connect, see the schemas, run functions and procedures. No table access.",
  },
  developer: {
    title: "Developer / create objects",
    tag: "New",
    help: "Create tables, views and functions in the schemas (USAGE + CREATE) and temporary tables in the database (TEMPORARY). Plus CONNECT.",
  },
  owner: {
    title: "Owner",
    help: "ALL PRIVILEGES on the database, the schemas and every table, sequence and routine in them. Optionally take over the schemas.",
  },
  custom: {
    title: "Custom",
    help: "Tick the exact privileges per object type.",
  },
};
// Object types the Custom level offers, with their catalog keys.
export const CUSTOM_TYPES = {
  database: ["CONNECT", "CREATE", "TEMPORARY"],
  schema: ["USAGE", "CREATE"],
  table: [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
  ],
  sequence: ["USAGE", "SELECT", "UPDATE"],
  routine: ["EXECUTE"],
};
export const DEFAULT_TYPES = ["table", "sequence", "routine", "type"];
// Levels whose default-privileges box starts ticked (matches the old profiles).
export const DEFAULTS_ON = ["read", "write", "execute"];
const DML = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"];
const ALL = ["ALL PRIVILEGES"];
// database/schema privileges, existing objects (ALL ... IN SCHEMA), and the
// matching future-object defaults for one level.
export function levelGrants(level, custom = {}) {
  switch (level) {
    case "read":
    case "write":
      return {
        database: ["CONNECT"],
        schema: ["USAGE"],
        objects: [
          ["table", level === "read" ? ["SELECT"] : DML],
          ["sequence", ["SELECT", "USAGE"]],
          ["function", ["EXECUTE"]],
        ],
        defaults: [
          ["table", level === "read" ? ["SELECT"] : DML],
          ["sequence", ["SELECT", "USAGE"]],
          ["routine", ["EXECUTE"]],
          ["type", ["USAGE"]],
        ],
      };
    case "execute":
      return {
        database: ["CONNECT"],
        schema: ["USAGE"],
        objects: [["routine", ["EXECUTE"]]],
        defaults: [["routine", ["EXECUTE"]]],
      };
    case "developer":
      return {
        database: ["CONNECT", "TEMPORARY"],
        schema: ["USAGE", "CREATE"],
        objects: [],
        defaults: [
          ["table", DML],
          ["sequence", ["SELECT", "USAGE"]],
          ["routine", ["EXECUTE"]],
          ["type", ["USAGE"]],
        ],
      };
    case "owner":
      return {
        database: ALL,
        schema: ALL,
        objects: [
          ["table", ALL],
          ["sequence", ALL],
          ["routine", ALL],
        ],
        defaults: [
          ["table", ALL],
          ["sequence", ALL],
          ["routine", ALL],
          ["type", ALL],
        ],
      };
    case "custom": {
      const pick = (key) => {
        const list = custom[key] ?? [];
        if (!Array.isArray(list)) fail("Custom privileges must be lists.");
        for (const p of list)
          if (!CUSTOM_TYPES[key].includes(p))
            fail(`${p} is not a Custom ${key} privilege.`);
        return [...new Set(list)];
      };
      const objects = ["table", "sequence", "routine"]
        .map((key) => [key, pick(key)])
        .filter(([, list]) => list.length);
      const out = {
        database: pick("database"),
        schema: pick("schema"),
        objects,
        defaults: objects,
      };
      if (!out.database.length && !out.schema.length && !objects.length)
        fail("Tick at least one Custom privilege.");
      return out;
    }
    default:
      fail("Invalid access level.");
  }
}
const RESERVED = /^(pg_|rds|aurora)/i;
export function expandRole(ctx, op) {
  if (!Object.hasOwn(WHO, op.who)) fail("Invalid role type.");
  const name = names([op.name])[0];
  if (op.who !== "existing" && (RESERVED.test(name) || name === "PUBLIC"))
    fail("Choose a role name that does not start with pg_, rds or aurora.");
  if (name === "PUBLIC") fail("PUBLIC cannot be used here.");
  if (op.who !== "login" && op.password !== undefined)
    fail("A password is accepted only for a new login user.");
  const database = names([op.database])[0];
  const schemas = names(op.schemas);
  const groups = names(op.groups, true);
  if (groups.includes(name)) fail(`${name} cannot join itself as a group.`);
  for (const g of groups)
    if (RESERVED.test(g) || g === "PUBLIC")
      fail(
        "Groups here are your own NOLOGIN groups. Grant predefined or AWS roles with Membership under More.",
      );
  const creators = names(op.creators, true);
  const types = op.defaultTypes ?? DEFAULT_TYPES;
  if (!Array.isArray(types) || types.some((t) => !DEFAULT_TYPES.includes(t)))
    fail("Invalid default-privilege object type.");
  const level = levelGrants(op.level, op.custom);
  const grantees = [name];
  const parts = [];
  const add = (phase, part) => parts.push({ ...part, phase });
  add(
    0,
    op.who === "existing"
      ? { kind: "require", roles: [name] }
      : op.who === "login"
        ? { kind: "group", group: name, login: true, password: op.password }
        : { kind: "group", group: name },
  );
  for (const g of groups)
    add(
      0,
      op.createGroups === false
        ? { kind: "require", roles: [g] }
        : { kind: "group", group: g },
    );
  const grant = { kind: "object", action: "grant", grantees };
  if (level.database.length)
    add(1, {
      ...grant,
      object: "database",
      targets: [database],
      privileges: level.database,
    });
  if (level.schema.length)
    add(1, {
      ...grant,
      object: "schema",
      targets: schemas,
      privileges: level.schema,
    });
  for (const [object, privileges] of level.objects)
    add(1, { ...grant, object, privileges, scope: "all", schemas });
  if (op.level === "owner" && op.ownSchema)
    for (const schema of schemas)
      add(1, { kind: "schemaOwner", schema, owner: name });
  if (op.defaults)
    for (const [object, privileges] of level.defaults)
      if (types.includes(object))
        add(1, {
          kind: "default",
          action: "grant",
          grantees,
          object,
          privileges,
          schemas,
          creators,
        });
  if (groups.length)
    add(2, {
      kind: "membership",
      roles: groups,
      members: [name],
      ...(ctx.version >= 16 ? { admin: false, inherit: true, set: false } : {}),
    });
  return parts;
}
// Name -> "login" | "group" for clash checks across a whole plan.
export function roleKinds(op) {
  if (op.kind === "group")
    return [[names([op.group])[0], op.login === true ? "login" : "group"]];
  if (op.kind === "profile") return [[names([op.group])[0], "group"]];
  if (op.kind === "role") {
    const out = names(op.groups, true).map((g) => [g, "group"]);
    if (op.who !== "existing")
      out.unshift([
        names([op.name])[0],
        op.who === "login" ? "login" : "group",
      ]);
    return out;
  }
  return [];
}
export function roleTitle(op) {
  const name = String(op.name ?? "").trim();
  const groups = names(op.groups, true);
  return `${name} (${WHO[op.who]?.toLowerCase() ?? "role"}): ${LEVELS[op.level]?.title ?? op.level} on ${names(op.schemas, true).join(", ")} in ${String(op.database ?? "").trim()}${op.defaults ? ", with default privileges" : ""}${groups.length ? `; joins ${groups.join(", ")}` : ""}`;
}
