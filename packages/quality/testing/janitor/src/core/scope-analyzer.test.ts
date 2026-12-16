import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { computeScope, formatScope } from './scope-analyzer.js';

function makePackageDir(name: string): string {
	const root = join(tmpdir(), `janitor-scope-${Math.random().toString(36).slice(2)}`);
	const pkgDir = join(root, name);
	mkdirSync(pkgDir, { recursive: true });
	writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'some-pkg' }));
	return root;
}

describe('computeScope', () => {
	it('returns full when CHANGED_FILES signal is missing (local dev)', () => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: null,
		});
		expect(result.kind).toBe('full');
		expect(formatScope(result)).toBe('RUN_FULL');
	});

	it('returns skip when no in-package files changed', () => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: ['packages/other/src/x.ts'],
		});
		expect(result).toEqual({ kind: 'skip', reason: 'No changed files in package' });
		expect(formatScope(result)).toBe('SKIP');
	});

	it('returns scoped list when only source files changed', () => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: ['packages/cli/src/a.ts', 'packages/cli/src/b.ts'],
		});
		expect(result).toEqual({
			kind: 'scoped',
			files: ['packages/cli/src/a.ts', 'packages/cli/src/b.ts'],
		});
		expect(formatScope(result)).toBe('packages/cli/src/a.ts packages/cli/src/b.ts');
	});

	it('bails to full on package.json change', () => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: ['packages/cli/package.json'],
		});
		expect(result.kind).toBe('full');
	});

	it('bails to full on tsconfig change', () => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: ['packages/cli/tsconfig.build.json'],
		});
		expect(result.kind).toBe('full');
	});

	it('ignores files outside the package even when configs match', () => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: ['packages/other/package.json'],
		});
		expect(result.kind).toBe('skip');
	});

	it.each([
		'vitest.config.ts',
		'vitest.config.base.ts',
		'vitest.config.integration.ts',
		'vitest.config.integration.testcontainers.ts',
		'vitest.config.migration.ts',
		'vitest.config.migration.testcontainers.ts',
		'vitest.workspace-externals.ts',
		'vitest.mcp-tool-conformance.ts',
	])('runs the full CLI suite when %s changes', (file) => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: [`packages/cli/${file}`],
		});
		expect(result).toMatchObject({ kind: 'full', trigger: `packages/cli/${file}` });
	});

	it('bails to full on vite.config change (vitest reads vite.config)', () => {
		const rootDir = makePackageDir('packages/frontend/editor-ui');
		const result = computeScope({
			packageDir: 'packages/frontend/editor-ui',
			rootDir,
			changedFiles: ['packages/frontend/editor-ui/vite.config.mts'],
		});
		expect(result.kind).toBe('full');
	});

	it('bails to full on src/__tests__/setup.ts change', () => {
		const rootDir = makePackageDir('packages/frontend/editor-ui');
		const result = computeScope({
			packageDir: 'packages/frontend/editor-ui',
			rootDir,
			changedFiles: ['packages/frontend/editor-ui/src/__tests__/setup.ts'],
		});
		expect(result.kind).toBe('full');
	});

	it.each([
		'test/global-setup.ts',
		'test/globalSetup.ts',
		'test/setup.ts',
		'test/setup-sqlite-template.ts',
		'test/setup-testcontainers.ts',
		'scripts/vitest-global-setup.ts',
		'vitest.integration.setup.ts',
	])('bails to full on the setup file %s', (file) => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: [`packages/cli/${file}`],
		});
		expect(result).toMatchObject({ kind: 'full', trigger: `packages/cli/${file}` });
	});

	it.each([
		'test/setup-mocks.test.ts',
		'test/integration/setup.ts',
		'src/setup.ts',
		'src/vitest.helper.ts',
	])('keeps %s scoped: it is not a setup file or a package-level config', (file) => {
		const rootDir = makePackageDir('packages/cli');
		const result = computeScope({
			packageDir: 'packages/cli',
			rootDir,
			changedFiles: [`packages/cli/${file}`],
		});
		expect(result.kind).toBe('scoped');
	});

	describe('global triggers force RUN_FULL', () => {
		it.each([
			['pnpm-lock.yaml', 'pnpm-lock.yaml'],
			['root package.json', 'package.json'],
			['workspace manifest', 'pnpm-workspace.yaml'],
			['Turbo config', 'turbo.json'],
			['root TypeScript config', 'tsconfig.json'],
			['shared TypeScript config', 'tsconfig.configs.json'],
			['Vitest workspace', 'vitest.workspace.ts'],
			['dependency patch', 'patches/example.patch'],
			['@n8n/db entity', 'packages/@n8n/db/src/entities/user.entity.ts'],
			['workflow source', 'packages/workflow/src/Workflow.ts'],
			['core source', 'packages/core/src/x.ts'],
		])('bails to full on %s even when nothing changed in-package', (_label, changed) => {
			const rootDir = makePackageDir('packages/cli');
			const result = computeScope({
				packageDir: 'packages/cli',
				rootDir,
				changedFiles: [changed],
			});
			expect(result.kind).toBe('full');
			expect(formatScope(result)).toBe('RUN_FULL');
		});

		it('a universal-sink change forces full for a downstream package too', () => {
			const rootDir = makePackageDir('packages/nodes-base');
			const result = computeScope({
				packageDir: 'packages/nodes-base',
				rootDir,
				changedFiles: ['packages/workflow/src/Workflow.ts'],
			});
			expect(result.kind).toBe('full');
		});

		it('a sink change forces full for a dependent that has its own changes', () => {
			const rootDir = makePackageDir('packages/cli');
			const result = computeScope({
				packageDir: 'packages/cli',
				rootDir,
				changedFiles: ['packages/@n8n/db/src/entities/user.entity.ts', 'packages/cli/src/a.ts'],
				packageName: 'n8n',
				sinkAffectedPackages: ['@n8n/db', 'n8n'],
			});
			expect(result).toMatchObject({
				kind: 'full',
				trigger: 'packages/@n8n/db/src/entities/user.entity.ts',
			});
		});

		it('a sink change does not force full for a package that does not depend on it', () => {
			const rootDir = makePackageDir('packages/frontend/editor-ui');
			const changedFiles = ['packages/@n8n/db/src/entities/user.entity.ts'];
			const options = {
				packageDir: 'packages/frontend/editor-ui',
				rootDir,
				packageName: 'n8n-editor-ui',
				sinkAffectedPackages: ['@n8n/db', 'n8n'],
			};
			expect(computeScope({ ...options, changedFiles }).kind).toBe('skip');
			expect(
				computeScope({
					...options,
					changedFiles: [...changedFiles, 'packages/frontend/editor-ui/src/a.ts'],
				}),
			).toEqual({ kind: 'scoped', files: ['packages/frontend/editor-ui/src/a.ts'] });
		});

		it('a lockfile change forces full only in the packages whose dependencies it changed', () => {
			const rootDir = makePackageDir('packages/cli');
			const options = {
				packageDir: 'packages/cli',
				rootDir,
				packageName: 'n8n',
				changedFiles: ['pnpm-lock.yaml', 'packages/cli/src/a.ts'],
			};
			expect(computeScope({ ...options, lockfileImpactedPackages: ['n8n'] })).toMatchObject({
				kind: 'full',
				trigger: 'pnpm-lock.yaml',
			});
			expect(computeScope({ ...options, lockfileImpactedPackages: ['other'] })).toEqual({
				kind: 'scoped',
				files: ['packages/cli/src/a.ts'],
			});
			expect(computeScope({ ...options, lockfileImpactedPackages: null }).kind).toBe('full');
			expect(
				computeScope({ ...options, packageName: undefined, lockfileImpactedPackages: ['other'] })
					.kind,
			).toBe('full');
		});

		it('does NOT treat a per-package package.json as a global trigger', () => {
			const rootDir = makePackageDir('packages/cli');
			const result = computeScope({
				packageDir: 'packages/cli',
				rootDir,
				changedFiles: ['packages/other/package.json'],
			});
			expect(result.kind).toBe('skip');
		});

		it('still SKIPs an unrelated cross-package change', () => {
			const rootDir = makePackageDir('packages/cli');
			const result = computeScope({
				packageDir: 'packages/cli',
				rootDir,
				changedFiles: ['packages/nodes-base/nodes/Slack/Slack.node.ts'],
			});
			expect(result.kind).toBe('skip');
		});
	});

	describe('affected by upstream dependency', () => {
		it('runs full when the package is in dependencyAffectedPackages but has no in-package changes', () => {
			const rootDir = makePackageDir('packages/cli');
			const result = computeScope({
				packageDir: 'packages/cli',
				rootDir,
				changedFiles: ['packages/@n8n/api-types/src/agents/agent-json-config.schema.ts'],
				packageName: 'n8n',
				dependencyAffectedPackages: ['n8n'],
			});
			expect(result.kind).toBe('full');
			expect(formatScope(result)).toBe('RUN_FULL');
		});

		it.each([
			['@n8n/i18n', 'packages/frontend/@n8n/i18n/src/locales/en.json'],
			[
				'@n8n/design-system',
				'packages/frontend/@n8n/design-system/src/components/N8nScrollArea/N8nScrollArea.vue',
			],
		])('runs full when %s changed next to in-package files', (_label, upstreamFile) => {
			const rootDir = makePackageDir('packages/frontend/editor-ui');
			const result = computeScope({
				packageDir: 'packages/frontend/editor-ui',
				rootDir,
				changedFiles: [upstreamFile, 'packages/frontend/editor-ui/src/a.test.ts'],
				packageName: 'n8n-editor-ui',
				dependencyAffectedPackages: ['n8n-editor-ui'],
			});
			expect(result).toEqual({ kind: 'full', reason: 'Affected by an upstream workspace change' });
		});

		it('still SKIPs when the package is NOT in dependencyAffectedPackages', () => {
			const rootDir = makePackageDir('packages/cli');
			const result = computeScope({
				packageDir: 'packages/cli',
				rootDir,
				changedFiles: ['packages/@n8n/some-unrelated/src/x.ts'],
				packageName: 'n8n',
				dependencyAffectedPackages: ['@n8n/some-dependent'],
			});
			expect(result.kind).toBe('skip');
		});

		it('SKIPs (back-compat) when dependencyAffectedPackages is not provided', () => {
			const rootDir = makePackageDir('packages/cli');
			const result = computeScope({
				packageDir: 'packages/cli',
				rootDir,
				changedFiles: ['packages/@n8n/api-types/src/agents/agent-json-config.schema.ts'],
				packageName: 'n8n',
			});
			expect(result.kind).toBe('skip');
		});

		it('runs full on a change outside the package when the graph could not be read', () => {
			const rootDir = makePackageDir('packages/cli');
			const options = {
				packageDir: 'packages/cli',
				rootDir,
				packageName: 'n8n',
				dependencyAffectedPackages: null,
			};
			const expected = {
				kind: 'full',
				reason: 'Could not resolve upstream workspace dependencies',
			};
			expect(computeScope({ ...options, changedFiles: ['packages/other/src/x.ts'] })).toEqual(
				expected,
			);
			expect(
				computeScope({
					...options,
					changedFiles: ['packages/other/src/x.ts', 'packages/cli/src/a.ts'],
				}),
			).toEqual(expected);
			expect(computeScope({ ...options, changedFiles: ['packages/cli/src/a.ts'] })).toEqual({
				kind: 'scoped',
				files: ['packages/cli/src/a.ts'],
			});
		});

		it('stays scoped when the package has only its own changes', () => {
			const rootDir = makePackageDir('packages/cli');
			const result = computeScope({
				packageDir: 'packages/cli',
				rootDir,
				changedFiles: ['packages/cli/src/a.ts', 'packages/nodes-base/nodes/Slack/Slack.node.ts'],
				packageName: 'n8n',
				dependencyAffectedPackages: [],
			});
			expect(result).toEqual({ kind: 'scoped', files: ['packages/cli/src/a.ts'] });
		});
	});
});
