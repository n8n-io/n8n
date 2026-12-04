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
	n8n: { nodes?: unknown },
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
			name: 'a "n8n.nodes" that is not an array does not crash',
			...createPackage({ nodes: 'dist/nodes/Slack/Slack.node.js' }, [
				'dist/nodes/Slack/Slack.node.js',
				'dist/nodes/Slack/SlackNode.node.json',
			]),
		},
		{
			name: 'a codex named after the compiled node file',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.js'] }, [
				'dist/nodes/Slack/Slack.node.js',
				'dist/nodes/Slack/Slack.node.json',
			]),
		},
		{
			name: 'a codex named after the node file in a source checkout',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.js'] }, [
				'nodes/Slack/Slack.node.ts',
				'nodes/Slack/Slack.node.json',
			]),
		},
		{
			name: 'a node and its trigger with a codex each',
			...createPackage(
				{ nodes: ['dist/nodes/Slack/Slack.node.js', 'dist/nodes/Slack/SlackTrigger.node.js'] },
				['dist/nodes/Slack/Slack.node.json', 'dist/nodes/Slack/SlackTrigger.node.json'],
			),
		},
		{
			name: 'a node without a codex, which the codex files documentation does not require',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.js'] }, [
				'dist/nodes/Slack/Slack.node.js',
			]),
		},
		{
			name: 'other JSON files next to the node',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.js'] }, [
				'dist/nodes/Slack/Slack.node.json',
				'dist/nodes/Slack/slackDescription.json',
			]),
		},
		{
			name: 'a codex named after a .cjs node file',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.cjs'] }, [
				'dist/nodes/Slack/Slack.node.cjs',
				'dist/nodes/Slack/Slack.node.json',
			]),
		},
		{
			name: 'a package that registers no nodes',
			...createPackage({}, ['dist/nodes/Slack/Bar.node.json']),
		},
		{
			name: 'a registered node whose folder is missing',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.js'] }, []),
		},
		{
			name: 'a misnamed codex that two nodes without a codex share is not blamed on either',
			...createPackage(
				{ nodes: ['dist/nodes/Shared/Slack.node.js', 'dist/nodes/Shared/Bar.node.js'] },
				[
					'dist/nodes/Shared/Slack.node.js',
					'dist/nodes/Shared/Bar.node.js',
					'dist/nodes/Shared/Other.node.json',
				],
			),
		},
		{
			name: 'a file that is not a package.json',
			filename: 'Example.node.json',
			code: '{ "n8n": { "nodes": ["dist/nodes/Slack/Slack.node.js"] } }',
		},
	],
	invalid: [
		{
			name: 'entries in "n8n.nodes" that are not strings are skipped',
			...createPackage({ nodes: [123, null, 'dist/nodes/Slack/Slack.node.js'] }, [
				'dist/nodes/Slack/Slack.node.js',
				'dist/nodes/Slack/SlackNode.node.json',
			]),
			errors: [{ messageId: 'codexNameMismatch' }],
		},
		{
			name: 'a codex that is not named after a .cjs node file',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.cjs'] }, [
				'dist/nodes/Slack/Slack.node.cjs',
				'dist/nodes/Slack/SlackNode.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Slack/Slack.node.cjs',
						expected: 'Slack.node.json',
						found: '"SlackNode.node.json"',
					},
				},
			],
		},
		{
			name: 'a codex that differs from the node file name in case',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.js'] }, [
				'dist/nodes/Slack/Slack.node.js',
				'dist/nodes/Slack/slack.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Slack/Slack.node.js',
						expected: 'Slack.node.json',
						found: '"slack.node.json"',
					},
				},
			],
		},
		{
			name: 'a codex named after another node',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.js'] }, [
				'dist/nodes/Slack/Slack.node.js',
				'dist/nodes/Slack/Bar.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Slack/Slack.node.js',
						expected: 'Slack.node.json',
						found: '"Bar.node.json"',
					},
				},
			],
		},
		{
			name: 'a misnamed codex in a source checkout',
			...createPackage({ nodes: ['dist/nodes/Slack/Slack.node.js'] }, [
				'nodes/Slack/Slack.node.ts',
				'nodes/Slack/Slack.codex.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Slack/Slack.node.js',
						expected: 'Slack.node.json',
						found: '"Slack.codex.node.json"',
					},
				},
			],
		},
		{
			name: 'a misnamed codex in a shared folder is blamed only on the node it is named after',
			...createPackage(
				{ nodes: ['dist/nodes/Shared/Slack.node.js', 'dist/nodes/Shared/Bar.node.js'] },
				[
					'dist/nodes/Shared/Slack.node.js',
					'dist/nodes/Shared/Bar.node.js',
					'dist/nodes/Shared/slack.node.json',
				],
			),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Shared/Slack.node.js',
						expected: 'Slack.node.json',
						found: '"slack.node.json"',
					},
				},
			],
		},
		{
			name: 'a misnamed codex of a node registered outside dist/',
			...createPackage({ nodes: ['nodes/Slack/Slack.node.js'] }, [
				'nodes/Slack/Slack.node.js',
				'nodes/Slack/Bar.node.json',
			]),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'nodes/Slack/Slack.node.js',
						expected: 'Slack.node.json',
						found: '"Bar.node.json"',
					},
				},
			],
		},
		{
			name: 'a trigger with a misnamed codex next to a node with a correct one',
			...createPackage(
				{ nodes: ['dist/nodes/Slack/Slack.node.js', 'dist/nodes/Slack/SlackTrigger.node.js'] },
				['dist/nodes/Slack/Slack.node.json', 'dist/nodes/Slack/slacktrigger.node.json'],
			),
			errors: [
				{
					messageId: 'codexNameMismatch',
					data: {
						registeredPath: 'dist/nodes/Slack/SlackTrigger.node.js',
						expected: 'SlackTrigger.node.json',
						found: '"slacktrigger.node.json"',
					},
				},
			],
		},
	],
});
