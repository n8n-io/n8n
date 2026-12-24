import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { runnersKey } from '../../actions/build-n8n-docker/runners-key.mjs';

test('reuse runners across app commits but not changes to runner inputs', (t) => {
	const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'runner-cache-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
	git('init', '-q');
	function write(file, content) {
		mkdirSync(dirname(join(cwd, file)), { recursive: true });
		writeFileSync(join(cwd, file), content);
	}
	write('pnpm-workspace.yaml', 'packages: ["packages/*"]');
	write('package.json', '{"private":true}');
	write(
		'packages/runner/package.json',
		JSON.stringify({
			name: '@n8n/task-runner',
			dependencies: { shared: 'workspace:*' },
		}),
	);
	write('packages/shared/package.json', '{"name":"shared","dependencies":{"core":"workspace:*"}}');
	write('packages/core/package.json', '{"name":"core"}');
	function change(file) {
		write(file, file === 'pnpm-lock.yaml' ? "lockfileVersion: '9.0'\n" : 'changed');
		git('add', '.');
		git(
			'-c',
			'user.name=Test',
			'-c',
			'user.email=test@example.org',
			'commit',
			'--no-gpg-sign',
			'-qm',
			file,
		);
		return runnersKey(cwd);
	}
	const initial = change('packages/runner/index.js');
	assert.equal(change('packages/cli/index.js'), initial);
	let previous = initial;
	for (const input of [
		'packages/core/index.js',
		'packages/@n8n/task-runner-python/main.py',
		'docker/images/runners/Dockerfile',
		'docker/docker-bake.hcl',
		'pnpm-lock.yaml',
	]) {
		const next = change(input);
		assert.notEqual(next, previous, input);
		previous = next;
	}
});
