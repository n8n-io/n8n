import { RuleTester } from '@typescript-eslint/rule-tester';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll } from 'vitest';

import { CodexNodeVersionMatchRule } from './codex-node-version-match.js';

const fixturesDir = mkdtempSync(join(tmpdir(), 'n8n-codex-node-version-match-'));

afterAll(() => {
	rmSync(fixturesDir, { recursive: true, force: true });
});

let packageCount = 0;

function writeFile(filePath: string, content: string) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content);
}

/** A node source whose description sets the given version properties */
const nodeSource = (versionProperties: string) => `
import type { INodeType, INodeTypeDescription } from 'n8n-workflow';

const VERSION = 1;

export class Foo implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Foo',
		name: 'foo',
		${versionProperties}
		group: ['transform'],
		inputs: [],
		outputs: ['main'],
		properties: [],
	};
}
`;

const codex = (nodeVersion?: string | number) =>
	JSON.stringify(
		nodeVersion === undefined
			? { node: 'n8n-nodes-example.foo' }
			: { node: 'n8n-nodes-example.foo', nodeVersion },
	);

/**
 * Writes a package with one registered node to disk, since the rule reads
 * "n8n.nodes" and the node file from there. The codex is the file under test
 */
function nodePackage(versionProperties: string, codexContent: string) {
	const packageDir = join(fixturesDir, `package-${++packageCount}`);
	writeFile(
		join(packageDir, 'package.json'),
		JSON.stringify({ name: 'n8n-nodes-example', n8n: { nodes: ['dist/nodes/Foo/Foo.node.js'] } }),
	);
	writeFile(join(packageDir, 'nodes/Foo/Foo.node.ts'), nodeSource(versionProperties));
	writeFile(join(packageDir, 'nodes/Foo/Foo.node.json'), codexContent);
	return { filename: join(packageDir, 'nodes/Foo/Foo.node.json'), code: codexContent };
}

const ruleTester = new RuleTester();

ruleTester.run('codex-node-version-match', CodexNodeVersionMatchRule, {
	valid: [
		{
			name: 'a node with a single version',
			...nodePackage('version: 1,', codex('1.0')),
		},
		{
			name: 'a node with a fractional version',
			...nodePackage('version: 1.1,', codex('1.1')),
		},
		{
			name: 'the highest version of a versioned node',
			...nodePackage('version: [1, 1.1, 2],', codex('2.0')),
		},
		{
			name: 'defaultVersion wins over the highest version',
			...nodePackage('defaultVersion: 1, version: [1, 2],', codex('1.0')),
		},
		{
			name: 'a number instead of a string',
			...nodePackage('version: 1,', codex(1)),
		},
		{
			name: 'a version written without a decimal',
			...nodePackage('version: 2,', codex('2')),
		},
		{
			name: 'a version that is not a number literal is skipped',
			...nodePackage('version: VERSION,', codex('9.9')),
		},
		{
			name: 'a version list with a non-literal entry is skipped',
			...nodePackage('version: [1, VERSION],', codex('9.9')),
		},
		(() => {
			const code = codex('1.0');
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			writeFile(
				join(packageDir, 'package.json'),
				JSON.stringify({
					name: 'n8n-nodes-example',
					n8n: { nodes: ['dist/nodes/Foo/Foo.node.js'] },
				}),
			);
			writeFile(
				join(packageDir, 'dist/nodes/Foo/Foo.node.js'),
				`"use strict";
class Foo {
    constructor() {
        this.description = { displayName: 'Foo', name: 'foo', version: 1, properties: [] };
    }
}
exports.Foo = Foo;
`,
			);
			writeFile(join(packageDir, 'dist/nodes/Foo/Foo.node.json'), code);
			return {
				name: 'a published package with a compiled node',
				filename: join(packageDir, 'dist/nodes/Foo/Foo.node.json'),
				code,
			};
		})(),
		(() => {
			const code = codex('9.9');
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			writeFile(
				join(packageDir, 'package.json'),
				JSON.stringify({ name: 'n8n-nodes-example', n8n: { nodes: [] } }),
			);
			writeFile(join(packageDir, 'nodes/Foo/Foo.node.ts'), nodeSource('version: 1,'));
			writeFile(join(packageDir, 'nodes/Foo/Foo.node.json'), code);
			return {
				name: 'a codex of a node that is not in "n8n.nodes"',
				filename: join(packageDir, 'nodes/Foo/Foo.node.json'),
				code,
			};
		})(),
		(() => {
			const code = codex('9.9');
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			writeFile(
				join(packageDir, 'package.json'),
				JSON.stringify({
					name: 'n8n-nodes-example',
					n8n: { nodes: ['dist/nodes/Foo/Foo.node.js'] },
				}),
			);
			writeFile(join(packageDir, 'nodes/Foo/Foo.node.json'), code);
			return {
				name: 'a registered node whose file is missing',
				filename: join(packageDir, 'nodes/Foo/Foo.node.json'),
				code,
			};
		})(),
		{
			name: 'a codex without a package.json around it',
			filename: join(fixturesDir, 'Standalone.node.json'),
			code: codex('9.9'),
		},
		{
			name: 'a JSON file that is not a codex file is ignored',
			filename: 'package.json',
			code: '{ "name": "n8n-nodes-example", "nodeVersion": "9.9" }',
		},
	],
	invalid: [
		(() => {
			const { filename, code } = nodePackage('version: 2,', codex('1.0'));
			return {
				name: 'a version that is behind the node',
				filename,
				code,
				output: codex('2.0'),
				errors: [
					{
						messageId: 'wrongNodeVersion',
						data: { actual: '1.0', version: '2', expected: '2.0' },
					},
				],
			};
		})(),
		(() => {
			const { filename, code } = nodePackage('version: [1, 1.1],', codex('1.0'));
			return {
				name: 'the highest version of a versioned node',
				filename,
				code,
				output: codex('1.1'),
				errors: [
					{
						messageId: 'wrongNodeVersion',
						data: { actual: '1.0', version: '1.1', expected: '1.1' },
					},
				],
			};
		})(),
		(() => {
			const { filename, code } = nodePackage(
				'defaultVersion: 2, version: [1, 2, 3],',
				codex('3.0'),
			);
			return {
				name: 'defaultVersion, not the highest version',
				filename,
				code,
				output: codex('2.0'),
				errors: [
					{
						messageId: 'wrongNodeVersion',
						data: { actual: '3.0', version: '2', expected: '2.0' },
					},
				],
			};
		})(),
		(() => {
			const { filename, code } = nodePackage('version: 1,', codex(2));
			return {
				name: 'a number that does not match',
				filename,
				code,
				output: codex('1.0'),
				errors: [
					{
						messageId: 'wrongNodeVersion',
						data: { actual: '2', version: '1', expected: '1.0' },
					},
				],
			};
		})(),
		(() => {
			const { filename, code } = nodePackage('version: 1,', codex('latest'));
			return {
				name: 'a value that is not a version',
				filename,
				code,
				output: codex('1.0'),
				errors: [
					{
						messageId: 'wrongNodeVersion',
						data: { actual: 'latest', version: '1', expected: '1.0' },
					},
				],
			};
		})(),
		{
			name: 'a missing nodeVersion',
			...nodePackage('version: 1.1,', codex()),
			errors: [{ messageId: 'missingNodeVersion', data: { expected: '1.1' } }],
		},
	],
});
