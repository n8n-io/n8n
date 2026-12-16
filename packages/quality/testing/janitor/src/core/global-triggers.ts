/**
 * Files whose changes force RUN_FULL across the whole workspace.
 *
 * These MUST be consulted at BOTH layers of the scoping pipeline:
 *   - `affectedPackages()` — returns every package so all test jobs are listed
 *     as affected and provision a runner.
 *   - `computeScope()`     — returns RUN_FULL so each job actually executes its
 *     full suite instead of SKIPping on "no changed files in package".
 *
 * Both checks are required. `affectedPackages` alone only decides which jobs
 * are *listed*; without the `computeScope` check a global-trigger change makes
 * every scoped package SKIP — running zero tests and reporting a false green.
 */
export const GLOBAL_TRIGGER_FILES = new Set([
	'pnpm-lock.yaml',
	'package.json',
	'pnpm-workspace.yaml',
	'turbo.json',
	'vitest.workspace.ts',
]);

/**
 * Directory prefixes of packages whose changes force RUN_FULL in the package
 * itself and in every package that depends on it. `vitest related` on the
 * changed files cannot see the full effect of a change here:
 *   - `packages/@n8n/db/` — schema + entities resolved through the DI container
 *     by every consuming package's integration tests.
 *   - `packages/workflow/`, `packages/core/` — universal sinks imported by
 *     ~everything; a behaviour change that keeps the same type signature is not
 *     visible to a downstream import-graph walk (typecheck only catches the
 *     contract). DEVP-195.
 *   - `packages/@n8n/vitest-config/` — the shared vitest config and the shared
 *     jsdom harness (`setup/frontend.ts`) that every frontend package's
 *     `src/__tests__/setup.ts` imports. A per-package setup file is already a
 *     bail-to-full-run trigger below; once the harness body lives here, editing
 *     it must trigger the same full run, or a change to 350 lines of global DOM
 *     patching would scope to zero test files and report a false green.
 *
 * Only dependents run full. A package that does not depend on the changed
 * package cannot load its code: pnpm does not hoist workspace packages, so an
 * undeclared import fails. `dependencyAffectedPackages()` follows the same
 * dependency graph, so the dependents also run full through that rule.
 */
export const SINK_PACKAGE_PREFIXES = [
	'packages/@n8n/db/',
	'packages/workflow/',
	'packages/core/',
	'packages/@n8n/vitest-config/',
];

/** True when a repo-root-relative path forces a full workspace run. */
export function matchesGlobalTrigger(file: string): boolean {
	return (
		GLOBAL_TRIGGER_FILES.has(file) ||
		/^tsconfig[^/]*\.json$/.test(file) ||
		file.startsWith('patches/')
	);
}

/** True when a repo-root-relative path is in a package whose dependents run full. */
export function matchesSinkPackage(file: string): boolean {
	return SINK_PACKAGE_PREFIXES.some((p) => file.startsWith(p));
}
