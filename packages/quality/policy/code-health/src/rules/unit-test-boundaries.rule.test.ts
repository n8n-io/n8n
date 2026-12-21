import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDefaultRunner } from '../index.js';

describe('unit-test-boundaries', () => {
	let rootDir: string;
	beforeEach(() => {
		rootDir = mkdtempSync(join(tmpdir(), 'unit-test-boundaries-'));
	});
	afterEach(() => rmSync(rootDir, { recursive: true, force: true }));

	function write(file: string, content: string) {
		const path = join(rootDir, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}

	async function check(file: string, content: string) {
		write(file, content);
		const report = await createDefaultRunner().runRule(
			'unit-test-boundaries',
			{ rootDir, changedFiles: [file] },
			rootDir,
		);
		return report?.results[0].violations;
	}

	it('keeps the server fixture out of CLI unit tests even with an alias', async () => {
		expect(
			await check(
				'packages/cli/src/controller.api.test.ts',
				"import { setupTestServer as start } from '@test-integration/utils';",
			),
		).toMatchObject([{ line: 1, message: expect.stringContaining('integration.test.ts') }]);
	});

	it.each([
		"import { testDb as db } from '@n8n/backend-test-utils';",
		"import { createOwner } from '@test-integration/db/users';",
		"import * as server from '../../../test/integration/shared/utils/test-server';",
	])('rejects database fixtures in unit tests: %s', async (code) => {
		expect(await check('packages/cli/test/unit/example.spec.ts', code)).toHaveLength(1);
	});

	it.each(['packages/cli/src/a.integration.test.ts', 'packages/cli/test/integration/a.test.ts'])(
		'allows the server in %s',
		async (file) => {
			expect(
				await check(file, "import { setupTestServer } from '@test-integration/utils';"),
			).toEqual([]);
		},
	);

	it('allows mocks and type-only imports', async () => {
		expect(
			await check(
				'packages/cli/src/a.test.ts',
				"import { type testDb, mockInstance } from '@n8n/backend-test-utils';",
			),
		).toEqual([]);
	});

	it.each([
		'packages/frontend/editor-ui/src/modal.spec.ts',
		'packages/modules/example/backend/src/a.test.ts',
	])('rejects fixed waits in %s', async (file) => {
		expect(
			await check(file, 'await new Promise<void>((done) => setTimeout(done, 10));'),
		).toMatchObject([{ line: 1, message: expect.stringContaining('delay') }]);
	});

	it.each([
		"import { sleep as pause } from '@n8n/utils/sleep'; await pause(100);",
		"import { setTimeout as wait } from 'node:timers/promises'; await wait(5);",
	])('rejects imported delays: %s', async (code) => {
		expect(await check('packages/core/src/a.test.ts', code)).toHaveLength(1);
	});

	it.each([
		'await new Promise(resolve => setTimeout(resolve, 0));',
		'const timer = new Promise(resolve => setTimeout(resolve, 10)); await vi.advanceTimersByTimeAsync(10); await timer;',
		'await vi.waitFor(() => expect(state.done).toBe(true));',
	])('allows yielding and timer control: %s', async (code) => {
		expect(await check('packages/core/src/a.test.ts', code)).toEqual([]);
	});

	it('rejects only the new wait when the same file has a legacy wait', async () => {
		const file = 'packages/core/src/a.test.ts';
		const wait = 'await new Promise(resolve => setTimeout(resolve, 100));';
		write(file, wait + '\n');
		const git = (...args: string[]) =>
			execFileSync('git', args, { cwd: rootDir, encoding: 'utf8' }).trim();
		git('init', '-q');
		git('add', file);
		const baseRef = git('write-tree');
		write(file, wait + '\n' + wait + '\n');
		const report = await createDefaultRunner().runRule(
			'unit-test-boundaries',
			{ rootDir, changedFiles: [file], baseRef },
			rootDir,
		);
		expect(report?.results[0].violations).toMatchObject([{ line: 2 }]);
	});

	it.each(['packages/cli/src/integration/a.test.ts', 'packages/cli/src/a.integration.spec.ts'])(
		'checks %s because the CLI unit runner still selects it',
		async (file) => {
			expect(
				await check(file, "import { setupTestServer } from '@test-integration/utils';"),
			).toHaveLength(1);
		},
	);
});
