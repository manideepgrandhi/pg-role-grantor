// The role wizard: one role (who), one access level (what), optional groups.
// expandRole turns a wizard role into ordinary operations, each tagged with a
// run phase: 0 = roles, 1 = access, 2 = group membership. The generator emits
// phases in that order, so a role always exists before it is granted anything.
import { names } from "./sql-input.js";
import { offboardPlan } from "./offboard.js";
const fail = (message) => {
  throw new Error(message);
};
export const WHO = {
  login: "New login user",
  group: "New group (NOLOGIN)",
  existing: "Existing role",
  remove: "Remove a login",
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
  shared: {
    title: "Shared owner group",
    tag: "New",
    help: "Several logins own and manage the same objects: they share a NOLOGIN owner group, and existing objects can be moved to it so each login can ALTER or DROP them.",
  },
  groups: {
    title: "Groups only (no direct grants)",
    tag: "New",
    help: "Create or check the role and add it to existing groups in step 3, with no extra direct grants.",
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
// Shared owner group: step 1's role plus the listed logins become members of a
// NOLOGIN owner group. Existing objects of the current owners can be moved to
// it with REASSIGN OWNED (phase 3, last: it is the part that changes owners).
function expandShared(ctx, op, name) {
  if (op.who === "group")
    fail("Shared owner group needs a login or an existing role in step 1.");
  const group = names([op.ownerGroup])[0];
  if (RESERVED.test(group) || group === "PUBLIC")
    fail(
      "Choose an owner group name that does not start with pg_, rds or aurora.",
    );
  if (group === name) fail("The owner group must differ from the step 1 role.");
  const sharers = names(op.sharers, true).filter((n) => n !== name);
  if (sharers.includes(group))
    fail("The owner group cannot also be one of the logins that share it.");
  const reassign = op.reassign !== false;
  const owners = names(op.owners, true);
  const move = op.move ?? "schemas";
  if (!["schemas", "all"].includes(move)) fail("Invalid move choice.");
  if (reassign && !owners.length)
    fail(
      "Name the current owner role(s) whose objects move, or untick REASSIGN OWNED.",
    );
  if (owners.includes(group))
    fail("REASSIGN OWNED cannot start from the owner group itself.");
  for (const n of [...sharers, ...owners])
    if (RESERVED.test(n) || n === "PUBLIC")
      fail(
        "Shared logins and current owners must be your own roles, not pg_, rds or aurora roles.",
      );
  const database = names([op.database])[0];
  const schemas = names(op.schemas);
  const types = op.defaultTypes ?? DEFAULT_TYPES;
  if (!Array.isArray(types) || types.some((t) => !DEFAULT_TYPES.includes(t)))
    fail("Invalid default-privilege object type.");
  const parts = [];
  const add = (phase, part) => parts.push({ ...part, phase });
  add(
    0,
    op.who === "existing"
      ? { kind: "require", roles: [name] }
      : { kind: "group", group: name, login: true, password: op.password },
  );
  add(0, { kind: "group", group });
  const others = [...new Set([...sharers, ...owners])].filter(
    (n) => n !== name,
  );
  if (others.length) add(0, { kind: "require", roles: others });
  const grant = { kind: "object", action: "grant", grantees: [group] };
  add(1, {
    ...grant,
    object: "database",
    targets: [database],
    privileges: ["CONNECT"],
  });
  add(1, {
    ...grant,
    object: "schema",
    targets: schemas,
    privileges: ["USAGE", "CREATE"],
  });
  if (op.defaults) {
    const creators = [...new Set([name, ...sharers, ...owners])];
    for (const object of ["table", "sequence", "routine", "type"])
      if (types.includes(object))
        add(1, {
          kind: "default",
          action: "grant",
          grantees: [group],
          object,
          privileges: ALL,
          schemas,
          creators,
        });
  }
  add(2, {
    kind: "membership",
    roles: [group],
    members: [name, ...sharers],
    ...(ctx.version >= 16 ? { inherit: true, set: true } : {}),
  });
  if (reassign)
    add(3, { kind: "reassign", owners, to: group, database, schemas, move });
  return parts;
}
// Groups only: phase 0 creates or checks the step 1 role (with its password
// for a new login) and checks or creates the listed groups, phase 2 adds the
// memberships. No database, schema, object or default-privilege grants.
function expandGroupsOnly(ctx, op, name) {
  const groups = names(op.groups, true);
  if (!groups.length)
    fail("Groups only needs at least one group to join in step 3.");
  if (groups.includes(name)) fail(`${name} cannot join itself as a group.`);
  for (const g of groups)
    if (RESERVED.test(g) || g === "PUBLIC")
      fail(
        "Groups here are your own NOLOGIN groups. Grant predefined or AWS roles with Membership under More.",
      );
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
  add(2, {
    kind: "membership",
    roles: groups,
    members: [name],
    ...(ctx.version >= 16 ? { admin: false, inherit: true, set: false } : {}),
  });
  return parts;
}
export function expandRole(ctx, op) {
  if (!Object.hasOwn(WHO, op.who)) fail("Invalid role type.");
  if (op.who === "remove") {
    const plan = offboardPlan(op);
    return [{ phase: 0, kind: "offboard", ...plan }];
  }
  const name = names([op.name])[0];
  if (op.who !== "existing" && (RESERVED.test(name) || name === "PUBLIC"))
    fail("Choose a role name that does not start with pg_, rds or aurora.");
  if (name === "PUBLIC") fail("PUBLIC cannot be used here.");
  if (op.who !== "login" && op.password !== undefined)
    fail("A password is accepted only for a new login user.");
  if (op.level === "shared") return expandShared(ctx, op, name);
  if (op.level === "groups") return expandGroupsOnly(ctx, op, name);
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
    if (op.who === "remove") return [];
    const out = names(op.groups, true).map((g) => [g, "group"]);
    if (op.level === "shared") {
      out.push([names([op.ownerGroup])[0], "group"]);
      for (const n of names(op.sharers, true)) out.push([n, "login"]);
    }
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
  if (op.who === "remove")
    return `${name} (remove a login): objects go to ${String(op.takeover ?? "").trim()}; databases ${names(op.databases, true).join(", ")}; DROP ROLE at the end`;
  if (op.level === "shared")
    return `${name} (${WHO[op.who]?.toLowerCase()}): Shared owner group ${String(op.ownerGroup ?? "").trim()} with ${[...new Set([name, ...names(op.sharers, true)])].join(", ")} on ${names(op.schemas, true).join(", ")} in ${String(op.database ?? "").trim()}${op.reassign !== false ? (op.move === "all" ? `; REASSIGN OWNED BY ${names(op.owners, true).join(", ")} (everything in the database)` : `; move objects owned by ${names(op.owners, true).join(", ")} (chosen schemas)`) : "; no ownership move"}${op.defaults ? ", with default privileges" : ""}`;
  if (op.level === "groups")
    return `${name} (${WHO[op.who]?.toLowerCase() ?? "role"}): Groups only (no direct grants)${groups.length ? `; joins ${groups.join(", ")}` : "; no groups chosen yet"}`;
  return `${name} (${WHO[op.who]?.toLowerCase() ?? "role"}): ${LEVELS[op.level]?.title ?? op.level} on ${names(op.schemas, true).join(", ")} in ${String(op.database ?? "").trim()}${op.defaults ? ", with default privileges" : ""}${groups.length ? `; joins ${groups.join(", ")}` : ""}`;
}
