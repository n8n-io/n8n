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
				nodes: ['dist/nodes/Foo/Foo.node.js'],
				credentials: ['dist/credentials/Foo.credentials.js'],
			},
		});

		expect(readPackageJsonN8n(filename)).toEqual({
			nodes: ['dist/nodes/Foo/Foo.node.js'],
			credentials: ['dist/credentials/Foo.credentials.js'],
		});
	});

	it('returns empty lists when there is no "n8n" object', () => {
		const filename = writePackageJson({ n8n: 'dist/nodes/Foo/Foo.node.js' });

		expect(readPackageJsonN8n(filename)).toEqual({ nodes: [], credentials: [] });
	});

	it.each([
		['a string', 'dist/nodes/Foo/Foo.node.js', []],
		['an object', { foo: 'dist/nodes/Foo/Foo.node.js' }, []],
		[
			'a list with other values',
			[1, null, 'dist/nodes/Foo/Foo.node.js'],
			['dist/nodes/Foo/Foo.node.js'],
		],
	])('keeps only the strings when "nodes" is %s', (_, nodes, expected) => {
		const filename = writePackageJson({ n8n: { nodes } });

		expect(readPackageJsonN8n(filename).nodes).toEqual(expected);
	});
});

describe('readPackageJsonRegisteredFiles', () => {
	it('does not throw on a node entry that is not a string', () => {
		const filename = writePackageJson({ n8n: { nodes: [1] } });

		expect(readPackageJsonRegisteredFiles(filename)).toEqual([]);
	});
});
