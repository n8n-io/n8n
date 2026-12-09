import { RuleTester } from '@typescript-eslint/rule-tester';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll } from 'vitest';

import { ValidCodexFileRule } from './valid-codex-file.js';

const fixturesDir = mkdtempSync(join(tmpdir(), 'n8n-valid-codex-file-'));

afterAll(() => {
	rmSync(fixturesDir, { recursive: true, force: true });
});

let packageCount = 0;

function writeFile(filePath: string, content: string) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content);
}

/** A node source whose description sets the given version properties, with optional code before the class */
const nodeSource = (versionProperties: string, before = '') => `
import type { INodeType, INodeTypeDescription } from 'n8n-workflow';

const VERSION = 1;
${before}

export class Slack implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Slack',
		name: 'slack',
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
			? { node: 'n8n-nodes-example.slack', codexVersion: '1.0', resources: {} }
			: { node: 'n8n-nodes-example.slack', nodeVersion, codexVersion: '1.0', resources: {} },
	);

/**
 * Writes a package with one registered node to disk, since the rule reads
 * "n8n.nodes" and the node file from there. The codex is the file under test
 */
function nodePackage(versionProperties: string, codexContent: string, before = '') {
	const packageDir = join(fixturesDir, `package-${++packageCount}`);
	writeFile(
		join(packageDir, 'package.json'),
		JSON.stringify({
			name: 'n8n-nodes-example',
			n8n: { nodes: ['dist/nodes/Slack/Slack.node.js'] },
		}),
	);
	writeFile(join(packageDir, 'nodes/Slack/Slack.node.ts'), nodeSource(versionProperties, before));
	writeFile(join(packageDir, 'nodes/Slack/Slack.node.json'), codexContent);
	return { filename: join(packageDir, 'nodes/Slack/Slack.node.json'), code: codexContent };
}

const ruleTester = new RuleTester();

ruleTester.run('valid-codex-file: nodeVersion', ValidCodexFileRule, {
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
		{
			name: 'an array defaultVersion is skipped',
			...nodePackage('defaultVersion: [1, 2], version: [1, 2],', codex('9.9')),
		},
		(() => {
			const code = codex('1.0');
			const packageDir = join(fixturesDir, `package-${++packageCount}`);
			writeFile(
				join(packageDir, 'package.json'),
				JSON.stringify({
					name: 'n8n-nodes-example',
					n8n: { nodes: ['dist/nodes/Slack/Slack.node.js'] },
				}),
			);
			writeFile(
				join(packageDir, 'dist/nodes/Slack/Slack.node.js'),
				`"use strict";
