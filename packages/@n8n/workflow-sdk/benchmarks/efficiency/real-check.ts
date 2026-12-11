/**
 * Real-model check of the compact call form.
 *
 *   pnpm exec tsx benchmarks/efficiency/real-check.ts [--model sonnet]
 *
 * Gives a model the SDK guide and the node type definitions that the MCP tools
 * return, asks it for one workflow for each task, and parses and validates the
 * answer. It is not deterministic and it costs model tokens (the `claude` CLI
 * must be signed in). It answers one question the deterministic benchmark
 * cannot: does a model write valid compact code on the first try?
 */
import { execFileSync } from 'node:child_process';
import * as os from 'node:os';

import type { NodeRequest } from './lib/corpus';
import { NODE_DEFINITION_DIRS } from './lib/paths';
import { loadSurfaces } from './lib/surfaces';
import { countTokens } from './lib/tokens';
import { parseWorkflowCodeToBuilder } from '../../src/codegen/parse-workflow-code';
import { validateWorkflow } from '../../src/validation';
import { setSchemaBaseDirs } from '../../src/validation/node-parameter-schema/schema-validator';

interface Task {
	request: string;
	nodes: NodeRequest[];
}

const base = (name: string, extra: Partial<NodeRequest> = {}): NodeRequest => ({
	nodeId: `n8n-nodes-base.${name}`,
	version: '',
	...extra,
});
const langchain = (name: string): NodeRequest => ({
	nodeId: `@n8n/n8n-nodes-langchain.${name}`,
	version: '',
});

const TASKS: Task[] = [
	{
		request:
			'Every weekday at 9:00, fetch the top stories from https://hacker-news.firebaseio.com/v0/topstories.json, keep the first 5 ids, and post them as one message to the Slack channel #news.',
		nodes: [
			base('scheduleTrigger'),
			base('httpRequest'),
			base('limit'),
			base('slack', { resource: 'message', operation: 'post' }),
		],
	},
	{
		request:
			'When a webhook receives a contact form (name, email, message), reply to the sender by Gmail when the message contains the word "pricing", otherwise append the contact to a Google Sheet.',
		nodes: [
			base('webhook'),
			base('if'),
			base('gmail', { resource: 'message', operation: 'send' }),
			base('googleSheets', { resource: 'sheet', operation: 'append' }),
		],
	},
	{
		request:
			'A chat workflow: a chat trigger feeds an AI agent that uses an OpenAI chat model, window buffer memory, and a calculator tool.',
		nodes: [
			langchain('chatTrigger'),
			langchain('agent'),
			langchain('lmChatOpenAi'),
			langchain('memoryBufferWindow'),
			langchain('toolCalculator'),
		],
	},
	{
		request:
			'Route incoming support tickets from a webhook by priority: "urgent" goes to a Slack message in #oncall, "normal" is appended to a Google Sheet, anything else is ignored.',
		nodes: [
			base('webhook'),
			base('switch', { mode: 'rules' }),
			base('slack', { resource: 'message', operation: 'post' }),
			base('googleSheets', { resource: 'sheet', operation: 'append' }),
		],
	},
	{
		request:
			'On manual start, fetch users from https://api.example.com/users and orders from https://api.example.com/orders in parallel, merge them by the field userId, add a field fullName that joins firstName and lastName, and keep only users whose total is above 100.',
		nodes: [
			base('manualTrigger'),
			base('httpRequest'),
			base('merge', { mode: 'combine' }),
			base('set', { mode: 'manual' }),
			base('filter'),
		],
	},
	{
		request:
			'Every hour, get all rows from a Google Sheet of URLs, loop over them one at a time, request each URL, and when a request fails send an email by Gmail with the failing URL.',
		nodes: [
			base('scheduleTrigger'),
			base('googleSheets', { resource: 'sheet', operation: 'read' }),
			base('splitInBatches'),
			base('httpRequest'),
			base('gmail', { resource: 'message', operation: 'send' }),
		],
	},
];

function askModel(prompt: string, model: string): string {
	// Run outside the repository, so that no project instructions enter the context.
	return execFileSync('claude', ['-p', '--model', model], {
		input: prompt,
		cwd: os.tmpdir(),
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'ignore'],
		maxBuffer: 10 * 1024 * 1024,
		timeout: 300_000,
	});
}

function extractCode(answer: string): string {
	const fenced = /```(?:ts|typescript|javascript|js)?\n([\s\S]*?)```/.exec(answer);
	return (fenced ? fenced[1] : answer).trim();
}

async function main(): Promise<void> {
	const modelFlag = process.argv.indexOf('--model');
	const model = modelFlag >= 0 ? process.argv[modelFlag + 1] : 'sonnet';
	setSchemaBaseDirs(NODE_DEFINITION_DIRS);
	const surfaces = await loadSurfaces();

	const onlyFlag = process.argv.indexOf('--task');
	const only = onlyFlag >= 0 ? Number(process.argv[onlyFlag + 1]) - 1 : undefined;
	const showCode = process.argv.includes('--show');

	let firstTryValid = 0;
	for (const [index, task] of TASKS.entries()) {
		if (only !== undefined && only !== index) continue;
		const requests = task.nodes.map(({ version: _version, ...request }) => request);
		const prompt = [
			surfaces.mcp.reference,
			'# Node type definitions',
			surfaces.getNodeTypes(requests as NodeRequest[]),
			'# Task',
			`Write the workflow code for this request. Answer with one \`\`\`ts code block and nothing else.\n\n${task.request}`,
		].join('\n\n');

		const code = extractCode(askModel(prompt, model));
		if (showCode) console.log(code);
		let outcome: string;
		try {
			const builder = parseWorkflowCodeToBuilder(code);
			const builderIssues = builder.validate();
			const json = builder.toJSON();
			const result = validateWorkflow(json);
			const errors = [...builderIssues.errors, ...result.errors];
			if (errors.length === 0) firstTryValid++;
			outcome =
				errors.length === 0
					? `valid, ${json.nodes.length} nodes`
					: `${errors.length} validation errors: ${errors
							.slice(0, 3)
							.map((error) => `[${error.code}] ${error.message}`)
							.join(' | ')}`;
		} catch (error) {
			outcome = `parse error: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`;
		}
		console.log(
			`task ${index + 1}: prompt ${countTokens(prompt)} tokens, code ${countTokens(code)} tokens, ${outcome}`,
		);
	}
	const ran = only === undefined ? TASKS.length : 1;
	console.log(`\nValid on the first try: ${firstTryValid} of ${ran} (model: ${model})`);
}

void main();
