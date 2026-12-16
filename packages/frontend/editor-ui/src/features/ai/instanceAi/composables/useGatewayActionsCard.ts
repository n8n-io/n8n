import { computed, ref, type ComputedRef } from 'vue';
import { useI18n } from '@n8n/i18n';
import type { InstanceAiGatewayActionAttachment } from '@n8n/api-types';
import {
	gatewayActionsOfferKey,
	toGatewayActionAttachment,
	type GatewayActionsOffer,
} from '@/features/ai/instanceAi/gatewayActionsOffer';

export function useGatewayActionsCard(
	offer: ComputedRef<(GatewayActionsOffer & { targetType: 'agent' | 'workflow' }) | null>,
	send: (text: string, attachments: InstanceAiGatewayActionAttachment[]) => Promise<boolean>,
) {
	const i18n = useI18n();
	const dismissed = ref<string | null>(null);
	const active = computed(() => {
		const current = offer.value;
		return current && gatewayActionsOfferKey(current) !== dismissed.value ? current : null;
	});

	function dismiss() {
		if (active.value) dismissed.value = gatewayActionsOfferKey(active.value);
	}

	async function addAll() {
		const current = active.value;
		if (!current) return;
		const key = gatewayActionsOfferKey(current);
		// Hide the card before sending so a second click cannot send twice.
		dismissed.value = key;
		let sent = false;
		try {
			const text = i18n.baseText(
				current.targetType === 'agent'
					? 'instanceAi.gatewayActions.messageAgent'
					: 'instanceAi.gatewayActions.messageWorkflow',
			);
			sent = await send(text, current.chips.map(toGatewayActionAttachment));
		} finally {
			if (!sent && dismissed.value === key) dismissed.value = null;
		}
	}

	return { active, dismiss, addAll };
}
