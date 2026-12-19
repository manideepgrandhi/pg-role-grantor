// Four-step role wizard: Who, What access, Add to groups, Review.
// It builds `role` operations and hands them to the same generator, review
// and verification code the full builder uses.
import { esc } from "./form-fields.js";
import { generate, generateUndo, checkClashes } from "./generator.js";
import { generateVerification } from "./verification.js";
import { generatePreflight } from "./preflight.js";
import {
  serializePlan,
  parsePlan,
  listTemplates,
  saveTemplate,
  loadTemplate,
  deleteTemplate,
  planFileName,
} from "./plan-file.js";
import { names } from "./sql-input.js";
import { generatePassword } from "./password.js";
import { highlight } from "./highlight.js";
import {
  WHO,
  LEVELS,
  CUSTOM_TYPES,
  DEFAULT_TYPES,
  DEFAULTS_ON,
  roleTitle,
} from "./wizard-plan.js";
const $ = (id) => document.getElementById(id);
const STEPS = ["Who", "What access", "Add to groups", "Review"];
const WHO_HELP = {
  login: "A person or app that signs in. Gets a password.",
  group: "A reusable set of permissions. Cannot sign in.",
  existing: "Grant to a role that is already in the cluster.",
  remove: "Take a login out: hand its objects to another role, then drop it.",
};
const TYPE_LABEL = {
  database: "Database",
  schema: "Schema",
  table: "Tables",
  sequence: "Sequences",
  routine: "Functions and procedures",
  type: "Types",
};
const blank = (keep = {}) => ({
  who: "login",
  name: "",
  password: generatePassword(),
  level: "read",
  database: keep.database ?? "",
  schemas: [...(keep.schemas ?? [])],
  defaults: true,
  creators: "",
  defaultTypes: [...DEFAULT_TYPES],
  custom: {
    database: ["CONNECT"],
    schema: ["USAGE"],
    table: ["SELECT"],
    sequence: [],
    routine: [],
  },
  ownSchema: false,
  ownerGroup: "",
  sharers: [],
  owners: [],
  reassign: true,
  move: "schemas",
  takeover: "",
  databases: [],
  groups: [],
  createGroups: true,
});
const S = {
  step: 1,
  reached: 1,
  cur: blank(),
  roles: [],
  show: false,
  tab: "script",
};
let latest = "",
  undo = "",
  verification = "",
  preflight = "";
