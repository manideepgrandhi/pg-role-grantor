import {
  identifier,
  names,
  qualified,
  argumentType,
  quoted,
  literal,
} from "./sql-input.js";
export { identifier, names, qualified, argumentType } from "./sql-input.js";
import { fdwSetup } from "./fdw.js";
import {
  ownershipMove,
  moveChosen,
  lockTimeout,
  withObjects,
} from "./ownership.js";
import { offboardScript, offboardUndoNote } from "./offboard.js";
import { expandRole, roleKinds } from "./wizard-plan.js";
import { catalog, predefined, PLATFORMS, GENERAL_WARNINGS } from "./catalog.js";
const fail = (message) => {
  throw new Error(message);
};
function oneOf(value, values, label) {
  if (!values.includes(value)) fail(`Invalid ${label}.`);
  return value;
}
function grantees(op) {
  return op.public ? "PUBLIC" : quoted(op.grantees);
}
function clauses(op, privileges, target) {
  const action = oneOf(op.action ?? "grant", ["grant", "revoke"], "action");
  if (action === "grant" && op.optionOnly)
    fail("Grant-option-only is a REVOKE option.");
  if (action === "revoke" && op.grantOption)
    fail("WITH GRANT OPTION is a GRANT option.");
  if (op.public && op.grantOption)
    fail("PUBLIC cannot receive a grant option.");
  if (action === "grant")
    return `GRANT ${privileges} ON ${target} TO ${grantees(op)}${op.grantOption ? " WITH GRANT OPTION" : ""};`;
  const behavior = oneOf(
    op.behavior ?? "RESTRICT",
    ["CASCADE", "RESTRICT"],
    "revoke behavior",
  );
  return `REVOKE ${op.optionOnly ? "GRANT OPTION FOR " : ""}${privileges} ON ${target} FROM ${grantees(op)} ${behavior};`;
}
function permissionList(op, entry) {
  const list = op.privileges;
  if (!Array.isArray(list) || !list.length)
    fail("Select at least one permission.");
  for (const p of list)
    if (!entry.privileges.includes(p) && p !== "ALL PRIVILEGES")
      fail(`${p} is not supported for this object and version.`);
  if (list.includes("ALL PRIVILEGES") && list.length !== 1)
    fail("Choose ALL PRIVILEGES or individual permissions, not both.");
  return [...new Set(list)];
}
function grantOne(ctx, op, warnings) {
  const entry = catalog(ctx.version)[op.object];
  if (!entry) fail("Object type is not available in the selected version.");
  const perms = permissionList(op, entry);
  let target;
  if (op.scope === "all") {
    if (!entry.all)
      fail("This object type does not support ALL ... IN SCHEMA.");
    target = `ALL ${entry.all} IN SCHEMA ${quoted(op.schemas)}`;
  } else {
    oneOf(op.scope ?? "named", ["named"], "object scope");
    const objects = names(op.targets);
    if (entry.routine) {
      if (objects.length !== 1)
        fail(
          "Add one routine per operation to specify its overload precisely.",
        );
      const args = String(op.argTypes ?? "")
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean)
        .map(argumentType);
      target = `${entry.keyword} ${qualified(objects[0])}(${args.join(", ")})`;
    } else if (op.object === "largeobject") {
      if (
        objects.some((x) => !/^[1-9][0-9]*$/.test(x) || BigInt(x) > 4294967295n)
      )
        fail("Large object OIDs must be integers from 1 to 4294967295.");
      target = `${entry.keyword} ${objects.join(", ")}`;
    } else
      target = `${entry.keyword} ${objects.map(entry.qualified ? qualified : identifier).join(", ")}`;
  }
  let text = perms.join(", ");
  if (op.object === "column") {
    const cols = quoted(op.columns);
    text = perms.map((p) => `${p} (${cols})`).join(", ");
    warnings.push(
      "Column grants do not override table-level grants. Revoking a column privilege does not remove a table-level privilege.",
    );
  }
  if (entry.routine)
    warnings.push(
      "Routines normally have PUBLIC EXECUTE. A SECURITY DEFINER routine may expose more access than table grants. Use exact input argument types to select an overload; omit pure OUT arguments.",
    );
  if (["type", "domain", "language"].includes(op.object))
    warnings.push(
      "PUBLIC may already have USAGE. A direct revoke does not remove access obtained through PUBLIC or another role.",
    );
  if (op.object === "table")
    warnings.push(
      "TABLE syntax also covers views and foreign tables. Actual operations depend on the relation kind, view rules, and foreign server support.",
    );
  if (
    ctx.platform === "aurora" &&
    ["parameter", "tablespace", "fdw", "language"].includes(op.object)
  )
    warnings.push(
      "Aurora manages host-level capabilities. SQL syntax does not imply permission or feature availability. ALTER SYSTEM uses managed parameter groups rather than normal server administration. Check the exact engine release and AWS restrictions.",
    );
  return clauses(op, text, target);
}
function defaultOne(ctx, op, warnings) {
  const entry = catalog(ctx.version)[op.object];
  if (!entry?.defaults)
    fail(
      "Default privileges support only tables, sequences, routines, types, and schemas.",
    );
  const schemas = names(op.schemas, true);
  if (op.object === "schema" && schemas.length)
    fail("Default privileges on schemas must be global, without IN SCHEMA.");
  const creators = names(op.creators, true);
  warnings.push(
    creators.length
      ? "Defaults affect only future objects created by the listed creator roles in this database. Membership does not inherit creator defaults; use SET ROLE during deployment or configure every actual creator."
      : "No creator roles listed: defaults apply only to objects later created by the role that runs this script (CURRENT_USER), not by other owner or creator roles.",
  );
  if (op.action === "revoke" && schemas.length)
    warnings.push(
      "Per-schema REVOKE only undoes per-schema grants. It cannot remove a global default or built-in PUBLIC permission. Use global defaults to remove PUBLIC EXECUTE or TYPE USAGE.",
    );
  if (["routine", "type"].includes(op.object))
    warnings.push(
      "New routines normally grant PUBLIC EXECUTE, and new types grant PUBLIC USAGE. Removing these requires a global default REVOKE per creator and separate revokes on existing objects. Routine defaults include both functions and procedures.",
    );
  return `ALTER DEFAULT PRIVILEGES${creators.length ? ` FOR ROLE ${creators.map(identifier).join(", ")}` : ""}${schemas.length ? ` IN SCHEMA ${schemas.map(identifier).join(", ")}` : ""}\n  ${clauses(op, permissionList(op, entry).join(", "), entry.defaults)}`;
}
// Object types that need their own target fields cannot share one grant form.
export const SINGLE_TYPES = ["column", "largeobject", "parameter"];
// Expands a multi-type grant into one operation per type, keeping only the
// privileges each type supports. A legacy single `object` passes through.
export function splitObjects(ctx, op) {
  const types = op.objects ?? [op.object];
  if (!Array.isArray(types) || !types.length)
    fail("Select at least one object type.");
  const unique = [...new Set(types)];
  if (unique.length === 1) {
    const { objects, ...rest } = op;
    return [{ ...rest, object: unique[0] }];
  }
  const entries = catalog(ctx.version);
  const list = op.privileges;
  if (!Array.isArray(list) || !list.length)
    fail("Select at least one permission.");
  if (list.includes("ALL PRIVILEGES") && list.length !== 1)
    fail("Choose ALL PRIVILEGES or individual permissions, not both.");
  for (const key of unique) {
    const entry = entries[key];
    if (!entry) fail("Object type is not available in the selected version.");
    if (SINGLE_TYPES.includes(key))
      fail(`${entry.label} needs its own operation. Select it alone.`);
    if (op.kind === "default" && !entry.defaults)
      fail(`${entry.label} has no default privileges.`);
    if (op.kind === "object" && op.scope === "all" && !entry.all)
      fail(`${entry.label} does not support ALL ... IN SCHEMA.`);
    if (op.kind === "object" && op.scope !== "all" && entry.routine)
      fail(`${entry.label} needs its own operation to name an exact overload.`);
  }
  if (
    op.kind === "object" &&
    op.scope !== "all" &&
    new Set(unique.map((key) => Boolean(entries[key].qualified))).size > 1
  )
    fail(
      "Named objects of these types use different name formats. Add them as separate operations.",
    );
  for (const p of list)
    if (
      p !== "ALL PRIVILEGES" &&
      !unique.some((key) => entries[key].privileges.includes(p))
    )
      fail(`${p} is not supported for any selected object type.`);
  return unique.map((key) => {
    const privileges = list.includes("ALL PRIVILEGES")
      ? list
      : list.filter((p) => entries[key].privileges.includes(p));
    if (!privileges.length)
      fail(
        `None of the selected permissions apply to ${entries[key].label}. Choose ${entries[key].privileges.join(", ")} or clear that type.`,
      );
    const { objects, ...rest } = op;
    return { ...rest, object: key, privileges };
  });
}
function objectGrant(ctx, op, warnings) {
  return splitObjects(ctx, op)
    .map((part) => grantOne(ctx, part, warnings))
    .join("\n");
}
function defaultGrant(ctx, op, warnings) {
  return splitObjects(ctx, op)
    .map((part) => defaultOne(ctx, part, warnings))
    .join("\n");
}
// Access setup profiles. Executor stays routine-only.
const READ_GRANTS = [
  ["object", "table", ["SELECT"]],
  ["default", "table", ["SELECT"]],
  ["object", "sequence", ["SELECT", "USAGE"]],
  ["default", "sequence", ["SELECT", "USAGE"]],
  ["object", "function", ["EXECUTE"]],
  ["default", "routine", ["EXECUTE"]],
  ["default", "type", ["USAGE"]],
];
export function profileGrants(profile) {
  if (profile === "executor")
    return [
      ["object", "routine", ["EXECUTE"]],
      ["default", "routine", ["EXECUTE"]],
    ];
  if (profile === "reader") return READ_GRANTS;
  const write = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"];
  return READ_GRANTS.map((grant) =>
    grant[1] === "table" ? [grant[0], "table", write] : grant,
  );
}
const ROLE_ATTRIBUTES =
  "NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT";
