<script lang="ts" setup>
import { N8nAvatar, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';
import AgentPersonalisationIcon from '@/features/agents/components/AgentPersonalisationIcon.vue';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import type { ExecutionRunBy as RunBy } from '@n8n/api-types';

const props = withDefaults(
	defineProps<{
		runBy: RunBy;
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

/** An agent gets an icon in place of an avatar. */
const isAgent = computed(() => props.runBy.kind === 'agent');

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
 * A deleted account or agent, or a user without a name.
 * These get a muted label, not a name.
 */
const placeholder = computed(() => {
	const { runBy } = props;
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

/** The person who asked the agent. Only the execution header knows them. */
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
	<N8nTooltip v-if="variant === 'avatar'" :content="sentence" placement="top">
		<span :class="$style.avatarOnly" :aria-label="sentence" data-test-id="execution-run-by-avatar">
			<AgentPersonalisationIcon
				v-if="agentPersonalisation"
				:personalisation="agentPersonalisation"
				:size="20"
				aria-hidden="true"
				data-test-id="execution-run-by-agent-icon"
			/>
			<span v-else-if="isAgent" :class="$style.botAvatar" aria-hidden="true">
				<N8nIcon icon="bot" :size="12" />
			</span>
			<N8nAvatar
				v-else
				:first-name="avatarName.firstName"
				:last-name="avatarName.lastName"
				size="xsmall"
			/>
		</span>
	</N8nTooltip>
	<N8nText
		v-else
		:class="[$style.runBy, variant === 'name' && $style.inTable]"
		color="text-base"
		size="medium"
	>
		<AgentPersonalisationIcon
			v-if="agentPersonalisation"
			:personalisation="agentPersonalisation"
			:size="20"
			aria-hidden="true"
			data-test-id="execution-run-by-agent-icon"
		/>
		<span v-else-if="isAgent" :class="$style.botAvatar" aria-hidden="true">
			<N8nIcon icon="bot" :size="12" />
		</span>
		<N8nAvatar
			v-else
			:first-name="avatarName.firstName"
			:last-name="avatarName.lastName"
			size="xsmall"
		/>
		<bdi v-if="variant === 'name'" :class="placeholder ? $style.muted : $style.name">{{
			name
		}}</bdi>
		<!-- One flex item, so the gap goes after the icon only, not between the words. -->
		<span v-else>
			<template v-if="placeholder">{{ sentence }}</template>
			<I18nT
				v-else
				:keypath="requester ? 'executionDetails.runBy.for' : 'executionDetails.runBy'"
				scope="global"
			>
				<template v-if="requester" #personName>
					<bdi :class="$style.name">{{ requester }}</bdi>
				</template>
				<template #name>
					<RouterLink
						v-if="agentRoute"
						:class="[$style.name, $style.link]"
						data-test-id="execution-run-by-agent-link"
						:to="agentRoute"
					>
						<bdi>{{ name }}</bdi>
					</RouterLink>
					<bdi v-else :class="$style.name">{{ name }}</bdi>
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
	display: inline-flex;
	align-items: center;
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