const context = () => ({
  platform: $("platform").value,
  version: Number($("version").value),
});
// The wizard state as a generator operation.
export function toOperation(c) {
  if (c.who === "remove")
    return {
      kind: "role",
      who: "remove",
      name: c.name,
      takeover: c.takeover,
      databases: c.databases,
    };
  return {
    kind: "role",
    who: c.who,
    name: c.name,
    ...(c.who === "login" ? { password: c.password } : {}),
    level: c.level,
    database: c.database,
    schemas: c.schemas,
    defaults: c.defaults,
    creators: names(c.creators, true),
    defaultTypes: c.defaultTypes,
    custom: c.custom,
    ownSchema: c.ownSchema,
    ...(c.level === "shared"
      ? {
          ownerGroup: c.ownerGroup,
          sharers: c.sharers,
          owners: c.owners,
          reassign: c.reassign,
          move: c.move,
        }
      : {}),
    groups: c.groups,
    createGroups: c.createGroups,
  };
}
const nameProblem = (value, what) => {
  try {
    names([value]);
    return "";
  } catch {
    return `Enter ${what} (1–63 bytes, no control characters).`;
  }
};
function problems(c, step) {
  const out = [];
  if (step === 1) {
    const p = nameProblem(c.name, "a role name");
    if (p) out.push(p);
    else if (c.who !== "existing" && /^(pg_|rds|aurora)/i.test(c.name.trim()))
      out.push("Choose a name that does not start with pg_, rds or aurora.");
    else if (c.name.trim() === "PUBLIC")
      out.push("PUBLIC cannot be used here.");
    if (c.who === "remove") {
      const t = nameProblem(c.takeover, "the role that takes over");
      if (t) out.push(t);
      else if (c.takeover.trim() === c.name.trim())
        out.push("The new owner must differ from the login you remove.");
      else if (/^(pg_|rds|aurora)/i.test(c.takeover.trim()))
        out.push("The new owner must not start with pg_, rds or aurora.");
      if (!c.databases.length)
        out.push("Add at least one database where this login owns objects.");
    }
    if (c.who === "login" && !c.password.trim())
      out.push("A login needs a password.");
    if (c.who === "login" && /[\x00-\x1f\x7f]/.test(c.password))
      out.push("Passwords cannot contain control characters.");
  }
  // Groups only grants nothing directly, so step 2 needs no database or schemas.
  if (step === 2 && c.level !== "groups") {
    const p = nameProblem(c.database, "a database name");
    if (p) out.push(p);
    if (c.level === "shared") {
      if (c.who === "group")
        out.push(
          "Shared owner group needs a login or an existing role in step 1. Go back and change Who.",
        );
      const g = nameProblem(c.ownerGroup, "an owner group name");
      if (g) out.push(g);
      else if (c.ownerGroup.trim() === c.name.trim())
        out.push("The owner group must differ from the step 1 role.");
      else if (/^(pg_|rds|aurora)/i.test(c.ownerGroup.trim()))
        out.push(
          "Choose an owner group name that does not start with pg_, rds or aurora.",
        );
      if (c.reassign && !c.owners.length)
        out.push(
          "Add the current owner role(s) whose objects move, or untick REASSIGN OWNED.",
        );
    }
    if (!c.schemas.length) out.push("Add at least one schema.");
    if (
      c.level === "custom" &&
      !Object.values(c.custom).some((list) => list.length)
    )
      out.push("Tick at least one privilege.");
  }
  if (step === 3) {
    if (c.level === "groups" && !c.groups.length)
      out.push("Add at least one group for Groups only access.");
    for (const g of c.groups)
      if (g === c.name.trim()) out.push(`${g} cannot join itself.`);
  }
  return out;
}
// Plan-level clash: one name used as a LOGIN role and as a NOLOGIN group.
function clash() {
  const ops = [...S.roles, S.cur]
    .filter((c) => c.name.trim() && !nameProblem(c.name, "x"))
    .map(toOperation);
  try {
    checkClashes(ops);
    return "";
  } catch (e) {
    return e.message;
  }
}
const chips = (key, items) =>
  items
    .map(
      (v, i) =>
        `<span class="chip">${esc(v)}<button type="button" data-rm="${key}" data-i="${i}" aria-label="Remove ${esc(v)}">×</button></span>`,
    )
    .join("");
