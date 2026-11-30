/**
 * PROTOTYPE (Code Mode study). Not for production.
 *
 * A script tool for the instance MCP server. Inside the script, every tool the
 * session can call is a function on `n8n`. A call goes through the same
 * instrumented handler as a direct tool call, so scopes, the read-only guard
 * and telemetry are the same.
 */
import { zodToDraft202012 } from '@n8n/ai-utilities/json-schema';
import { createContext, runInContext } from 'node:vm';
import { z } from 'zod';

import type { ToolDefinition, ToolHandlerResult } from '../mcp.types';

/** `hybrid`: the script tool next to all tools. `only`: the script tool and a tool search, nothing else. */
/**
 * `lean`: no script tool, a shorter default SDK reference.
 * `guided`: the script tool next to all tools, limited to read-only tools, with a build example.
 * `builder`: like `guided`, but scripts can call every tool, with a second example that validates and creates.
 * `plain`: no script tool and no code from the model. The shorter SDK reference, one lookup tool,
 *   and descriptions that tell the client to send the workflow code one time.
 */
export type McpCodeMode = 'hybrid' | 'only' | 'lean' | 'guided' | 'builder' | 'plain';

/** The modes that register the script tool. */
export type McpScriptMode = Exclude<McpCodeMode, 'lean' | 'plain'>;

export const MCP_RUN_SCRIPT_TOOL_NAME = 'run_script';
export const MCP_SEARCH_TOOLS_TOOL_NAME = 'search_tools';

export interface ScriptableTool {
	name: string;
	description: string;
	inputSchema?: z.ZodRawShape;
	outputSchema?: z.ZodRawShape;
	readOnly: boolean;
	call: (args: unknown, extra?: unknown) => Promise<ToolHandlerResult>;
}

const SCRIPT_TIMEOUT_MS = 180_000;
const SYNC_TIMEOUT_MS = 5_000;
const MAX_TOOL_CALLS = 50;
const MAX_RESULT_CHARS = 20_000;
const MAX_LOG_CHARS = 4_000;
const SEARCH_RESULT_LIMIT = 8;

interface ScriptEffects {
	createdWorkflowIds: string[];
	updatedWorkflowIds: string[];
	createdAgentResults: unknown[];
	updatedAgentIds: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(result: ToolHandlerResult): string {
	if (!('content' in result) || !Array.isArray(result.content)) return '';
	return result.content
		.map((item) => (item.type === 'text' ? item.text : ''))
		.filter((text) => text.length > 0)
		.join('\n');
}

/** The value a script gets from a tool call: the structured result, else the parsed text. */
function unwrap(toolName: string, result: ToolHandlerResult): unknown {
	if (!('content' in result)) {
		throw new Error(`${toolName} asked the user for input, which a script cannot answer`);
	}
	const text = textOf(result);
	if (result.isError) throw new Error(`${toolName} failed: ${text.slice(0, 2_000)}`);
	if (result.structuredContent !== undefined) return result.structuredContent;
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return text;
	}
}

function stringify(value: unknown): string {
	if (typeof value === 'string') return value;
	try {
		return JSON.stringify(value, null, 1) ?? String(value);
	} catch {
		return String(value);
	}
}

