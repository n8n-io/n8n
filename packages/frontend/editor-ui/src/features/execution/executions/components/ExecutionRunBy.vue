<script lang="ts" setup>
import type { ExecutionRunBy } from '@n8n/api-types';
import { N8nAvatar, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';

const props = withDefaults(
	defineProps<{
		runBy: ExecutionRunBy;
		/**
		 * `sentence`: "Run by <name>", for the execution header.
		 * `name`: the avatar and the name, for the executions table.
		 * `avatar`: the avatar with the sentence in a tooltip, for the sidebar cards.
		 */
		variant?: 'sentence' | 'name' | 'avatar';
	}>(),
	{ variant: 'sentence' },
);

const locale = useI18n();

/** A deleted agent or a user without a name. These get a muted label, not a name. */
const placeholder = computed(() => {
	const { runBy } = props;
	if (runBy.kind === 'agent') {
		return runBy.agent.status === 'deleted'
			? {
					name: locale.baseText('executionDetails.runBy.deletedAgentName'),
					sentence: locale.baseText('executionDetails.runBy.deletedAgent'),
				}
			: undefined;
	}
	return userName.value
		? undefined
		: {
				name: locale.baseText('executionDetails.runBy.unnamedUserName'),
				sentence: locale.baseText('executionDetails.runBy.unnamedUser'),
			};
});

const userName = computed(() =>
	props.runBy.kind === 'user'
		? `${props.runBy.firstName ?? ''} ${props.runBy.lastName ?? ''}`.trim()
		: '',
);

const name = computed(() => {
	const { runBy } = props;
	if (placeholder.value) return placeholder.value.name;
	if (runBy.kind === 'user') return userName.value;
	return runBy.agent.status === 'found' ? runBy.agent.name : '';
});

const sentence = computed(
	() =>
		placeholder.value?.sentence ??
		locale.baseText('executionDetails.runBy', { interpolate: { name: name.value } }),
);

/** Only the header links to the agent. The table row and the card are links already. */
const agentRoute = computed(() => {
	const { runBy } = props;
	if (props.variant !== 'sentence' || runBy.kind !== 'agent') return undefined;
	if (runBy.agent.status !== 'found' || !runBy.agent.canOpen) return undefined;
	return {
		name: AGENT_BUILDER_VIEW,
		params: { projectId: runBy.agent.projectId, agentId: runBy.agent.agentId },
	};
});
</script>

<template>
	<N8nTooltip v-if="variant === 'avatar'" :content="sentence" placement="top">
		<span :class="$style.avatarOnly" :aria-label="sentence" data-test-id="execution-run-by-avatar">
			<span v-if="runBy.kind === 'agent'" :class="$style.botAvatar" aria-hidden="true">
				<N8nIcon icon="bot" :size="12" />
			</span>
			<N8nAvatar v-else :first-name="runBy.firstName" :last-name="runBy.lastName" size="xsmall" />
		</span>
	</N8nTooltip>
	<N8nText v-else :class="$style.runBy" color="text-base" size="medium">
		<span v-if="runBy.kind === 'agent'" :class="$style.botAvatar" aria-hidden="true">
			<N8nIcon icon="bot" :size="12" />
		</span>
		<N8nAvatar v-else :first-name="runBy.firstName" :last-name="runBy.lastName" size="xsmall" />
		<template v-if="variant === 'name'">
			<span :class="placeholder ? $style.muted : $style.name">{{ name }}</span>
		</template>
		<template v-else-if="placeholder">{{ sentence }}</template>
		<I18nT v-else keypath="executionDetails.runBy" scope="global">
			<template #name>
				<RouterLink
					v-if="agentRoute"
					:class="[$style.name, $style.link]"
					data-test-id="execution-run-by-agent-link"
					:to="agentRoute"
				>
					{{ name }}
				</RouterLink>
				<span v-else :class="$style.name">{{ name }}</span>
			</template>
		</I18nT>
	</N8nText>
</template>

<style module lang="scss">
.runBy {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	white-space: nowrap;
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
	background-color: var(--background--light-2);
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
