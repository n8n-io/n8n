import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { readPackageJsonN8n, readPackageJsonRegisteredFiles } from './file-utils.js';

const fixturesDir = mkdtempSync(join(tmpdir(), 'n8n-file-utils-'));

afterAll(() => {
	rmSync(fixturesDir, { recursive: true, force: true });
});

let packageCount = 0;

function writePackageJson(packageJson: unknown): string {
	const filename = join(fixturesDir, `package-${++packageCount}.json`);
	writeFileSync(filename, JSON.stringify(packageJson));
	return filename;
}

describe('readPackageJsonN8n', () => {
	it('returns the registered nodes and credentials', () => {
		const filename = writePackageJson({
			n8n: {
				nodes: ['dist/nodes/Slack/Slack.node.js'],
				credentials: ['dist/credentials/Slack.credentials.js'],
			},
		});

		expect(readPackageJsonN8n(filename)).toEqual({
			nodes: ['dist/nodes/Slack/Slack.node.js'],
			credentials: ['dist/credentials/Slack.credentials.js'],
		});
	});

	it('returns empty lists when there is no "n8n" object', () => {
		const filename = writePackageJson({ n8n: 'dist/nodes/Slack/Slack.node.js' });

		expect(readPackageJsonN8n(filename)).toEqual({ nodes: [], credentials: [] });
	});

	describe.each(['nodes', 'credentials'] as const)('"%s"', (field) => {
		it.each([
			['a string', 'dist/Slack.js', []],
			['an object', { slack: 'dist/Slack.js' }, []],
			['a list with other values', [1, null, 'dist/Slack.js'], ['dist/Slack.js']],
		])('keeps only the strings when it is %s', (_, value, expected) => {
			const filename = writePackageJson({ n8n: { [field]: value } });

			expect(readPackageJsonN8n(filename)[field]).toEqual(expected);
		});
	});
});

describe('readPackageJsonRegisteredFiles', () => {
	it.each(['nodes', 'credentials'])(
		'does not throw on a "%s" entry that is not a string',
		(field) => {
			const filename = writePackageJson({ n8n: { [field]: [1] } });

			expect(readPackageJsonRegisteredFiles(filename)).toEqual([]);
		},
	);
});