function createScriptApi(tools: Map<string, ScriptableTool>, extra: unknown) {
	let calls = 0;
	// The eval harness reads these to find what a script created or changed.
	const effects: ScriptEffects = {
		createdWorkflowIds: [],
		updatedWorkflowIds: [],
		createdAgentResults: [],
		updatedAgentIds: [],
	};
	const record = (toolName: string, args: unknown, value: unknown) => {
		const input = isObject(args) ? args : {};
		const output = isObject(value) ? value : {};
		if (toolName === 'create_workflow_from_code' && typeof output.workflowId === 'string') {
			effects.createdWorkflowIds.push(output.workflowId);
		}
		if (
			toolName === 'update_workflow' &&
			typeof input.workflowId === 'string' &&
			output.appliedOperations !== 0
		) {
			effects.updatedWorkflowIds.push(input.workflowId);
		}
		if (toolName === 'create_agent') effects.createdAgentResults.push(value);
		if (toolName === 'mutate_agent' && typeof input.agentId === 'string') {
			effects.updatedAgentIds.push(input.agentId);
		}
	};
	const api: Record<string, (input?: unknown) => Promise<unknown>> = {};
	for (const tool of tools.values()) {
		api[tool.name] = async (input: unknown = {}) => {
			if (++calls > MAX_TOOL_CALLS) {
				throw new Error(`The script made more than ${MAX_TOOL_CALLS} tool calls`);
			}
			const parsed = tool.inputSchema ? z.object(tool.inputSchema).safeParse(input) : undefined;
			if (parsed && !parsed.success) {
				const issues = parsed.error.issues
					.map((issue) => `${issue.path.join('.') || '(input)'}: ${issue.message}`)
					.join('; ');
				throw new Error(`${tool.name}: invalid arguments: ${issues}`);
			}
			const args: unknown = parsed ? parsed.data : input;
			const value = unwrap(tool.name, await tool.call(args, extra));
			record(tool.name, args, value);
			return value;
		};
	}
	return { api, getCalls: () => calls, effects };
}

async function runScript(tools: Map<string, ScriptableTool>, code: string, extra: unknown) {
	const { api, getCalls, effects } = createScriptApi(tools, extra);
	const logs: string[] = [];
	const log = (...values: unknown[]) => {
		logs.push(values.map(stringify).join(' '));
	};
	const logText = () => ({
		...(logs.length > 0 ? { logs: logs.join('\n').slice(0, MAX_LOG_CHARS) } : {}),
		...Object.fromEntries(Object.entries(effects).filter(([, list]) => list.length > 0)),
	});

	// ponytail: `node:vm` is NOT a security boundary (host objects reach the host
	// realm) and a synchronous loop after the first `await` cannot be stopped.
	// Eval instances only. Move to the task runner before any real use.
	const sandbox = createContext({ n8n: api, console: { log } });
	let timer: NodeJS.Timeout | undefined;
	try {
		const run: unknown = runInContext(`(async () => {\n${code}\n})()`, sandbox, {
			timeout: SYNC_TIMEOUT_MS,
		});
		const value = await Promise.race([
			run,
			new Promise((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`The script ran longer than ${SCRIPT_TIMEOUT_MS / 1000} s`)),
					SCRIPT_TIMEOUT_MS,
				);
			}),
		]);
		const text =
			value === undefined
				? 'undefined (the script returned nothing: end it with `return`)'
				: stringify(value);
		const truncated = text.length > MAX_RESULT_CHARS;
		return {
			isError: false,
			output: {
				result: truncated ? text.slice(0, MAX_RESULT_CHARS) : text,
				...(truncated
					? {
							truncated: `Result cut at ${MAX_RESULT_CHARS} of ${text.length} characters. Return less: filter, count or summarize in the script.`,
						}
					: {}),
				...logText(),
				toolCalls: getCalls(),
			},
		};
	} catch (error) {
		return {
			isError: true,
			output: {
				error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
				...logText(),
				toolCalls: getCalls(),
			},
		};
	} finally {
		clearTimeout(timer);
	}
}

function firstSentence(text: string, max = 220): string {
	const line = text.split('\n')[0] ?? '';
	const end = line.indexOf('. ');
	const sentence = end > 0 ? line.slice(0, end + 1) : line;
	return sentence.length > max ? `${sentence.slice(0, max)}…` : sentence;
}

function jsonSchemaOf(shape: z.ZodRawShape | undefined): unknown {
	return shape ? zodToDraft202012(z.object(shape), { $refStrategy: 'none' }) : undefined;
}

