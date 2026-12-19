// Plan files and named templates (feature 5).
// A plan file is plain JSON a reviewer can read before anyone runs SQL.
// Passwords and other secrets are never written into it: they are stripped
// on export, stripped again on import, and a fresh password is generated
// when a wizard plan with a login is loaded.
export const PLAN_FORMAT = "pg-role-grantor-plan";
export const PLAN_VERSION = 1;
export const TEMPLATE_KEY = "pg-role-grantor-templates-v1";
const SECRET_KEY = /password|secret|token|credential/i;

function fail(message) {
  throw new Error(message);
}

// Deep-copy `value`, blanking every secret-looking field. Returns the copy
// and the dotted paths that were stripped, so the UI can say what happened.
export function stripSecrets(value, path = "", stripped = []) {
  if (Array.isArray(value))
    return {
      value: value.map(
        (item, i) => stripSecrets(item, `${path}[${i}]`, stripped).value,
      ),
      stripped,
    };
  if (value && typeof value === "object") {
    const copy = {};
    for (const [key, item] of Object.entries(value)) {
      const here = path ? `${path}.${key}` : key;
      if (SECRET_KEY.test(key) && typeof item === "string") {
        if (item) stripped.push(here);
        copy[key] = "";
      } else copy[key] = stripSecrets(item, here, stripped).value;
    }
    return { value: copy, stripped };
  }
  return { value, stripped };
}

function checkContext(plan) {
  if (!["postgres", "aurora"].includes(plan.platform))
    fail("Plan file: platform must be postgres or aurora.");
  if (![14, 15, 16, 17].includes(Number(plan.version)))
    fail("Plan file: version must be PostgreSQL 14, 15, 16 or 17.");
}

// Build the JSON text for a download or a saved template.
// source "wizard": payload is { roles, cur } wizard form state.
// source "builder": payload is the operations array from the full builder.
export function serializePlan({ source, platform, version, name, payload }) {
  if (!["wizard", "builder"].includes(source))
    fail("Plan source must be wizard or builder.");
  checkContext({ platform, version });
  const { value, stripped } = stripSecrets(payload);
  const plan = {
    format: PLAN_FORMAT,
    planVersion: PLAN_VERSION,
    source,
    platform,
    version: Number(version),
    ...(name?.trim() ? { name: name.trim() } : {}),
    exportedAt: new Date().toISOString(),
    secretsStripped: stripped.length > 0,
    ...(source === "wizard" ? { wizard: value } : { operations: value }),
  };
  return { text: `${JSON.stringify(plan, null, 2)}\n`, plan, stripped };
}

// Parse and validate a plan file. Throws with a plain message on anything
// unexpected; never trusts a secret that someone pasted into the file.
export function parsePlan(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    fail("That file is not valid JSON, so it is not a plan file.");
  }
  if (!raw || typeof raw !== "object" || raw.format !== PLAN_FORMAT)
    fail("That JSON is not a pg-role-grantor plan file.");
  if (raw.planVersion !== PLAN_VERSION)
    fail(
      `Plan file version ${raw.planVersion} is not supported by this site (expects ${PLAN_VERSION}).`,
    );
  if (!["wizard", "builder"].includes(raw.source))
    fail("Plan file: source must be wizard or builder.");
  checkContext(raw);
  const { value, stripped } = stripSecrets(raw);
  if (value.source === "wizard") {
    const w = value.wizard;
    if (
      !w ||
      !Array.isArray(w.roles) ||
      !w.cur ||
      typeof w.cur !== "object" ||
      ![...w.roles, w.cur].every((r) => r && typeof r === "object")
    )
      fail("Plan file: wizard state is missing or malformed.");
  } else if (!Array.isArray(value.operations) || !value.operations.length)
    fail("Plan file: operations must be a non-empty list.");
  return { ...value, version: Number(value.version), stripped };
}

// Named templates live in localStorage, but only when the user explicitly
// clicks Save template. Nothing is stored automatically.
function readTemplates(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(TEMPLATE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
export function listTemplates(storage) {
  return readTemplates(storage).map((t) => t.name);
}
export function saveTemplate(storage, name, planText) {
  const clean = String(name || "").trim();
  if (!clean) fail("Give the template a name first.");
  if (clean.length > 80) fail("Template name is too long (80 characters max).");
  const plan = parsePlan(planText); // validates and re-strips secrets
  const templates = readTemplates(storage).filter((t) => t.name !== clean);
  if (templates.length >= 50)
    fail("Template limit reached (50). Delete one first.");
  templates.push({ name: clean, savedAt: new Date().toISOString(), plan });
  storage.setItem(TEMPLATE_KEY, JSON.stringify(templates));
  return clean;
}
export function loadTemplate(storage, name) {
  const found = readTemplates(storage).find((t) => t.name === name);
  if (!found) fail(`No template named ${name}.`);
  return parsePlan(JSON.stringify(found.plan));
}
export function deleteTemplate(storage, name) {
  const templates = readTemplates(storage);
  const kept = templates.filter((t) => t.name !== name);
  if (kept.length === templates.length) fail(`No template named ${name}.`);
  storage.setItem(TEMPLATE_KEY, JSON.stringify(kept));
  return name;
}
export function planFileName(name) {
  const slug = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `${slug}.plan.json` : "permission-plan.json";
}
