import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const { steps } = parse(
	readFileSync(new URL('../../actions/load-n8n-docker/action.yml', import.meta.url), 'utf8'),
).runs;

test('only skip the runners archive if Docker can tag the exact prepared image', (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'reuse-runners-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const digest = 'a'.repeat(64);
	const output = join(cwd, 'output');
	writeFileSync(
		join(cwd, 'docker'),
		`#!/bin/bash
[[ $1 == tag && $2 == sha256:$AVAILABLE ]] || exit 1
echo "$2 -> $3"
`,
		{ mode: 0o755 },
	);
	const reuse = steps.find((step) => step.id === 'reuse');
	const run = (available) => {
		writeFileSync(output, '');
		const tags = execFileSync('bash', ['-euo', 'pipefail', '-c', reuse.run], {
			cwd,
			env: {
				PATH: cwd + ':' + process.env.PATH,
				DIGEST: digest,
				AVAILABLE: available,
				GITHUB_OUTPUT: output,
			},
			encoding: 'utf8',
		});
		return { tags, hit: readFileSync(output, 'utf8').trim() === 'hit=true' };
	};
	assert.equal(run('').hit, false);
	assert.equal(run('b'.repeat(64)).hit, false);
	const match = run(digest);
	assert.equal(match.hit, true);
	assert.match(match.tags, /sha256:a{64} -> n8nio\/runners:local/);
});
