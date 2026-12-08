import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const workflow = parse(
	readFileSync(new URL('../workflows/release-merge-tag-to-branch.yml', import.meta.url), 'utf8'),
);
const mergeStep = workflow.jobs['merge-tag-to-branch'].steps.find((step) =>
	step.name?.startsWith('Merge and push release tag'),
);

function setup(t) {
	const dir = mkdtempSync(join(tmpdir(), 'release-tag-merge-'));
	t.after(() => rmSync(dir, { force: true, recursive: true }));
	const origin = join(dir, 'origin.git');
	const release = join(dir, 'release');
	const writer = join(dir, 'writer');
	const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
	const git = (cwd, ...args) =>
		execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
	const target = 'release-candidate/3.5.x';
	const branchRef = `refs/heads/${target}`;
	git(dir, 'init', '--bare', `--initial-branch=${target}`, origin);
	git(dir, 'clone', origin, writer);
	git(writer, 'config', 'user.name', 'Test');
	git(writer, 'config', 'user.email', 'test@example.com');
	git(writer, 'commit', '--allow-empty', '-m', 'Base');
	git(writer, 'push', 'origin', `HEAD:${branchRef}`);
	git(writer, 'switch', '-c', 'release');
	git(writer, 'commit', '--allow-empty', '-m', 'Release');
	git(writer, 'tag', 'n8n@3.5.0');
	git(writer, 'push', 'origin', 'refs/tags/n8n@3.5.0');
	git(writer, 'switch', target);
	git(dir, 'clone', '--depth=1', `file://${origin}`, release);
	git(release, 'fetch', 'origin', 'refs/tags/n8n@3.5.0:refs/tags/n8n@3.5.0');

	const hook = (repo, name, body) => {
		const hooks = git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks');
		writeFileSync(join(hooks, name), `#!/usr/bin/env bash\nset -eu\n${body}\n`, { mode: 0o755 });
	};
	const advance = `git -C "$WRITER" commit --allow-empty -m 'Advance target'
git -C "$WRITER" push origin "HEAD:refs/heads/$TARGET_BRANCH"`;
	const run = (fastForwardOnly = false) =>
		spawnSync('bash', ['-eo', 'pipefail', '-c', mergeStep.run], {
			cwd: release,
			env: {
				...env,
				VERSION: '3.5.0',
				TARGET_BRANCH: target,
				FAST_FORWARD_ONLY: String(fastForwardOnly),
				WRITER: writer,
			},
			encoding: 'utf8',
		});
	return { git, origin, release, writer, branchRef, hook, advance, run };
}

test('retries a push after another writer advances the target branch', (t) => {
	const { git, origin, release, writer, branchRef, hook, advance, run } = setup(t);
	hook(release, 'pre-push', `rm -- "$0"\n${advance}`);

	const result = run();

	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /retrying the release tag merge/);
	assert.equal(git(origin, 'rev-parse', `${branchRef}^1`), git(writer, 'rev-parse', 'HEAD'));
	assert.equal(git(origin, 'rev-parse', `${branchRef}^2`), git(origin, 'rev-parse', 'n8n@3.5.0'));
});

test('does not retry a rejected push when the target branch has not moved', (t) => {
	const { origin, hook, run } = setup(t);
	hook(origin, 'pre-receive', 'exit 1');

	const result = run();

	assert.equal(result.status, 1, result.stderr);
	assert.match(result.stdout, /did not advance/);
	assert.doesNotMatch(result.stdout, /retrying/);
});

test('preserves fast-forward-only mode on retry', (t) => {
	const { git, origin, release, writer, branchRef, hook, advance, run } = setup(t);
	hook(release, 'pre-push', `rm -- "$0"\n${advance}`);

	const result = run(true);

	assert.notEqual(result.status, 0);
	assert.match(result.stdout, /retrying the release tag merge/);
	assert.match(result.stderr, /Not possible to fast-forward/);
	assert.equal(git(origin, 'rev-parse', branchRef), git(writer, 'rev-parse', 'HEAD'));
});

test('stops after three failed pushes if the target branch keeps advancing', (t) => {
	const { release, hook, advance, run } = setup(t);
	hook(release, 'pre-push', advance);

	const result = run();

	assert.equal(result.status, 1, result.stderr);
	assert.equal([...result.stdout.matchAll(/retrying the release tag merge/g)].length, 2);
	assert.match(result.stdout, /Could not push the release tag merge after 3 attempts/);
});
