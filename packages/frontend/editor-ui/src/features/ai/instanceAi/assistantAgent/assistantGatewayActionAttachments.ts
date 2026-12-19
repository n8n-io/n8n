import type { InstanceAiGatewayActionAttachment } from '@n8n/api-types';

import type { AgentChatComposerAttachment } from '@/features/agents/utils/composer-attachments';
import {
	toGatewayActionAttachment,
	type GatewayActionChip,
} from '@/features/ai/instanceAi/gatewayActionsOffer';

import { readChipAttachments, type StagedChip } from './assistantMentionAttachments';

/** One chip for each action, so a second pick of the same action replaces the first. */
export function toGatewayActionComposerAttachment(
	action: GatewayActionChip,
): AgentChatComposerAttachment {
	return {
		// Drawn by the host as the same pill as in the sent message, not as a file card.
		chip: {
			id: `gateway-action:${action.slug}`,
			label: action.title,
			icon: 'wallet',
			hostRendered: true,
		},
		clientContextPatch: { attachments: [toGatewayActionAttachment(action)] },
	};
}

/** The actions that the composer chips add to the next message, with the id of their chip. */
export function stagedGatewayActions(
	staged: readonly StagedChip[],
): Array<{ id: string; attachment: InstanceAiGatewayActionAttachment }> {
	return staged.flatMap((item) =>
		readChipAttachments(item).flatMap((attachment) =>
			attachment.type === 'gateway-action' ? [{ id: item.chip.id, attachment }] : [],
		),
	);
}
