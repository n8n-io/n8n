/**
 * Experiment cleanup (P-GROX-1816 automation mining).
 *
 * `read_node` runs one node like `execute_node`, but only a read operation of a node
 * on a fixed list. Automation mining reads the user's Slack, Gmail and Notion with it,
 * and the inline helpers of a mining run get it instead of `execute_node`, so a helper
 * cannot post, send, update or delete, whatever its task says.
 */
import { Tool } from '@n8n/agents';
import { z } from 'zod';

import { sanitizeInputSchema } from '../agent/sanitize-mcp-schemas';
import type { InstanceAiContext } from '../types';
import { DOMAIN_TOOL_IDS } from './tool-ids';

const SLACK = 'n8n-nodes-base.slack';
const GMAIL = 'n8n-nodes-base.gmail';
const NOTION = 'n8n-nodes-base.notion';
const HTTP_REQUEST = 'n8n-nodes-base.httpRequest';

/**
 * The read operations, by node type and resource. Each node's default resource and
 * operation is a write (Slack posts a message, Gmail sends one), so a run must name
 * both: a missing one is refused, never filled with the default.
 */
export const READ_NODE_OPERATIONS: Readonly<
	Record<string, Readonly<Record<string, readonly string[]>>>
> = {
	[SLACK]: {
		channel: ['get', 'getAll', 'history', 'replies', 'member'],
		message: ['search', 'getPermalink'],
		user: ['info', 'getAll', 'getProfile', 'getPresence'],
	},
	[GMAIL]: {
		message: ['get', 'getAll'],
		thread: ['get', 'getAll'],
		label: ['get', 'getAll'],
	},
	[NOTION]: {
		database: ['get', 'getAll', 'search'],
		databasePage: ['get', 'getAll'],
		page: ['get', 'search'],
		block: ['getAll'],
		user: ['get', 'getAll'],
	},
};

/** The only hosts an HTTP Request read may call: the Gmail API, for headers the Gmail node drops. */
export const READ_NODE_HTTP_HOSTS: readonly string[] = [
	'gmail.googleapis.com',
	'www.googleapis.com',
];

/** Why a node run is not a read on the list, or `undefined` when it is. */
export function checkReadOnlyNodeRun(
	nodeType: string,
	parameters: Record<string, unknown>,
): string | undefined {
	if (nodeType === HTTP_REQUEST) return checkReadOnlyHttpRequest(parameters);

	const resources = READ_NODE_OPERATIONS[nodeType];
	if (!resources) {
		return `read_node runs only ${[...Object.keys(READ_NODE_OPERATIONS), HTTP_REQUEST].join(', ')}.`;
	}
	const { resource, operation } = parameters;
	if (typeof resource !== 'string' || typeof operation !== 'string') {
		return 'Set both `resource` and `operation` in the parameters: the defaults of this node write.';
	}
	const operations = resources[resource];
	if (!operations?.includes(operation)) {
		const allowed = Object.entries(resources)
			.map(([name, ops]) => `${name}: ${ops.join(', ')}`)
			.join('; ');
		return `${resource} ${operation} is not a read operation read_node allows. Allowed: ${allowed}.`;
	}
	return undefined;
}

function checkReadOnlyHttpRequest(parameters: Record<string, unknown>): string | undefined {
	const method = parameters.method ?? 'GET';
	if (method !== 'GET') return 'read_node sends only GET requests.';
	const { url } = parameters;
	if (typeof url !== 'string') return 'Set `url` to a fixed Gmail API URL.';
	let host: string;
	try {
		host = new URL(url).host;
	} catch {
		// An expression or a relative URL cannot be checked before the run.
		return 'Set `url` to a full, fixed Gmail API URL, without expressions.';
	}
	if (!READ_NODE_HTTP_HOSTS.includes(host)) {
		return `read_node calls only ${READ_NODE_HTTP_HOSTS.join(', ')}.`;
	}
	return undefined;
}