function tagField(key, label, items, suggestions, hint, placeholder) {
  const sug = suggestions
    .filter((v) => !items.includes(v))
    .map(
      (v) =>
        `<button type="button" class="chip suggestion" data-sug="${key}" data-v="${esc(v)}">+ ${esc(v)}</button>`,
    )
    .join("");
  return `<div class="field"><label for="wiz-${key}-in">${label}</label><div class="add-row"><input id="wiz-${key}-in" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" aria-describedby="wiz-${key}-hint"><button type="button" class="button" data-add="${key}">Add</button></div><div class="chips" id="wiz-${key}-chips">${chips(key, items)}${sug}</div><p class="hint" id="wiz-${key}-hint">${hint}</p></div>`;
}
function cards(kind, entries, active) {
  return entries
    .map(
      ([key, title, help, tag]) =>
        `<button type="button" class="pick${key === active ? " active" : ""}" data-${kind}="${key}" aria-pressed="${key === active}"><strong>${esc(title)}${tag ? ` <span class="tag">${tag}</span>` : ""}</strong><span>${esc(help)}</span></button>`,
    )
    .join("");
}
function stepWho(c) {
  return `<h2>Who gets the access?</h2><p class="description">The role you pick here receives the grants in step 2 directly, so you can create a login and give it access in one run.</p>
<div class="pick-cards who-cards" role="group" aria-label="Role type">${cards(
    "who",
    Object.entries(WHO).map(([k, t]) => [k, t, WHO_HELP[k]]),
    c.who,
  )}</div>
<div class="field"><label for="wiz-name">${c.who === "existing" ? "Existing role name" : c.who === "remove" ? "Login to remove" : "Role name"}</label><input id="wiz-name" value="${esc(c.name)}" autocomplete="off" spellcheck="false" placeholder="${c.who === "group" ? "app_rw" : c.who === "remove" ? "leaver" : "app_user"}" aria-describedby="wiz-name-hint"><p class="hint" id="wiz-name-hint">${
    c.who === "existing"
      ? "The script stops with a clear error if this role does not exist."
      : c.who === "remove"
        ? "The login that leaves. The script stops with a clear error if it does not exist, so a second run after success is harmless."
        : "Cluster-wide. If the role already exists with other attributes (SUPERUSER, CREATEDB, the other LOGIN setting), the script stops instead of changing it."
  }</p></div>
${
  c.who === "remove"
    ? `<div class="field"><label for="wiz-takeover">Who takes over its objects</label><input id="wiz-takeover" value="${esc(c.takeover)}" autocomplete="off" spellcheck="false" placeholder="app_owner" aria-describedby="wiz-takeover-hint"><p class="hint" id="wiz-takeover-hint">An existing role, for example your shared owner group. Everything the login owns in each database below moves to it.</p></div>
${tagField("databases", "Databases to clean up", c.databases, ["appdb"], "One section per database; the DROP ROLE comes last and fails, naming it, if a database with leftovers is missing. Press Enter or Add.", "appdb")}
<p class="warn-note" role="note"><strong>RDS / Aurora:</strong> the user running this script must be a member of the login you remove (GRANT it to your admin user first) and of the new owner.</p>`
    : ""
}
${
  c.who === "login"
    ? `<div class="field"><label for="wiz-password">Password</label><div class="password-row"><input id="wiz-password" value="${esc(c.password)}" autocomplete="off" spellcheck="false" aria-describedby="wiz-password-hint"><button type="button" class="button small" id="wiz-regenerate">Regenerate</button></div><p class="hint" id="wiz-password-hint">16 random characters from this browser. Editable. Not saved; it appears only in the setup SQL. An existing compatible login keeps its current password.</p></div>`
    : ""
}`;
}
function stepAccess(c) {
  let extra = "";
  if (c.level === "custom")
    extra = Object.entries(CUSTOM_TYPES)
      .map(
        ([key, privileges]) =>
          `<fieldset class="field custom-group"><legend>${TYPE_LABEL[key]}</legend><div class="checks">${privileges
            .map(
              (p) =>
                `<label class="check"><input type="checkbox" data-custom="${key}" value="${p}"${c.custom[key].includes(p) ? " checked" : ""}><span>${p}</span></label>`,
            )
            .join("")}</div></fieldset>`,
      )
      .join("");
  if (c.level === "owner")
    extra = `<div class="field"><label class="check"><input type="checkbox" id="wiz-own-schema"${c.ownSchema ? " checked" : ""}><span>Also make this role the owner of the schemas (ALTER SCHEMA … OWNER TO). Objects inside keep their current owners.</span></label></div>`;
  if (c.level === "shared") {
    const first = esc(c.name.trim() || "the step 1 role");
    extra = `<div class="shared-box"><p class="warn-note" role="note"><strong>RDS / Aurora:</strong> the user running this script must be a member of the current owner role(s): GRANT them to your admin user first, or REASSIGN OWNED fails. Membership of the new group comes through the logins this script adds to it.</p>
<div class="field"><label for="wiz-owner-group">Owner group name</label><input id="wiz-owner-group" value="${esc(c.ownerGroup)}" autocomplete="off" spellcheck="false" placeholder="app_owner" aria-describedby="wiz-owner-group-hint"><p class="hint" id="wiz-owner-group-hint">A NOLOGIN group, created if missing. Objects owned by it can be altered or dropped by every member.</p></div>
${tagField("sharers", "Logins that share it", c.sharers, [], `${first} (step 1) is always a member. Add the other logins; they must already exist. Press Enter or Add.`, "xyz")}
<div class="field"><label class="check"><input type="checkbox" id="wiz-reassign"${c.reassign ? " checked" : ""}><span>Move the current owner's existing objects to <span id="wiz-reassign-to">${esc(c.ownerGroup.trim() || "the group")}</span></span></label>
${
  c.reassign
    ? `<fieldset class="move-choice"><legend>Move</legend><div class="checks"><label class="check"><input type="radio" name="wiz-move" value="schemas"${c.move === "schemas" ? " checked" : ""}><span>Chosen schemas</span></label><label class="check"><input type="radio" name="wiz-move" value="all"${c.move === "all" ? " checked" : ""}><span>Everything</span></label></div><p class="hint">${
        c.move === "all"
          ? "REASSIGN OWNED BY …: moves <strong>all</strong> objects the roles own in the connected database, in every schema, and any database or tablespace they own. Privileges are not moved."
          : "Changes the owner of tables, views, sequences, functions, types and the schemas above, one object at a time. Extension objects and other schemas are left alone."
      } Runs per database. The script lists what is owned first, sets a 5 second lock timeout, and warns about SECURITY DEFINER functions and RLS tables.</p></fieldset>`
    : `<p class="hint">Untick to only create the group and the memberships.</p>`
}</div>
${c.reassign ? tagField("owners", "Current owner(s) whose objects move", c.owners, c.name.trim() && !c.owners.includes(c.name.trim()) ? [c.name.trim()] : [], "Roles that own the objects today, for example abc. They must already exist, or be the step 1 role.", "abc") : ""}</div>`;
  }
  if (c.level === "groups")
    return `<h2>What access?</h2><p class="description">Pick a preset. Groups only gives no direct grants; the role gets its access from the groups in step 3.</p>
<div class="pick-cards" role="group" aria-label="Access level">${cards(
    "level",
    Object.entries(LEVELS).map(([k, v]) => [k, v.title, v.help, v.tag]),
    c.level,
  )}</div>
<p class="hint" id="wiz-groups-only-hint">No database or schemas needed: no direct grants are made. Pick the groups to join in step 3.</p>`;
  const defaultsLabel =
    c.level === "shared"
      ? "Default privileges: give the group full access to objects the logins create later without SET ROLE"
      : c.level === "developer"
        ? "Also give this role access to tables, sequences and functions that others create later (default privileges)"
        : "Default privileges: give the same access on objects created later";
  return `<h2>What access?</h2><p class="description">Pick a preset. It applies to one database and the schemas you list.</p>
<div class="pick-cards" role="group" aria-label="Access level">${cards(
    "level",
    Object.entries(LEVELS).map(([k, v]) => [k, v.title, v.help, v.tag]),
    c.level,
  )}</div>
<div class="field-grid"><div class="field"><label for="wiz-database">Database</label><input id="wiz-database" value="${esc(c.database)}" autocomplete="off" spellcheck="false" placeholder="appdb" aria-describedby="wiz-database-hint"><p class="hint" id="wiz-database-hint">${c.level === "developer" ? "Gets CONNECT and TEMPORARY." : c.level === "owner" ? "Gets ALL PRIVILEGES (CONNECT, CREATE, TEMPORARY)." : c.level === "shared" ? "The owner group gets CONNECT, and USAGE + CREATE on the schemas below." : "Gets CONNECT."} Run the script while connected to this database.</p></div><div></div></div>
${tagField("schemas", "Schemas", c.schemas, ["sales", "public"], "Press Enter or Add. Comma-separated names work too.", "sales")}
${extra}
<div class="field"><label class="check"><input type="checkbox" id="wiz-defaults"${c.defaults ? " checked" : ""}><span>${defaultsLabel}</span></label></div>
<details class="field advanced" id="wiz-default-options"${c.creators.trim() || c.defaultTypes.length !== DEFAULT_TYPES.length ? " open" : ""}><summary>Default privileges options</summary>
${c.level === "shared" ? `<p class="hint">Creators are the step 1 role, the sharing logins and the current owners.</p>` : `<div class="field"><label for="wiz-creators">Future object creators (optional)</label><input id="wiz-creators" value="${esc(c.creators)}" autocomplete="off" spellcheck="false" placeholder="app_owner" aria-describedby="wiz-creators-hint"><p class="hint" id="wiz-creators-hint">Blank = only objects created by the role that runs the script. Comma-separated.</p></div>`}
<fieldset class="field custom-group"><legend>Object types that get defaults</legend><div class="checks">${DEFAULT_TYPES.map(
    (t) =>
      `<label class="check"><input type="checkbox" data-deftype="${t}"${c.defaultTypes.includes(t) ? " checked" : ""}><span>${TYPE_LABEL[t]}</span></label>`,
  ).join("")}</div></fieldset></details>`;
}
function stepGroups(c) {
  const known = [...S.roles, S.cur]
    .filter((r) => r.who === "group" && r !== c)
    .map((r) => r.name.trim())
    .filter(Boolean);
  const only = c.level === "groups";
  return `<h2>Add to groups${only ? "" : ` <span class="hint">(optional)</span>`}</h2><p class="description">${
    only
      ? `Make <strong>${esc(c.name.trim() || "the role")}</strong> a member of one or more of your existing groups, for example an existing read-write group. Its access comes only from these groups. Untick the box below so the script stops if a group does not exist.`
      : `Make <strong>${esc(c.name.trim() || "the role")}</strong> a member of one or more of your NOLOGIN groups, for example an existing read-write group. Skip this step if step 2 is enough. Predefined pg_* roles and revokes are under More → Membership.`
  }</p>
${tagField(
  "groups",
  "Groups to join",
  c.groups,
  [...new Set([...known, "app_readers"])].filter((g) => g !== c.name.trim()),
  "Press Enter or Add. Each group must be a NOLOGIN group without elevated attributes.",
  "app_rw",
)}
<div class="field"><label class="check"><input type="checkbox" id="wiz-create-groups"${c.createGroups ? " checked" : ""}><span>Create a listed group if it does not exist yet (NOLOGIN, no elevated attributes). Untick to stop with an error instead.</span></label></div>`;
}
function stepReview() {
  const all = [...S.roles, S.cur];
  let result,
    undoResult,
    error = "";
  try {
    const ops = all.map(toOperation);
    result = generate(context(), ops);
    verification = generateVerification(context(), ops).sql;
    preflight = generatePreflight(context(), ops).sql;
    latest = result.sql;
    undoResult = generateUndo(context(), ops);
    undo = undoResult.sql;
  } catch (e) {
    error = e.message;
    latest = undo = verification = preflight = "";
  }
  const showUndo = S.tab === "undo";
  const removing = S.cur.who === "remove";
  const list = all
    .map(
      (c, i) =>
        `<li><span>${esc(roleTitle(toOperation(c)))}</span>${all.length > 1 ? `<button type="button" class="text-button" data-remove-role="${i}">Remove</button>` : ""}</li>`,
    )
    .join("");
  return `<h2>Review and run</h2><p class="description">${removing ? "Run it with psql: one section per database, each in its own transaction, then DROP ROLE once at the end. A second run stops at the first check because the login is gone." : "The SQL runs top to bottom in one transaction: roles first, then access, then group membership. It is safe to run again: roles are created only if missing and grants repeat harmlessly."}</p>
<div class="wiz-summary"><strong>This script will set up:</strong><ol id="wiz-roles">${list}</ol>${removing ? "" : `<button type="button" class="button small" id="wiz-add-role">Add another role to this script</button>`}</div>
${
  error
    ? `<p class="form-error" id="wiz-error" role="alert">${esc(error)}</p>`
    : `<div class="tabs" role="tablist" aria-label="Generated script"><button type="button" role="tab" id="wiz-tab-script" data-tab="script" aria-selected="${!showUndo}">Script</button><button type="button" role="tab" id="wiz-tab-undo" data-tab="undo" aria-selected="${showUndo}">Undo</button></div>
<div class="preview-toolbar"><span class="file-label">${showUndo ? "permission-undo.sql" : "permission-plan.sql"}</span><div><button class="button small" id="wiz-copy" type="button">${showUndo ? "Copy undo SQL" : "Copy SQL"}</button><button class="button small" id="wiz-download" type="button">Download .sql</button></div></div>
<pre id="wiz-sql" tabindex="0" role="tabpanel" aria-label="${showUndo ? "Undo SQL script" : "Setup SQL script"}"><code id="wiz-sql-code">${highlight(showUndo ? undo : latest)}</code></pre>
<details class="verification" id="wiz-preflight"><summary>Preflight SQL <span class="hint">read-only, run before setup · PASS / WARN / FAIL</span></summary><div class="preview-toolbar"><span class="file-label">permission-preflight.sql</span><div><button class="button small" id="wiz-preflight-copy" type="button">Copy preflight SQL</button><button class="button small" id="wiz-preflight-download" type="button">Download .sql</button></div></div><pre tabindex="0" aria-label="Read-only preflight SQL script"><code id="wiz-preflight-code">${highlight(preflight)}</code></pre></details>
<details class="verification" id="wiz-verification"><summary>Verification SQL <span class="hint">read-only, run after setup · PASS / FAIL verdict per row</span></summary><div class="preview-toolbar"><span class="file-label">permission-verification.sql</span><div><button class="button small" id="wiz-verify-copy" type="button">Copy verification SQL</button><button class="button small" id="wiz-verify-download" type="button">Download .sql</button></div></div><pre tabindex="0" aria-label="Read-only verification SQL script"><code id="wiz-verify-code">${highlight(verification)}</code></pre></details>
<section class="plan-file" aria-labelledby="wiz-plan-title"><h3 id="wiz-plan-title">Plan file &amp; templates</h3><p class="hint">Download this plan as JSON for review, or reload it later. Passwords are never exported; a fresh one is generated on import. Templates save in this browser only when you click Save.</p><div class="plan-file-row"><button class="button small" id="wiz-plan-download" type="button">Download plan JSON</button><button class="button small" id="wiz-plan-import" type="button">Import plan</button><input type="file" id="wiz-plan-file" accept="application/json,.json" aria-label="Plan JSON file to import" hidden></div><div class="plan-file-row"><input id="wiz-template-name" placeholder="Template name, e.g. app reader, prod" aria-label="Template name"><button class="button small" id="wiz-template-save" type="button">Save template</button></div><div class="plan-file-row"><select id="wiz-template-list" aria-label="Saved templates">${templateOptions()}</select><button class="button small" id="wiz-template-load" type="button">Load</button><button class="button small" id="wiz-template-delete" type="button">Delete</button></div></section>
<details class="field advanced" id="wiz-notes"><summary>Before you run this <span class="adv-count">(${(showUndo ? undoResult : result).warnings.length} notes)</span></summary><ul class="wiz-warnings">${(showUndo ? undoResult : result).warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></details>`
}<p id="wiz-status" class="hint" role="status" aria-live="polite"></p>`;
}
function renderSteps() {
  $("wiz-steps").innerHTML = STEPS.map((title, i) => {
    const n = i + 1;
    const skipped = S.cur.who === "remove" && (n === 2 || n === 3);
    const state = skipped
      ? "skipped"
      : n === S.step
        ? "active"
        : n < S.step
          ? "done"
          : "";
    return `<li class="${state}"><button type="button" data-go="${n}"${n > S.reached || skipped ? " disabled" : ""}${n === S.step ? ' aria-current="step"' : ""}><span class="num" aria-hidden="true">${n < S.step ? "✓" : n}</span>${title}</button></li>`;
  }).join("");
}
function showMessage() {
  const errors = S.show && S.step < 4 ? problems(S.cur, S.step) : [];
  const conflict = S.step < 4 ? clash() : "";
  const box = $("wiz-message");
  box.hidden = !errors.length && !conflict;
  box.innerHTML = [
    errors.length
      ? `<strong>Check this step</strong>${errors.map((e) => `<span>${esc(e)}</span>`).join("")}`
      : "",
    conflict ? `<strong>Name clash</strong><span>${esc(conflict)}</span>` : "",
  ].join("");
}
export function render() {
  renderSteps();
  const c = S.cur;
  $("wiz-panel").innerHTML = [stepWho, stepAccess, stepGroups, stepReview][
    S.step - 1
  ](c);
  $("wiz-back").hidden = S.step === 1;
  $("wiz-next").hidden = S.step === 4;
  $("wiz-next").textContent =
    S.step === 3 || (S.step === 1 && c.who === "remove")
      ? "Review SQL →"
      : "Next →";
  $("wiz-restart").hidden = S.step !== 4;
  showMessage();
}
function go(step) {
  S.step = step;
  S.tab = "script";
  S.reached = Math.max(S.reached, step);
  S.show = false;
  render();
  $("wiz-panel").querySelector("h2")?.focus?.();
}
function tryAdvance(target) {
  // Removing a login needs only step 1: steps 2 and 3 are skipped.
  if (S.cur.who === "remove" && S.step === 1 && target === 2) target = 4;
  for (let s = S.step; s < target; s++)
    if (S.cur.who === "remove" && (s === 2 || s === 3)) continue;
    else if (problems(S.cur, s).length) {
      if (s !== S.step) go(s);
      S.show = true;
      showMessage();
      return;
    }
  go(target);
}
function addTag(key, raw) {
  for (const v of String(raw)
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean))
    if (!S.cur[key].includes(v)) S.cur[key].push(v);
  render();
  $(`wiz-${key}-in`)?.focus();
}
async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    $("wiz-status").textContent = `${what} copied to clipboard.`;
  } catch {
    $("wiz-status").textContent =
      "Clipboard unavailable. Select the SQL or download the file.";
  }
}
function download(text, file, type = "application/sql;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type })),
    a = document.createElement("a");
  a.href = url;
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("wiz-status").textContent = `${file} downloaded.`;
}

