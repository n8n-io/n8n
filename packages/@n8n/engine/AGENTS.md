# AGENTS.md

`packages/@n8n/engine` judgment rules. Core layer purity (`graph/`,
`execution/`, `reconciliation/`, `retention/`, `admittance/` free of Express,
pg, TypeORM, config, DI, and `database/`) is enforced by
`src/__tests__/dependency-purity.test.ts`.

- **Naming:** write **engine v2** (`engine-v2` / `engineV2`), never "Engine 2.0".
- **Glossary:** use the terms in [GLOSSARY.md](GLOSSARY.md) in names, types,
  comments and PR text. When a review settles a new term, add it to the
  glossary in the same PR.
- **Migrations:** additive only — never edit a migration already on `master`,
  and never use `CREATE INDEX CONCURRENTLY` in engine migrations.
- **Crash recovery (standing ADR):** prefer reconciliation over cross-store
  transactions. Make partial multi-step states legible to the reconciliation
  sweeper rather than adding distributed transactions.
- **Read vs execution types:** always specify explicit column projections in
  queries — TypeScript structural typing will not catch over-fetching full
  execution entities onto read views.
- **Errors:** name nodes in user-facing error messages, never raw node IDs. Use
  `labelNode(graph, nodeId)` inside the error branch. For a broken step
  invariant, throw `StepInvariantError`. Use `createNodeLabeler(graph)` only
  when one pass labels many nodes.
