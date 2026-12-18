<script lang="ts" setup>
import type { IconName } from '@n8n/design-system';
import { N8nAvatar, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import AgentPersonalisationIcon from '@/features/agents/components/AgentPersonalisationIcon.vue';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import type { ExecutionSourceMode, ExecutionStarter } from '../executionStarter';

const props = withDefaults(
	defineProps<{
		runBy: ExecutionStarter;
		/**
		 * `sentence`: "Started by <name>", for the execution header.
		 * `name`: the avatar and the name, for the executions table.
		 * `avatar`: the avatar with the sentence in a tooltip, for the sidebar cards.
		 */
		variant?: 'sentence' | 'name' | 'avatar';
	}>(),
	{ variant: 'sentence' },
);

const locale = useI18n();

type Source = { icon: IconName; name: string; sentence: string; explanation: string };

const SOURCES: Record<ExecutionSourceMode, () => Source> = {
	webhook: () => ({
		icon: 'webhook',
		name: locale.baseText('executionDetails.source.webhook'),
		sentence: locale.baseText('executionDetails.source.webhook.sentence'),
		explanation: locale.baseText('executionDetails.source.webhook.explanation'),
	}),
	trigger: () => ({
		icon: 'zap',
		name: locale.baseText('executionDetails.source.trigger'),
		sentence: locale.baseText('executionDetails.source.trigger.sentence'),
		explanation: locale.baseText('executionDetails.source.trigger.explanation'),
	}),
	error: () => ({
		icon: 'triangle-alert',
		name: locale.baseText('executionDetails.source.error'),
		sentence: locale.baseText('executionDetails.source.error.sentence'),
		explanation: locale.baseText('executionDetails.source.error.explanation'),
	}),
	integrated: () => ({
		icon: 'workflow',
		name: locale.baseText('executionDetails.source.workflow'),
		sentence: locale.baseText('executionDetails.source.workflow.sentence'),
		explanation: locale.baseText('executionDetails.source.workflow.explanation'),
	}),
	cli: () => n8nSource(),
	internal: () => n8nSource(),
};

function n8nSource(): Source {
	return {
		icon: 'server',
		name: locale.baseText('executionDetails.source.n8n'),
		sentence: locale.baseText('executionDetails.source.n8n.sentence'),
		explanation: locale.baseText('executionDetails.source.n8n.explanation'),
	};
}

/** No account started the execution. Its source gets a muted label and a tooltip that says why. */
const source = computed(() =>
	props.runBy.kind === 'source' ? SOURCES[props.runBy.mode]() : undefined,
);

/** The neutral icon in place of an avatar, for a deleted agent or a source. */
const boxIcon = computed<IconName | undefined>(() =>
	props.runBy.kind === 'agent' ? 'bot' : source.value?.icon,
);

/**
 * The icon and gradient of the agent, as the agent builder shows them.
 * A deleted agent has none, so it gets the neutral bot.
 */
const agentPersonalisation = computed(() =>
	props.runBy.kind === 'agent' && props.runBy.agent.status === 'found'
		? props.runBy.agent.personalisation
		: undefined,
);

/**
 * A deleted account or agent, a user without a name, or a source.
 * These get a muted label, not a name.
 */
const placeholder = computed(() => {
	const { runBy } = props;
	if (source.value) return source.value;
	if (runBy.kind === 'deleted') {
		return {
			name: locale.baseText('executionDetails.runBy.deletedAccountName'),
			sentence: locale.baseText('executionDetails.runBy.deletedAccount'),
		};
	}
	if (runBy.kind === 'agent') {
		if (runBy.agent.status !== 'deleted') return undefined;
		return {
			name: locale.baseText('executionDetails.runBy.deletedAgentName'),
			sentence: requester.value
				? locale.baseText('executionDetails.runBy.deletedAgentFor', {
						interpolate: { personName: requester.value },
					})
				: locale.baseText('executionDetails.runBy.deletedAgent'),
		};
	}
	return userName.value
		? undefined
		: {
				name: locale.baseText('executionDetails.runBy.unnamedUserName'),
				sentence: locale.baseText('executionDetails.runBy.unnamedUser'),
			};
});

/**
 * A deleted account gets an avatar without initials. A missing name part is `undefined`,
 * not `null`: the avatar joins both parts into a string, so `null` gives "Ada null".
 */
const avatarName = computed(() =>
	props.runBy.kind === 'user'
		? {
				firstName: props.runBy.firstName ?? undefined,
				lastName: props.runBy.lastName ?? undefined,
			}
		: { firstName: undefined, lastName: undefined },
);

/** The person who asked the agent, when execution details are available. */
const requester = computed(() =>
	props.runBy.kind === 'agent' ? props.runBy.agent.requestedBy?.name : undefined,
);

const userName = computed(() =>
	props.runBy.kind === 'user'
		? `${props.runBy.firstName ?? ''} ${props.runBy.lastName ?? ''}`.trim()
		: '',
);

const name = computed(() => {
	const { runBy } = props;
	if (placeholder.value) return placeholder.value.name;
	if (runBy.kind === 'user') return userName.value;
	if (runBy.kind === 'agent' && runBy.agent.status === 'found') return runBy.agent.name;
	return '';
});

const sentence = computed(
	() =>
		placeholder.value?.sentence ??
		(requester.value
			? locale.baseText('executionDetails.runBy.for', {
					interpolate: { name: name.value, personName: requester.value },
				})
			: locale.baseText('executionDetails.runBy', { interpolate: { name: name.value } })),
);

/** Only the header links to the agent. The table row and the card are links already. */
const agentRoute = computed(() => {
	const { runBy } = props;
	if (props.variant !== 'sentence' || runBy.kind !== 'agent') return undefined;
	// An instance agent has no project, so no page to open.
	if (runBy.agent.status !== 'found' || !runBy.agent.canOpen || runBy.agent.projectId === null)
		return undefined;
	return {
		name: AGENT_BUILDER_VIEW,
		params: { projectId: runBy.agent.projectId, agentId: runBy.agent.agentId },
	};
});
</script>

<template>
	<N8nTooltip
		v-if="variant === 'avatar'"
		:content="source?.explanation ?? sentence"
		placement="top"
	>
		<span
			:class="$style.avatarOnly"
			:aria-label="source?.explanation ?? sentence"
			data-test-id="execution-run-by-avatar"
		>
			<AgentPersonalisationIcon
				v-if="agentPersonalisation"
				:personalisation="agentPersonalisation"
				:size="20"
				aria-hidden="true"
				data-test-id="execution-run-by-agent-icon"
			/>
			<span v-else-if="boxIcon" :class="$style.botAvatar" aria-hidden="true">
				<N8nIcon :icon="boxIcon" :size="12" />
			</span>
			<N8nAvatar
				v-else
				:first-name="avatarName.firstName"
				:last-name="avatarName.lastName"
				size="xsmall"
			/>
			<N8nAvatar
				v-if="requester"
				:class="$style.requester"
				:first-name="requester"
				size="xsmall"
				aria-hidden="true"
			/>
		</span>
	</N8nTooltip>
	<N8nTooltip v-else-if="source" :content="source.explanation" placement="top">
		<N8nText
			:class="[$style.runBy, variant === 'name' && $style.inTable]"
			color="text-base"
			size="medium"
			data-test-id="execution-run-by-source"
		>
			<span :class="$style.botAvatar" aria-hidden="true">
				<N8nIcon :icon="source.icon" :size="12" />
			</span>
			<span :class="$style.muted">{{ variant === 'name' ? source.name : source.sentence }}</span>
		</N8nText>
	</N8nTooltip>
	<N8nText
		v-else
		:class="[$style.runBy, variant === 'name' && $style.inTable]"
		color="text-base"
		size="medium"
	>
		<!-- In a sentence each named identity carries its avatar inside the translated slot. -->
		<template v-if="variant === 'name' || placeholder">
			<AgentPersonalisationIcon
				v-if="agentPersonalisation"
				:personalisation="agentPersonalisation"
				:size="20"
				aria-hidden="true"
				data-test-id="execution-run-by-agent-icon"
			/>
			<span v-else-if="boxIcon" :class="$style.botAvatar" aria-hidden="true">
				<N8nIcon :icon="boxIcon" :size="12" />
			</span>
			<N8nAvatar
				v-else
				:first-name="avatarName.firstName"
				:last-name="avatarName.lastName"
				size="xsmall"
			/>
		</template>
		<bdi v-if="variant === 'name'" :class="placeholder ? $style.muted : $style.name">{{
			name
		}}</bdi>
		<span v-else>
			<template v-if="placeholder">{{ sentence }}</template>
			<I18nT
				v-else
				:keypath="requester ? 'executionDetails.runBy.for' : 'executionDetails.runBy'"
				scope="global"
			>
				<template v-if="requester" #personName>
					<span :class="[$style.name, $style.identity]">
						<N8nAvatar :first-name="requester" size="xsmall" aria-hidden="true" />
						<bdi>{{ requester }}</bdi>
					</span>
				</template>
				<template #name>
					<component
						:is="agentRoute ? RouterLink : 'span'"
						v-bind="
							agentRoute ? { to: agentRoute, 'data-test-id': 'execution-run-by-agent-link' } : {}
						"
						:class="[$style.name, $style.identity, agentRoute && $style.link]"
					>
						<AgentPersonalisationIcon
							v-if="agentPersonalisation"
							:personalisation="agentPersonalisation"
							:size="20"
							aria-hidden="true"
							data-test-id="execution-run-by-agent-icon"
						/>
						<N8nAvatar
							v-else
							:first-name="avatarName.firstName"
							:last-name="avatarName.lastName"
							size="xsmall"
							aria-hidden="true"
						/>
						<bdi>{{ name }}</bdi>
					</component>
				</template>
			</I18nT>
		</span>
	</N8nText>
</template>

<style module lang="scss">
.runBy {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
	white-space: nowrap;
}

/* Without it, a pair with a user avatar sits 1px higher in the table row
 * than a pair with an agent icon. */
.inTable {
	vertical-align: middle;
}

.avatarOnly {
	--avatar-overlap: var(--spacing--3xs);

	display: inline-flex;
	align-items: center;
	justify-content: flex-end;
	/* Reserve the pair's width so the preceding execution indicators stay aligned. */
	min-inline-size: calc(2 * var(--spacing--md) - var(--avatar-overlap));
}

.requester {
	margin-inline-start: calc(-1 * var(--avatar-overlap));
	border-radius: 50%;
	outline: var(--border-width) solid var(--background--surface);
}

.botAvatar {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--md);
	height: var(--spacing--md);
	flex-shrink: 0;
	color: var(--text-color--subtle);
	background-color: var(--background--subtle);
	border: var(--border);
	border-radius: var(--radius--xs);
}

.name {
	color: var(--text-color);
}

.identity {
	display: inline-flex;
	align-items: baseline;
	gap: var(--spacing--4xs);

	/* Let the name set the sentence baseline, not the icon. */
	> :first-child {
		align-self: center;
	}
}

.muted {
	color: var(--text-color--subtler);
}

.link {
	text-decoration: none;

	&:hover {
		text-decoration: underline;
	}
}
</style>
