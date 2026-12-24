import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentsReservedToolNamesRule } from './agents-reserved-tool-names.rule.js';

describe('AgentsReservedToolNamesRule', () => {
	let rootDir: string;
	const agentsDir = 'packages/cli/src/modules/agents';
	const sdkDir = 'packages/@n8n/agents/src';
	const apiTypesDir = 'packages/@n8n/api-types/src';

	function write(file: string, content: string) {
		const fullPath = path.join(rootDir, file);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	function writeMinimalRegistry(extraEntries: string[] = [], extraImports = '') {
		write(
			`${agentsDir}/tools/built-in-tool-names.ts`,
			`export const GET_ENVIRONMENT_TOOL_NAME = 'get_environment';
export const WEB_SEARCH_TOOL_NAME = 'web_search';
`,
		);
		write(
			`${agentsDir}/tools/reserved-tool-names.ts`,
			`${extraImports}
import { GET_ENVIRONMENT_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from './built-in-tool-names';

const STATIC_RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
	GET_ENVIRONMENT_TOOL_NAME,
	WEB_SEARCH_TOOL_NAME,
	${extraEntries.join(',\n\t')}
]);
`,
		);
	}

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-reserved-tool-names-'));
		write(
			'packages/cli/tsconfig.json',
			JSON.stringify({
				compilerOptions: {
					paths: { '@/*': ['./src/*'] },
				},
			}),
		);
		write(`${sdkDir}/sdk/tool.ts`, 'export class Tool { constructor(public name: string) {} }');
		write(`${sdkDir}/types/sdk/tool.ts`, 'export interface BuiltTool { name: string }');
		write(
			`${sdkDir}/index.ts`,
			"export { Tool } from './sdk/tool';\nexport type { BuiltTool } from './types/sdk/tool';\n",
		);
	});

	afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

	it('passes when built-in tools across CLI and SDK are registered via literals, constants, spreads, and Object.values', () => {
		write(
			`${apiTypesDir}/agents/schema.ts`,
			"export const RESERVED_TOOL_CATALOG_NAMES = new Set(['find_tools', 'call_tool']);",
		);
		write(`${apiTypesDir}/agents/index.ts`, "export * from './schema';");
		write(`${apiTypesDir}/index.ts`, "export * from './agents/index';");
		write(
			`${sdkDir}/workspace/tools/workspace-tools.ts`,
			"export const WORKSPACE_TOOL_NAMES = new Set(['workspace_read_file']);",
		);
		write(
			`${sdkDir}/workspace/tools/read-file.ts`,
			"import { Tool } from '../../sdk/tool';\nexport const createRead = () => new Tool('workspace_read_file');",
		);
		write(
			`${sdkDir}/index.ts`,
			`export { Tool } from './sdk/tool';
export type { BuiltTool } from './types/sdk/tool';
export { WORKSPACE_TOOL_NAMES } from './workspace/tools/workspace-tools';
`,
		);
		write(
			`${agentsDir}/plans/plan.schema.ts`,
			"export const PLAN_TOOL_NAMES = { create: 'create_plan', read: 'read_plan' } as const;",
		);
		writeMinimalRegistry(
			[
				'...RESERVED_TOOL_CATALOG_NAMES',
				'...WORKSPACE_TOOL_NAMES',
				'...Object.values(PLAN_TOOL_NAMES)',
			],
			`import { WORKSPACE_TOOL_NAMES } from '@n8n/agents';
import { RESERVED_TOOL_CATALOG_NAMES } from '@n8n/api-types';
import { PLAN_TOOL_NAMES } from '../plans/plan.schema';`,
		);
		write(
			`${agentsDir}/tools/env.ts`,
			`import { Tool } from '@n8n/agents/tool';
import { GET_ENVIRONMENT_TOOL_NAME } from './built-in-tool-names';
export const makeEnv = () => new Tool(GET_ENVIRONMENT_TOOL_NAME);
`,
		);
		write(
			`${agentsDir}/plans/plan-tools.ts`,
			`import { Tool } from '@n8n/agents/tool';
import { PLAN_TOOL_NAMES } from './plan.schema';
function scopedTool(name: string) { return new Tool(name); }
export const makePlans = () => [scopedTool(PLAN_TOOL_NAMES.create), scopedTool(PLAN_TOOL_NAMES.read)];
`,
		);

		expect(new AgentsReservedToolNamesRule().analyze({ rootDir })).toEqual([]);
	});

	it('flags unreserved string literal and imported constant tool names in CLI agents module', () => {
		writeMinimalRegistry();
		write(
			`${agentsDir}/tools/custom-builtin.ts`,
			`import { Tool } from '@n8n/agents/tool';
const EXTRA_TOOL_NAME = 'missing_const_tool';
export const a = () => new Tool('missing_literal_tool');
export const b = () => new Tool(EXTRA_TOOL_NAME);
`,
		);

		const violations = new AgentsReservedToolNamesRule().analyze({ rootDir });

		expect(violations).toEqual([
			expect.objectContaining({
				line: 3,
				message:
					'Built-in agent tool "missing_literal_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			}),
			expect.objectContaining({
				line: 4,
				message:
					'Built-in agent tool "missing_const_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			}),
		]);
	});

	it('flags aliased and namespace Tool imports from @n8n/agents', () => {
		writeMinimalRegistry();
		write(
			`${agentsDir}/tools/aliased.ts`,
			`import { Tool as AgentTool } from '@n8n/agents/tool';
import * as agentsSdk from '@n8n/agents';
export const a = () => new AgentTool('aliased_tool');
export const b = () => new agentsSdk.Tool('namespaced_tool');
`,
		);

		const violations = new AgentsReservedToolNamesRule().analyze({ rootDir });

		expect(violations).toEqual([
			expect.objectContaining({
				line: 3,
				message:
					'Built-in agent tool "aliased_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			}),
			expect.objectContaining({
				line: 4,
				message:
					'Built-in agent tool "namespaced_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			}),
		]);
	});

	it('flags an unreserved built-in tool added in packages/@n8n/agents/src', () => {
		writeMinimalRegistry();
		write(
			`${sdkDir}/workspace/tools/grep.ts`,
			`import { Tool } from '../../sdk/tool';
export const createGrepTool = () => new Tool('workspace_grep');
`,
		);

		const violations = new AgentsReservedToolNamesRule().analyze({ rootDir });

		expect(violations).toEqual([
			expect.objectContaining({
				file: path.join(rootDir, `${sdkDir}/workspace/tools/grep.ts`),
				line: 2,
				message:
					'Built-in agent tool "workspace_grep" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			}),
		]);
	});

	it('resolves local helper functions, arrow helpers, collection loops, and default-return helpers', () => {
		writeMinimalRegistry();
		write(
			`${agentsDir}/tools/patterns.ts`,
			`import { Tool } from '@n8n/agents/tool';
const LOOP_TOOLS = ['loop_tool_a', 'loop_tool_b'] as const;
const FOR_OF_TOOLS = ['for_of_tool'] as const;
const DEFAULT_DELEGATE = 'default_delegate_tool';

function scoped(name: string) { return new Tool(name); }
const arrowScoped = (name: string) => new Tool(name);
function resolveName(override?: string) {
	if (override === undefined) return DEFAULT_DELEGATE;
	return override;
}
function buildDelegate(name: string) { return new Tool(name); }

export const fromScoped = () => scoped('helper_tool');
export const fromArrow = () => arrowScoped('arrow_helper_tool');
export const fromFlatMap = () => LOOP_TOOLS.flatMap((name) => [new Tool(name)]);
export const fromForOf = () => {
	const out = [];
	for (const name of FOR_OF_TOOLS) out.push(new Tool(name));
	return out;
};
export const fromDelegate = (override?: string) => {
	const toolName = resolveName(override);
	return buildDelegate(toolName);
};
`,
		);

		const violations = new AgentsReservedToolNamesRule().analyze({ rootDir });
		const names = violations.map((v) => v.message);

		expect(names).toEqual([
			'Built-in agent tool "helper_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			'Built-in agent tool "arrow_helper_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			'Built-in agent tool "default_delegate_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			'Built-in agent tool "loop_tool_a" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			'Built-in agent tool "loop_tool_b" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			'Built-in agent tool "for_of_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
		]);
	});

	it('flags unreserved BuiltTool object literals and ignores dynamic BuiltTool wrappers', () => {
		writeMinimalRegistry();
		write(
			`${agentsDir}/json-config/from-json-config.ts`,
			`import type { BuiltTool } from '@n8n/agents';
const UNRESERVED_LITERAL_TOOL = 'unreserved_object_tool';

function makeStatic(): BuiltTool | null {
	return { name: UNRESERVED_LITERAL_TOOL };
}
function makeDynamic(descriptor: { name: string }, existing: BuiltTool): BuiltTool {
	const wrapped: BuiltTool = { ...existing };
	const dynamicTool: BuiltTool = { name: descriptor.name };
	return dynamicTool ?? wrapped;
}
export { makeStatic, makeDynamic };
`,
		);

		const violations = new AgentsReservedToolNamesRule().analyze({ rootDir });

		expect(violations).toEqual([
			expect.objectContaining({
				line: 5,
				message:
					'Built-in agent tool "unreserved_object_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			}),
		]);
	});

	it('flags an exported constant in built-in-tool-names.ts that is missing from reserved-tool-names.ts', () => {
		writeMinimalRegistry();
		write(
			`${agentsDir}/tools/built-in-tool-names.ts`,
			`export const GET_ENVIRONMENT_TOOL_NAME = 'get_environment';
export const WEB_SEARCH_TOOL_NAME = 'web_search';
export const FORGOTTEN_TOOL_NAME = 'forgotten_tool';
`,
		);

		const violations = new AgentsReservedToolNamesRule().analyze({ rootDir });

		expect(violations).toEqual([
			expect.objectContaining({
				file: path.join(rootDir, `${agentsDir}/tools/built-in-tool-names.ts`),
				line: 3,
				message:
					'Built-in agent tool name "forgotten_tool" (FORGOTTEN_TOOL_NAME) is not registered in STATIC_RESERVED_TOOL_NAMES.',
			}),
		]);
	});

	it('ignores test files, builder tools, and Tool classes from unrelated packages', () => {
		writeMinimalRegistry();
		write(
			`${agentsDir}/__tests__/helper.ts`,
			"import { Tool } from '@n8n/agents/tool';\nexport const t = new Tool('test_only_tool');",
		);
		write(
			`${agentsDir}/tools/sample.test.ts`,
			"import { Tool } from '@n8n/agents/tool';\nexport const t = new Tool('unit_test_tool');",
		);
		write(
			`${agentsDir}/builder/builder-tools.ts`,
			"import { Tool } from '@n8n/agents/tool';\nexport const t = new Tool('agent_builder_tool');",
		);
		write(
			`${agentsDir}/tools/other-tool.ts`,
			"import { Tool } from 'unrelated-package';\nexport const t = new Tool('not_an_agent_tool');",
		);

		expect(new AgentsReservedToolNamesRule().analyze({ rootDir })).toEqual([]);
	});

	it('allows unresolvable dynamic names only in allowlisted factories while still checking static names in those files', () => {
		writeMinimalRegistry();
		write(
			`${agentsDir}/tools/node-tool-factory.ts`,
			`import { Tool } from '@n8n/agents/tool';
export const makeUserTool = (sanitizedName: string) => new Tool(sanitizedName);
`,
		);
		write(
			`${agentsDir}/cloud-browser/cloud-browser-tools.ts`,
			`import { Tool } from '@n8n/agents/tool';
export const makeDynamic = (def: { name: string }) => new Tool(def.name);
export const makeStatic = () => new Tool('unreserved_browser_tool');
`,
		);
		write(
			`${agentsDir}/tools/unlisted-dynamic.ts`,
			`import { Tool } from '@n8n/agents/tool';
export const makeUnlisted = (dynamicName: string) => new Tool(dynamicName);
`,
		);

		const violations = new AgentsReservedToolNamesRule().analyze({ rootDir });

		expect(violations).toEqual([
			expect.objectContaining({
				file: path.join(rootDir, `${agentsDir}/cloud-browser/cloud-browser-tools.ts`),
				line: 3,
				message:
					'Built-in agent tool "unreserved_browser_tool" is not registered in STATIC_RESERVED_TOOL_NAMES.',
			}),
			expect.objectContaining({
				file: path.join(rootDir, `${agentsDir}/tools/unlisted-dynamic.ts`),
				line: 2,
				message:
					'Built-in agent tool name cannot be statically verified against STATIC_RESERVED_TOOL_NAMES.',
			}),
		]);
	});

	it('reports a violation when reserved-tool-names.ts is missing and skips repos without agents', () => {
		expect(new AgentsReservedToolNamesRule().analyze({ rootDir })).toEqual([
			expect.objectContaining({
				message: 'Reserved agent tool names registry file is missing.',
			}),
		]);

		const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-reserved-empty-'));
		try {
			expect(new AgentsReservedToolNamesRule().analyze({ rootDir: emptyRoot })).toEqual([]);
		} finally {
			fs.rmSync(emptyRoot, { recursive: true, force: true });
		}
	});
});