const readNodeInputSchema = z.object({
	type: z.string().min(1).describe('Node type ID, e.g. "n8n-nodes-base.slack"'),
	version: z.number().describe('Node version, e.g. 2.3'),
	config: z
		.object({
			parameters: z
				.record(z.string(), z.unknown())
				.describe('Node parameters, including `resource` and `operation`'),
			credentials: z
				.record(z.string(), z.object({ id: z.string().nullable(), name: z.string() }))
				.optional()
				.describe(
					'Credential references by credential type, e.g. { slackOAuth2Api: { id, name } }',
				),
		})
		.describe('Node config, same shape as for execute_node'),
	timeoutMs: z
		.number()
		.int()
		.positive()
		.max(600_000)
		.optional()
		.describe('Max wait time in milliseconds (default 30000)'),
});

const READ_NODE_DESCRIPTION =
	"Run one read operation of the Slack, Gmail or Notion node with the user's credential and return the items, " +
	'or a GET to the Gmail API with the HTTP Request node. Only reads on a fixed list run: channel history and ' +
	'replies, message search, Gmail messages and threads, Notion pages, databases and blocks. Set `resource` and ' +
	"`operation` explicitly. Read the node with `get_node_types` first. Use it to read the user's tools for " +
	'automation mining; it never posts, sends, updates or deletes.';

/** The read totals of one turn, counted by the tool, never by the model. */
export interface ReadNodeTotals {
	reads: number;
	refused: number;
	failed: number;
	cutOff: number;
	charactersShown: number;
}

const LOG_PREFIX = '[automation-mining] read_node';

export function createReadNodeTool(context: InstanceAiContext) {
	// One tool per turn, shared by the turn's inline helpers, so these are the turn's totals.
	const totals: ReadNodeTotals = { reads: 0, refused: 0, failed: 0, cutOff: 0, charactersShown: 0 };

	return new Tool(DOMAIN_TOOL_IDS.READ_NODE)
		.description(READ_NODE_DESCRIPTION)
		.input(sanitizeInputSchema(readNodeInputSchema))
		.handler(async (rawInput: z.infer<typeof readNodeInputSchema>) => {
			const { executeNodeService } = context;
			if (!executeNodeService) {
				return { status: 'error' as const, error: { message: 'Node runs are not available' } };
			}
			const parsed = readNodeInputSchema.safeParse(rawInput);
			if (!parsed.success) {
				return {
					status: 'error' as const,
					error: {
						message: parsed.error.issues
							.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
							.join('; '),
					},
				};
			}
			const input = parsed.data;
			if (context.permissions?.executeNode === 'blocked') {
				return { status: 'error' as const, denied: true, reason: 'Action blocked by admin' };
			}
			const { resource, operation } = input.config.parameters;
			const call = { nodeType: input.type, resource, operation };
			const refusal = checkReadOnlyNodeRun(input.type, input.config.parameters);
			if (refusal) {
				totals.refused++;
				context.logger.warn(`${LOG_PREFIX} refused`, { ...call, refusal, totals: { ...totals } });
				return {
					status: 'error' as const,
					denied: true,
					reason: refusal,
					readTotals: { ...totals },
				};
			}
			// A read on the list needs no approval card: the user chose the sources when the
			// mining run asked, and an inline helper cannot show a card.
			const startedAt = Date.now();
			const result = await executeNodeService.execute({
				type: input.type,
				version: input.version,
				config: input.config,
				timeoutMs: input.timeoutMs,
			});
			totals.reads++;
			const success = result.status === 'success' ? result : undefined;
			const truncated = success && 'truncated' in success ? success.truncated : undefined;
			const charactersShown = typeof success?.output === 'string' ? success.output.length : 0;
			totals.charactersShown += charactersShown;
			if (!success) totals.failed++;
			if (truncated) totals.cutOff++;
			context.logger.info(LOG_PREFIX, {
				...call,
				status: result.status,
				charactersShown,
				...(truncated
					? { shownItems: truncated.shownItems, totalItems: truncated.totalItems }
					: {}),
				durationMs: Date.now() - startedAt,
				totals: { ...totals },
			});
			return { ...result, readTotals: { ...totals } };
		})
		.build();
}
