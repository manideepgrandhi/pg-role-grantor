import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("service worker caches every script the page can import", () => {
  const sw = read("sw.js");
  const assets = [...sw.matchAll(/"(\.\/[^"]+)"/g)].map((m) => m[1].slice(2));
  for (const file of readdirSync(new URL("../src/", import.meta.url))) {
    if (file.endsWith(".js")) {
      assert.ok(assets.includes(`src/${file}`), `sw.js does not cache src/${file}`);
    }
  }
  for (const file of ["index.html", "whats-new.html", "style.css", "icon.svg"]) {
    assert.ok(assets.includes(file), `sw.js does not cache ${file}`);
  }
});

test("release version is consistent across sw.js, package, README and What's new", () => {
  const cache = read("sw.js").match(/pg-role-grantor-v(\d+)/);
  assert.ok(cache, "sw.js cache name carries a version");
  const major = cache[1];
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.version, `${major}.0.0`);
  const readme = read("README.md");
  assert.match(readme, new RegExp(`\\*\\*v${major}\\*\\* \\(\\d{4}-\\d{2}-\\d{2}\\)`));
  assert.doesNotMatch(readme, /Unreleased \(v\d+\)/);
  const whatsNew = read("whats-new.html");
  assert.match(whatsNew, new RegExp(`<h2>v${major} \\(\\d{4}-\\d{2}-\\d{2}\\)`));
  assert.doesNotMatch(whatsNew, /Unreleased \(v\d+\)/);
});

test("README security boundaries match the generated scripts", () => {
  const readme = read("README.md");
  assert.doesNotMatch(readme, /No DROP ROLE or DROP OWNED operations are generated/);
  assert.match(readme, /`DROP ROLE` and `DROP OWNED BY` are generated only by Remove a login/);
});

test("LICENSE is present and MIT", () => {
  assert.match(read("LICENSE"), /^MIT License\n\nCopyright \(c\) \d{4} Manideep Grandhi/);
});
