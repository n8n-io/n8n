<script setup lang="ts">
import { WEBHOOK_INTEGRATION_TYPE } from '@n8n/api-types';
import { N8nCallout, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed } from 'vue';

const props = defineProps<{
	integrationType: string;
	integrationLabel: string;
	isPublished: boolean;
	hasUnpublishedChanges: boolean;
	/** The bot's display name, when the platform reports one. */
	botName?: string;
}>();

const i18n = useI18n();
const rootStore = useRootStore();

// n8n Chat has none: its view already links to the agent's chat page.
const STEP_KEYS: Record<string, BaseTextKey> = {
	slack: 'agents.channels.testGuidance.steps.slack',
	discord: 'agents.channels.testGuidance.steps.discord',
	teams: 'agents.channels.testGuidance.steps.teams',
	telegram: 'agents.channels.testGuidance.steps.telegram',
	whatsapp: 'agents.channels.testGuidance.steps.whatsapp',
	linear: 'agents.channels.testGuidance.steps.linear',
	[WEBHOOK_INTEGRATION_TYPE]: 'agents.channels.testGuidance.steps.webhook',
};

/**
 * Platforms that send each message to n8n's webhook URL. Telegram falls back
 * to polling and Discord holds an outbound socket, so both work locally.
 */
const INBOUND_WEBHOOK_TYPES = ['slack', 'teams', 'whatsapp', 'linear', WEBHOOK_INTEGRATION_TYPE];

/** Matches the backend's public-URL check, which picks Telegram's webhook mode. */
function isPublicUrl(url: string) {
	try {
		const { protocol, hostname } = new URL(url);
		return (
			protocol === 'https:' &&
			hostname !== 'localhost' &&
			!hostname.endsWith('.localhost') &&
			!hostname.startsWith('127.') &&
			hostname !== '[::1]'
		);
	} catch {
		return false;
	}
}

const webhookBaseUrl = computed(() => rootStore.urlBaseWebhook.replace(/\/$/, ''));

const stepsKey = computed(() => STEP_KEYS[props.integrationType]);

const steps = computed(() =>
	stepsKey.value
		? i18n.baseText(stepsKey.value, {
				interpolate: {
					bot: props.botName
						? `@${props.botName}`
						: i18n.baseText('agents.channels.testGuidance.botFallback'),
				},
			})
		: '',
);

const publicationNotice = computed(() => {
	if (!props.isPublished) return i18n.baseText('agents.channels.testGuidance.notPublished');
	if (props.hasUnpublishedChanges)
		return i18n.baseText('agents.channels.testGuidance.unpublishedChanges');
	return '';
});

const unreachable = computed(
	() => INBOUND_WEBHOOK_TYPES.includes(props.integrationType) && !isPublicUrl(webhookBaseUrl.value),
);
</script>

<template>
	<section v-if="stepsKey" :class="$style.guidance" data-testid="agent-channel-test-guidance">
		<N8nText bold size="medium" color="text-dark">
			{{ i18n.baseText('agents.channels.testGuidance.title') }}
		</N8nText>
		<N8nText size="small" color="text-base" data-testid="agent-channel-test-guidance-steps">
			{{ steps }}
		</N8nText>
		<N8nCallout
			v-if="publicationNotice"
			theme="info"
			data-testid="agent-channel-test-guidance-publication"
		>
			{{ publicationNotice }}
		</N8nCallout>
		<N8nCallout
			v-if="unreachable"
			theme="warning"
			data-testid="agent-channel-test-guidance-unreachable"
		>
			{{
				i18n.baseText('agents.channels.testGuidance.unreachable', {
					interpolate: { channel: integrationLabel, url: webhookBaseUrl },
				})
			}}
		</N8nCallout>
	</section>
</template>

<style module lang="scss">
.guidance {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}
</style>