function templateOptions() {
  let names = [];
  try {
    names = listTemplates(localStorage);
  } catch {
    names = [];
  }
  return names.length
    ? names.map((name) => `<option>${esc(name)}</option>`).join("")
    : '<option value="">No templates saved yet</option>';
}
function wizardPlanText() {
  return serializePlan({
    source: "wizard",
    platform: context().platform,
    version: context().version,
    name: $("wiz-template-name")?.value,
    payload: { roles: S.roles, cur: S.cur },
  });
}
function restoreRole(saved) {
  const base = blank();
  const role = { ...base, ...saved, custom: { ...base.custom, ...(saved.custom || {}) } };
  for (const key of ["schemas", "groups", "sharers", "owners", "databases", "defaultTypes"])
    if (!Array.isArray(role[key])) role[key] = [];
  // Passwords never travel in a plan file: mint a fresh one for a login.
  role.password = role.who === "login" ? generatePassword() : "";
  return role;
}
function applyWizardPlan(plan) {
  if (plan.source !== "wizard")
    throw new Error("That is a full-builder plan. Import it in the full builder under More.");
  const roles = plan.wizard.roles.map(restoreRole);
  const cur = restoreRole(plan.wizard.cur);
  // Validate before touching the current wizard state.
  generate(
    { platform: plan.platform, version: plan.version },
    [...roles, cur].map(toOperation),
  );
  $("platform").value = plan.platform;
  $("version").value = String(plan.version);
  S.roles = roles;
  S.cur = cur;
  S.step = 4;
  S.reached = 4;
  S.tab = "script";
  render();
  $("wiz-status").textContent =
    `Plan loaded (${plan.platform} ${plan.version}).` +
    (cur.who === "login" || roles.some((r) => r.who === "login")
      ? " A fresh password was generated; check it in step 1 before running."
      : "") +
    (plan.stripped?.length ? " Secrets in the file were stripped, not used." : "");
}
export function initWizard() {
  const root = $("wizard");
  root.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    const c = S.cur;
    if (t.dataset.go) {
      const n = Number(t.dataset.go);
      n > S.step ? tryAdvance(n) : go(n);
    } else if (t.dataset.who) {
      c.who = t.dataset.who;
      render();
    } else if (t.dataset.level) {
      c.level = t.dataset.level;
      c.defaults = DEFAULTS_ON.includes(c.level);
      if (c.level === "shared" && !c.owners.length && c.name.trim())
        c.owners = [c.name.trim()];
      render();
    } else if (t.id === "wiz-regenerate") {
      c.password = generatePassword();
      $("wiz-password").value = c.password;
    } else if (t.dataset.add)
      addTag(t.dataset.add, $(`wiz-${t.dataset.add}-in`).value);
    else if (t.dataset.sug) addTag(t.dataset.sug, t.dataset.v);
    else if (t.dataset.rm) {
      c[t.dataset.rm].splice(Number(t.dataset.i), 1);
      render();
    } else if (t.dataset.removeRole !== undefined) {
      const i = Number(t.dataset.removeRole);
      if (i < S.roles.length) S.roles.splice(i, 1);
      else S.cur = S.roles.pop();
      render();
    } else if (t.id === "wiz-next") tryAdvance(S.step + 1);
    else if (t.id === "wiz-back") go(S.cur.who === "remove" ? 1 : S.step - 1);
    else if (t.dataset.tab) {
      S.tab = t.dataset.tab;
      render();
    } else if (t.id === "wiz-add-role") {
      S.roles.push(S.cur);
      S.cur = blank({ database: S.cur.database, schemas: S.cur.schemas });
      S.reached = 1;
      go(1);
    } else if (t.id === "wiz-restart") {
      S.roles = [];
      S.cur = blank();
      S.reached = 1;
      go(1);
    } else if (t.id === "wiz-copy")
      S.tab === "undo" ? copy(undo, "Undo SQL") : copy(latest, "Setup SQL");
    else if (t.id === "wiz-download")
      S.tab === "undo"
        ? download(undo, "permission-undo.sql")
        : download(latest, "permission-plan.sql");
    else if (t.id === "wiz-verify-copy") copy(verification, "Verification SQL");
    else if (t.id === "wiz-verify-download")
      download(verification, "permission-verification.sql");
    else if (t.id === "wiz-preflight-copy") copy(preflight, "Preflight SQL");
    else if (t.id === "wiz-preflight-download")
      download(preflight, "permission-preflight.sql");
    else if (t.id === "wiz-plan-download") {
      const { text, stripped } = wizardPlanText();
      download(text, planFileName($("wiz-template-name")?.value), "application/json;charset=utf-8");
      if (stripped.length)
        $("wiz-status").textContent =
          "Plan JSON downloaded. Password stripped; a fresh one is generated on import.";
    } else if (t.id === "wiz-plan-import") $("wiz-plan-file")?.click();
    else if (t.id === "wiz-template-save") {
      try {
        const name = saveTemplate(localStorage, $("wiz-template-name").value, wizardPlanText().text);
        render();
        $("wiz-template-name").value = name;
        $("wiz-status").textContent = `Template "${name}" saved in this browser. No password stored.`;
      } catch (err) {
        $("wiz-status").textContent = err.message;
      }
    } else if (t.id === "wiz-template-load") {
      try {
        applyWizardPlan(loadTemplate(localStorage, $("wiz-template-list").value));
      } catch (err) {
        $("wiz-status").textContent = err.message;
      }
    } else if (t.id === "wiz-template-delete") {
      try {
        const name = deleteTemplate(localStorage, $("wiz-template-list").value);
        render();
        $("wiz-status").textContent = `Template "${name}" deleted.`;
      } catch (err) {
        $("wiz-status").textContent = err.message;
      }
    }
  });
  root.addEventListener("keydown", (e) => {
    const id = e.target.id || "";
    if (
      e.key !== "Enter" ||
      e.target.tagName !== "INPUT" ||
      e.target.type === "checkbox"
    )
      return;
    e.preventDefault();
    if (/^wiz-(schemas|groups|sharers|owners|databases)-in$/.test(id))
      addTag(id.slice(4, -3), e.target.value);
    else tryAdvance(S.step + 1);
  });
  root.addEventListener("input", (e) => {
    const t = e.target,
      c = S.cur;
    if (t.id === "wiz-name") c.name = t.value;
    else if (t.id === "wiz-password") c.password = t.value;
    else if (t.id === "wiz-database") c.database = t.value;
    else if (t.id === "wiz-creators") c.creators = t.value;
    else if (t.id === "wiz-takeover") c.takeover = t.value;
    else if (t.id === "wiz-owner-group") {
      c.ownerGroup = t.value;
      const to = $("wiz-reassign-to");
      if (to) to.textContent = t.value.trim() || "the group";
    } else return;
    showMessage();
  });
  root.addEventListener("change", (e) => {
    const t = e.target,
      c = S.cur;
    const toggle = (list, v, on) => {
      const i = list.indexOf(v);
      if (on && i < 0) list.push(v);
      if (!on && i >= 0) list.splice(i, 1);
    };
    if (t.id === "wiz-plan-file") {
      const file = t.files?.[0];
      if (file)
        file
          .text()
          .then((text) => applyWizardPlan(parsePlan(text)))
          .catch((err) => {
            $("wiz-status").textContent = err.message;
          });
    } else if (t.id === "wiz-defaults") c.defaults = t.checked;
    else if (t.id === "wiz-own-schema") c.ownSchema = t.checked;
    else if (t.id === "wiz-reassign") {
      c.reassign = t.checked;
      render();
    } else if (t.name === "wiz-move") {
      c.move = t.value;
      render();
    } else if (t.id === "wiz-create-groups") c.createGroups = t.checked;
    else if (t.dataset.custom)
      toggle(c.custom[t.dataset.custom], t.value, t.checked);
    else if (t.dataset.deftype)
      toggle(c.defaultTypes, t.dataset.deftype, t.checked);
    else if (t.id === "platform" || t.id === "version") {
      if (S.step === 4) render();
    }
  });
  render();
}
