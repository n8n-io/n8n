import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { planUnitShards } from './unit-shard-plan.mjs';

const inputs = {
	AFFECTED_PACKAGES: 'n8n-nodes-base',
	CHANGED_FILES: 'packages/nodes-base/nodes/example.ts',
	FULL_CLI_INTEGRATION: 'false',
	LOCKFILE_IMPACTED_PACKAGES: 'NONE',
};

function temporaryDirectory() {
	const directory = mkdtempSync(join(tmpdir(), 'unit-shard-plan-'));
	after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

describe('planUnitShards', () => {
	it('keeps only the backend jobs for a backend-only signal', () => {
		const summary = planUnitShards({
			...inputs,
			AFFECTED_PACKAGES: '@n8n/db',
			CHANGED_FILES: 'packages/@n8n/db/src/example.ts',
		});
		assert.match(summary, /2\/12 jobs/);
		assert.match(summary, /Nodes: 0\/1/);
	});

	it('keeps the two backend jobs and the nodes job for a nodes-only signal', () => {
		const summary = planUnitShards(inputs);
		assert.match(summary, /3\/12 jobs/);
		assert.match(summary, /Nodes: 1\/1/);
		assert.match(summary, /Frontend: 0\/4/);
		assert.match(summary, /CLI unit: 0\/2/);
		assert.match(summary, /CLI integration: 0\/3/);
	});

	it('keeps both CLI suites for an affected CLI, even without a direct change', () => {
		const summary = planUnitShards({ ...inputs, AFFECTED_PACKAGES: 'n8n-nodes-base n8n' });
		assert.match(summary, /8\/12 jobs/);
		assert.match(summary, /CLI unit: 2\/2/);
		assert.match(summary, /CLI integration: 3\/3/);
	});

	it('keeps all SQLite integration shards without forcing CLI unit shards', () => {
		const summary = planUnitShards({ ...inputs, FULL_CLI_INTEGRATION: 'true' });
		assert.match(summary, /6\/12 jobs/);
		assert.match(summary, /CLI integration: 3\/3.*SQLite/);
		assert.match(summary, /CLI unit: 0\/2/);
	});

	it('reads names from both frontend trees and ignores installed dependencies', () => {
		const root = temporaryDirectory();
		for (const [directory, name] of [
			['packages/cli', 'n8n'],
			['packages/nodes-base', 'n8n-nodes-base'],
			['packages/frontend/@scope/widgets', 'widget-library'],
			['packages/modules/search/frontend', '@scope/find'],
			['packages/frontend/node_modules/unused', 'n8n'],
		]) {
			mkdirSync(join(root, directory), { recursive: true });
			writeFileSync(join(root, directory, 'package.json'), JSON.stringify({ name }));
		}
		for (const name of ['widget-library', '@scope/find']) {
			const summary = planUnitShards(
				{ ...inputs, AFFECTED_PACKAGES: `n8n-nodes-base ${name}` },
				root,
			);
			assert.match(summary, /7\/12 jobs/);
			assert.match(summary, /Frontend: 4\/4/);
		}

		const manifest = join(root, 'packages/modules/search/frontend/package.json');
		for (const contents of ['{', '{}', '{"name":"n8n"}']) {
			writeFileSync(manifest, contents);
			assert.match(planUnitShards(inputs, root), /12\/12 jobs/);
		}
	});

	it('uses known lockfile impact with a multiline change list', () => {
		const summary = planUnitShards({
			...inputs,
			CHANGED_FILES: `${inputs.CHANGED_FILES}\r\npnpm-lock.yaml\r\n`,
			LOCKFILE_IMPACTED_PACKAGES: 'n8n-nodes-base',
		});
		assert.match(summary, /3\/12 jobs/);
	});

	for (const overrides of [
		{ AFFECTED_PACKAGES: ' ' },
		{ AFFECTED_PACKAGES: 'n8n-nodes-base unknown' },
		{ CHANGED_FILES: '' },
		{ CHANGED_FILES: 'package.json' },
		{ CHANGED_FILES: 'packages/cli/src/start.ts' },
		{ CHANGED_FILES: 'packages/unknown/file.ts' },
		{ CHANGED_FILES: 'packages/nodes-base/../cli/src/start.ts' },
		{ CHANGED_FILES: 'pnpm-lock.yaml', LOCKFILE_IMPACTED_PACKAGES: 'ALL' },
		{ CHANGED_FILES: 'pnpm-lock.yaml', LOCKFILE_IMPACTED_PACKAGES: '' },
		{ CHANGED_FILES: 'pnpm-lock.yaml', LOCKFILE_IMPACTED_PACKAGES: 'unknown' },
		{ CHANGED_FILES: 'pnpm-lock.yaml', LOCKFILE_IMPACTED_PACKAGES: 'n8n' },
		{ FULL_CLI_INTEGRATION: 'unknown' },
		{ FULL_CLI_INTEGRATION: '' },
	]) {
		it(`keeps all jobs for ${JSON.stringify(overrides)}`, () => {
			assert.match(planUnitShards({ ...inputs, ...overrides }), /12\/12 jobs/);
		});
	}

	it('appends the advisory summary without setting workflow outputs', () => {
		const root = temporaryDirectory();
		const summary = join(root, 'summary');
		const output = join(root, 'output');
		writeFileSync(summary, 'Earlier step\n');
		writeFileSync(output, 'unchanged');
		execFileSync(process.execPath, [join(import.meta.dirname, 'unit-shard-plan.mjs')], {
			cwd: root,
			env: { ...inputs, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output },
		});
		assert.match(readFileSync(summary, 'utf8'), /^Earlier step\n.*advisory.*3\/12 jobs/s);
		assert.equal(readFileSync(output, 'utf8'), 'unchanged');
	});
});
