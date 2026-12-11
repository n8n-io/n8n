import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { resolveAffectedBase, writeAffectedBaseOutputs } from './resolve-affected-base.mjs';

/**
 * Run these tests with:
 *
 * node --test ./.github/scripts/resolve-affected-base.test.mjs
 */

const fakeRevParse = (map) => (ref) => {
	if (!(ref in map)) throw new Error(`unexpected rev-parse: ${ref}`);
	return map[ref];
};

describe('resolveAffectedBase', () => {
	it('uses diffBase on merge_group so queued entries check the full stack from target branch', () => {
		const result = resolveAffectedBase({
			eventName: 'merge_group',
			incremental: false,
			diffBase: 'master-base-sha',
			revParse: () => {
				throw new Error('merge_group should not call git rev-parse');
			},
		});

		assert.deepEqual(result, {
			sha: 'master-base-sha',
			head: 'HEAD',
			lockfileBase: 'master-base-sha',
		});
	});

	it('throws on merge_group when DIFF_BASE is empty', () => {
		assert.throws(
			() =>
				resolveAffectedBase({
					eventName: 'merge_group',
					incremental: false,
					diffBase: '',
					revParse: fakeRevParse({}),
				}),
			/DIFF_BASE is required on merge_group/,
		);
	});

	it('compares HEAD^1 to HEAD on a full pull_request run', () => {
		const result = resolveAffectedBase({
			eventName: 'pull_request',
			incremental: false,
			diffBase: 'old-fork-base-sha',
			revParse: fakeRevParse({ 'HEAD^1': 'merge-first-parent' }),
		});

		assert.deepEqual(result, {
			sha: 'merge-first-parent',
			head: 'HEAD',
			lockfileBase: 'merge-first-parent',
		});
	});

	it('compares diffBase to HEAD^2 on an incremental pull_request run', () => {
		const result = resolveAffectedBase({
			eventName: 'pull_request',
			incremental: true,
			diffBase: 'last-green-sha',
			revParse: fakeRevParse({
				'HEAD^1': 'merge-first-parent',
				'HEAD^2': 'pr-head-sha',
			}),
		});

		assert.deepEqual(result, {
			sha: 'last-green-sha',
			head: 'pr-head-sha',
			lockfileBase: 'merge-first-parent',
		});
	});

	it('throws on an incremental run when DIFF_BASE is empty', () => {
		assert.throws(
			() =>
				resolveAffectedBase({
					eventName: 'pull_request',
					incremental: true,
					diffBase: '',
					revParse: fakeRevParse({ 'HEAD^1': 'merge-first-parent' }),
				}),
			/DIFF_BASE is required on incremental/,
		);
	});
});

describe('writeAffectedBaseOutputs', () => {
	it('writes lockfile-base, sha, and head to GITHUB_OUTPUT', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'resolve-affected-base-'));
		const outputFile = path.join(dir, 'output');
		writeFileSync(outputFile, '');
		try {
			writeAffectedBaseOutputs(
				{ sha: 'base-sha', head: 'HEAD', lockfileBase: 'lock-sha' },
				{ GITHUB_OUTPUT: outputFile },
			);
			assert.equal(
				readFileSync(outputFile, 'utf8'),
				'lockfile-base=lock-sha\nsha=base-sha\nhead=HEAD\n',
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
