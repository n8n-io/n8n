# AGENTS.md

Minimal repository instructions. Mechanical rules live in `@n8n/code-health`,
ESLint/Oxlint, Vize, Stylelint, and Vitest — rely on them.

- Always use `pnpm`. Pass secrets via environment variables, not CLI args.
- Do not pass arguments after `--` to a `turbo` task in CI scripts or workflows
  (use env vars listed in `turbo.json`, e.g. `VITEST_SHARD`, `VITEST_MAX_WORKERS`).
- Do not deep-import backend module internals; prefer events, proxies, or the
  module public entry (`@/modules/<name>` or package root) after checking the
  module is active.
- Write technical text (comments, PR/issue descriptions, docs) in ASD-STE100
  Simplified Technical English (except `@Env(...)` JSDoc, which follows `n8n:env-var-docs`).
- Run focused tests from the owning package: `pnpm test <file> --maxWorkers=1`.
  Load `n8n:unit-testing` when deciding unit-test coverage for behavior changes.
- Lint changed files via `pnpm exec` with explicit file paths. Do not run full
  frontend typechecks locally; leave comprehensive checks to CI.
- Keep tests out of user-owned directories (`N8N_USER_FOLDER` temp dir).
- **Security Fix Hygiene & confidentiality (public repo):** never expose attack
  vectors, vulnerability classes, or exploit paths in branch names, commits,
  PRs, comments, or tests, and never mention customer names.
- **Governance:** new code that writes, publishes, starts, imports, transfers,
  admits or decrypts a workflow or credential goes through the policy
  enforcement points in `packages/cli/src/policy/` (first tenant:
  `packages/cli/src/modules/type-availability-policies/README.md`). A new node
  or credential picker shows the restricted state per the surface-to-pattern
  table in `packages/modules/type-availability-policies/frontend/README.md`
  (e.g. sort restricted rows last, `RestrictedNodePopover`) instead of a new
  check. The seal lint rules (`no-unsealed-*-entity-write`) already cover the
  save path's write.
