# AGENTS.md

`packages/nodes-base` judgment rules. Standard node structure and error classes
are enforced by TypeScript and `@n8n/eslint-config/nodes`; path-segment and
request-target rules live in package-local `eslint.config.mjs` (currently scoped
to selected non-pending folders — check `eslint.config.mjs` when touching new or
pending nodes).

## Security: Prototype Pollution

When indexing an object with keys from `this.getNodeParameter(...)` or
`item.json`, never write `acc[table][key] = value` on a plain `{}` object. Use
`setSafeObjectProperty` / `isSafeObjectProperty` from `n8n-workflow`, `Map`, or
`Object.create(null)`.

## Keyset Paging on Relational Select Nodes

- Never use `OFFSET`; use keyset pagination on a unique, non-null column
  (reference: `nodes/MySql/v2/actions/database/select.operation.ts`, not Postgres).
- Put `'@version'` first in `displayOptions.show` when gating by version (fixes
  an expression-evaluation ordering bug).
- Reject user-chosen sort keys that break the unique keyset invariant, and
  account for engine NULL quirks (e.g. Oracle treating `''` as `NULL`).
