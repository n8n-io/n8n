import { computed, shallowRef, type ComputedRef } from 'vue';
import { useI18n } from '@n8n/i18n';
import type { InstanceAiGatewayActionAttachment } from '@n8n/api-types';
import {
	isDismissedOffer,
	toGatewayActionAttachment,
	type GatewayActionsOffer,
} from '@/features/ai/instanceAi/gatewayActionsOffer';
import { useDismissedGatewayActions } from './useDismissedGatewayActions';

export function useGatewayActionsCard(
	offer: ComputedRef<GatewayActionsOffer | null>,
	send: (text: string, attachments: InstanceAiGatewayActionAttachment[]) => Promise<boolean>,
) {
	const i18n = useI18n();
	const dismissed = useDismissedGatewayActions('assistant_offer');
	const sentOffer = shallowRef<GatewayActionsOffer | null>(null);
	const slugsOf = ({ chips }: GatewayActionsOffer) => chips.map(({ slug }) => slug);
	const active = computed(() => {
		const current = offer.value;
		if (!current || isDismissedOffer(current, sentOffer.value)) return null;
		return dismissed.isDismissed(current.targetId, slugsOf(current)) ? null : current;
	});

	function dismiss() {
		if (active.value) dismissed.dismiss(active.value.targetId, slugsOf(active.value));
	}

	async function addAll() {
		const current = active.value;
		if (!current) return;

		// Hide the card before sending so a second click cannot send twice.
		sentOffer.value = current;
		let sent = false;
		try {
			const text = i18n.baseText('instanceAi.gatewayActions.message');
			sent = await send(text, current.chips.map(toGatewayActionAttachment));
		} finally {
			if (!sent && sentOffer.value === current) sentOffer.value = null;
		}
	}

	return { active, dismiss, addAll };
}
