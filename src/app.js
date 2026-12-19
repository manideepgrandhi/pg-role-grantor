import {
  esc,
  field,
  select,
  check,
  checkboxGroup,
  advanced,
} from "./form-fields.js";
import { renderFdwForm, readFdwOperation } from "./fdw-form.js";
import { catalog, predefined } from "./catalog.js";
import { generate, SINGLE_TYPES } from "./generator.js";
import { summarize } from "./plan-review.js";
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
import { generatePassword, PASSWORD_LENGTH } from "./password.js";
import { highlight } from "./highlight.js";
const $ = (id) => document.getElementById(id);
const context = () => ({
  platform: $("platform").value,
  version: Number($("version").value),
});
const OPERATIONS = {
  profile: "Access setup",
  grants: "Grants",
  membership: "Membership",
  group: "Create role",
  fdw: "FDW setup",
};
const PROFILES = [
  ["reader", "Reader", "Read tables and sequences, run functions"],
  ["writer", "Read + write", "Reader plus INSERT, UPDATE, DELETE, TRUNCATE"],
  ["executor", "Routine executor", "EXECUTE on routines"],
];
const PROFILE_HELP = {
  reader:
    "CONNECT, schema USAGE, SELECT on tables, SELECT + USAGE on sequences, EXECUTE on functions, USAGE on future types.",
  writer:
    "Everything in Reader plus INSERT, UPDATE, DELETE, TRUNCATE on tables. No setval or CREATE.",
  executor: "CONNECT, schema USAGE, EXECUTE on existing and future routines.",
};
const COMMON_TYPES = ["table", "schema", "database", "sequence", "routine"];
let operation = "profile",
  grantMode = "object",
  profile = "writer",
  plan = [],
  latest = "",
  verification = "",
  preflight = "";
// Detached controls keep pane-local values and listeners without duplicate IDs.
const formDrafts = new Map(),
  grantDrafts = new Map();
const listHint = "Comma-separated or one per line, without SQL quotes.";
const creatorsField = () =>
  field(
    "creators",
    "Future object creators (optional)",
    "",
    "Blank = only objects created by the role that runs the script.",
    "input",
    "example_owner",
  );
