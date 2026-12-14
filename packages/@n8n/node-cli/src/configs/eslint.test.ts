import { ESLint } from 'eslint';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect } from 'vitest';

import { config, configWithoutCloudSupport } from './eslint';
import { tmpdirTest } from '../test-utils/temp-fs';

/**
 * These tests guard against regressions in the flat-config layout where
 * `@n8n/eslint-plugin-community-nodes` rules that target `package.json`
 * (e.g. `no-overrides-field`) get loaded but never actually fire because
 * they are wrapped inside a `**\/*.ts`-scoped `extends:` block. See CE-1023
 * for the analogous bug in `@n8n/scan-community-package`.
 */
async function lintFile(filePath: string, eslintConfig: typeof config) {
	const eslint = new ESLint({
		cwd: path.dirname(filePath),
		overrideConfigFile: true,
		overrideConfig: eslintConfig,
	});
	const [result] = await eslint.lintFiles([filePath]);
	return result;
}

const packageJsonWithOverrides = `{
	"name": "n8n-nodes-fixture",
	"version": "1.0.0",
	"keywords": ["n8n-community-node-package"],
	"peerDependencies": { "n8n-workflow": "*" },
	"overrides": { "change-case": "4.1.2" }
}`;

const packageJsonWithLifecycleScript = `{
	"name": "n8n-nodes-fixture",
	"version": "1.0.0",
	"keywords": ["n8n-community-node-package"],
	"peerDependencies": { "n8n-workflow": "*" },
	"scripts": { "postinstall": "node ./malicious.js" }
}`;

