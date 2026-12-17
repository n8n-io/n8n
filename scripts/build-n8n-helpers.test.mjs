import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { test } from 'node:test';

import { formatBuildFailure, withTemporaryDirectory } from './build-n8n-helpers.mjs';

await test('formats command failure details without repeating stderr', () => {
	assert.equal(
		formatBuildFailure({
			stderr: '  build failed  ',
			message: 'build failed\n\nCommand failed: pnpm build\nexit code: 2',
			code: 'ERR_COMMAND',
			signal: 'SIGTERM',
			exitCode: 2,
		}),
		[
			'stderr:\nbuild failed',
			'message:\nCommand failed: pnpm build',
			'code: ERR_COMMAND',
			'signal: SIGTERM',
			'exit code: 2',
		].join('\n'),
	);
});

await test('limits long failure output to its last 4000 characters', () => {
	const output = formatBuildFailure({ stderr: 'x'.repeat(5000) });

	assert.ok(output.startsWith('stderr:\n(truncated)\n'));
	assert.ok(output.endsWith('x'.repeat(4000)));
	assert.ok(output.length <= 4020);
});

await test('removes the temporary directory after successful work', async () => {
	let directory;
	const result = await withTemporaryDirectory('n8n-build-test-', async (path) => {
		directory = path;
		return 'complete';
	});

	assert.equal(result, 'complete');
	await assert.rejects(access(directory), { code: 'ENOENT' });
});

await test('removes the temporary directory when work fails and keeps the build error', async () => {
	const failure = new Error('npm pack failed');
	let directory;
	await assert.rejects(
		withTemporaryDirectory('n8n-build-test-', async (path) => {
			directory = path;
			throw failure;
		}),
		(error) => error === failure,
	);

	await assert.rejects(access(directory), { code: 'ENOENT' });
});
