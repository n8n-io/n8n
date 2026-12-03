<script setup lang="ts">
import type { ChatIntegrationDescriptor } from '@n8n/api-types';
import {
	N8nButton,
	N8nCard,
	N8nIcon,
	N8nText,
	N8nTooltip,
	updatedIconSet,
	type IconName,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import type { AgentChannelConnectAction } from '../channels/types';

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

function isIconName(icon: string): icon is IconName {
	return icon in updatedIconSet;
}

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
					<div :class="$style.iconWrapper">
						<N8nIcon
							:icon="integration.icon && isIconName(integration.icon) ? integration.icon : 'zap'"
							:size="28"
							:class="$style.channelIcon"
						/>
					</div>
					<N8nText :class="$style.name" size="medium" bold color="text-dark">
						{{ integration.label }}
					</N8nText>
					<N8nText
						:class="$style.description"
						v-if="description"
						size="small"
						color="text-light"
						data-testid="agent-channel-description"
					>
						{{ description }}
					</N8nText>
					<div
						v-if="requirement"
						:class="$style.requirement"
						data-testid="agent-channel-requirement"
					>
						<N8nIcon icon="key" :size="12" :class="$style.requirementIcon" />
						<N8nText size="xsmall" color="text-light">{{ requirement }}</N8nText>
					</div>
				</div>

				<div :class="$style.channelActions">
					<N8nTooltip
						v-if="configured"
						:content="statusTooltip"
						:disabled="!notRunning"
						placement="top"
					>
						<button
							type="button"
							:class="$style.connectedTrigger"
							data-testid="agent-channel-connected-trigger"
							@click="emit('edit', integration.type)"
						>
							<span
								v-if="!notRunning"
								:class="$style.connectedIcon"
								data-testid="agent-channel-connected-indicator"
							>
								<N8nIcon icon="check" :size="14" aria-hidden="true" />
							</span>
							<span
								v-else-if="notRunning"
								:class="$style.notRunningIndicator"
								data-testid="agent-channel-not-running-indicator"
							/>
							{{ statusLabel }}
						</button>
					</N8nTooltip>
					<N8nButton
						v-else
						variant="outline"
						size="medium"
						:icon="connectAction.icon"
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
@use '@n8n/design-system/css/mixins/focus';

// The grid stretches each li to the row height; the card fills it so the
// action sits at the bottom of every card.
.listItem {
	list-style: none;
}

.card {
	height: 100%;
	align-items: stretch;
}

.content {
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
	margin-bottom: var(--spacing--3xs);
}

.channelIcon {
	color: var(--icon-color--strong);
}

.name {
	line-height: var(--line-height--md);
}

.description {
	text-wrap: pretty;
}

.requirement {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--4xs);
	margin-top: var(--spacing--2xs);
}

.requirementIcon {
	flex-shrink: 0;
	margin-top: var(--spacing--5xs);
	color: var(--text-color--subtle);
}

.channelActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--xs);
}

.connectedTrigger {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	padding: var(--spacing--4xs) var(--spacing--3xs);
	border: 0;
	border-radius: var(--radius--2xs);
	background: none;
	color: var(--text-color--subtler);
	font-family: inherit;
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--regular);
	white-space: nowrap;
	cursor: pointer;

	&:hover {
		background: var(--background--subtle);
	}

	@include focus.focus-visible-ring;
}

.connectedIcon {
	display: inline-flex;
	flex-shrink: 0;
	color: var(--color--success--accent);
}

.notRunningIndicator {
	flex-shrink: 0;
	width: var(--spacing--3xs);
	height: var(--spacing--3xs);
	border-radius: var(--radius--full);
	background: var(--color--danger--accent);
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
