import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { generate, generateUndo } from "../src/generator.js";
const fdw = {
  kind: "fdw",
  server: "example_server",
  localDatabase: "example_db",
  host: "remote.example.invalid",
  port: "5432",
  database: "example_remote_db",
  sslmode: "verify-full",
  localSchema: "example_foreign",
  remoteSchema: "example_remote",
  mappings: [
    { localRole: "example_app", remoteUser: "example_remote_reader" },
    { localRole: "example_importer", remoteUser: "example_remote_reader" },
  ],
  mode: "import",
  access: "reader",
  importAs: "example_importer",
  importFilter: "limit",
  tables: "example_items",
};
const wizardRole = (extra) => ({
  kind: "role",
  who: "login",
  name: "app_user",
  password: "change_me_Example1",
  level: "developer",
  database: "appdb",
  schemas: ["sales"],
  defaults: false,
  ...extra,
});
export const EXAMPLE_PLANS = {
  "wizard-login-developer.sql": [wizardRole({})],
  "wizard-group-read.sql": [
    wizardRole({
      who: "group",
      name: "app_rw",
      password: undefined,
      level: "read",
      defaults: true,
    }),
  ],
  "wizard-existing-execute.sql": [
    wizardRole({
      who: "existing",
      name: "report_user",
      password: undefined,
      level: "execute",
      defaults: true,
    }),
  ],
  "wizard-login-write-groups.sql": [
    wizardRole({ level: "write", groups: ["app_readers"] }),
  ],
  "wizard-shared-owner.sql": [
    wizardRole({
      who: "existing",
      name: "abc",
      password: undefined,
      level: "shared",
      schemas: ["app"],
      ownerGroup: "app_owner",
      sharers: ["xyz"],
      owners: ["abc"],
      reassign: true,
    }),
  ],
  "wizard-shared-owner-everything.sql": [
    wizardRole({
      who: "existing",
      name: "abc",
      password: undefined,
      level: "shared",
      schemas: ["app"],
      ownerGroup: "app_owner",
      sharers: ["xyz"],
      owners: ["abc"],
      reassign: true,
      move: "all",
    }),
  ],
  "wizard-login-groups-only.sql": [
    wizardRole({
      name: "jane_app",
      level: "groups",
      database: "",
      schemas: [],
      defaults: true,
      groups: ["app_rw"],
      createGroups: false,
    }),
  ],
  "wizard-remove-login.sql": [
    {
      kind: "role",
      who: "remove",
      name: "leaver",
      takeover: "app_owner",
      databases: ["appdb", "otherdb"],
    },
  ],
  "writer.sql": [
    {
      kind: "profile",
      profile: "writer",
      group: "example_writer",
      database: "example_db",
      schemas: "example_schema",
      creators: "example_owner",
      members: "app",
    },
  ],
  "fdw-import.sql": [fdw],
  "fdw-manual.sql": [
    {
      ...fdw,
      server: "example_manual_server",
      mode: "manual",
      importAs: undefined,
      tables: "",
      mappings: fdw.mappings.slice(0, 1),
      localTable: "example_items",
      remoteTable: "example_items",
      columns: [
        { localName: "id", type: "integer" },
        {
          localName: "description",
          type: "text",
          remoteName: "remote_description",
        },
      ],
    },
  ],
};
// Undo scripts, built by generateUndo from the same wizard plans.
export const EXAMPLE_UNDO_PLANS = {
  "wizard-shared-owner-undo.sql": EXAMPLE_PLANS["wizard-shared-owner.sql"],
  "wizard-remove-login-undo.sql": EXAMPLE_PLANS["wizard-remove-login.sql"],
  "wizard-login-groups-only-undo.sql":
    EXAMPLE_PLANS["wizard-login-groups-only.sql"],
};
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  for (const [file, operations] of Object.entries(EXAMPLE_PLANS))
    writeFileSync(
      new URL(file, import.meta.url),
      generate({ platform: "postgres", version: 17 }, operations).sql,
    );
  for (const [file, operations] of Object.entries(EXAMPLE_UNDO_PLANS))
    writeFileSync(
      new URL(file, import.meta.url),
      generateUndo({ platform: "postgres", version: 17 }, operations).sql,
    );
}
