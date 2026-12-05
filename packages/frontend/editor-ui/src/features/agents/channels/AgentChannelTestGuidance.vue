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
 * to polling and Discord holds an outbound socket, so both chat locally. The API
 * channel is called by the user's own client, so it needs no public URL.
 */
const INBOUND_WEBHOOK_TYPES = ['slack', 'teams', 'whatsapp', 'linear'];

const TELEGRAM_TYPE = 'telegram';

/** Discord delivers approval-button clicks over HTTP, so those need a public URL. */
const DISCORD_TYPE = 'discord';

/**
 * Whether a platform can reach this URL. Stricter than the backend's Telegram
 * check, which only looks for `https://` and the text `localhost`.
 */
function isPublicUrl(url: string) {
	try {
		const { protocol, hostname } = new URL(url);
		return protocol === 'https:' && !isPrivateHost(hostname);
	} catch {
		return false;
	}
}

/**
 * Loopback, link-local, private-range and local-name hosts. `URL` normalises IP
 * forms.
 *
 * This only decides whether to show a hint. It is not a security boundary, so it
 * does not need to catch every unreachable address.
 */
function isPrivateHost(rawHostname: string) {
	// A trailing dot makes a name fully qualified, but it is the same host.
	const hostname = rawHostname.replace(/\.$/, '');

	if (
		hostname === 'localhost' ||
		['.localhost', '.local', '.internal', '.home.arpa'].some((suffix) => hostname.endsWith(suffix))
	) {
		return true;
	}

	const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(hostname);
	if (ipv4) {
		const [first, second] = [Number(ipv4[1]), Number(ipv4[2])];
		return (
			first === 0 ||
			first === 127 ||
			first === 10 ||
			(first === 100 && second >= 64 && second <= 127) ||
			(first === 172 && second >= 16 && second <= 31) ||
			(first === 192 && second === 168) ||
			(first === 169 && second === 254)
		);
	}

	// A name with no dot is a local or intranet host name.
	if (!hostname.startsWith('[') && !hostname.includes('.')) return true;

	if (hostname.startsWith('[')) {
		const firstGroup = hostname.slice(1).split(':')[0];
		// `::1` and other `::` forms have an empty first group.
		if (firstGroup === '') return true;
		const value = parseInt(firstGroup, 16);
		// fc00::/7 (unique local) and fe80::/10 (link-local).
		return (value & 0xfe00) === 0xfc00 || (value & 0xffc0) === 0xfe80;
	}

	return false;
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

const hasPublicUrl = computed(() => isPublicUrl(webhookBaseUrl.value));

/**
 * Telegram polls unless the backend sees an `https://` URL without `localhost`.
 * It only breaks when the backend picks webhooks for a URL that Telegram can't reach.
 */
const telegramUsesWebhook = computed(
	() => webhookBaseUrl.value.startsWith('https://') && !webhookBaseUrl.value.includes('localhost'),
);

const unreachable = computed(
	() =>
		!hasPublicUrl.value &&
		(INBOUND_WEBHOOK_TYPES.includes(props.integrationType) ||
			(props.integrationType === TELEGRAM_TYPE && telegramUsesWebhook.value)),
);

const discordButtonsUnreachable = computed(
	() => props.integrationType === DISCORD_TYPE && !hasPublicUrl.value,
);
</script>

<template>
	<section v-if="stepsKey" :class="$style.guidance" data-testid="agent-channel-test-guidance">
		<N8nText tag="h3" bold step="md" color="text-dark">
			{{ i18n.baseText('agents.channels.testGuidance.title') }}
		</N8nText>
		<N8nText step="sm" color="text-base" data-testid="agent-channel-test-guidance-steps">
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
		<N8nCallout
			v-if="discordButtonsUnreachable"
			theme="warning"
			data-testid="agent-channel-test-guidance-discord-buttons"
		>
			{{
				i18n.baseText('agents.channels.testGuidance.discordButtonsUnreachable', {
					interpolate: { url: webhookBaseUrl },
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
