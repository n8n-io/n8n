import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const action = parse(
	readFileSync(new URL('../../actions/build-n8n-docker/action.yml', import.meta.url), 'utf8'),
);
const load = action.runs.steps.find((step) => step.name === 'Load image into Docker').run;

test('skip the runners import only when Docker has the exact archived image', (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'docker-load-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const digest = 'a'.repeat(64);
	writeFileSync(
		join(cwd, 'manifest.json'),
		JSON.stringify([{ Config: 'blobs/sha256/' + digest, RepoTags: ['n8nio/runners:local'] }]),
	);
	execFileSync('tar', ['-cf', 'runners.tar', 'manifest.json'], { cwd });
	writeFileSync(
		join(cwd, 'docker'),
		`#!/bin/bash
if [[ $1 == load ]]; then echo imported; exit 0; fi
if [[ $1 == tag ]]; then echo "$2 -> $3"; exit 0; fi
[[ $1 == image && $2 == inspect ]] || exit 1
if [[ $* == *n8nio/runners:local* && -n $ID ]]; then echo "$ID"; exit 0; fi
[[ $* == *n8nio/runners:ci-$DIGEST* && -n $CACHED ]] || exit 1
echo "$CACHED"
`,
		{ mode: 0o755 },
	);
	const run = (id, cached = '') =>
		execFileSync(
			'bash',
			['-euo', 'pipefail', '-c', load.replaceAll('/tmp/n8n-images/$TARGET/', './')],
			{
				cwd,
				env: {
					PATH: cwd + ':' + process.env.PATH,
					TARGET: 'runners',
					ARCHIVE: 'runners',
					ID: id,
					DIGEST: digest,
					CACHED: cached,
				},
				encoding: 'utf8',
			},
		);
	assert.doesNotMatch(run('sha256:' + digest), /imported/);
	assert.match(run('sha256:' + 'b'.repeat(64)), /imported/);
	assert.match(run(''), /imported/);
	const expected = 'sha256:' + digest;
	const stale = 'sha256:' + 'b'.repeat(64);
	assert.match(run(stale, expected), / -> n8nio\/runners:local/);
	assert.doesNotMatch(run(stale, expected), /imported/);
	assert.match(run(stale, stale), /imported/);
	assert.match(run(''), / -> n8nio\/runners:ci-a{64}/);
});
