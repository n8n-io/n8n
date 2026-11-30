import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Run with:
 * node --test .github/scripts/quality/check-pr-size.test.mjs
 */

let countFilteredAdditions, SIZE_LIMIT, EXCLUDE_PATTERNS;
before(async () => {
	({ countFilteredAdditions, SIZE_LIMIT, EXCLUDE_PATTERNS } = await import('./check-pr-size.mjs'));
});

describe('SIZE_LIMIT', () => {
	it('is 1000', () => {
		assert.equal(SIZE_LIMIT, 1000);
	});
});

describe('countFilteredAdditions', () => {
	it('sums additions across all files when no patterns are given', () => {
		const files = [
			{ filename: 'src/foo.ts', additions: 100 },
			{ filename: 'src/bar.ts', additions: 200 },
		];
		assert.equal(countFilteredAdditions(files, []), 300);
	});

	it('excludes files matching a glob pattern', () => {
		const files = [
			{ filename: 'src/foo.ts', additions: 100 },
			{ filename: 'src/foo.test.ts', additions: 500 },
		];
		assert.equal(countFilteredAdditions(files, ['**/*.test.ts']), 100);
	});

	it('excludes files matching any of multiple patterns', () => {
		const files = [
			{ filename: 'src/foo.ts', additions: 100 },
			{ filename: 'src/foo.test.ts', additions: 200 },
			{ filename: 'src/foo.spec.ts', additions: 300 },
			{ filename: 'src/__tests__/bar.ts', additions: 400 },
		];
		assert.equal(
			countFilteredAdditions(files, ['**/*.test.ts', '**/*.spec.ts', '**/__tests__/**']),
			100,
		);
	});

	it('returns 0 when all files are excluded', () => {
		const files = [
			{ filename: 'src/foo.test.ts', additions: 100 },
			{ filename: 'src/bar.test.ts', additions: 200 },
		];
		assert.equal(countFilteredAdditions(files, ['**/*.test.ts']), 0);
	});

	it('returns 0 for an empty file list', () => {
		assert.equal(countFilteredAdditions([], EXCLUDE_PATTERNS), 0);
	});

	it('excludes test and misc files inside dot-directories', () => {
		const files = [
			{ filename: '.github/scripts/owners/owners.mjs', additions: 50 },
			{ filename: '.github/scripts/owners/owners.test.mjs', additions: 100 },
			{ filename: '.github/WORKFLOWS.md', additions: 100 },
		];
		assert.equal(countFilteredAdditions(files, EXCLUDE_PATTERNS), 50);
	});

	it('applies EXCLUDE_PATTERNS to common test file extensions', () => {
		const files = [
			{ filename: 'src/service.ts', additions: 50 },
			{ filename: 'src/service.test.ts', additions: 100 },
			{ filename: 'src/service.spec.ts', additions: 100 },
			{ filename: 'src/service.test.mjs', additions: 100 },
			{ filename: 'src/service.spec.mjs', additions: 100 },
			{ filename: 'src/service.test.js', additions: 100 },
			{ filename: 'src/service.spec.js', additions: 100 },
			{ filename: 'src/__tests__/helper.ts', additions: 100 },
			{ filename: 'src/component.snap', additions: 100 },
		];
		assert.equal(countFilteredAdditions(files, EXCLUDE_PATTERNS), 50);
	});

	it('applies EXCLUDE_PATTERNS to test directories (test/, tests/, __tests__)', () => {
		const files = [
			{ filename: 'packages/cli/src/service.ts', additions: 50 },
			{ filename: 'packages/cli/test/unit/service.test.ts', additions: 100 },
			{ filename: 'packages/cli/test/integration/api.test.ts', additions: 100 },
			{ filename: 'packages/nodes-base/nodes/Foo/tests/Foo.test.ts', additions: 100 },
			{ filename: 'packages/core/src/__tests__/cipher.test.ts', additions: 100 },
		];
		assert.equal(countFilteredAdditions(files, EXCLUDE_PATTERNS), 50);
	});

	it('applies EXCLUDE_PATTERNS to snapshots, fixtures, and mocks', () => {
		const files = [
			{ filename: 'packages/cli/src/service.ts', additions: 50 },
			{ filename: 'packages/editor-ui/src/__snapshots__/Canvas.test.ts.snap', additions: 100 },
			{ filename: 'packages/workflow/test/fixtures/workflow.json', additions: 100 },
			{ filename: 'packages/core/src/__mocks__/fs.ts', additions: 100 },
		];
		assert.equal(countFilteredAdditions(files, EXCLUDE_PATTERNS), 50);
	});

	it('excludes former testing workspaces but counts benchmark CLI source', () => {
		const files = [
			{ filename: 'packages/cli/src/service.ts', additions: 50 },
			{ filename: 'packages/quality/testing/playwright/tests/workflow.spec.ts', additions: 100 },
			{ filename: 'packages/quality/testing/playwright/pages/CanvasPage.ts', additions: 100 },
			{ filename: 'packages/quality/policy/code-health/src/cli.ts', additions: 100 },
			{ filename: 'packages/quality/environments/containers/service-stack.ts', additions: 100 },
			{
				filename: 'packages/quality/efficiency/microbenchmarks/benchmarks/bench-options.ts',
				additions: 100,
			},
			{ filename: 'packages/quality/efficiency/scale/benchmark/src/commands/list.ts', additions: 100 },
			{ filename: 'pnpm-lock.yaml', additions: 500 },
		];
		assert.equal(countFilteredAdditions(files, EXCLUDE_PATTERNS), 150);
	});

	it('applies EXCLUDE_PATTERNS to markdown files', () => {
		const files = [
			{ filename: 'packages/cli/src/service.ts', additions: 50 },
			{ filename: 'packages/cli/AGENTS.md', additions: 100 },
			{ filename: 'packages/frontend/STORIES.mdx', additions: 100 },
		];
		assert.equal(countFilteredAdditions(files, EXCLUDE_PATTERNS), 50);
	});
});