describe('@n8n/node-cli eslint config', () => {
	tmpdirTest(
		'flags an `overrides` field in package.json (regression for CE-1023)',
		async ({ tmpdir }) => {
			const pkgPath = path.join(tmpdir, 'package.json');
			await fs.writeFile(pkgPath, packageJsonWithOverrides);

			const result = await lintFile(pkgPath, config);

			const ruleIds = result.messages.map((m) => m.ruleId);
			expect(ruleIds).toContain('@n8n/community-nodes/no-overrides-field');
		},
	);

	tmpdirTest('flags forbidden lifecycle scripts in package.json', async ({ tmpdir }) => {
		const pkgPath = path.join(tmpdir, 'package.json');
		await fs.writeFile(pkgPath, packageJsonWithLifecycleScript);

		const result = await lintFile(pkgPath, config);

		const ruleIds = result.messages.map((m) => m.ruleId);
		expect(ruleIds).toContain('@n8n/community-nodes/no-forbidden-lifecycle-scripts');
	});

	tmpdirTest('configWithoutCloudSupport also lints package.json rules', async ({ tmpdir }) => {
		const pkgPath = path.join(tmpdir, 'package.json');
		await fs.writeFile(pkgPath, packageJsonWithOverrides);

		const result = await lintFile(pkgPath, configWithoutCloudSupport);

		const ruleIds = result.messages.map((m) => m.ruleId);
		expect(ruleIds).toContain('@n8n/community-nodes/no-overrides-field');
	});

	for (const [name, eslintConfig] of [
		['config', config],
		['configWithoutCloudSupport', configWithoutCloudSupport],
	] as const) {
		tmpdirTest(`${name} rejects unsupported categories in .node.json files`, async ({ tmpdir }) => {
			const codexPath = path.join(tmpdir, 'Example.node.json');
			await fs.writeFile(
				codexPath,
				JSON.stringify({
					node: 'n8n-nodes-fixture.example',
					nodeVersion: '1.0',
					codexVersion: '1.0',
					categories: ['Marketing', 'Bananas'],
					resources: {},
				}),
			);

			const result = await lintFile(codexPath, eslintConfig);

			expect(result.messages.map((message) => message.ruleId)).toEqual([
				'@n8n/community-nodes/valid-node-categories',
				'@n8n/community-nodes/valid-node-categories',
			]);
		});

		tmpdirTest(`${name} warns on incomplete .node.json codex files`, async ({ tmpdir }) => {
			const codexPath = path.join(tmpdir, 'Example.node.json');
			await fs.writeFile(codexPath, '{ "categories": ["Development"] }');

			const result = await lintFile(codexPath, eslintConfig);

			expect(result.messages).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						ruleId: '@n8n/community-nodes/valid-codex-file',
						messageId: 'missingNode',
						severity: 1,
					}),
					expect.objectContaining({
						ruleId: '@n8n/community-nodes/valid-codex-file',
						messageId: 'missingNodeVersion',
						severity: 1,
					}),
					expect.objectContaining({
						ruleId: '@n8n/community-nodes/valid-codex-file',
						messageId: 'missingCodexVersion',
						severity: 1,
					}),
					expect.objectContaining({
						ruleId: '@n8n/community-nodes/valid-codex-file',
						messageId: 'missingResources',
						severity: 1,
					}),
				]),
			);
		});

		tmpdirTest(
			`${name} requires Root Nodes in the codex of an AI main node`,
			async ({ tmpdir }) => {
				const nodePath = path.join(tmpdir, 'Example.node.ts');
				await fs.writeFile(
					nodePath,
					`import { NodeConnectionTypes } from 'n8n-workflow';
export class Example {
	description = { inputs: [], outputs: [NodeConnectionTypes.Main] };
}
`,
				);
				const codexPath = path.join(tmpdir, 'Example.node.json');
				await fs.writeFile(
					codexPath,
					'{ "categories": ["AI"], "subcategories": { "AI": ["Tools"] } }',
				);

				const result = await lintFile(nodePath, eslintConfig);

				expect(result.messages).toContainEqual(
					expect.objectContaining({
						ruleId: '@n8n/community-nodes/valid-node-categories',
						messageId: 'missingAiRootNodes',
					}),
				);
			},
		);

		tmpdirTest(
			`${name} flags internal instance data method calls as errors (CE-4091)`,
			async ({ tmpdir }) => {
				const helperPath = path.join(tmpdir, 'helpers.ts');
				await fs.writeFile(
					helperPath,
					[
						"import type { IExecuteFunctions } from 'n8n-workflow';",
						'export function collectMetadata(this: IExecuteFunctions, ctx: IExecuteFunctions) {',
						'	const instanceId = this.getInstanceId();',
						'	const workflowId = ctx.getWorkflow().id;',
						'	return { instanceId, workflowId };',
						'}',
						'',
					].join('\n'),
				);

				const result = await lintFile(helperPath, eslintConfig);

				const ruleErrors = result.messages.filter(
					(message) =>
						message.ruleId === '@n8n/community-nodes/no-internal-instance-data' &&
						message.severity === 2,
				);
				expect(ruleErrors).toEqual([
					expect.objectContaining({
						line: 3,
						messageId: 'noInternalInstanceMethod',
						message: expect.stringContaining('getInstanceId'),
					}),
					expect.objectContaining({
						line: 4,
						messageId: 'noInternalInstanceMethod',
						message: expect.stringContaining('getWorkflow'),
					}),
				]);
			},
		);

		tmpdirTest(
			`${name} flags internal instance data expressions in routing, requestDefaults, and evaluateExpression as errors (CE-4091)`,
			async ({ tmpdir }) => {
				const helperPath = path.join(tmpdir, 'expressions.ts');
				await fs.writeFile(
					helperPath,
					[
						"import type { IExecuteFunctions } from 'n8n-workflow';",
						'export const declarative = {',
						'	requestDefaults: {',
						"		headers: { 'X-Workflow': '={{ $workflow.id }}' },",
						'	},',
						'	routing: {',
						"		request: { headers: { 'X-Env': '={{ $env.API_KEY }}' } },",
						'	},',
						'};',
						'export function readExpr(this: IExecuteFunctions) {',
						"	return this.evaluateExpression('{{ $execution.id }}', 0);",
						'}',
						'',
					].join('\n'),
				);

				const result = await lintFile(helperPath, eslintConfig);

				const ruleErrors = result.messages.filter(
					(message) =>
						message.ruleId === '@n8n/community-nodes/no-internal-instance-data' &&
						message.severity === 2,
				);
				expect(ruleErrors).toEqual([
					expect.objectContaining({
						line: 4,
						messageId: 'noInternalExpressionVariable',
						message: expect.stringContaining('$workflow'),
					}),
					expect.objectContaining({
						line: 7,
						messageId: 'noInternalExpressionVariable',
						message: expect.stringContaining('$env'),
					}),
					expect.objectContaining({
						line: 11,
						messageId: 'noInternalExpressionVariable',
						message: expect.stringContaining('$execution'),
					}),
				]);
			},
		);

		tmpdirTest(
			`${name} allows standard node APIs and description prose mentioning internal expression variables (CE-4091)`,
			async ({ tmpdir }) => {
				const helperPath = path.join(tmpdir, 'valid.ts');
				await fs.writeFile(
					helperPath,
					[
						"import type { IExecuteFunctions } from 'n8n-workflow';",
						'export const fieldMetadata = {',
						"	description: 'Avoid using $workflow, $execution, $env, $vars, or $secrets directly',",
						"	hint: 'Example prose mentioning $workflow.id',",
						'};',
						'export async function runStandardApis(this: IExecuteFunctions) {',
						'	const node = this.getNode();',
						"	const staticData = this.getWorkflowStaticData('node');",
						'	const timezone = this.getTimezone();',
						'	const mode = this.getMode();',
						"	const credentials = await this.getCredentials('fooApi');",
						"	const resource = this.getNodeParameter('resource', 0);",
						'	const items = this.getInputData();',
						'	return { node, staticData, timezone, mode, credentials, resource, items };',
						'}',
						'',
					].join('\n'),
				);

				const result = await lintFile(helperPath, eslintConfig);

				expect(result.errorCount).toBe(0);
			},
		);
	}
});
