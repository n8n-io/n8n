@../AGENTS.md

## .github Quick Reference

This folder contains n8n's GitHub Actions infrastructure.

### Key Files

| File/Folder | Purpose |
|-------------|---------|
| `WORKFLOWS.md` | Complete CI/CD documentation |
| `DEVELOPING_V3.md` | How to develop v3 features (master + 3.x branch model, opt-in flags) |
| `workflows/` | GitHub Actions workflows |
| `actions/` | Reusable composite actions |
| `scripts/` | Release & Docker automation |
| `scripts/owners/` | OWNERS validation and reviewer assignment; the OWNERS file is at the repo root. DevHub enforces `required` and `involved` entries (`ci-owners-required-reviews.yml`) |

### Workflow Naming

| Prefix | Purpose |
|--------|---------|
| `test-` | Testing (unit, E2E, visual) |
| `ci-` | Continuous integration |
| `util-` | Utilities (notifications) |
| `build-` | Build processes |
| `release-` | Release automation |
| `sec-` | Security scanning |

Reusable workflows: add `-reusable` or `-callable` suffix.

### Common Tasks

**Add workflow:** Create in `workflows/`, document in `WORKFLOWS.md`.
Always declare a least-privilege top-level `permissions:` block (usually
`contents: read`) — without one the workflow runs with the repo's broad
default token and review flags it. Jobs needing more override at job level;
a job calling a reusable workflow must grant at least what that workflow
declares.

**Add script:** Create `.mjs` in `scripts/`, document in `WORKFLOWS.md`

**Workflow tests:** Do not add boilerplate YAML-mirroring tests to
`scripts/workflow-validation.test.mjs` (assertions that just repeat workflow
YAML keys or `if:` strings). `actionlint` and CI already validate workflow
syntax and execution. Only add tests in `scripts/*.test.mjs` for non-trivial
script logic or cross-workflow invariants that a linter cannot catch.

### Reference

See `WORKFLOWS.md` for:
- Architecture diagrams
- Workflow call graph
- Scheduled jobs & triggers
- Runners & secrets
