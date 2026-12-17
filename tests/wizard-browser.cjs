// Browser checks for the four-step role wizard, the clash message, the theme
// switch and the collapsed More section. Uses the system Chrome.
const puppeteer = require("puppeteer-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
(async () => {
  const url = process.env.SITE_URL || "http://127.0.0.1:8086/";
  const artifacts =
    process.env.ARTIFACTS || "/workspace/pg-role-grantor-artifacts";
  fs.mkdirSync(artifacts, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  let checks = 0;
  const check = (a, b = true) => {
    assert.deepEqual(a, b);
    checks++;
  };
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1000, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    const external = [];
    page.on("request", (r) => {
      if (/^https?:/.test(r.url()) && !r.url().startsWith(new URL(url).origin))
        external.push(r.url());
    });
    await browser
      .defaultBrowserContext()
      .overridePermissions(new URL(url).origin, [
        "clipboard-read",
        "clipboard-sanitized-write",
      ]);
    await page.goto(url, { waitUntil: "networkidle0" });
    await page.evaluate(() => localStorage.removeItem("mg-theme"));
    await page.reload({ waitUntil: "networkidle0" });
    const text = (sel) => page.$eval(sel, (e) => e.textContent);
    const visible = (sel) =>
      page.$eval(sel, (e) => e.checkVisibility()).catch(() => false);
    const type = async (sel, value) => {
      await page.$eval(sel, (e) => {
        e.value = "";
        e.focus();
      });
      await page.type(sel, value);
    };
    const tag = async (key, value) => {
      await type(`#wiz-${key}-in`, value);
      await page.keyboard.press("Enter");
    };
    const next = () => page.click("#wiz-next");
    const sql = () => text("#wiz-sql-code");
    const step = () => text(".wiz-steps [aria-current=step]");

    // Layout: wizard first, More collapsed, full builder inside it.
    check(await text("h1"), "Build a permission script");
    check(await page.$eval("#more", (e) => e.open), false);
    check(await visible("#operation"), false);
    check(
      await page.$eval("#more", (e) =>
        e.contains(document.querySelector("#operation-form")),
      ),
      true,
    );
    check(
      await page.$eval("#more", (e) =>
        e.contains(document.querySelector("#verification")),
      ),
      true,
    );
    check(
      await page.$eval("#more", (e) =>
        e.contains(document.querySelector("#coverage")),
      ),
      true,
    );
    check(
      await page.$$eval(".wiz-steps button", (els) =>
        els.map((e) => e.textContent.replace(/^\d|✓/, "")),
      ),
      ["Who", "What access", "Add to groups", "Review"],
    );
    check((await step()).includes("Who"), true);
    check(
      await page.$eval("[data-who=login]", (e) =>
        e.getAttribute("aria-pressed"),
      ),
      "true",
    );
    check((await page.$eval("#wiz-password", (e) => e.value)).length, 16);

    // Step 1 validation: an empty name blocks Next with a message.
    await next();
    check(await visible("#wiz-message"), true);
    check((await text("#wiz-message")).includes("Enter a role name"), true);
    check((await step()).includes("Who"), true);

    // Main path: new login app_user + Developer on sales in appdb.
    await type("#wiz-name", "app_user");
    await type("#wiz-password", "Demo_Pass_123");
    await page.keyboard.press("Enter");
    check((await step()).includes("What access"), true);
    check(
      await page.$$eval("[data-level]", (els) =>
        els.map((e) => e.dataset.level),
      ),
      ["read", "write", "execute", "developer", "owner", "shared", "groups", "custom"],
    );
    check((await text("[data-level=developer]")).includes("New"), true);
    await page.click("[data-level=developer]");
    check(await page.$eval("#wiz-defaults", (e) => e.checked), false);
    await next();
    check((await text("#wiz-message")).includes("Enter a database name"), true);
    check(
      (await text("#wiz-message")).includes("Add at least one schema"),
      true,
    );
    await type("#wiz-database", "appdb");
    await tag("schemas", "sales");
    check(
      await page.$$eval("#wiz-schemas-chips .chip:not(.suggestion)", (els) =>
        els.map((e) => e.firstChild.textContent),
      ),
      ["sales"],
    );
    await next();
    check((await step()).includes("Add to groups"), true);
    check(await text("#wiz-next"), "Review SQL →");
    await next();
    check((await step()).includes("Review"), true);
    let out = await sql();
    check(
      out.includes(`CREATE ROLE "app_user" LOGIN PASSWORD E'Demo_Pass_123'`),
      true,
    );
    check(
      out.includes(
        'GRANT CONNECT, TEMPORARY ON DATABASE "appdb" TO "app_user";',
      ),
      true,
    );
    check(
      out.includes('GRANT USAGE, CREATE ON SCHEMA "sales" TO "app_user";'),
      true,
    );
    check(out.includes("Existing group role"), false);
    check(out.indexOf("CREATE ROLE") < out.indexOf("GRANT CONNECT"), true);
    check(
      (await text("#wiz-roles")).includes(
        "app_user (new login user): Developer / create objects on sales in appdb",
      ),
      true,
    );
    check(
      (await page.$eval("#wiz-verify-code", (e) => e.textContent)).includes(
        "Demo_Pass_123",
      ),
      false,
    );
    await page.click("#wiz-copy");
    check(await page.evaluate(() => navigator.clipboard.readText()), out);
    check(await text("#wiz-status"), "Setup SQL copied to clipboard.");
    await page.screenshot({
      path: path.join(artifacts, "wizard-review.png"),
      fullPage: true,
    });

    // Version switch on Review regenerates (PG14 membership syntax etc.).
    await page.click("[data-go='3']");
    await tag("groups", "app_rw");
    await next();
    check(
      (await sql()).includes(
        'GRANT "app_rw" TO "app_user" WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;',
      ),
      true,
    );
    await page.select("#version", "14");
    check((await sql()).includes('GRANT "app_rw" TO "app_user";'), true);
    check((await sql()).includes("PostgreSQL 14"), true);
    await page.select("#version", "17");

    // Clash: add a second role that reuses a name as a login vs a group.
    await page.click("#wiz-add-role");
    check((await step()).includes("Who"), true);
    await page.click("[data-who=login]");
    await type("#wiz-name", "app_rw");
    check(await visible("#wiz-message"), true);
    check(
      (await text("#wiz-message")).includes(
        '"app_rw" is a NOLOGIN group in step 1 and a LOGIN role in step 2. A role cannot be both.',
      ),
      true,
    );
    await page.screenshot({
      path: path.join(artifacts, "wizard-clash.png"),
      fullPage: true,
    });
    await next();
    await next();
    await next();
    check(await page.$("#wiz-sql"), null);
    check((await text("#wiz-error")).includes("A role cannot be both"), true);
    // Fix it: remove the clashing role; the SQL comes back.
    await page.click("[data-remove-role='1']");
    check(await page.$("#wiz-sql").then(Boolean), true);

    // Existing role + Execute, via Start over.
    await page.click("#wiz-restart");
    await page.click("[data-who=existing]");
    check(await page.$("#wiz-password"), null);
    await type("#wiz-name", "report_user");
    await next();
    await page.click("[data-level=execute]");
    check(await page.$eval("#wiz-defaults", (e) => e.checked), true);
    await type("#wiz-database", "appdb");
    await page.click("[data-sug=schemas][data-v=sales]");
    await next();
    await next();
    out = await sql();
    check(out.includes("Required role does not exist"), true);
    check(out.includes("CREATE ROLE"), false);
    check(
      out.includes(
        'GRANT EXECUTE ON ALL ROUTINES IN SCHEMA "sales" TO "report_user";',
      ),
      true,
    );

    // Shared owner group: abc owns the objects, xyz must ALTER/DROP them.
    await page.click("#wiz-restart");
    await page.click("[data-who=existing]");
    await type("#wiz-name", "abc");
    await next();
    check(
      (await text("[data-level=shared]")).includes("Shared owner group"),
      true,
    );
    check((await text("[data-level=shared]")).includes("New"), true);
    await page.click("[data-level=shared]");
    check(await visible(".shared-box"), true);
    check(
      (await text(".shared-box .warn-note")).includes("RDS / Aurora"),
      true,
    );
    check(await page.$eval("#wiz-reassign", (e) => e.checked), true);
    check(await visible("#wiz-owners-in"), true);
    check(
      await page.$$eval("#wiz-owners-chips .chip", (els) =>
        els.map((e) => e.firstChild.textContent.trim()),
      ),
      ["abc"],
    );
    await next();
    check(
      (await text("#wiz-message")).includes("Enter an owner group name"),
      true,
    );
    await type("#wiz-database", "appdb");
    await tag("schemas", "app");
    await type("#wiz-owner-group", "abc");
    await next();
    check(
      (await text("#wiz-message")).includes("must differ from the step 1 role"),
      true,
    );
    await type("#wiz-owner-group", "app_owner");
    check(await text("#wiz-reassign-to"), "app_owner");
    await tag("sharers", "xyz");
    await page.screenshot({
      path: path.join(artifacts, "wizard-shared-step2.png"),
      fullPage: true,
    });
    // The Move choice: chosen schemas is the default, Everything is REASSIGN OWNED.
    check(
      await page.$eval("input[name=wiz-move][value=schemas]", (e) => e.checked),
      true,
    );
    check(
      await page.$$eval("[name=wiz-move]", (els) => els.map((e) => e.value)),
      ["schemas", "all"],
    );
    await next();
    await next();
    out = await sql();
    check(
      out.includes(
        'GRANT "app_owner" TO "abc", "xyz" WITH INHERIT TRUE, SET TRUE;',
      ),
      true,
    );
    check(out.includes("REASSIGN OWNED BY"), false);
    check(out.includes("SET LOCAL lock_timeout = '5s';"), true);
    check(out.includes("-- Pre-check (read-only)"), true);
    check(out.includes("ALTER %s %s OWNER TO %I"), true);
    check(out.includes("RAISE WARNING 'SECURITY DEFINER"), true);
    check(out.includes("schema = ANY(ARRAY[E'app']::text[])"), true);
    check(out.includes('CREATE ROLE "app_owner" NOLOGIN'), true);
    check(
      out.includes('GRANT USAGE, CREATE ON SCHEMA "app" TO "app_owner";'),
      true,
    );
    check(out.indexOf("-- RDS / Aurora") < out.indexOf("BEGIN;"), true);
    check(out.includes("-- Before CREATE, run SET ROLE app_owner;"), true);
    check(out.indexOf('GRANT "app_owner" TO') < out.indexOf("DO $move$"), true);
    check(
      (await text("#wiz-roles")).includes(
        "Shared owner group app_owner with abc, xyz on app in appdb; move objects owned by abc (chosen schemas)",
      ),
      true,
    );
    await page.screenshot({
      path: path.join(artifacts, "wizard-shared-review.png"),
      fullPage: true,
    });
    await page.select("#version", "14");
    check((await sql()).includes('GRANT "app_owner" TO "abc", "xyz";'), true);
    await page.select("#version", "17");

    // Script | Undo tabs: own file name, own Copy and Download.
    check(
      await page.$$eval("[role=tab]", (els) => els.map((e) => e.textContent)),
      ["Script", "Undo"],
    );
    check(
      await page.$eval("#wiz-tab-script", (e) =>
        e.getAttribute("aria-selected"),
      ),
      "true",
    );
    check(await text("#wiz-panel .file-label"), "permission-plan.sql");
    const script = await sql();
    await page.click("#wiz-tab-undo");
    check(
      await page.$eval("#wiz-tab-undo", (e) => e.getAttribute("aria-selected")),
      "true",
    );
    check(await text("#wiz-panel .file-label"), "permission-undo.sql");
    check(await text("#wiz-copy"), "Copy undo SQL");
    const undoSql = await sql();
    check(undoSql.includes("| UNDO |"), true);
    check(undoSql.includes('REVOKE "app_owner" FROM "abc", "xyz"'), true);
    check(undoSql.includes("Moved back"), true);
    check(undoSql.includes('DROP ROLE "app_owner";'), true);
    check(
      undoSql.indexOf("Moved back") <
        undoSql.indexOf('REVOKE "app_owner" FROM "abc"'),
      true,
    );
    await page.click("#wiz-copy");
    check(await page.evaluate(() => navigator.clipboard.readText()), undoSql);
    check(await text("#wiz-status"), "Undo SQL copied to clipboard.");
    await page.screenshot({
      path: path.join(artifacts, "wizard-shared-undo-tab.png"),
      fullPage: true,
    });
    await page.click("#wiz-tab-script");
    await page.click("#wiz-copy");
    check(await page.evaluate(() => navigator.clipboard.readText()), script);

    // Everything = REASSIGN OWNED.
    await page.click("[data-go='2']");
    await page.click("input[name=wiz-move][value=all]");
    await next();
    await next();
    out = await sql();
    check(out.includes('REASSIGN OWNED BY "abc" TO "app_owner";'), true);
    check(out.includes("DO $move$"), false);
    check(out.includes("SET LOCAL lock_timeout = '5s';"), true);
    check(
      out.indexOf('GRANT "app_owner" TO') < out.indexOf("REASSIGN OWNED BY"),
      true,
    );
    // Move off: the Move choice and the owners field go away and no move is emitted.
    await page.click("[data-go='2']");
    await page.click("#wiz-reassign");
    check(await page.$("#wiz-owners-in"), null);
    check(await page.$("[name=wiz-move]"), null);
    await next();
    await next();
    out = await sql();
    check(out.includes("REASSIGN OWNED BY"), false);
    check(out.includes("DO $move$"), false);
    // Clash with a LOGIN named like the group.
    await page.click("#wiz-add-role");
    await page.click("[data-who=login]");
    await type("#wiz-name", "app_owner");
    check(
      (await text("#wiz-message")).includes(
        '"app_owner" is a NOLOGIN group in step 1 and a LOGIN role in step 2.',
      ),
      true,
    );

    // Remove a login: a fourth choice on step 1, steps 2 and 3 skipped.
    await page.goto(url, { waitUntil: "networkidle0" });
    check(
      await page.$$eval("[data-who]", (els) => els.map((e) => e.dataset.who)),
      ["login", "group", "existing", "remove"],
    );
    await page.click("[data-who=remove]");
    check(await page.$("#wiz-password"), null);
    check(await text("label[for=wiz-name]"), "Login to remove");
    check(await visible("#wiz-takeover"), true);
    check(await text("#wiz-next"), "Review SQL →");
    check(await page.$$eval(".wiz-steps li.skipped", (els) => els.length), 2);
    check(
      await page.$$eval(".wiz-steps li.skipped button", (els) =>
        els.every((e) => e.disabled),
      ),
      true,
    );
    await next();
    check((await text("#wiz-message")).includes("Enter a role name"), true);
    check(
      (await text("#wiz-message")).includes("Add at least one database"),
      true,
    );
    await type("#wiz-name", "leaver");
    await type("#wiz-takeover", "leaver");
    await next();
    check(
      (await text("#wiz-message")).includes("must differ from the login"),
      true,
    );
    await type("#wiz-takeover", "app_owner");
    await tag("databases", "appdb");
    await tag("databases", "otherdb");
    await page.screenshot({
      path: path.join(artifacts, "wizard-remove-step1.png"),
      fullPage: true,
    });
    await next();
    check((await step()).includes("Review"), true);
    check(await page.$("#wiz-add-role"), null);
    out = await sql();
    check(out.includes('\\connect "appdb"'), true);
    check(out.includes('\\connect "otherdb"'), true);
    check(out.includes('REASSIGN OWNED BY "leaver" TO "app_owner";'), true);
    check(out.includes('DROP OWNED BY "leaver";'), true);
    check(out.includes("pg_stat_activity"), true);
    check(
      out.lastIndexOf('DROP ROLE "leaver";') > out.lastIndexOf("\\connect"),
      true,
    );
    check(
      (await text("#wiz-roles")).includes(
        "leaver (remove a login): objects go to app_owner; databases appdb, otherdb",
      ),
      true,
    );
    await page.click("#wiz-tab-undo");
    check((await sql()).includes("cannot be undone by a script"), true);
    await page.click("#wiz-back");
    check((await step()).includes("Who"), true);
    check(await page.$eval("#wiz-takeover", (e) => e.value), "app_owner");

    // Groups only (no direct grants): new login jane_app joins existing app_rw.
    await page.goto(url, { waitUntil: "networkidle0" });
    await page.click("[data-who=login]");
    await type("#wiz-name", "jane_app");
    await type("#wiz-password", "Demo_Pass_123");
    await next();
    check((await step()).includes("What access"), true);
    check(
      await page.$$eval("[data-level]", (els) =>
        els.map((e) => e.dataset.level),
      ),
      ["read", "write", "execute", "developer", "owner", "shared", "groups", "custom"],
    );
    check(
      (await text("[data-level=groups]")).includes("Groups only (no direct grants)"),
      true,
    );
    await page.click("[data-level=groups]");
    check(await page.$("#wiz-database"), null);
    check(await page.$("#wiz-schemas-in"), null);
    check(await page.$("#wiz-defaults"), null);
    check(await page.$("#wiz-default-options"), null);
    check(
      (await text("#wiz-groups-only-hint")).includes("Pick the groups to join in step 3"),
      true,
    );
    await page.screenshot({
      path: path.join(artifacts, "wizard-groups-only-step2.png"),
      fullPage: true,
    });
    // Step 2 passes with no database and no schemas.
    await next();
    check((await step()).includes("Add to groups"), true);
    check((await text("#wiz-panel h2")).includes("(optional)"), false);
    // Step 3 needs at least one group.
    await next();
    check((await step()).includes("Add to groups"), true);
    check(
      (await text("#wiz-message")).includes(
        "Add at least one group for Groups only access.",
      ),
      true,
    );
    await tag("groups", "app_rw");
    await page.click("#wiz-create-groups");
    check(await page.$eval("#wiz-create-groups", (e) => e.checked), false);
    await next();
    check((await step()).includes("Review"), true);
    check(
      await text("#wiz-roles"),
      "jane_app (new login user): Groups only (no direct grants); joins app_rw",
    );
    out = await sql();
    check(out.includes("LOGIN PASSWORD E'Demo_Pass_123'"), true);
    check(out.includes("Required role does not exist"), true);
    check(/GRANT "app_rw" TO "jane_app"/.test(out), true);
    check(/ON DATABASE|ON SCHEMA|IN SCHEMA|DEFAULT PRIVILEGES/.test(out), false);
    check(out.includes("undefined"), false);
    await page.screenshot({
      path: path.join(artifacts, "wizard-groups-only-review.png"),
      fullPage: true,
    });
    await page.click("#wiz-tab-undo");
    out = await sql();
    check(out.includes('REVOKE "app_rw" FROM "jane_app"'), true);
    check(out.includes('DROP ROLE "jane_app";'), true);
    check(out.includes('DROP ROLE "app_rw";'), false);
    await page.click("#wiz-tab-script");
    await page.$eval("#wiz-verification", (e) => (e.open = true));
    check((await text("#wiz-verify-code")).includes("app_rw"), true);
    check((await text("#wiz-verify-code")).includes("Demo_Pass_123"), false);

    // Add another role to this script: a New group (NOLOGIN) with Groups only.
    await page.click("#wiz-add-role");
    await page.click("[data-who=group]");
    await type("#wiz-name", "report_team");
    await next();
    await page.click("[data-level=groups]");
    await next();
    check((await step()).includes("Add to groups"), true);
    await tag("groups", "app_readers");
    await next();
    check((await step()).includes("Review"), true);
    check(await page.$$eval("#wiz-roles li", (els) => els.length), 2);
    out = await sql();
    check(out.includes('CREATE ROLE "report_team" NOLOGIN'), true);
    check(out.includes('CREATE ROLE "app_readers" NOLOGIN'), true);
    check(out.includes('GRANT "app_readers" TO "report_team"'), true);

    // Existing role + Groups only.
    await page.click("#wiz-restart");
    await page.click("[data-who=existing]");
    await type("#wiz-name", "old_login");
    await next();
    await page.click("[data-level=groups]");
    await next();
    await tag("groups", "app_rw");
    await page.click("#wiz-create-groups");
    await next();
    check(
      await text("#wiz-roles"),
      "old_login (existing role): Groups only (no direct grants); joins app_rw",
    );
    out = await sql();
    check(out.includes("CREATE ROLE"), false);
    check(out.split("Required role does not exist").length, 3);
    check(out.includes('GRANT "app_rw" TO "old_login"'), true);

    // Other levels still ask for step 3 groups only optionally.
    await page.click("[data-go='2']");
    await page.click("[data-level=read]");
    check(await page.$("#wiz-database") !== null, true);
    await type("#wiz-database", "appdb");
    await tag("schemas", "sales");
    await next();
    check((await text("#wiz-panel h2")).includes("(optional)"), true);
    await next();
    check((await step()).includes("Review"), true);

    // Theme: switch persists in the shared mg-theme key and survives reload.
    check(await page.$eval("html", (e) => e.dataset.themePref), "auto");
    await page.click("[data-theme-choice=dark]");
    check(await page.$eval("html", (e) => e.dataset.theme), "dark");
    check(await page.evaluate(() => localStorage.getItem("mg-theme")), "dark");
    const darkBg = await page.$eval(
      "html",
      (e) => getComputedStyle(e).backgroundColor,
    );
    check(darkBg, "rgb(15, 20, 27)");
    await page.reload({ waitUntil: "networkidle0" });
    check(await page.$eval("html", (e) => e.dataset.theme), "dark");
    check(
      await page.$eval("[data-theme-choice=dark]", (e) =>
        e.getAttribute("aria-pressed"),
      ),
      "true",
    );
    await page.click("[data-theme-choice=light]");
    check(await page.evaluate(() => localStorage.getItem("mg-theme")), "light");
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "dark" },
    ]);
    await page.click("[data-theme-choice=auto]");
    check(await page.$eval("html", (e) => e.dataset.theme), "dark");
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "light" },
    ]);
    // Auto follows a system change without a reload.
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === "light",
      { timeout: 3000 },
    );
    checks++;

    // More opens the untouched full builder; #more deep link opens it too.
    await page.click("#more > summary");
    check(await visible("#operation"), true);
    await page.goto(url + "#more", { waitUntil: "networkidle0" });
    check(await page.$eval("#more", (e) => e.open), true);

    // Mobile: no sideways scroll, all inputs labelled.
    await page.goto(url, { waitUntil: "networkidle0" });
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    check(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    check(
      await page.evaluate(() =>
        [...document.querySelectorAll("#wizard input,#wizard select")]
          .filter((el) => !el.labels?.length && !el.getAttribute("aria-label"))
          .map((el) => el.id),
      ),
      [],
    );
    check(external, []);
    check(errors, []);
    console.log(
      `PASS: ${checks} wizard browser checks on ${await browser.version()}. Steps and validation, login + Developer SQL in one run, groups and PG14/17 membership, clash message and recovery, existing role + Execute, the Shared owner group card (validation, Move choice, SQL, PG14 syntax, move off, clash), Script and Undo tabs, Remove a login, the Groups only card (step 2 and step 3 validation, new login + existing group, add another role, existing role, other levels unchanged), copy, theme switch with the shared mg-theme key, More with the full builder, mobile layout, no external requests.`,
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
