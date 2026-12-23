/**
 * Experiment cleanup (P-GROX-1816 automation mining).
 *
 * `read_node` runs one node like `execute_node`, but only a read operation of a node
 * whose name reads (`read-node-operations.ts`). Automation mining reads the user's tools with it,
 * and the inline helpers of a mining run get it instead of `execute_node`, so a helper
 * cannot post, send, update or delete, whatever its task says.
 */
import { Tool } from '@n8n/agents';
import { z } from 'zod';

import { sanitizeInputSchema } from '../agent/sanitize-mcp-schemas';
import type { InstanceAiContext } from '../types';
import {
	READ_NODE_BLOCKED_TYPES,
	READ_NODE_PACKAGE_PREFIX,
	READ_OPERATION_NAMES,
} from './read-node-operations';
import { checkListOnly, slimItemFor } from './read-node-slim';
import { DOMAIN_TOOL_IDS } from './tool-ids';

/**
 * Why a node run is not a read, or `undefined` when it is. The rule is in
 * `read-node-operations.ts`: a node of n8n's own package, not blocked, with an
 * operation whose name reads. A missing operation is refused, never left to the
 * node's default, which often writes (Slack posts a message, Gmail sends one).
 */
export function checkReadOnlyNodeRun(
	nodeType: string,
	parameters: Record<string, unknown>,
): string | undefined {
	if (!nodeType.startsWith(READ_NODE_PACKAGE_PREFIX)) {
		return "read_node runs only n8n's own nodes (n8n-nodes-base), not community or AI nodes.";
	}
	if (READ_NODE_BLOCKED_TYPES.has(nodeType)) {
		return `read_node never runs ${nodeType}: it can send requests, run code or queries, or start workflows.`;
	}
	const { resource, operation } = parameters;
	if (typeof operation !== 'string' || (resource !== undefined && typeof resource !== 'string')) {
		return 'Set `operation` (and `resource` when the node has one) in the parameters: the defaults of many nodes write.';
	}
	if (!READ_OPERATION_NAMES.has(operation)) {
		return `${operation} is not a read operation. read_node runs only: ${[...READ_OPERATION_NAMES].join(', ')}.`;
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
	listOnly: z
		.boolean()
		.optional()
		.describe(
			'Count without text. Slack channel history and message search: ts, thread, reply count, user or bot, and the channel for a search. Gmail thread lists: thread IDs only, no preview (the search query sets the window). Google Calendar event lists: title, start and series, no description. Use it before the read screen of automation mining',
		),
	timeoutMs: z
		.number()
		.int()
		.positive()
		.max(600_000)
		.optional()
		.describe('Max wait time in milliseconds (default 30000)'),
});

const READ_NODE_DESCRIPTION =
	"Run one read operation of an n8n node (Slack, Gmail, Notion, Google Drive, Google Docs, Linear or another app) with the user's credential and return the items. " +
	'Only operations with a read name run (get, getAll, list, search, read, history, replies and a few more); ' +
	'HTTP Request, Code, database and community nodes never run. Set `operation` (and `resource`) explicitly. ' +
	'Slack message reads (channel history and replies, message search) return slim messages: ts, thread_ts, user or bot, text, reply counts, file names. ' +
	'Set `listOnly` on Slack history or search, Gmail thread lists or Calendar event lists to count without the text. ' +
	'Slack time filters (`oldest`, `latest`) take ISO dates such as 2026-12-14T00:00:00Z, never Unix timestamps. ' +
	"Read the node with `get_node_types` first. Use it to read the user's tools for " +
	'automation mining; it never posts, sends, updates or deletes.';

/** The output limit of a read, in characters: a 30-day read needs more than the usual 5,000. */
export const READ_NODE_OUTPUT_MAX_CHARS = 50_000;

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
			const call = { nodeType: input.type, resource, operation, listOnly: input.listOnly === true };
			const refusal =
				checkReadOnlyNodeRun(input.type, input.config.parameters) ??
				(input.listOnly ? checkListOnly(input.type, input.config.parameters) : undefined);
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
			const slimItem = slimItemFor(input.type, input.config.parameters, input.listOnly);
			const result = await executeNodeService.execute({
				type: input.type,
				version: input.version,
				config: input.config,
				timeoutMs: input.timeoutMs,
				minOutputChars: READ_NODE_OUTPUT_MAX_CHARS,
				...(slimItem ? { slimItem } : {}),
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
