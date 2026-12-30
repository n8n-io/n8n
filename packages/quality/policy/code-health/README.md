# @n8n/code-health

Static analysis for monorepo dependency hygiene. Built on `@n8n/rules-engine`.

## What it does

Scans repository files for structural and dependency-policy violations:

- **ADR convention violations** — ADR filenames, locations, metadata, sections, owners, spacing, and local references that do not match the repository format
- **Hardcoded catalog deps** — dependencies using a pinned version when `pnpm-workspace.yaml` already defines a catalog entry
- **Cross-package version drift** — the same dependency appearing in multiple packages with different versions
- **Encryption boundary coverage** — every package that depends on `n8n-core` or `@n8n/db` composes the encryption-boundary ESLint config at `error` severity and contains no ESLint directive that silences it
- **TypeORM persistence boundary** — business logic cannot import TypeORM directly or through guarded `@n8n/db` re-exports; entity and repository declarations can use any package layout
- **Agents and Instance AI boundary** — Agents cannot depend on Instance AI. Instance AI uses a fixed set of Agent services and contracts, plus public SDK entry points for `@n8n/agents`. Repositories, entities, and runtime reconstruction services stay private.
- **Migration conventions** — a migration file that the PR adds must not import app code as values, must use `escape.tableName(...)` for table names in raw SQL, must give each `.withEnumCheck(...)` column a `.comment(...)`, must add `ORDER BY` to each `runInBatches` query, must keep derived index names within the Postgres limit of 63 characters (with a table prefix of up to 16 characters), and must not chain `.notNull` with `.primary`. The rule only checks files in `CODE_HEALTH_ADDED_FILES`. A separate `migration-busy-table` warning rule finds rebuilds, indexes and bulk writes on large core tables. It is off by default, because the CLI fails on warnings too. Run it with `--rule=migration-busy-table`.
- **Migration backports** — on a PR into a release branch (`release-candidate/*`, `release/*` or `1.x`), each migration that the PR adds or changes must be identical to the same file on `master`. CI sets `CODE_HEALTH_BASE_BRANCH` and `CODE_HEALTH_MASTER_REF`. Without a release base branch, the rule does nothing. On a release branch, `migration-timestamp` does not check the order of added migrations, because backports can merge in a different order than on `master`.
- **Unit tests** — Wait for a result or advance a fake clock instead of waiting for a fixed delay. The rule checks all waits in added files. In modified tests, it checks only waits on lines that changed since `CODE_HEALTH_BASE_REF`. Oxlint checks CLI unit tests for server and database fixtures. Use `*.integration.test.ts` for these fixtures.
- **Experimental isolation** — `scripts/experimental` stays removable. Code outside it cannot import its files or its packages.
- **Editor feature folders** — `packages/frontend/editor-ui/src/features` gets no new feature folder. A new feature starts as a frontend module. The rule fails when the PR adds or moves a file into a folder that `feature-folders.txt` in that directory does not list. It also fails when an entry in the list names a folder that no longer exists.
- **Skills module boundary** — code outside `packages/cli/src/modules/skills` imports only its public API (`@/modules/skills`, and `@/modules/skills/testing` from tests). The skills module imports only an allowlist from the rest of cli. The rule resolves relative and aliased imports to files, so a relative import cannot bypass it.

## Prometheus collector ownership

Only core collectors belong in `packages/cli/src/metrics/prometheus`. The built-in list can import
runtime values only from this directory. SSO login and workflow engine metrics stay here. They use
shared events and a module status check, not module implementations. The agent queue collector
belongs to Agents and has no exception.

Put a feature collector in `packages/cli/src/modules/<name>` or `packages/modules/<name>/backend/src`.
In the owner's `*.module.ts` file, import the class inside `prometheusMetrics()` and return it in an
array. For example:

```ts
async prometheusMetrics() {
	const { SampleMetricsCollector } = await import('./sample-metrics.collector.js');
	return [SampleMetricsCollector];
}
```

The `prometheus-collector-ownership` rule checks production TypeScript in the CLI and backend modules.
It identifies classes that implement `PrometheusMetricsCollector` or end in `MetricsCollector`. It checks
direct runtime imports and re-exports, including literal `import()` and `require()` calls. It ignores
type-only imports and does not follow transitive dependencies or computed paths. Define the hook as
a method or a class field with an inline function. Use the direct import and return pattern above,
not a barrel or a helper. The rule cannot infer ownership from metric names or events. Update
`FEATURE_OWNERS` for collectors that use only shared services.

## Usage

```bash
# Build first
pnpm --filter=@n8n/code-health build

# Run analysis (uses baseline if present)
node packages/quality/policy/code-health/dist/cli.js

# Show all violations (ignore baseline)
node packages/quality/policy/code-health/dist/cli.js --ignore-baseline

# Run a specific rule
node packages/quality/policy/code-health/dist/cli.js --rule=catalog-violations

# List available rules
node packages/quality/policy/code-health/dist/cli.js rules
```

## Baseline

The baseline (`.code-health-baseline.json` at repo root) snapshots current violations so only **new** violations fail the check.

```bash
# Generate/update baseline
node packages/quality/policy/code-health/dist/cli.js baseline

# Commit it
git add .code-health-baseline.json
git commit -m "chore: update code-health baseline"
```

## Output

Rule output is JSON (the single-instance subcommands below print plain text). Exit code 1 if new
violations are found, 0 if clean.

```json
{
  "summary": {
    "totalViolations": 3,
    "byRule": { "catalog-violations": 3 },
    "bySeverity": { "error": 3, "warning": 0, "info": 0 }
  }
}
```

## Single-instance dependency checks

Separate subcommands (not rules) verify that the curated single-instance libraries in
`src/single-instance/libs.ts` resolve to exactly one physical copy — a second copy breaks
`instanceof`, module singletons and cross-package schema composition at runtime.

```bash
# Verify an already-installed closure (e.g. a pruned production tree)
pnpm --dir packages/quality/policy/code-health exec tsx src/cli.ts verify-closure <dir>

# Verify the `npm install` graph of published tarballs
pnpm --dir packages/quality/policy/code-health exec tsx src/cli.ts verify-npm-install <pkgName>...

# Scopes CI uses: packages changed since a ref, or every publishable package.
# `--report-only` downgrades a finding to a warning and exits 0. Release CI runs without it.
pnpm --dir packages/quality/policy/code-health exec tsx src/cli.ts verify-npm-install --changed=origin/master
pnpm --dir packages/quality/policy/code-health exec tsx src/cli.ts verify-npm-install --all
```

`verify-npm-install` packs each target with `pnpm pack` and installs it with npm in a scratch
directory. The scratch install copies the workspace's `form-data` pin so a new registry version
does not change that check. It does not copy other pnpm overrides or change published tarballs.

On a finding it prints every physical copy with the package that pulled it in, then the fix options
that apply to those requirers: move the library to `peerDependencies` (`catalog:`) in one of our
packages, align a version in a package the peer rule exempts, bump/replace the third-party package
pinning an incompatible range, or, as a last resort, add a documented `EXPECTED_NPM_DUPLICATES`
entry in `src/single-instance/verify-npm-install.ts`. In CI the same findings also go to the job
summary, so a finding is visible without opening the log.

A blocking run keeps its scratch install so you can walk the full requirer chain with `npm ls`; a
`--report-only` run deletes it (it is a complete `node_modules`), so re-run the same targets locally
when you need that chain.

## Adding rules

Rules extend `BaseRule<CodeHealthContext>` from `@n8n/rules-engine`. See `src/rules/catalog-violations.rule.ts` for the pattern. Register new rules in `src/index.ts`.