const ELEVATED =
  "rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolinherit";
// `role` is undefined for a required existing role, `{}` for a NOLOGIN group,
// or `{ password }` for a LOGIN role. Existing compatible roles are left as is,
// so a rerun never changes an existing password.
function roleCheck(name, role) {
  const q = identifier(name),
    l = literal(name);
  const login = role?.password !== undefined;
  const create = login
    ? `CREATE ROLE ${q} LOGIN PASSWORD ${literal(role.password)} ${ROLE_ATTRIBUTES};`
    : `CREATE ROLE ${q} NOLOGIN ${ROLE_ATTRIBUTES};`;
  const body = role
    ? `BEGIN\n  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = ${l}) THEN\n    ${create}\n  ELSIF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = ${l} AND (${login ? "NOT rolcanlogin" : "rolcanlogin"} OR ${ELEVATED})) THEN\n    RAISE EXCEPTION '${login ? "Existing login role has incompatible attributes" : "Existing group role has incompatible attributes"}';\n  END IF;\nEND;`
    : `BEGIN\n  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = ${l}) THEN\n    RAISE EXCEPTION 'Required role does not exist';\n  END IF;\nEND;`;
  let delimiter = "$grantor$";
  while (body.includes(delimiter)) delimiter = delimiter.slice(0, -1) + "_$";
  return `DO ${delimiter}\n${body}\n${delimiter};`;
}
function createRole(op, warnings) {
  if (/^(pg_|rds|aurora)/i.test(op.group) || op.group === "PUBLIC")
    fail("Choose a non-reserved group role name.");
  if (op.login === undefined || op.login === false)
    return roleCheck(op.group, {});
  if (op.login !== true) fail("WITH LOGIN must be true or false.");
  const password = op.password;
  if (typeof password !== "string" || !password.trim())
    fail("WITH LOGIN needs a password.");
  if (/[\x00-\x1f\x7f]/.test(password))
    fail("Passwords cannot contain control characters.");
  warnings.push(
    "An existing role with LOGIN and the same safe attributes is left unchanged, including its current password. Rotate it yourself with ALTER ROLE ... PASSWORD.",
  );
  return roleCheck(op.group, { password });
}
function memberGrant(ctx, op, warnings) {
  const roles = names(op.roles),
    members = names(op.members);
  if (roles.includes("PUBLIC") || members.includes("PUBLIC"))
    fail("PUBLIC cannot be used in role membership.");
  for (const role of roles) {
    const built = predefined(ctx.version, ctx.platform).find(
      (r) => r.name === role,
    );
    if (role.startsWith("pg_") && !built)
      fail("This predefined role is not in the selected version catalog.");
    if (built?.disabled) fail(`${role}: ${built.note}`);
    if (role.startsWith("rds") || role.startsWith("aurora"))
      fail(
        "AWS-managed role assignment is not generated. Review AWS documentation and grant authority.",
      );
    if (built) warnings.push(`${role}: ${built.description} ${built.note}`);
  }
  warnings.push(
    "Memberships apply across the cluster. Existing indirect memberships and grantors can preserve access after a revoke.",
  );
  const rolesSql = roles.map(identifier).join(", "),
    membersSql = members.map(identifier).join(", ");
  const action = oneOf(
    op.action ?? "grant",
    ["grant", "revoke"],
    "membership action",
  );
  if (action === "revoke") {
    const option = oneOf(
      op.revokeOption ?? "",
      ["", "ADMIN", "INHERIT", "SET"],
      "membership revoke option",
    );
    if (ctx.version < 16 && ["INHERIT", "SET"].includes(option))
      fail("Per-membership INHERIT and SET options require PostgreSQL 16+.");
    return `REVOKE ${option ? option + " OPTION FOR " : ""}${rolesSql} FROM ${membersSql} ${oneOf(op.behavior ?? "RESTRICT", ["RESTRICT", "CASCADE"], "revoke behavior")};`;
  }
  if (ctx.version < 16) {
    if (op.inherit !== undefined || op.set !== undefined)
      fail("Per-membership INHERIT and SET options require PostgreSQL 16+.");
    warnings.push(
      "On PostgreSQL 14–15, automatic inheritance depends on the member role INHERIT attribute. SET ROLE is available through membership. Omitted ADMIN preserves an existing admin option.",
    );
    return `GRANT ${rolesSql} TO ${membersSql}${op.admin ? " WITH ADMIN OPTION" : ""};`;
  }
  const opts = [
    ["ADMIN", op.admin],
    ["INHERIT", op.inherit],
    ["SET", op.set],
  ].filter(([, v]) => v !== undefined);
  opts.forEach(([, v]) => {
    if (typeof v !== "boolean")
      fail("Membership options must be true or false.");
  });
  return `GRANT ${rolesSql} TO ${membersSql}${opts.length ? ` WITH ${opts.map(([k, v]) => `${k} ${v ? "TRUE" : "FALSE"}`).join(", ")}` : ""};`;
}
function profile(ctx, op, warnings) {
  oneOf(op.profile, ["reader", "writer", "executor"], "access profile");
  const group = names([op.group])[0];
  if (/^(pg_|rds|aurora)/i.test(group) || group === "PUBLIC")
    fail("Choose a non-reserved group role name.");
  const schemas = names(op.schemas),
    creators = names(op.creators, true),
    members = names(op.members, true);
  if (creators.includes(group) || members.includes(group))
    fail("The access group must differ from creators and members.");
  const statements = [
    roleCheck(group, {}),
    ...[...new Set([...creators, ...members])].map((n) => roleCheck(n)),
  ];
  const base = { grantees: [group], action: "grant" };
  statements.push(
    grantOne(
      ctx,
      {
        ...base,
        object: "database",
        targets: names(op.database),
        privileges: ["CONNECT"],
      },
      warnings,
    ),
  );
  statements.push(
    grantOne(
      ctx,
      { ...base, object: "schema", targets: schemas, privileges: ["USAGE"] },
      warnings,
    ),
  );
  for (const [kind, object, privileges] of profileGrants(op.profile))
    statements.push(
      kind === "object"
        ? grantOne(
            ctx,
            { ...base, object, privileges, scope: "all", schemas },
            warnings,
          )
        : defaultOne(
            ctx,
            { ...base, object, privileges, schemas, creators },
            warnings,
          ),
    );
  if (op.profile !== "executor")
    warnings.push(
      "Sequence USAGE allows nextval, which increments sequences. EXECUTE on all functions in these schemas includes functions that write data or run as SECURITY DEFINER.",
      "PostgreSQL has no GRANT ... ON ALL TYPES IN SCHEMA. Type USAGE is a future default only; add a named type grant for existing types.",
    );
  if (members.length)
    statements.push(
      memberGrant(
        ctx,
        {
          roles: [group],
          members,
          ...(ctx.version >= 16
            ? { admin: false, inherit: true, set: false }
            : {}),
        },
        warnings,
      ),
    );
  warnings.push(
    "The setup refuses LOGIN or elevated existing group roles. It adds permissions without clearing existing ACLs, ownership, memberships, or default privileges. Creator and member roles must already exist. No passwords or login roles are created.",
  );
  return statements.join("\n\n");
}
// Role-type labels for the plan-level clash check.
const KIND_LABEL = { login: "LOGIN role", group: "NOLOGIN group" };
// One name cannot be a LOGIN role in one step and a NOLOGIN group in another.
// Without this check the script fails at run time with "incompatible attributes".
export function checkClashes(operations) {
  const seen = new Map();
  operations.forEach((op, index) => {
    for (const [name, kind] of roleKinds(op)) {
      const prev = seen.get(name);
      if (prev && prev.kind !== kind)
        fail(
          `"${name}" is a ${KIND_LABEL[prev.kind]} in step ${prev.step} and a ${KIND_LABEL[kind]} in step ${index + 1}. A role cannot be both. Use a different name for one of them. To create a login and give it access in one run, use the wizard's New login user.`,
        );
      if (!prev) seen.set(name, { kind, step: index + 1 });
    }
  });
}
function requireRoles(op) {
  return names(op.roles)
    .map((name) => roleCheck(name))
    .join("\n\n");
}
function reassignOwned(op, warnings) {
  return ownershipMove(op, warnings);
}
function schemaOwner(op, warnings) {
  warnings.push(
    "ALTER SCHEMA ... OWNER TO needs the role running the script to be a member of the new owner (or a superuser). On RDS and Aurora, GRANT the role to your admin user first. Objects inside the schema keep their current owners.",
  );
  return `ALTER SCHEMA ${identifier(op.schema)} OWNER TO ${identifier(op.owner)};`;
}
function renderPart(ctx, op, warnings) {
  if (op.kind === "profile") return profile(ctx, op, warnings);
  if (op.kind === "object") return objectGrant(ctx, op, warnings);
  if (op.kind === "default") return defaultGrant(ctx, op, warnings);
  if (op.kind === "membership") return memberGrant(ctx, op, warnings);
  if (op.kind === "require") return requireRoles(op);
  if (op.kind === "schemaOwner") return schemaOwner(op, warnings);
  if (op.kind === "reassign") return reassignOwned(op, warnings);
  return createRole(op, warnings);
}
// Run phases: 0 = create or check roles, 1 = access, 2 = membership.
// A stable sort keeps the plan order inside each phase.
const PHASE = { group: 0, require: 0, membership: 2, reassign: 3 };
const scriptHeader = (ctx, what = "") =>
  `-- PG role grantor${what} | ${ctx.platform === "aurora" ? "Aurora PostgreSQL" : "PostgreSQL"} ${ctx.version}\n-- Generated locally. Review permissions, target database, and execution output.\n-- This app makes no connection, executes nothing, and stores no credentials.\n`;
