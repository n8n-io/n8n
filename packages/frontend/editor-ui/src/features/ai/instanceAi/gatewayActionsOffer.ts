import type { InstanceAiGatewayActionAttachment, McpRegistryServerResponse } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import type { ArtifactToolCall } from './artifactTurns';

/** A Gateway credits action that the offer shows as a chip. */
export interface GatewayActionChip {
	slug: string;
	nodeTypeName: string;
	title: string;
	/** What the action does, shown on hover. */
	description?: string;
	iconUrl?: string;
	/** Phrases that tell the action fits a workflow, with words joined by `-`. */
	tags: readonly string[];
}

export interface GatewayActionsOffer {
	/** The workflow or Agent that the offered actions would be added to. */
	targetId: string;
	/** The offered actions that the draft does not attach yet. Never empty. */
	chips: GatewayActionChip[];
}

/** The parts of a workflow node that the offer reads. */
export interface GatewayActionsOfferNode {
	type: string;
	name: string;
	parameters?: unknown;
}

export interface GatewayActionsOfferInput {
	isRunSettled: boolean;
	/** The workflow or Agent that the reply built or, under an answer, the latest one in the thread. */
	latestBuildId: string | null;
	/**
	 * Whether the reply to the latest user message built it. Under a reply that
	 * only answers, the built text would match every time, so only the question counts.
	 */
	replyBuilt: boolean;
	lastRunSucceeded: boolean;
	isAiGatewayEnabled: boolean;
	/** `undefined` until the wallet is loaded. */
	balance: number | undefined;
	actions: readonly GatewayActionChip[];
	/** The latest user message: the build request or the question. */
	requestText: string;
	/** The workflow nodes, or an Agent as nodes (`agentToOfferNodes`). `undefined` until loaded. */
	builtNodes: readonly GatewayActionsOfferNode[] | undefined;
	attachedSlugs: readonly string[];
	/** Actions the user picked in the @ menu for this draft. Removing their pill must not offer them. */
	hiddenSlugs: readonly string[];
}

/** The parts of an Agent that the offer reads. */
export interface GatewayActionsOfferAgent {
	name: string;
	config?: {
		mcpServers?: ReadonlyArray<{ name: string; metadata?: { nodeTypeName?: string } | null }>;
	} | null;
}

/** The Agent that an Agent builder call created or changed, read from its result. */
export function agentChangeOf(
	toolCall: ArtifactToolCall,
): { agentId: string; projectId: string } | undefined {
	const { result } = toolCall;
	if (!isRecord(result) || result.configMutated !== true) return undefined;
	const { agentId, projectId } = result;
	if (typeof agentId !== 'string' || typeof projectId !== 'string') return undefined;
	return { agentId, projectId };
}

/**
 * An Agent in the shape the offer reads for a workflow: its config as the text
 * to match, and each MCP server as a node of its type, so an action that the
 * Agent already has is left out.
 */
export function agentToOfferNodes(agent: GatewayActionsOfferAgent): GatewayActionsOfferNode[] {
	return [
		{ type: 'agent', name: agent.name, parameters: agent.config ?? undefined },
		...(agent.config?.mcpServers ?? []).flatMap((server) =>
			server.metadata?.nodeTypeName
				? [{ type: server.metadata.nodeTypeName, name: server.name }]
				: [],
		),
	];
}

/** More chips would turn a suggestion into a catalog. */
const MAX_OFFERED_ACTIONS = 5;

/** The active actions in the MCP registry list, as offer chips. */
export function toGatewayActionChips(
	servers: readonly McpRegistryServerResponse[],
): GatewayActionChip[] {
	return servers
		.filter((server) => server.aiGatewayKind === 'action' && server.status === 'active')
		.map((server) => ({
			slug: server.slug,
			nodeTypeName: server.nodeTypeName,
			title: server.title,
			description: server.description,
			iconUrl: server.icons[0]?.src,
			tags: server.tags ?? [],
		}));
}

/** The attachment that a chosen action adds to the message. */
export function toGatewayActionAttachment(
	action: GatewayActionChip,
): InstanceAiGatewayActionAttachment {
	return {
		type: 'gateway-action',
		slug: action.slug,
		nodeTypeName: action.nodeTypeName,
		title: action.title,
	};
}

/** Lowercase words with one space around each, so a phrase matches whole words only. */
function toWords(text: string): string {
	const words = text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
	return ` ${words} `;
}

/**
 * The actions that have a tag in the text, most matched tags first, catalog
 * order on a tie. Plain word matching on purpose: it costs no model call, and
 * the gateway owns the tags, so a new action needs no change here.
 */
export function matchGatewayActions(
	actions: readonly GatewayActionChip[],
	text: string,
): GatewayActionChip[] {
	const words = toWords(text);
	const scored = actions.map((action) => ({
		action,
		score: action.tags.filter((tag) => {
			const phrase = tag.split('-').join(' ');
			return words.includes(` ${phrase} `) || words.includes(` ${phrase}s `);
		}).length,
	}));
	return scored
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score)
		.map(({ action }) => action);
}

function collectStrings(value: unknown, into: string[]): void {
	if (typeof value === 'string') into.push(value);
	else if (Array.isArray(value)) for (const item of value) collectStrings(item, into);
	else if (typeof value === 'object' && value !== null) {
		for (const item of Object.values(value)) collectStrings(item, into);
	}
}

/** The request and the text of the built nodes: names, prompts, form fields, expressions. */
function buildText(requestText: string, nodes: readonly GatewayActionsOfferNode[]): string {
	const strings = [requestText];
	for (const node of nodes) {
		strings.push(node.name);
		collectStrings(node.parameters, strings);
	}
	return strings.join('\n');
}

/**
 * The offer under the latest reply, or `null`. It needs a workflow whose test
 * run worked and a reply that is over, so it never delays or replaces the
 * answer. It offers only actions that fit, and only while Gateway credits can
 * pay for them.
 */
export function getGatewayActionsOffer(
	input: GatewayActionsOfferInput,
): GatewayActionsOffer | null {
	const targetId = input.latestBuildId;
	if (!input.isRunSettled || !targetId || !input.lastRunSucceeded) return null;
	if (!input.isAiGatewayEnabled || input.balance === undefined || input.balance <= 0) return null;
	if (!input.builtNodes) return null;

	const inWorkflow = new Set(input.builtNodes.map((node) => node.type));
	const hidden = new Set(input.hiddenSlugs);
	const missing = input.actions.filter(
		(action) => !inWorkflow.has(action.nodeTypeName) && !hidden.has(action.slug),
	);
	const text = input.replyBuilt
		? buildText(input.requestText, input.builtNodes)
		: input.requestText;
	const offered = matchGatewayActions(missing, text).slice(0, MAX_OFFERED_ACTIONS);
	if (offered.length === 0) return null;

	const attached = new Set(input.attachedSlugs);
	// The draft already adds every offered action, so the send does what the card would.
	const chips = offered.filter((action) => !attached.has(action.slug));
	return chips.length > 0 ? { targetId, chips } : null;
}

// Attaching one of the dismissed tools should not bring back the remaining tools.
export function isDismissedOffer(
	offer: GatewayActionsOffer,
	dismissed: GatewayActionsOffer | null,
): boolean {
	if (!dismissed || offer.targetId !== dismissed.targetId) return false;
	return offer.chips.every(({ slug }) => dismissed.chips.some((chip) => chip.slug === slug));
}