function searchTools(tools: Map<string, ScriptableTool>, query: string): ScriptableTool[] {
	const terms = query
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((term) => term.length > 1);
	return [...tools.values()]
		.map((tool) => {
			const name = tool.name.toLowerCase();
			const description = tool.description.toLowerCase();
			const score = terms.reduce(
				(sum, term) => sum + (name.includes(term) ? 3 : 0) + (description.includes(term) ? 1 : 0),
				0,
			);
			return { tool, score };
		})
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, SEARCH_RESULT_LIMIT)
		.map((entry) => entry.tool);
}

const SCRIPT_RULES =
	'`code` is the body of an async function: use `await` and end with `return`. ' +
	'The only globals are `n8n` and `console.log`. No `require`, no `fetch`. ' +
	`Limits: ${SCRIPT_TIMEOUT_MS / 1000} s, ${MAX_TOOL_CALLS} tool calls, ${MAX_RESULT_CHARS} characters of result.`;

const scriptInputSchema = {
	code: z
		.string()
		.min(1)
		.describe(
			'Body of an async JavaScript function. Call tools with `await n8n.<tool_name>(args)` and end with `return`.',
		),
} satisfies z.ZodRawShape;

const searchInputSchema = {
	query: z.string().optional().describe('Words to look for in tool names and descriptions'),
	names: z
		.array(z.string())
		.optional()
		.describe(
			'Exact tool names. Returns the full description and the input and output schema of each.',
		),
} satisfies z.ZodRawShape;

