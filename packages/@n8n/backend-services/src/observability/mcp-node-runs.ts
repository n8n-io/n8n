import { redactText } from '@n8n/utils/redaction/redact-text';

/** One run of a node, without its input and output data. */
export interface McpNodeRun {
	nodeName: string;
	nodeType: string;
	/** The position among the runs of the same node, because a loop runs a node many times. */
	runIndex: number;
	startedAt: number;
	durationMs: number;
	error?: { type: string; message: string };
}

export const MAX_NODE_RUN_SPANS = 200;

/** The slowest node runs that keep a span, also when more node runs failed than the limit. */
const RESERVED_SLOWEST = 20;

const ERROR_MESSAGE_MAX_LENGTH = 1000;

/** Keeps the slowest and the failed node runs, in the order in which they ran. */
export function selectNodeRuns(nodeRuns: McpNodeRun[]): McpNodeRun[] {
	if (nodeRuns.length <= MAX_NODE_RUN_SPANS) return nodeRuns;

	const slowestFirst = [...nodeRuns].sort((a, b) => b.durationMs - a.durationMs);
	const others = slowestFirst.splice(RESERVED_SLOWEST);
	return [
		...slowestFirst,
		...others.filter(({ error }) => error),
		...others.filter(({ error }) => !error),
	]
		.slice(0, MAX_NODE_RUN_SPANS)
		.sort((a, b) => a.startedAt - b.startedAt);
}

export function toErrorMessageAttribute(message: string): string {
	const { text } = redactText(message, { secrets: true, detect: ['email', 'url'] });
	return text.slice(0, ERROR_MESSAGE_MAX_LENGTH);
}