export function generate(context, operations) {
  const ctx = { platform: context.platform, version: Number(context.version) };
  oneOf(ctx.platform, PLATFORMS, "platform");
  catalog(ctx.version);
  if (!Array.isArray(operations)) fail("The script plan must be a list.");
  const warnings = [...GENERAL_WARNINGS];
  if (ctx.platform === "aurora")
    warnings.push(
      "Aurora is managed PostgreSQL, not true superuser access. Catalog syntax follows the selected upstream major; confirm engine-release availability. AWS-managed roles, IAM, parameter groups, and host administration are not configured here.",
    );
  const removing = operations.filter(
    (op) => op?.kind === "role" && op.who === "remove",
  );
  if (removing.length) {
    if (operations.length > 1)
      fail(
        "Remove a login is its own script. Remove the other roles from this script first.",
      );
    const off = offboardScript(removing[0]);
    return {
      sql:
        scriptHeader(ctx) +
        [...new Set([...warnings, ...off.warnings])]
          .map((w) => "-- " + w)
          .join("\n") +
        "\n\n" +
        off.sql,
      warnings: [...new Set([...warnings, ...off.warnings])],
    };
  }
  const guards = [];
  const fdwServers = new Set();
  const one = (op) => renderPart(ctx, op, warnings);
  const chunks = [];
  operations.forEach((op, index) => {
    oneOf(
      op.kind,
      ["profile", "object", "default", "membership", "group", "fdw", "role"],
      "operation",
    );
    if (op.behavior === "CASCADE")
      warnings.push(
        "CASCADE can remove dependent grants from other users. Review the grant chain before executing.",
      );
    if (op.public)
      warnings.push(
        "PUBLIC means every current and future role. Removing a grant from one user does not override PUBLIC access.",
      );
    if (op.grantOption || op.admin)
      warnings.push(
        "Delegation allows recipients to grant privileges or membership to others.",
      );
    if (op.kind === "role") {
      if (op.level === "shared") {
        const group = String(op.ownerGroup ?? "").trim() || "the owner group";
        warnings.unshift(
          `RDS / Aurora: the user running this script must be a member of the current owner role(s), or REASSIGN OWNED and the grants fail with permission denied. GRANT those roles to your admin user first (with INHERIT and SET on PostgreSQL 16 and later). The admin also needs membership of ${group}: this script grants it to the logins you list, so an admin who is a member of one of them (for example the old owner) gets it through that login. rds_superuser is not a superuser.`,
          `Before CREATE, run SET ROLE ${group}; so new objects are owned by the group. Objects a login creates without SET ROLE stay owned by that login: default privileges only give the group access to them, not ownership.`,
        );
      }
      if (op.level === "developer")
        warnings.push(
          "Developer: CREATE on a schema lets the role create objects that it then owns. It does not give access to tables other roles created; tick default privileges or add the role to a read-write group for that. TEMPORARY lets it create temporary tables in the database.",
        );
      for (const { phase, ...part } of expandRole(ctx, op))
        chunks.push({ phase, sql: one(part) });
      return;
    }
    // Fail closed: only Create role WITH LOGIN may carry a password.
    if (op.kind !== "fdw" && op.kind !== "group" && op.login !== undefined)
      fail("WITH LOGIN is only available for Create role.");
    if (
      op.kind !== "fdw" &&
      op.password !== undefined &&
      !(op.kind === "group" && op.login === true)
    )
      fail("A password is accepted only for Create role WITH LOGIN.");
    if (op.kind === "fdw") {
      if (fdwServers.has(op.server))
        fail("Use one FDW setup per server name in a plan.");
      fdwServers.add(op.server);
      const fdw = fdwSetup(ctx, op, index + 1);
      guards.push(fdw.guard);
      warnings.push(...fdw.warnings);
      chunks.push({ phase: 1, sql: fdw.sql });
      return;
    }
    chunks.push({ phase: PHASE[op.kind] ?? 1, sql: one(op) });
  });
  checkClashes(operations);
  const reordered = chunks.some((c, i) => i && c.phase < chunks[i - 1].phase);
  chunks.sort((a, b) => a.phase - b.phase);
  if (
    operations.some(
      (op) =>
        (op.kind === "group" && op.login === true) ||
        (op.kind === "role" && op.who === "login"),
    )
  )
    warnings.unshift(
      "WARNING: This script contains a login password. Statement logs, client history, and this file itself can expose it. Keep the file private and delete it after use.",
    );
  if (reordered)
    warnings.push(
      "Run order: roles are created or checked first, then access is granted, then group memberships, whatever order the steps were added in.",
    );
  const uniqueWarnings = [...new Set(warnings)];
  const header = scriptHeader(ctx);
  return {
    sql:
      header +
      uniqueWarnings.map((w) => "-- " + w).join("\n") +
      "\n\n" +
      (chunks.length
        ? "BEGIN;\n\n" +
          [...guards, ...chunks.map((c) => c.sql)].join("\n\n") +
          "\n\nCOMMIT;\n"
        : "-- Add an operation to build your script.\n"),
    warnings: uniqueWarnings,
  };
}