/** Builds the script tool, and in `only` mode the tool search that replaces the tool list. */
export function createScriptTools(
	allTools: Map<string, ScriptableTool>,
	mode: McpScriptMode,
): Array<ToolDefinition<z.ZodRawShape>> {
	// `guided` scripts can only read. Every change stays a direct, visible tool call.
	const tools =
		mode === 'guided' ? new Map([...allTools].filter(([, tool]) => tool.readOnly)) : allTools;
	const names = [...tools.keys()].sort();

	const hybridDescription =
		'Run JavaScript on the n8n server. Inside the script, each tool of this server is an ' +
		'async function on `n8n`: `await n8n.<tool_name>(args)` takes the same arguments as the ' +
		'tool and returns its result as an object. A failed tool call throws. Only the value the ' +
		'script returns comes back to you, so a script can call several tools, loop, filter and ' +
		`aggregate, and return a small result.\n\n${SCRIPT_RULES}`;

	const guidedDescription =
		'Run JavaScript on the n8n server to read and look things up. Inside the script, each ' +
		'read-only tool of this server is an async function on `n8n`: `await n8n.<tool_name>(args)` ' +
		'takes the same arguments as the tool and returns its result as an object. A failed tool ' +
		'call throws. Only the value the script returns comes back to you. Tools that change ' +
		'something (create, update, publish, run) are not available in scripts: call them directly.\n\n' +
		'Use one script for the lookups of a task and return only the parts you need. Example, ' +
		'the lookups before a workflow build:\n' +
		'```js\n' +
		"const ref = await n8n.get_workflow_sdk_reference({ section: 'patterns' });\n" +
		"const found = await n8n.search_nodes({ queries: ['webhook', 'if', 'http request'] });\n" +
		'const types = await n8n.get_node_types({\n' +
		"  nodeIds: [{ nodeId: 'n8n-nodes-base.webhook' }, { nodeId: 'n8n-nodes-base.if' }],\n" +
		'});\n' +
		'return { ref, found, types };\n' +
		'```\n' +
		'Example, an answer from run data: load the items, filter or count them in the script, and ' +
		`return the matching rows only.\n\n${SCRIPT_RULES}`;

	const builderDescription =
		'Run JavaScript on the n8n server. Inside the script, each tool of this server is an ' +
		'async function on `n8n`: `await n8n.<tool_name>(args)` takes the same arguments as the ' +
		'tool and returns its result as an object. A failed tool call throws. Only the value the ' +
		'script returns comes back to you.\n\n' +
		'Use one script for steps that belong together, and return only the parts you need. ' +
		'Example, the lookups before a workflow build:\n' +
		'```js\n' +
		"const ref = await n8n.get_workflow_sdk_reference({ section: 'patterns' });\n" +
		"const found = await n8n.search_nodes({ queries: ['webhook', 'if', 'http request'] });\n" +
		'const types = await n8n.get_node_types({\n' +
		"  nodeIds: [{ nodeId: 'n8n-nodes-base.webhook' }, { nodeId: 'n8n-nodes-base.if' }],\n" +
		'});\n' +
		'return { ref, found, types };\n' +
		'```\n' +
		'Example, validate the workflow code and create the workflow only when it is valid, so ' +
		'you write the code one time:\n' +
		'```js\n' +
		'const code = `...the full workflow SDK code...`;\n' +
		'const check = await n8n.validate_workflow({ code });\n' +
		'if (!check.valid) return check;\n' +
		"const created = await n8n.create_workflow_from_code({ code, description: 'What the workflow does' });\n" +
		'return { warnings: check.warnings, workflowId: created.workflowId, url: created.url };\n' +
		'```\n' +
		`${SCRIPT_RULES}`;

	const onlyDescription =
		'Run JavaScript on the n8n server. This server exposes its tools only inside scripts: ' +
		'each tool is an async function on `n8n`. `await n8n.<tool_name>(args)` returns the tool ' +
		'result as an object, and a failed tool call throws. Only the value the script returns ' +
		`comes back to you. Look up a tool's arguments with ${MCP_SEARCH_TOOLS_TOOL_NAME} before ` +
		`you call it.\n\n${SCRIPT_RULES}\n\nTools: ${names.join(', ')}`;

	const runScriptTool: ToolDefinition<typeof scriptInputSchema> = {
		name: MCP_RUN_SCRIPT_TOOL_NAME,
		config: {
			description:
				mode === 'only'
					? onlyDescription
					: mode === 'guided'
						? guidedDescription
						: mode === 'builder'
							? builderDescription
							: hybridDescription,
			inputSchema: scriptInputSchema,
			annotations: { title: 'Run script', readOnlyHint: false, openWorldHint: true },
		},
		handler: async ({ code }, extra) => {
			const { isError, output } = await runScript(tools, code, extra);
			return { isError, content: [{ type: 'text', text: stringify(output) }] };
		},
	};
	if (mode !== 'only') return [runScriptTool as ToolDefinition<z.ZodRawShape>];

	const searchToolsTool: ToolDefinition<typeof searchInputSchema> = {
		name: MCP_SEARCH_TOOLS_TOOL_NAME,
		config: {
			description:
				`Find the tools that ${MCP_RUN_SCRIPT_TOOL_NAME} scripts can call. With \`names\`: the full ` +
				'description and the input and output schema of those tools. With `query`: the best ' +
				'matches, each with a short description and its argument names. With neither: all tools.',
			inputSchema: searchInputSchema,
			annotations: { title: 'Search tools', readOnlyHint: true },
		},
		handler: async ({ query, names: wanted }) => {
			let output: unknown;
			if (wanted && wanted.length > 0) {
				output = wanted.map((name) => {
					const tool = tools.get(name);
					return tool
						? {
								name,
								description: tool.description,
								input: jsonSchemaOf(tool.inputSchema),
								output: jsonSchemaOf(tool.outputSchema),
							}
						: { name, error: 'No tool has this name' };
				});
			} else {
				const found = query ? searchTools(tools, query) : [...tools.values()];
				output = found.map((tool) => ({
					name: tool.name,
					description: firstSentence(tool.description),
					arguments: Object.keys(tool.inputSchema ?? {}),
				}));
			}
			return { content: [{ type: 'text', text: stringify(output) }] };
		},
	};
	return [
		searchToolsTool as ToolDefinition<z.ZodRawShape>,
		runScriptTool as ToolDefinition<z.ZodRawShape>,
	];
}
