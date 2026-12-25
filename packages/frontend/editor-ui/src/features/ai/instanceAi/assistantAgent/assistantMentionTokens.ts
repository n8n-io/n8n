import type {
	InstanceAiAttachment,
	InstanceAiNodesAttachment,
	InstanceAiResourceAttachment,
} from '@n8n/api-types';
import {
	formatChatResourceHref,
	formatChatToken,
	listChatTokens,
	parseChatResourceHref,
	type ChatToken,
} from '@n8n/utils/chat-tokens';

import type {
	AssistantMentionItem,
	AssistantMentionKind,
} from '@/features/ai/assistant-at-mentions/assistantAtMentions.types';
import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';
import { gatewayActionTarget } from '@/features/ai/shared/utils/chatResourceTokens';
import { mergeNodeSets } from '@/features/ai/instanceAi/utils/buildNodesAttachment';

/**
 * Inline mentions in the Assistant agent composer. A pick stays in the message
 * text as a token, `[@Orders](n8n-resource://workflow/abc)`. The token keeps the
 * position of the mention for the agent, and the sent message shows it in place.
 * The structured attachment of each mention still goes in the client context,
 * so the agent also gets the details that the token does not carry.
 */

const GATEWAY_ACTION_TARGET = 'gateway-action';

/** A picked mention: its kind and what the message sends. */
export interface PickedMention {
	item: { kind: AssistantMentionKind };
	attachment: InstanceAiResourceAttachment;
}

/** The token target of a picked item. */
export function mentionHref(item: AssistantMentionItem): string {
	if (item.kind === 'agent') return formatChatResourceHref('agent', item.entityId);
	if (item.kind === 'workflow') return formatChatResourceHref('workflow', item.workflowId);
	return formatChatResourceHref(item.kind, item.workflowId, item.entityId);
}

/** The token that a pick puts in the text. */
export function mentionToken(item: AssistantMentionItem): ChatToken {
	return { label: item.label, href: mentionHref(item) };
}

/** The token that a picked Gateway credits action puts in the text. */
export function gatewayActionToken(action: GatewayActionChip): ChatToken {
	return {
		label: action.title,
		href: formatChatResourceHref(GATEWAY_ACTION_TARGET, action.slug),
	};
}

/**
 * The text with each mention of a project resource as plain `@label` words.
 * A Gateway credits action belongs to no project, so its token stays.
 */
export function withoutProjectMentions(text: string): string {
	return listChatTokens(text)
		.filter(({ href }) => parseChatResourceHref(href)?.kind !== GATEWAY_ACTION_TARGET)
		.reduce(
			(result, token) => result.replace(formatChatToken(token), () => `@${token.label}`),
			text,
		);
}

/** The distinct token targets of a text, in order. */
export function mentionHrefsOf(text: string): string[] {
	return [...new Set(listChatTokens(text).map(({ href }) => href))];
}

/**
 * The mention of a token that the picker did not stage, for example a pasted
 * one. Only a workflow or an action can be rebuilt from its target.
 */
function mentionFromToken(token: ChatToken): PickedMention | undefined {
	const action = gatewayActionTarget(token.href);
	if (action) {
		return {
			item: { kind: 'gateway_action' },
			attachment: { type: 'gateway-action', ...action, title: token.label },
		};
	}
	const target = parseChatResourceHref(token.href);
	if (target?.kind !== 'workflow' || target.ids.length !== 1) return undefined;
	return {
		item: { kind: 'workflow' },
		attachment: { type: 'workflow', id: target.ids[0], name: token.label },
	};
}

/** The distinct mentions that a text sends, in order. */
export function mentionsOf(
	text: string,
	picked: ReadonlyMap<string, PickedMention>,
): PickedMention[] {
	const mentions = new Map<string, PickedMention>();
	for (const token of listChatTokens(text)) {
		const mention = picked.get(token.href) ?? mentionFromToken(token);
		if (mention && !mentions.has(token.href)) mentions.set(token.href, mention);
	}
	return [...mentions.values()];
}

/**
 * The resource attachments for the tokens of a text, one for each resource.
 * Node and group mentions of one workflow join one nodes attachment.
 */
export function mentionAttachmentsOf(
	text: string,
	picked: ReadonlyMap<string, PickedMention>,
): InstanceAiResourceAttachment[] {
	const attachments: InstanceAiResourceAttachment[] = [];
	const nodesByWorkflow = new Map<string, InstanceAiNodesAttachment>();
	for (const { attachment } of mentionsOf(text, picked)) {
		if (attachment.type !== 'nodes') {
			attachments.push(attachment);
			continue;
		}
		const existing = nodesByWorkflow.get(attachment.workflowId);
		if (existing) {
			existing.sets = mergeNodeSets(existing.sets, attachment.sets);
			continue;
		}
		const copy: InstanceAiNodesAttachment = { ...attachment, sets: [...attachment.sets] };
		nodesByWorkflow.set(attachment.workflowId, copy);
		attachments.push(copy);
	}
	return attachments;
}

function resourceKey(attachment: InstanceAiAttachment): string | undefined {
	if (attachment.type === 'workflow' || attachment.type === 'agent') {
		return `${attachment.type}:${attachment.id}`;
	}
	// Only the same nodes are the same resource: other nodes of the workflow still go.
	if (attachment.type === 'nodes') {
		const sets = attachment.sets.map(
			(set) => set.canvasGroupId ?? set.nodes.map((node) => node.id).join(','),
		);
		return `nodes:${attachment.workflowId}:${sets.sort().join('|')}`;
	}
	if (attachment.type === 'gateway-action') return `${attachment.type}:${attachment.slug}`;
	return undefined;
}

/**
 * The attachments whose resource is not in `existing`. The empty view sends the
 * attachments of its mentions with the message, so the thread view must not add them again.
 */
export function withoutAttachedResources(
	attachments: readonly InstanceAiResourceAttachment[],
	existing: readonly InstanceAiAttachment[],
): InstanceAiResourceAttachment[] {
	const keys = new Set(existing.map(resourceKey));
	return attachments.filter((attachment) => !keys.has(resourceKey(attachment)));
}

/**
 * True when the tokens in the text show all of the attachment. A nodes
 * attachment can also hold nodes that a composer chip added, so each of its
 * sets must have a token: its group, or each of its nodes.
 */
export function isMentionedInline(attachment: InstanceAiResourceAttachment, text: string): boolean {
	const targets = new Set<string>();
	for (const { href } of listChatTokens(text)) {
		const target = parseChatResourceHref(href);
		if (target) targets.add(`${target.kind}:${target.ids.join('/')}`);
	}
	if (attachment.type === 'workflow' || attachment.type === 'agent') {
		return targets.has(`${attachment.type}:${attachment.id}`);
	}
	if (attachment.type === 'gateway-action') {
		return targets.has(`${GATEWAY_ACTION_TARGET}:${attachment.slug}`);
	}
	if (attachment.type !== 'nodes') return false;
	const { workflowId } = attachment;
	return attachment.sets.every((set) =>
		set.canvasGroupId
			? targets.has(`group:${workflowId}/${set.canvasGroupId}`)
			: set.nodes.every((node) => targets.has(`node:${workflowId}/${node.id}`)),
	);
}