// Undo script: reverses each wizard step, last step first. It cannot know what
// existed before the script ran, so the header says what it assumes.
export function generateUndo(context, operations) {
  generate(context, operations);
  const ctx = { platform: context.platform, version: Number(context.version) };
  const header = scriptHeader(ctx, " | UNDO");
  if (operations.some((op) => op.kind !== "role"))
    fail("Undo covers scripts built in the wizard.");
  if (operations.some((op) => op.who === "remove"))
    return {
      sql: header + "\n" + offboardUndoNote(operations[0]),
      warnings: [],
    };
  const warnings = [
    "Undo reverses the steps of the script above, last step first. It cannot know what existed before that script ran: a grant, membership or role that was already there is revoked or dropped too.",
    "Roles are dropped only if they own nothing and hold no privileges; otherwise a NOTICE says so and the role stays.",
  ];
  const q = identifier;
  const dropRole = (name) =>
    `DO $undo$\nBEGIN\n  DROP ROLE ${q(name)};\nEXCEPTION\n  WHEN undefined_object THEN NULL;\n  WHEN dependent_objects_still_exist THEN\n    RAISE NOTICE 'Role % still owns objects or holds privileges, so it was not dropped.', ${literal(name)};\nEND;\n$undo$;`;
  const back = [],
    revokes = [],
    drops = [];
  for (const op of operations)
    for (const { phase, ...part } of expandRole(ctx, op)) {
      if (part.kind === "reassign") {
        const [first, ...rest] = part.owners;
        if (rest.length)
          warnings.push(
            `Several current owners were listed. Everything goes back to ${first}; the original split between ${part.owners.join(", ")} cannot be restored.`,
          );
        warnings.push(
          part.move === "all"
            ? `REASSIGN OWNED BY ${part.to} moves everything that role owns in the connected database back to ${first}, including objects it owned before the script.`
            : `Every object ${part.to} owns in ${part.schemas.join(", ")} goes back to ${first}, including objects created for the group since the script ran.`,
        );
        back.push(
          lockTimeout() +
            "\n" +
            (part.move === "all"
              ? `REASSIGN OWNED BY ${q(part.to)} TO ${q(first)};`
              : withObjects(
                  [part.to],
                  moveChosen(
                    [part.to],
                    part.schemas,
                    first,
                    "Moved back",
                    true,
                  ),
                )),
        );
      } else if (part.kind === "membership")
        revokes.unshift(
          renderPart(
            ctx,
            {
              kind: "membership",
              action: "revoke",
              roles: part.roles,
              members: part.members,
            },
            warnings,
          ),
        );
      else if (part.kind === "object" || part.kind === "default")
        revokes.unshift(
          renderPart(ctx, { ...part, action: "revoke" }, warnings),
        );
      else if (part.kind === "schemaOwner") {
        warnings.push(
          `ALTER SCHEMA ${part.schema} OWNER TO ${part.owner} cannot be undone automatically: the previous owner is not known.`,
        );
        revokes.unshift(
          `-- ALTER SCHEMA ${q(part.schema)} OWNER TO <previous owner>;  (previous owner unknown)`,
        );
      } else if (part.kind === "group") drops.unshift(dropRole(part.group));
    }
  const chunks = [...back, ...revokes, ...drops];
  const uniqueWarnings = [...new Set(warnings)];
  return {
    sql:
      header +
      uniqueWarnings.map((w) => "-- " + w).join("\n") +
      "\n\n" +
      (chunks.length
        ? "BEGIN;\n\n" + chunks.join("\n\n") + "\n\nCOMMIT;\n"
        : "-- Nothing to undo.\n"),
    warnings: uniqueWarnings,
  };
}
