<script setup lang="ts">
import { N8N_CHAT_INTEGRATION_TYPE, type ChatIntegrationDescriptor } from '@n8n/api-types';
import { N8nButton, N8nCard, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import type { AgentChannelConnectAction } from '../channels/types';
import { AGENT_SCHEDULE_VIEW_TYPE } from '../constants';

interface Props {
	integration: ChatIntegrationDescriptor;
	/** What the channel does, shown under the name. */
	description?: string;
	/** What setup needs, shown under the description with a key icon. */
	requirement?: string;
	configured: boolean;
	connected: boolean;
	connectAction: AgentChannelConnectAction;
	loading?: boolean;
	/**
	 * Set up and meant to be running, but the last startup attempt failed. Never
	 * true together with `connected`.
	 */
	notRunning?: boolean;
	/** Why it isn't running, shown on hover. */
	runtimeError?: string;
}

const props = defineProps<Props>();

const emit = defineEmits<{
	setup: [channelType: string];
	edit: [channelType: string];
}>();

const i18n = useI18n();

/** Integrations whose icons show in a bounded tile at the default icon size.
 * This makes our icons (e.g API) look optically aligned with logos (e.g Slack).
 * Add types here when they use default or brand icons rather than company logos.
 * **/
const BOUNDED_ICON_TYPES: string[] = [
	N8N_CHAT_INTEGRATION_TYPE,
	AGENT_SCHEDULE_VIEW_TYPE,
	'webhook',
];

const isIconBounded = computed(() => BOUNDED_ICON_TYPES.includes(props.integration.type));

const statusLabel = computed(() => {
	if (props.notRunning) return i18n.baseText('agents.channels.modal.notRunning');
	if (props.connected) return i18n.baseText('agents.channels.modal.connected');
	return i18n.baseText('agents.channels.modal.configured');
});

/**
 * The tooltip is the only place the startup error is shown, so it must not be
 * empty when there is one to explain — fall back to generic copy if the server
 * reported a failure without a message.
 */
const statusTooltip = computed(() => {
	if (!props.notRunning) return '';
	return props.runtimeError || i18n.baseText('agents.channels.modal.notRunning.tooltip');
});
</script>

<template>
	<li :class="$style.listItem">
		<N8nCard :class="$style.card" data-testid="agent-channel-card">
			<template v-if="loading">
				<div :class="$style.content">
					<div :class="$style.iconWrapper">
						<N8nLoading variant="circle" />
					</div>
					<N8nLoading variant="text" :class="$style.nameSkeleton" />
					<N8nLoading variant="text" :class="$style.descriptionSkeleton" />
				</div>
				<div :class="$style.channelActions">
					<N8nLoading variant="rect" :class="$style.buttonSkeleton" />
				</div>
			</template>

			<template v-else>
				<div :class="$style.content">
					<div :class="[$style.iconWrapper, { [$style.bounded]: isIconBounded }]">
						<N8nIcon
							:icon="integration.icon || 'zap'"
							fallback-icon="zap"
							:size="isIconBounded ? undefined : 28"
							:class="$style.channelIcon"
						/>
					</div>
					<div :class="$style.header">
						<N8nText :class="$style.name" tag="h3" bold color="text-dark">
							{{ integration.label }}
						</N8nText>
						<N8nText
							:class="$style.description"
							v-if="description"
							tag="p"
							color="text-light"
							data-testid="agent-channel-description"
						>
							{{ description }}
						</N8nText>
					</div>
					<div
						v-if="requirement"
						:class="$style.requirement"
						data-testid="agent-channel-requirement"
					>
						<N8nText size="small" color="text-light">{{ requirement }}</N8nText>
					</div>
				</div>

				<div :class="$style.channelActions">
					<N8nTooltip
						v-if="configured"
						:content="statusTooltip"
						:disabled="!notRunning"
						as-child
						placement="top"
					>
						<N8nButton
							variant="outline"
							size="medium"
							:icon="notRunning ? undefined : 'check'"
							:class="[$style.channelActionsButton, { [$style.connected]: !notRunning }]"
							data-testid="agent-channel-connected-trigger"
							@click="emit('edit', integration.type)"
						>
							<span
								v-if="notRunning"
								:class="$style.notRunningIndicator"
								data-testid="agent-channel-not-running-indicator"
							/>
							{{ statusLabel }}
						</N8nButton>
					</N8nTooltip>
					<N8nButton
						v-else
						variant="outline"
						size="medium"
						:class="$style.channelActionsButton"
						@click="emit('setup', integration.type)"
					>
						{{ connectAction.label }}
					</N8nButton>
				</div>
			</template>
		</N8nCard>
	</li>
</template>

<style module lang="scss">
// The grid stretches each li to the row height; the card fills it so the
// action sits at the bottom of every card.
.listItem {
	list-style: none;
}

.card {
	--gap: var(--spacing--sm);
	height: 100%;
	align-items: stretch;
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--gap);
}

.header {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.iconWrapper {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--xl);
	height: var(--spacing--xl);

	&.bounded {
		border-radius: var(--radius);
		background: var(--background--subtle);
	}
}

.channelIcon {
	color: var(--icon-color--strong);
}

.name {
	text-wrap: balance;
}

.description,
.requirement {
	text-wrap: pretty;
}

.channelActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-block-start: var(--gap);
}

.channelActionsButton {
	width: 100%;
	white-space: nowrap;
}

.connected [data-icon='check'] {
	color: var(--color--success);
}

.notRunningIndicator {
	flex-shrink: 0;
	width: var(--spacing--3xs);
	height: var(--spacing--3xs);
	border-radius: var(--radius--full);
	background: var(--color--danger);
}

.nameSkeleton {
	width: 50%;
}

.descriptionSkeleton {
	width: 90%;
}

.buttonSkeleton {
	height: var(--spacing--xl);
	width: calc(var(--spacing--xl) * 2.5);
	display: flex;
	align-items: center;
	justify-content: center;

	div {
		height: 100%;
	}
}
</style>