function stash(container) {
  const draft = document.createDocumentFragment();
  draft.append(...container.childNodes);
  return draft;
}
function common() {
  return `<div class="field-grid">${select(
    "action",
    "Action",
    [
      ["grant", "GRANT"],
      ["revoke", "REVOKE"],
    ],
    "grant",
  )}${field("grantees", "Recipient roles", "example_app", listHint)}</div><div class="field">${check("public", "Target PUBLIC (all current and future roles)")}</div>`;
}
// Grants "Advanced options": future-object creators and schema scope (Future
// objects only), delegation, and revoke behaviour. Collapsed by default.
function options(future) {
  return advanced(
    "grant-advanced",
    "Advanced options",
    `${future ? '<div id="future-fields"></div>' : ""}<div class="field">${check("grantOption", "WITH GRANT OPTION · recipient may pass these privileges on (GRANT only)")}</div><div class="field">${check("optionOnly", "Revoke the grant option only, keep the privilege (REVOKE only)")}</div>${select(
      "behavior",
      "Dependent grants",
      [
        ["RESTRICT", "RESTRICT · fail if dependencies exist"],
        ["CASCADE", "CASCADE · remove dependent grants"],
      ],
      "RESTRICT",
    )}`,
  );
}
// Shows "(N set)" on each Advanced summary: inputs that differ from defaults.
function updateAdvancedCounts() {
  document.querySelectorAll("#operation-panel details.advanced").forEach((d) => {
    let n = 0;
    d.querySelectorAll("input,textarea,select").forEach((el) => {
      if (el.type === "checkbox") n += el.checked !== el.defaultChecked;
      else if (el.tagName === "SELECT") {
        const base = [...el.options].findIndex((o) => o.defaultSelected);
        n += el.selectedIndex !== Math.max(base, 0);
      } else n += el.value !== el.defaultValue;
    });
    const tag = d.querySelector(":scope > summary > .adv-count");
    if (tag) tag.textContent = n ? `(${n} set)` : "";
  });
}
function clearFormFeedback() {
  $("form-error").hidden = true;
  $("form-error").textContent = "";
  $("form-feedback").textContent = "";
  $("status").textContent = "";
}
function describeFields() {
  document
    .querySelectorAll("#operation-panel input,#operation-panel textarea")
    .forEach((el) => {
      if ($(el.id + "-hint"))
        el.setAttribute("aria-describedby", el.id + "-hint");
    });
  updateAdvancedCounts();
}
// Carries user edits (not untouched examples) across a re-render of `container`.
function keepEdits(container) {
  const edits = [
    ...container.querySelectorAll("input:not([type=checkbox]),textarea"),
  ]
    .filter((el) => el.value !== el.defaultValue)
    .map((el) => [el.id, el.value]);
  return () =>
    edits.forEach(([id, value]) => {
      if ($(id)) $(id).value = value;
    });
}
function bindChoices(id, exclusiveValue, onChange = () => {}) {
  const inputs = () => [...$(id).querySelectorAll('input[type="checkbox"]')];
  $(id + "-select-all").addEventListener("click", () => {
    inputs().forEach((input) => {
      input.checked = !input.disabled && input.value !== exclusiveValue;
    });
    onChange();
    updateAdvancedCounts();
  });
  $(id + "-clear-all").addEventListener("click", () => {
    inputs().forEach((input) => (input.checked = false));
    onChange();
    updateAdvancedCounts();
  });
  inputs().forEach((input) =>
    input.addEventListener("change", () => {
      if (input.checked && exclusiveValue)
        inputs().forEach((other) => {
          if (
            input !== other &&
            (input.value === exclusiveValue || other.value === exclusiveValue)
          )
            other.checked = false;
        });
      onChange();
    }),
  );
}
function renderForm() {
  clearFormFeedback();
  const panel = $("operation-panel");
  panel.setAttribute("aria-label", OPERATIONS[operation]);
  if (operation === "profile") {
    panel.innerHTML = `<div class="profile-cards" role="group" aria-label="Access profile">${PROFILES.map(
      ([key, title, help]) =>
        `<button type="button" class="profile-card ${key === profile ? "active" : ""}" data-profile="${key}" aria-pressed="${key === profile}"><strong>${title}</strong><span>${help}</span></button>`,
    ).join(
      "",
    )}</div><p class="description" id="profile-help">${PROFILE_HELP[profile]}</p><div class="field-grid">${field("group", "Group role to create", `example_${profile}`)}${field("database", "Target database", "example_db")}</div>${field("schemas", "Schemas", "example_schema", listHint)}${field("members", "Assign to users / roles (optional)", "", "Must already exist. Passwords are never collected.", "input", "example_app")}${advanced("profile-advanced", "Advanced options", creatorsField())}`;
    document.querySelectorAll("[data-profile]").forEach((button) =>
      button.addEventListener("click", () => {
        profile = button.dataset.profile;
        document.querySelectorAll("[data-profile]").forEach((b) => {
          b.classList.toggle("active", b === button);
          b.setAttribute("aria-pressed", String(b === button));
        });
        $("profile-help").textContent = PROFILE_HELP[profile];
        $("group").value = `example_${profile}`;
      }),
    );
  } else if (operation === "grants") {
    panel.innerHTML = `<div class="segmented" role="group" aria-label="Grant target">${[
      ["object", "Existing objects"],
      ["default", "Future objects"],
    ]
      .map(
        ([key, text]) =>
          `<button type="button" id="grant-mode-${key}" data-grant-mode="${key}" aria-pressed="${key === grantMode}">${text}</button>`,
      )
      .join("")}</div><div id="grant-body"></div>`;
    panel
      .querySelectorAll("[data-grant-mode]")
      .forEach((button) =>
        button.addEventListener("click", () =>
          switchGrantMode(button.dataset.grantMode),
        ),
      );
    renderGrantBody();
  } else if (operation === "fdw") {
    renderFdwForm(panel);
  } else if (operation === "membership") {
    const builtins = predefined(context().version, context().platform);
    panel.innerHTML = `<p class="description">Grant existing roles to existing users. Membership is cluster-wide.</p><div class="field-grid">${field("roles", "Roles to grant", "", "Optional when predefined roles are checked. " + listHint, "input", "example_writer")}${field("members", "Member users / roles", "example_app", listHint)}</div>${select(
      "action",
      "Action",
      [
        ["grant", "GRANT membership"],
        ["revoke", "REVOKE membership"],
      ],
      "grant",
    )}<details class="field advanced" id="builtin-panel"><summary>Predefined PostgreSQL roles <span class="adv-count"></span></summary>${checkboxGroup(
      "builtin",
      "Predefined PostgreSQL roles",
      "None selected by default. Select all includes powerful roles, such as host-file and program access where available. Unavailable roles stay disabled. AWS-managed roles are not generated.",
      builtins.map((r) => ({
        value: r.name,
        name: "builtin",
        label: r.name + (r.disabled ? " · " + r.note : ""),
        disabled: r.disabled,
      })),
    )}<div class="description" id="builtin-info" aria-live="polite"></div></details>${advanced("member-advanced", "Advanced options", '<div id="member-options"></div>')}`;
    bindChoices("builtin", undefined, () => {
      const selected = new Set(
        [...document.querySelectorAll('[name="builtin"]:checked')].map(
          (el) => el.value,
        ),
      );
      $("builtin-info").innerHTML = selected.size
        ? `<ul>${builtins
            .filter((r) => selected.has(r.name))
            .map(
              (r) =>
                `<li><strong>${esc(r.name)}</strong>: ${esc(r.description)} ${esc(r.note)}</li>`,
            )
            .join("")}</ul>`
        : "";
    });
    $("action").addEventListener("change", renderMemberOptions);
    renderMemberOptions();
  } else {
    panel.innerHTML = `<p class="description">Create a reusable group role (NOLOGIN), or tick WITH LOGIN for a role that can sign in. Elevated attributes are never set.</p>${field("group", "Role name", "example_access", "Cluster-wide. An existing role with different attributes is rejected.")}<div class="field">${check("login", "WITH LOGIN")}</div><div id="login-fields"></div>`;
    $("login").addEventListener("change", renderLoginFields);
  }
  describeFields();
}
// The password input exists only while WITH LOGIN is checked, so FormData
// never carries a hidden value. Each check starts from a fresh password.
function renderLoginFields() {
  const box = $("login-fields");
  if (!$("login").checked) {
    box.replaceChildren();
    return;
  }
  box.innerHTML = `<div class="field"><label for="password">Password</label><div class="password-row"><input id="password" name="password" autocomplete="off" spellcheck="false" aria-describedby="password-hint"><button type="button" class="button small" id="regenerate-password">Regenerate</button></div><p class="hint" id="password-hint">${PASSWORD_LENGTH} random characters from this browser. Editable. Not saved; it appears only in the setup SQL.</p></div>`;
  $("password").value = generatePassword();
  $("regenerate-password").addEventListener("click", () => {
    $("password").value = generatePassword();
  });
}
function switchGrantMode(mode) {
  if (mode === grantMode) return;
  grantDrafts.set(grantMode, stash($("grant-body")));
  grantMode = mode;
  document
    .querySelectorAll("[data-grant-mode]")
    .forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.grantMode === mode)),
    );
  const saved = grantDrafts.get(mode);
  if (saved) {
    grantDrafts.delete(mode);
    $("grant-body").replaceChildren(saved);
    clearFormFeedback();
  } else renderGrantBody();
}
function selectedTypes() {
  return [...document.querySelectorAll('[name="objtype"]:checked')].map(
    (el) => el.value,
  );
}
function renderGrantBody() {
  clearFormFeedback();
  const future = grantMode === "default";
  const entries = Object.entries(catalog(context().version)).filter(
    ([, e]) => !future || e.defaults,
  );
  const box = ([key, e]) =>
    `<label class="check" for="type-${key}"><input type="checkbox" id="type-${key}" name="objtype" value="${key}"${key === "table" ? " checked" : ""}><span>${esc(e.label)}</span></label>`;
  const top = entries
      .filter(([key]) => COMMON_TYPES.includes(key))
      .sort(([a], [b]) => COMMON_TYPES.indexOf(a) - COMMON_TYPES.indexOf(b)),
    more = entries.filter(([key]) => !COMMON_TYPES.includes(key));
  $("grant-body").innerHTML =
    `<p class="description">${future ? "Privileges for objects created later (ALTER DEFAULT PRIVILEGES)." : "Grant or revoke on objects that exist now."}</p>${common()}<fieldset class="choice-group" id="objtype" aria-describedby="objtype-hint"><legend>Object types</legend><p class="hint" id="objtype-hint">Check several to grant them together. Each type gets only the permissions it supports.${future ? "" : " Columns, large objects, and parameters go one at a time."}</p><div class="checks">${top.map(box).join("")}</div>${more.length ? `<details class="more-types" id="more-types"><summary>More</summary><div class="checks">${more.map(box).join("")}</div></details>` : ""}</fieldset><div id="object-fields"></div><div id="permissions"></div>${options(future)}`;
  document.querySelectorAll('[name="objtype"]').forEach((input) =>
    input.addEventListener("change", () => {
      if (input.checked)
        document.querySelectorAll('[name="objtype"]').forEach((other) => {
          if (
            other !== input &&
            (SINGLE_TYPES.includes(input.value) ||
              SINGLE_TYPES.includes(other.value))
          )
            other.checked = false;
        });
      renderObjectFields(true);
    }),
  );
  $("public").addEventListener("change", () => {
    $("grantees").disabled = $("public").checked;
  });
  renderObjectFields();
}
function renderObjectFields(preserve = false) {
  const future = grantMode === "default";
  const entries = catalog(context().version),
    types = selectedTypes(),
    list = types.map((key) => entries[key]);
  // Keep shared selections when types change; start fresh after an empty type set.
  const previous =
    preserve && document.querySelector('[name="privilege"]')
      ? new Set(
          [...document.querySelectorAll('[name="privilege"]:checked')]
            .map((el) => el.value)
            .filter((value) => value !== "ALL PRIVILEGES"),
        )
      : null;
  const restore = keepEdits($(future ? "future-fields" : "object-fields")),
    scope = $("scope")?.value;
  if (future)
    $("future-fields").innerHTML =
      creatorsField() +
      field(
        "schemas",
        "Schema scope (optional)",
        "",
        types.includes("schema")
          ? "Leave blank. Schema defaults are always database-wide."
          : "Blank = database-wide. Per-schema REVOKE cannot remove global defaults.",
        "input",
        "example_schema",
      );
  else
    $("object-fields").innerHTML = `${
      list.length && list.every((e) => e.all)
        ? select(
            "scope",
            "Object scope",
            [
              ["named", "Named objects"],
              ["all", "All existing objects in schemas"],
            ],
            scope ?? "named",
          )
        : ""
    }<div id="target-fields"></div>`;
  const union = [...new Set(list.flatMap((e) => e.privileges))];
  $("permissions").innerHTML = types.length
    ? checkboxGroup(
        "permission",
        "Permissions",
        types.length > 1
          ? "Applied per type where supported. ALL PRIVILEGES cannot be combined with others."
          : "ALL PRIVILEGES cannot be combined with individual permissions.",
        [...union, "ALL PRIVILEGES"].map((value, i) => ({
          value,
          name: "privilege",
          checked: previous ? previous.has(value) : i === 0,
          all: value === "ALL PRIVILEGES",
        })),
      )
    : '<p class="hint" id="permissions-empty">Select at least one object type.</p>';
  if (types.length) bindChoices("permission", "ALL PRIVILEGES");
  if (!future) {
    if ($("scope"))
      $("scope").addEventListener("change", () => {
        const again = keepEdits($("target-fields"));
        renderTargets();
        again();
      });
    renderTargets();
  }
  restore();
  describeFields();
}
function renderTargets() {
  const entries = catalog(context().version),
    types = selectedTypes(),
    key = types[0],
    entry = entries[key];
  if (!entry) {
    $("target-fields").innerHTML = "";
    return;
  }
  if ($("scope")?.value === "all") {
    $("target-fields").innerHTML = field(
      "schemas",
      "Schemas",
      "example_schema",
      listHint,
    );
    return;
  }
  const single = types.length === 1,
    routine = single && entry.routine;
  const sample = routine
    ? "example_schema.example_routine"
    : key === "largeobject"
      ? "12345"
      : key === "parameter"
        ? "work_mem"
        : entry.qualified
          ? "example_schema.example_object"
          : `example_${key}`;
  $("target-fields").innerHTML =
    field(
      "targets",
      routine
        ? "Routine name (without parentheses)"
        : key === "largeobject"
          ? "Large object OIDs"
          : "Object names",
      sample,
      !single
        ? "The same names apply to each type. Schema-wide scope is usually better when types differ."
        : routine
          ? "One routine per operation. Use schema.name and list argument types below."
          : key === "largeobject"
            ? "Numeric OIDs only."
            : entry.qualified
              ? "Use schema.name. " + listHint
              : listHint,
    ) +
    (single && key === "column"
      ? field("columns", "Columns", "example_column", listHint)
      : "") +
    (routine
      ? field(
          "argTypes",
          "Input argument types",
          "integer\ntext",
          "One type per line, in order. Blank = no arguments. Built-ins, schema.type, and [] arrays only.",
          "textarea",
        )
      : "");
}
function renderMemberOptions() {
  const modern = context().version >= 16;
  $("member-options").innerHTML =
    $("action").value === "revoke"
      ? `${select(
          "revokeOption",
          "Revoke scope",
          [
            ["", "Entire membership"],
            ["ADMIN", "ADMIN option only"],
            ...(modern
              ? [
                  ["INHERIT", "INHERIT option only"],
                  ["SET", "SET option only"],
                ]
              : []),
          ],
          "",
        )}${select(
          "behavior",
          "Dependent grants",
          [
            ["RESTRICT", "RESTRICT"],
            ["CASCADE", "CASCADE"],
          ],
          "RESTRICT",
        )}`
      : `<div class="field">${check("admin", "Allow member to delegate membership (ADMIN)", false)}</div>${modern ? `<div class="field">${check("inherit", "Automatically inherit privileges (INHERIT)", true)}</div><div class="field">${check("set", "Allow SET ROLE", true)}</div>` : '<p class="hint">On 14–15, inheritance follows the member INHERIT attribute and SET ROLE is available. ADMIN is added only when checked.</p>'}`;
  updateAdvancedCounts();
}
function readOperation() {
  if (operation === "fdw") return readFdwOperation();
  const kind = operation === "grants" ? grantMode : operation;
  const data = new FormData($("operation-form")),
    op = { kind };
  for (const [key, value] of data)
    if (!["privilege", "objtype", "builtin"].includes(key)) op[key] = value;
  for (const key of [
    "public",
    "grantOption",
    "optionOnly",
    "admin",
    "inherit",
    "set",
    "login",
  ])
    if ($(key)) op[key] = $(key).checked;
  if (kind === "group") {
    if (!op.login) {
      delete op.login;
      delete op.password;
    }
  } else delete op.password;
  if (kind === "profile") op.profile = profile;
  if (operation === "grants") {
    op.objects = data.getAll("objtype");
    op.privileges = data.getAll("privilege");
  }
  if (kind === "membership") {
    op.roles = names(
      [...names(op.roles, true), ...data.getAll("builtin")],
      true,
    );
    if (!op.roles.length)
      throw new Error(
        "Choose at least one predefined role or enter a role to grant.",
      );
  }
  return op;
}
function title(op) {
  if (op.kind === "fdw")
    return `FDW ${op.mode} · ${op.server} · ${op.mappings.length} role mapping${op.mappings.length === 1 ? "" : "s"}`;
  if (op.kind === "profile")
    return `${op.profile === "writer" ? "Read + write" : op.profile === "reader" ? "Reader" : "Routine executor"} setup · ${op.group}`;
  if (op.kind === "group")
    return `${op.login ? "Create login" : "Create group"} · ${op.group}`;
  if (op.kind === "membership")
    return `${op.action === "revoke" ? "Revoke" : "Grant"} membership · ${Array.isArray(op.roles) ? op.roles.join(", ") : op.roles}`;
  return `${op.kind === "default" ? "Future" : "Existing"} ${(op.objects ?? [op.object]).join(" + ")} · ${op.action === "revoke" ? "REVOKE" : "GRANT"} ${op.privileges.join(", ")}`;
}
function planItem(op, i, review) {
  const li = document.createElement("li"),
    details = document.createElement("details"),
    heading = document.createElement("summary"),
    num = document.createElement("span"),
    remove = document.createElement("button");
  num.className = "step";
  num.textContent = String(i + 1).padStart(2, "0");
  heading.append(num, document.createTextNode(title(op)));
  details.append(heading);
  if (review) {
    const lines =
      review.title === review.details[0]
        ? review.details
        : [review.title, ...review.details];
    const list = document.createElement("ul");
    for (const text of lines) {
      const item = document.createElement("li");
      item.textContent = text;
      list.append(item);
    }
    details.append(list);
  }
  remove.className = "remove";
  remove.type = "button";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Remove operation ${i + 1}`);
  remove.addEventListener("click", () => {
    plan.splice(i, 1);
    refresh();
  });
  li.append(details, remove);
  return li;
}
function refresh() {
  $("plan-count").textContent = plan.length;
  $("empty-plan").hidden = Boolean(plan.length);
  $("plan-error").hidden = true;
  latest = "";
  verification = "";
  preflight = "";
  let result, review;
  try {
    result = generate(context(), plan);
    review = summarize(context(), plan);
    latest = result.sql;
    verification = generateVerification(context(), plan).sql;
    preflight = generatePreflight(context(), plan).sql;
    $("sql-code").innerHTML = highlight(latest);
    $("verify-code").innerHTML = highlight(verification);
    $("preflight-code").innerHTML = highlight(preflight);
    $("sql-lines").textContent = `${latest.trimEnd().split("\n").length} lines`;
    $("warnings").replaceChildren(
      ...result.warnings.map((w) => {
        const li = document.createElement("li");
        li.textContent = w;
        return li;
      }),
    );
  } catch (e) {
    $("plan-error").hidden = false;
    $("plan-error").textContent =
      `The plan is incompatible with this target: ${e.message} Remove the incompatible operation or change the engine version.`;
    $("sql-code").textContent = "-- Export disabled until the plan is valid.";
    $("verify-code").textContent =
      "-- Export disabled until the plan is valid.";
    $("preflight-code").textContent =
      "-- Export disabled until the plan is valid.";
    $("sql-lines").textContent = "";
  }
  $("plan-list").replaceChildren(
    ...plan.map((op, i) => planItem(op, i, review?.[i])),
  );
  const off = !latest || !plan.length;
  for (const id of [
    "copy",
    "download",
    "verify-copy",
    "verify-download",
    "preflight-copy",
    "preflight-download",
    "plan-download",
    "template-save",
  ])
    $(id).disabled = off;
  $("coverage").innerHTML = Object.values(catalog(context().version))
    .map(
      (entry) =>
        `<tr><td>${esc(entry.label)}</td><td>${entry.privileges.join(", ")}</td><td>${entry.defaults ? "Yes" : "—"}</td></tr>`,
    )
    .join("");
  const v = context().version;
  $("source-links").innerHTML =
    `<a href="https://www.postgresql.org/docs/${v}/sql-grant.html" target="_blank" rel="noopener">GRANT reference ↗</a><a href="https://www.postgresql.org/docs/${v}/sql-alterdefaultprivileges.html" target="_blank" rel="noopener">Default privileges ↗</a><a href="https://www.postgresql.org/docs/${v}/predefined-roles.html" target="_blank" rel="noopener">Predefined roles ↗</a><a href="https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Appendix.PostgreSQL.CommonDBATasks.Roles.rds_superuser.html" target="_blank" rel="noopener">Aurora restrictions ↗</a>`;
}
function switchOperation(next) {
  if (next === operation) return;
  formDrafts.set(operation, stash($("operation-panel")));
  operation = next;
  const saved = formDrafts.get(next);
  if (saved) {
    formDrafts.delete(next);
    $("operation-panel").replaceChildren(saved);
    $("operation-panel").setAttribute("aria-label", OPERATIONS[next]);
    clearFormFeedback();
  } else renderForm();
}
// Hints open on demand from the small "?" next to a label.
$("operation-panel").addEventListener("click", (event) => {
  const help = event.target.closest?.("button.help");
  if (!help) return;
  const hint = $(help.getAttribute("aria-controls"));
  if (!hint) return;
  hint.hidden = !hint.hidden;
  help.setAttribute("aria-expanded", String(!hint.hidden));
  help.title = hint.hidden ? "Show help" : "Hide help";
});
for (const type of ["input", "change"])
  $("operation-panel").addEventListener(type, updateAdvancedCounts);
$("operation").addEventListener("change", () =>
  switchOperation($("operation").value),
);
$("operation-form").addEventListener("submit", (event) => {
  event.preventDefault();
  $("form-feedback").textContent = "";
  try {
    const op = readOperation();
    generate(context(), [...plan, op]);
    plan.push(op);
    $("form-error").hidden = true;
    refresh();
    $("status").textContent = "Operation added to the script.";
  } catch (e) {
    $("form-error").hidden = false;
    $("form-error").textContent = e.message;
  }
});
for (const id of ["platform", "version"])
  $(id).addEventListener("change", () => {
    formDrafts.clear();
    grantDrafts.clear();
    profile = "writer";
    renderForm();
    refresh();
  });
$("reset-form").addEventListener("click", () => {
  if (operation === "profile") profile = "writer";
  // Grants resets only the visible Existing / Future form.
  if (operation === "grants") renderGrantBody();
  else renderForm();
  $("form-feedback").textContent =
    "Form reset to defaults. Script plan unchanged.";
  $("reset-form").focus();
});
$("clear").addEventListener("click", () => {
  if (
    !plan.length ||
    !window.confirm(
      "Clear every operation from the script plan? Your current form and target engine will stay unchanged.",
    )
  )
    return;
  plan = [];
  refresh();
  $("status").textContent = "Script plan cleared.";
});
async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    $("status").textContent = `${what} copied to clipboard.`;
  } catch {
    $("status").textContent =
      "Clipboard unavailable. Select the SQL preview or download the file.";
  }
}
function download(text, file, type = "application/sql;charset=utf-8") {
  if (!text) return;
  const url = URL.createObjectURL(new Blob([text], { type })),
    a = document.createElement("a");
  a.href = url;
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("status").textContent = `${file} downloaded.`;
}
$("copy").addEventListener("click", () => copy(latest, "Setup SQL"));
$("download").addEventListener("click", () =>
  download(latest, "permission-plan.sql"),
);
$("verify-copy").addEventListener("click", () =>
  copy(verification, "Verification SQL"),
);
$("verify-download").addEventListener("click", () =>
  download(verification, "permission-verification.sql"),
);
$("preflight-copy").addEventListener("click", () =>
  copy(preflight, "Preflight SQL"),
);
$("preflight-download").addEventListener("click", () =>
  download(preflight, "permission-preflight.sql"),
);
function builderPlanText() {
  return serializePlan({
    source: "builder",
    platform: context().platform,
    version: context().version,
    name: $("template-name").value,
    payload: plan,
  });
}
function refreshTemplates(selected) {
  let names = [];
  try {
    names = listTemplates(localStorage);
  } catch {
    names = [];
  }
  $("template-list").innerHTML = names.length
    ? names.map((name) => `<option>${esc(name)}</option>`).join("")
    : '<option value="">No templates saved yet</option>';
  if (selected) $("template-list").value = selected;
}
function applyBuilderPlan(imported) {
  if (imported.source !== "builder")
    throw new Error(
      "That is a wizard plan. Import it from the wizard Review step.",
    );
  generate(
    { platform: imported.platform, version: imported.version },
    imported.operations,
  );
  $("platform").value = imported.platform;
  $("version").value = String(imported.version);
  plan = imported.operations;
  refresh();
  $("status").textContent =
    `Plan loaded (${imported.platform} ${imported.version}, ${plan.length} operations).` +
    (imported.stripped?.length
      ? " Secrets in the file were stripped, not used; re-enter any login password."
      : "");
}
$("plan-download").addEventListener("click", () => {
  const { text, stripped } = builderPlanText();
  download(
    text,
    planFileName($("template-name").value),
    "application/json;charset=utf-8",
  );
  if (stripped.length)
    $("status").textContent =
      "Plan JSON downloaded. Password stripped; it is never exported.";
});
$("plan-import").addEventListener("click", () => $("plan-file").click());
$("plan-file").addEventListener("change", () => {
  const file = $("plan-file").files?.[0];
  if (!file) return;
  file
    .text()
    .then((text) => applyBuilderPlan(parsePlan(text)))
    .catch((err) => {
      $("status").textContent = err.message;
    });
  $("plan-file").value = "";
});
$("template-save").addEventListener("click", () => {
  try {
    const name = saveTemplate(
      localStorage,
      $("template-name").value,
      builderPlanText().text,
    );
    refreshTemplates(name);
    $("status").textContent = `Template "${name}" saved in this browser. No password stored.`;
  } catch (err) {
    $("status").textContent = err.message;
  }
});
$("template-load").addEventListener("click", () => {
  try {
    applyBuilderPlan(loadTemplate(localStorage, $("template-list").value));
  } catch (err) {
    $("status").textContent = err.message;
  }
});
$("template-delete").addEventListener("click", () => {
  try {
    const name = deleteTemplate(localStorage, $("template-list").value);
    refreshTemplates();
    $("status").textContent = `Template "${name}" deleted.`;
  } catch (err) {
    $("status").textContent = err.message;
  }
});
refreshTemplates();
$("operation").value = operation;
renderForm();
refresh();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("./sw.js")
    .then(() => navigator.serviceWorker.ready)
    .then(() => {
      $("offline-status").textContent =
        "Offline cache ready · Templates save only when you click Save";
    })
    .catch(() => {
      $("offline-status").textContent =
        "Offline cache unavailable · Use a local web server";
    });
}
