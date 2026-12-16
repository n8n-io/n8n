import { computed, shallowRef, type ComputedRef } from 'vue';
import { useI18n } from '@n8n/i18n';
import type { InstanceAiGatewayActionAttachment } from '@n8n/api-types';
import {
	isDismissedOffer,
	toGatewayActionAttachment,
	type GatewayActionsOffer,
} from '@/features/ai/instanceAi/gatewayActionsOffer';

export function useGatewayActionsCard(
	offer: ComputedRef<(GatewayActionsOffer & { targetType: 'agent' | 'workflow' }) | null>,
	send: (text: string, attachments: InstanceAiGatewayActionAttachment[]) => Promise<boolean>,
) {
	const i18n = useI18n();
	const dismissed = shallowRef<GatewayActionsOffer | null>(null);
	const active = computed(() => {
		const current = offer.value;
		return current && !isDismissedOffer(current, dismissed.value) ? current : null;
	});

	function dismiss() {
		if (active.value) dismissed.value = active.value;
	}

	async function addAll() {
		const current = active.value;
		if (!current) return;

		// Hide the card before sending so a second click cannot send twice.
		dismissed.value = current;
		let sent = false;
		try {
			const text = i18n.baseText(
				current.targetType === 'agent'
					? 'instanceAi.gatewayActions.messageAgent'
					: 'instanceAi.gatewayActions.messageWorkflow',
			);
			sent = await send(text, current.chips.map(toGatewayActionAttachment));
		} finally {
			if (!sent && dismissed.value === current) dismissed.value = null;
		}
	}

	return { active, dismiss, addAll };
}