class Slack {
    constructor() {
        this.description = { displayName: 'Slack', name: 'slack', version: 1, properties: [] };
    }
}
exports.Slack = Slack;
`,
			);
			writeFile(join(packageDir, 'dist/nodes/Slack/Slack.node.json'), code);
			return {
				name: 'a published package with a compiled node',
				filename: join(packageDir, 'dist/nodes/Slack/Slack.node.json'),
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
			writeFile(join(packageDir, 'nodes/Slack/Slack.node.ts'), nodeSource('version: 1,'));
			writeFile(join(packageDir, 'nodes/Slack/Slack.node.json'), code);
			return {
				name: 'a codex of a node that is not in "n8n.nodes"',
				filename: join(packageDir, 'nodes/Slack/Slack.node.json'),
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
					n8n: { nodes: ['dist/nodes/Slack/Slack.node.js'] },
				}),
			);
			writeFile(join(packageDir, 'nodes/Slack/Slack.node.json'), code);
			return {
				name: 'a registered node whose file is missing',
				filename: join(packageDir, 'nodes/Slack/Slack.node.json'),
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
			const { filename, code } = nodePackage(
				'version: 2,',
				codex('1.0'),
				"const options = { displayName: 'Options', properties: [] };",
			);
			return {
				name: 'a helper object that looks like a description does not hide the node',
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
			const { filename, code } = nodePackage('version: 2,', codex('2.00'));
			return {
				name: 'a spelling of the version that the codex docs do not use',
				filename,
				code,
				output: codex('2.0'),
				errors: [
					{
						messageId: 'wrongNodeVersion',
						data: { actual: '2.00', version: '2', expected: '2.0' },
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
			output: `{"nodeVersion": "1.1",${codex().slice(1)}`,
			errors: [{ messageId: 'missingNodeVersion', data: { expected: '1.1' } }],
		},
		{
			name: 'a missing nodeVersion when the version cannot be read',
			...nodePackage('version: VERSION,', codex()),
			errors: [{ messageId: 'missingNodeVersion', data: { expected: '<node-version>' } }],
		},
	],
});

/** The required fields other than codexVersion, for codex files that test something else */
const otherRequiredFields =
	'"node": "n8n-nodes-example.example", "nodeVersion": "1.0", "resources": {}';
const requiredFields = `${otherRequiredFields}, "codexVersion": "1.0"`;

ruleTester.run('valid-codex-file: unsupported fields', ValidCodexFileRule, {
	valid: [
		{
			name: 'a codex with every supported field',
			filename: 'Example.node.json',
			code: `{
				"node": "n8n-nodes-example.example",
				"nodeVersion": "1.0",
				"codexVersion": "1.0",
				"categories": ["AI"],
				"subcategories": { "AI": ["Agents"] },
				"resources": {
					"credentialDocumentation": [{ "url": "https://example.com/credentials" }],
					"primaryDocumentation": [{ "url": "https://example.com/docs" }]
				},
				"alias": ["example"]
			}`,
		},
		{
			name: 'a codex with only the required fields',
			filename: 'Example.node.json',
			code: `{ ${requiredFields} }`,
		},
		{
			name: 'fields nested in a supported field are not checked',
			filename: 'Example.node.json',
			code: `{ ${otherRequiredFields}, "codexVersion": "1.0", "subcategories": { "somethingElse": [] } }`,
		},
		{
			name: 'a path in a nested directory',
			filename: 'nodes/Example/Example.node.json',
			code: `{ ${requiredFields} }`,
		},
		{
			name: 'a JSON file that is not a codex file is ignored',
			filename: 'package.json',
			code: '{ "name": "n8n-nodes-example", "version": "1.0.0" }',
		},
	],
	invalid: [
		{
			name: 'an unsupported field',
			filename: 'Example.node.json',
			code: `{ ${requiredFields}, "icon": "icon.svg" }`,
			errors: [{ messageId: 'unsupportedCodexField', data: { field: 'icon' } }],
		},
		{
			name: 'each unsupported field is reported',
			filename: 'Example.node.json',
			code: `{ ${requiredFields}, "icon": "icon.svg", "tags": ["a"] }`,
			errors: [
				{ messageId: 'unsupportedCodexField', data: { field: 'icon' } },
				{ messageId: 'unsupportedCodexField', data: { field: 'tags' } },
			],
		},
		{
			name: 'a field that differs only in casing',
			filename: 'Example.node.json',
			code: `{ ${requiredFields}, "Categories": ["Development"] }`,
			errors: [{ messageId: 'unsupportedCodexField', data: { field: 'Categories' } }],
		},
		{
			name: 'an unsupported field in a codex in a nested directory',
			filename: 'nodes/Example/Example.node.json',
			code: `{ ${requiredFields}, "version": 1 }`,
			errors: [{ messageId: 'unsupportedCodexField', data: { field: 'version' } }],
		},
	],
});

ruleTester.run('valid-codex-file: required fields', ValidCodexFileRule, {
	valid: [],
	invalid: [
		{
			name: 'an empty codex',
			filename: 'Example.node.json',
			code: '{}',
			output: '{"codexVersion": "1.0"}',
			errors: [
				{ messageId: 'missingNode', data: { expected: '<package-name>.<node-name>' } },
				{ messageId: 'missingNodeVersion', data: { expected: '<node-version>' } },
				{ messageId: 'missingCodexVersion', data: { expected: '1.0' } },
				{ messageId: 'missingResources' },
			],
		},
		{
			name: 'no resources',
			filename: 'Example.node.json',
			code: '{ "node": "n8n-nodes-example.example", "nodeVersion": "1.0", "codexVersion": "1.0" }',
			errors: [{ messageId: 'missingResources' }],
		},
		{
			name: 'resources that is not an object',
			filename: 'Example.node.json',
			code: '{ "node": "n8n-nodes-example.example", "nodeVersion": "1.0", "codexVersion": "1.0", "resources": null }',
			errors: [{ messageId: 'missingResources' }],
		},
	],
});

ruleTester.run('valid-codex-file: all findings of one file', ValidCodexFileRule, {
	valid: [],
	invalid: [
		(() => {
			const { filename, code } = nodePackage(
				'version: 1,',
				'{"node":"n8n-nodes-example","nodeVersion":"2.0","color":"red"}',
			);
			return {
				name: 'a codex with a wrong node, a wrong nodeVersion, an unsupported field and missing fields',
				filename,
				code,
				output:
					'{"codexVersion": "1.0","node":"n8n-nodes-example.slack","nodeVersion":"1.0","color":"red"}',
				errors: [
					{ messageId: 'missingCodexVersion', data: { expected: '1.0' } },
					{ messageId: 'missingResources' },
					{
						messageId: 'wrongNode',
						data: { actual: 'n8n-nodes-example', expected: 'n8n-nodes-example.slack' },
					},
					{
						messageId: 'wrongNodeVersion',
						data: { actual: '2.0', version: '1', expected: '1.0' },
					},
					{ messageId: 'unsupportedCodexField', data: { field: 'color' } },
				],
			};
		})(),
	],
});

ruleTester.run('valid-codex-file: codexVersion', ValidCodexFileRule, {
	valid: [
		{
			name: 'the current codex version',
			filename: 'Example.node.json',
			code: `{ ${otherRequiredFields}, "codexVersion": "1.0" }`,
		},
		{
			name: 'a version in a file that is not a codex',
			filename: 'package.json',
			code: '{ "codexVersion": "2.0" }',
		},
		{
			name: 'a duplicate key, of which n8n reads the last',
			filename: 'Example.node.json',
			code: `{ ${otherRequiredFields}, "codexVersion": "2.0", "codexVersion": "1.0" }`,
		},
	],
	invalid: [
		{
			name: 'no codexVersion',
			filename: 'Example.node.json',
			code: `{ ${otherRequiredFields} }`,
			output: `{ "codexVersion": "1.0", ${otherRequiredFields} }`,
			errors: [{ messageId: 'missingCodexVersion', data: { expected: '1.0' } }],
		},
		{
			name: 'no codexVersion in a formatted codex',
			filename: 'Example.node.json',
			code: '{\n\t"node": "n8n-nodes-example.example",\n\t"nodeVersion": "1.0",\n\t"resources": {}\n}\n',
			output:
				'{\n\t"codexVersion": "1.0",\n\t"node": "n8n-nodes-example.example",\n\t"nodeVersion": "1.0",\n\t"resources": {}\n}\n',
			errors: [{ messageId: 'missingCodexVersion' }],
		},
		{
			name: 'an outdated codex version',
			filename: 'Example.node.json',
			code: `{ ${otherRequiredFields}, "codexVersion": "2.0" }`,
			output: `{ ${otherRequiredFields}, "codexVersion": "1.0" }`,
			errors: [{ messageId: 'wrongCodexVersion', data: { actual: '2.0', expected: '1.0' } }],
		},
		{
			name: 'a number instead of the string',
			filename: 'Example.node.json',
			code: `{ ${otherRequiredFields}, "codexVersion": 1 }`,
			output: `{ ${otherRequiredFields}, "codexVersion": "1.0" }`,
			errors: [{ messageId: 'wrongCodexVersion', data: { actual: '1', expected: '1.0' } }],
		},
		{
			name: 'a value that is not a version',
			filename: 'Example.node.json',
			code: `{ ${otherRequiredFields}, "codexVersion": "latest" }`,
			output: `{ ${otherRequiredFields}, "codexVersion": "1.0" }`,
			errors: [{ messageId: 'wrongCodexVersion', data: { actual: 'latest', expected: '1.0' } }],
		},
		{
			name: 'a wrong value in the last of duplicate keys',
			filename: 'Example.node.json',
			code: `{ ${otherRequiredFields}, "codexVersion": "1.0", "codexVersion": "2.0" }`,
			output: `{ ${otherRequiredFields}, "codexVersion": "1.0", "codexVersion": "1.0" }`,
			errors: [{ messageId: 'wrongCodexVersion', data: { actual: '2.0', expected: '1.0' } }],
		},
	],
});
