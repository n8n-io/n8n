<script lang="ts" setup>
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type { KnowledgeCollectionAgentDto } from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';
import { useI18n } from '@n8n/i18n';
import { N8nLink, N8nTooltip } from '@n8n/design-system';

import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';

/** Above this number, the agent names move from the text to a tooltip on the count. */
const MAX_INLINE_AGENT_NAMES = 5;

/**
 * A sentence about the agents of a collection. Up to five agents, `namedKey` gets
 * `count` and `names`. Above that, `tooltipKey` gets `agents`: the count, with the
 * names in a tooltip. Both keys also get `interpolate`. Each name links to its agent.
 */
const props = defineProps<{
	agents: KnowledgeCollectionAgentDto[];
	namedKey: BaseTextKey;
	tooltipKey: BaseTextKey;
	interpolate?: Record<string, string>;
	testIdPrefix: string;
}>();

const i18n = useI18n();
const router = useRouter();

// The links open a new tab, so the dialog that shows them stays open.
function agentHref(agent: KnowledgeCollectionAgentDto) {
	return router.resolve({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: agent.projectId, agentId: agent.id },
	}).href;
}

type NamePart = { agent: KnowledgeCollectionAgentDto } | { literal: string };

// The parts keep the separators and the order of the locale, and let each name be a link.
const nameParts = computed<NamePart[]>(() => {
	let index = 0;
	const format = new Intl.ListFormat(i18n.locale, { type: 'unit', style: 'short' });

	return format
		.formatToParts(props.agents.map((agent) => agent.name))
		.map((part) =>
			part.type === 'element' ? { agent: props.agents[index++] } : { literal: part.value },
		);
});
</script>

<template>
	<I18nT
		v-if="props.agents.length > MAX_INLINE_AGENT_NAMES"
		:keypath="props.tooltipKey"
		scope="global"
	>
		<template v-for="(value, name) in props.interpolate ?? {}" :key="name" #[name]>{{
			value
		}}</template>
		<template #agents>
			<N8nTooltip as-child placement="top">
				<span
					tabindex="0"
					:class="$style.trigger"
					:data-test-id="`${props.testIdPrefix}-trigger`"
					>{{
						i18n.baseText('settings.context.collections.agentsCount', {
							interpolate: { count: props.agents.length },
						})
					}}</span
				>
				<template #content>
					<ul :class="$style.list" :data-test-id="`${props.testIdPrefix}-list`">
						<li v-for="(agent, index) in props.agents" :key="agent.id">
							<a
								:href="agentHref(agent)"
								target="_blank"
								rel="noopener"
								:class="$style.tooltipLink"
								:data-test-id="`${props.testIdPrefix}-link`"
								>{{ agent.name }}</a
							><span v-if="index < props.agents.length - 1" :class="$style.srOnly">, </span>
						</li>
					</ul>
				</template>
			</N8nTooltip>
		</template>
	</I18nT>
	<I18nT v-else :keypath="props.namedKey" :plural="props.agents.length" scope="global">
		<template v-for="(value, name) in props.interpolate ?? {}" :key="name" #[name]>{{
			value
		}}</template>
		<template #count>{{ props.agents.length }}</template>
		<template #names>
			<template v-for="(part, index) in nameParts" :key="index">
				<N8nLink
					v-if="'agent' in part"
					:to="agentHref(part.agent)"
					new-window
					size="small"
					:data-test-id="`${props.testIdPrefix}-link`"
					>{{ part.agent.name }}</N8nLink
				><template v-else>{{ part.literal }}</template>
			</template>
		</template>
	</I18nT>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/utils';

.trigger {
	text-decoration: underline;

	@include focus.focus-visible-ring;
}

// The tooltip is dark, so its links keep the tooltip text color.
.tooltipLink {
	color: inherit;
	text-decoration: underline;
}

// Screen readers read the tooltip as one text, so the names need a separator.
.srOnly {
	@include utils.utils-sr-only;
}

.list {
	// The tooltip has no overflow rule, so a long list scrolls inside its own box.
	max-height: 12rem;
	margin: 0;
	padding: 0;
	overflow-y: auto;
	list-style-type: none;

	li + li {
		padding-top: var(--spacing--3xs);
	}
}
</style>
