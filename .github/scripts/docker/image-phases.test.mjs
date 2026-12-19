import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';

function load(t, variant, mode, archives, fail = false) {
	const dir = mkdtempSync(join(tmpdir(), 'docker-phases-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	for (const archive of archives) writeFileSync(join(dir, archive), 'image');
	const summary = join(dir, 'summary');
	writeFileSync(summary, '');
	const { status, stdout, stderr } = spawnSync(
		'bash',
		[
			'-ec',
			`source phases.sh
			docker() { basename "$3"; if [[ $FAIL == true ]]; then return 17; fi; }
			load_images "$DIR" "$MODE"`,
		],
		{
			cwd: new URL('../../actions/build-n8n-docker/', import.meta.url),
			env: {
				PATH: process.env.PATH,
				BUILD_VARIANT: variant,
				GITHUB_STEP_SUMMARY: summary,
				DIR: dir,
				MODE: mode,
				FAIL: String(fail),
			},
			encoding: 'utf8',
		},
	);
	return { status, stdout, stderr, summary: readFileSync(summary, 'utf8') };
}

it('loads both fallback images once and reports one archive duration', (t) => {
	const result = load(t, 'standard', 'fallback', ['n8n.tar', 'runners.tar']);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout, 'n8n.tar\nrunners.tar\n');
	assert.match(result.summary, /^- Docker standard archive-load: \d+ ms \(success\)\n$/);
});

it('loads only the pointer-compressed n8n archive for template preparation', (t) => {
	const result = load(t, 'pc', 'prepare', ['n8n-pc.tar', 'runners.tar']);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout, 'n8n-pc.tar\n');
});

it('rejects a partial restore before importing an image', (t) => {
	const result = load(t, 'coverage', 'restore', ['n8n.tar']);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /runners.tar/);
	assert.equal(result.stdout, '');
});

it('reports a failed import once and preserves its exit status', (t) => {
	const result = load(t, 'coverage', 'restore', ['n8n.tar', 'runners.tar'], true);
	assert.equal(result.status, 17);
	assert.equal(result.stdout, 'n8n.tar\n');
	assert.match(result.summary, /^- Docker coverage archive-load: \d+ ms \(failure\)\n$/);
});

it('checks the coverage archives without loading them for templates', (t) => {
	const result = load(t, 'coverage', 'prepare', ['n8n.tar', 'runners.tar']);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout, '');
	assert.equal(result.summary, '');
});
