import assert from 'node:assert/strict';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
	formatBuildFailure,
	packAndExtractLinuxBindings,
	reportBuildFailure,
	withTemporaryDirectory,
} from './build-n8n-helpers.mjs';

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

await test('reports build failure diagnostics and preserves the child exit code', () => {
	const loggedErrors = [];
	const exitCode = reportBuildFailure(
		{
			stderr: '  build failed  ',
			message: 'build failed\n\nCommand failed: pnpm build\nexit code: 2',
			code: 'ERR_COMMAND',
			exitCode: 2,
		},
		{
			writeError: (message) => loggedErrors.push(message),
			chalk: { red: (message) => message, dim: (message) => message },
		},
	);

	assert.deepEqual(loggedErrors, [
		'\n🛑 BUILD PROCESS FAILED!',
		'An error occurred during the build process:',
		[
			'stderr:\nbuild failed',
			'message:\nCommand failed: pnpm build',
			'code: ERR_COMMAND',
			'exit code: 2',
		].join('\n'),
	]);
	assert.equal(exitCode, 2);
});

await test('uses exit code 1 when the failed build has no valid child exit code', () => {
	for (const exitCode of [0, -1, 256, undefined]) {
		assert.equal(
			reportBuildFailure(
				{ exitCode },
				{ writeError: () => {}, chalk: { red: String, dim: String } },
			),
			1,
		);
	}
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

await test('removes packed native binding tarballs when extraction fails', async () => {
	const binding = {
		binding: '@napi-rs/canvas-linux-x64-gnu',
		spec: '@napi-rs/canvas-linux-x64-gnu@1.0.0',
		expected: 'sha512-expected-integrity',
	};
	const failure = new Error('tar extraction failed');
	let temporaryDirectory;

	await assert.rejects(
		packAndExtractLinuxBindings([binding], {
			pack: async (specs, directory) => {
				temporaryDirectory = directory;
				assert.deepEqual(specs, [binding.spec]);
				await writeFile(join(directory, 'binding.tgz'), 'packed binding');
				return [
					{
						id: binding.spec,
						integrity: binding.expected,
						filename: 'binding.tgz',
					},
				];
			},
			extract: async (_binding, tarball, directory) => {
				assert.equal(tarball.filename, 'binding.tgz');
				assert.equal(
					await readFile(join(directory, tarball.filename), 'utf8'),
					'packed binding',
				);
				throw failure;
			},
		}),
		(error) => error === failure,
	);

	await assert.rejects(access(temporaryDirectory), { code: 'ENOENT' });
});

await test('rejects and cleans a native binding tarball with the wrong lockfile integrity', async () => {
	const binding = {
		binding: '@napi-rs/canvas-linux-x64-gnu',
		spec: '@napi-rs/canvas-linux-x64-gnu@1.0.0',
		expected: 'sha512-expected-integrity',
	};
	let temporaryDirectory;

	await assert.rejects(
		packAndExtractLinuxBindings([binding], {
			pack: async (_specs, directory) => {
				temporaryDirectory = directory;
				return [
					{
						id: binding.spec,
						integrity: 'sha512-wrong-integrity',
						filename: 'binding.tgz',
					},
				];
			},
			extract: async () => assert.fail('must not extract an unchecked tarball'),
		}),
		/does not match the pnpm-lock\.yaml integrity/,
	);

	await assert.rejects(access(temporaryDirectory), { code: 'ENOENT' });
});
