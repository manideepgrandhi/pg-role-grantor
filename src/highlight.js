import { esc } from "./form-fields.js";
// SQL preview colouring shared by the wizard and the full builder.
export function highlight(sql) {
  return sql
    .split("\n")
    .map((line) => {
      if (line.startsWith("--"))
        return `<span class="sql-comment">${esc(line)}</span>`;
      const tokens =
        /("(?:[^"]|"")*"|E?'(?:[^']|'')*'|\b(?:BEGIN|COMMIT|GRANT|REVOKE|ALTER|DEFAULT|PRIVILEGES|FOR|ROLE|IN|SCHEMA|TABLES|SEQUENCES|FUNCTIONS|TYPES|TO|FROM|ON|WITH|OPTION|SELECT|INSERT|UPDATE|DELETE|TRUNCATE|USAGE|EXECUTE|CONNECT|CREATE|NOLOGIN|LOGIN|PASSWORD|DO|END|IF|THEN|ELSIF|NOT|EXISTS|TRUE|FALSE|ADMIN|INHERIT|SET|OWNER|TEMPORARY|ROUTINES|ALL)\b)/g;
      let out = "",
        last = 0;
      for (const m of line.matchAll(tokens)) {
        out += esc(line.slice(last, m.index));
        out += m[0].startsWith('"')
          ? esc(m[0])
          : `<span class="${m[0].includes("'") ? "sql-string" : "sql-keyword"}">${esc(m[0])}</span>`;
        last = m.index + m[0].length;
      }
      return out + esc(line.slice(last));
    })
    .join("\n");
}
