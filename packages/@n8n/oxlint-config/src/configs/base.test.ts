import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';

const SCRIPT_MARKER = '#!';

it('pins tsgolint to a native program, because Windows cannot start a script', async () => {
	delete process.env.OXLINT_TSGOLINT_PATH;
	await import('./base.js');

	const tsgolintPath = process.env.OXLINT_TSGOLINT_PATH;
	assert.ok(tsgolintPath);
	assert.notEqual(readFileSync(tsgolintPath).toString('latin1', 0, 2), SCRIPT_MARKER);
	execFileSync(tsgolintPath, ['--help'], { stdio: 'ignore' });
});
