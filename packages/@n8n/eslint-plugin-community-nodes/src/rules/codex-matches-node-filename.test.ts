import { RuleTester } from '@typescript-eslint/rule-tester';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll } from 'vitest';

import { CodexMatchesNodeFilenameRule } from './codex-matches-node-filename.js';

const fixturesDir = mkdtempSync(join(tmpdir(), 'n8n-codex-matches-node-filename-'));

afterAll(() => {
	rmSync(fixturesDir, { recursive: true, force: true });
});

let packageCount = 0;

/**
 * Writes a package with the given files to disk and returns the path and
 * content of its package.json, since the rule reads the folders from disk.
 */
function createPackage(
	n8n: { nodes?: string[] },
	files: string[],
): { filename: string; code: string } {
	const packageDir = join(fixturesDir, `package-${++packageCount}`);
	mkdirSync(packageDir, { recursive: true });
	for (const relativePath of files) {
		const filePath = join(packageDir, relativePath);
		mkdirSync(dirname(filePath), { recursive: true });
		writeFileSync(filePath, '{}');
	}

	const code = JSON.stringify({ name: 'n8n-nodes-example', n8n });
	const filename = join(packageDir, 'package.json');
	writeFileSync(filename, code);
	return { filename, code };
}

const ruleTester = new RuleTester();

ruleTester.run('codex-matches-node-filename', CodexMatchesNodeFilenameRule, {
	valid: [
		{
			name: 'a codex named after the compiled node file',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.js'] }, [
				'dist/nodes/Foo/Foo.node.js',
				'dist/nodes/Foo/Foo.node.json',
			]),
		},
		{
			name: 'a codex named after the node file in a source checkout',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.js'] }, [
				'nodes/Foo/Foo.node.ts',
				'nodes/Foo/Foo.node.json',
			]),
		},
		{
			name: 'a node and its trigger with a codex each',
			...createPackage(
				{ nodes: ['dist/nodes/Foo/Foo.node.js', 'dist/nodes/Foo/FooTrigger.node.js'] },
				['dist/nodes/Foo/Foo.node.json', 'dist/nodes/Foo/FooTrigger.node.json'],
			),
		},
		{
			name: 'a node without a codex, which the codex files documentation does not require',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.js'] }, ['dist/nodes/Foo/Foo.node.js']),
		},
		{
			name: 'other JSON files next to the node',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.js'] }, [
				'dist/nodes/Foo/Foo.node.json',
				'dist/nodes/Foo/fooDescription.json',
			]),
		},
		{
			name: 'a .cjs node, which n8n gives a .node.cjson codex instead',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.cjs'] }, [
				'dist/nodes/Foo/Foo.node.cjs',
				'dist/nodes/Foo/Bar.node.json',
			]),
		},
		{
			name: 'a package that registers no nodes',
			...createPackage({}, ['dist/nodes/Foo/Bar.node.json']),
		},
		{
			name: 'a registered node whose folder is missing',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.js'] }, []),
		},
		{
			name: 'a misnamed codex that two nodes without a codex share is not blamed on either',
			...createPackage(
				{ nodes: ['dist/nodes/Shared/Foo.node.js', 'dist/nodes/Shared/Bar.node.js'] },
				[
					'dist/nodes/Shared/Foo.node.js',
					'dist/nodes/Shared/Bar.node.js',
					'dist/nodes/Shared/Other.node.json',
				],
			),
		},
		{
			name: 'a file that is not a package.json',
			filename: 'Example.node.json',
			code: '{ "n8n": { "nodes": ["dist/nodes/Foo/Foo.node.js"] } }',
		},
	],
	invalid: [
		{
			name: 'a codex that differs from the node file name in case',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.js'] }, [
				'dist/nodes/Foo/Foo.node.js',
				'dist/nodes/Foo/foo.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Foo/Foo.node.js',
						expected: 'Foo.node.json',
						found: '"foo.node.json"',
					},
				},
			],
		},
		{
			name: 'a codex named after another node',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.js'] }, [
				'dist/nodes/Foo/Foo.node.js',
				'dist/nodes/Foo/Bar.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Foo/Foo.node.js',
						expected: 'Foo.node.json',
						found: '"Bar.node.json"',
					},
				},
			],
		},
		{
			name: 'a misnamed codex in a source checkout',
			...createPackage({ nodes: ['dist/nodes/Foo/Foo.node.js'] }, [
				'nodes/Foo/Foo.node.ts',
				'nodes/Foo/Foo.codex.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Foo/Foo.node.js',
						expected: 'Foo.node.json',
						found: '"Foo.codex.node.json"',
					},
				},
			],
		},
		{
			name: 'a misnamed codex in a shared folder is blamed only on the node it is named after',
			...createPackage(
				{ nodes: ['dist/nodes/Shared/Foo.node.js', 'dist/nodes/Shared/Bar.node.js'] },
				[
					'dist/nodes/Shared/Foo.node.js',
					'dist/nodes/Shared/Bar.node.js',
					'dist/nodes/Shared/foo.node.json',
				],
			),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Shared/Foo.node.js',
						expected: 'Foo.node.json',
						found: '"foo.node.json"',
					},
				},
			],
		},
		{
			name: 'a misnamed codex of a node registered outside dist/',
			...createPackage({ nodes: ['nodes/Foo/Foo.node.js'] }, [
				'nodes/Foo/Foo.node.js',
				'nodes/Foo/Bar.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'nodes/Foo/Foo.node.js',
						expected: 'Foo.node.json',
						found: '"Bar.node.json"',
					},
				},
			],
		},
		{
			name: 'a trigger with a misnamed codex next to a node with a correct one',
			...createPackage(
				{ nodes: ['dist/nodes/Foo/Foo.node.js', 'dist/nodes/Foo/FooTrigger.node.js'] },
				['dist/nodes/Foo/Foo.node.json', 'dist/nodes/Foo/footrigger.node.json'],
			),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Foo/FooTrigger.node.js',
						expected: 'FooTrigger.node.json',
						found: '"footrigger.node.json"',
					},
				},
			],
		},
	],
});
