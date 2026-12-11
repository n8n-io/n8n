<script lang="ts" setup>
import { I18nT } from 'vue-i18n';
import type { KnowledgeCollectionAgentDto } from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';
import { useI18n } from '@n8n/i18n';
import { N8nTooltip } from '@n8n/design-system';

/** Above this number, the agent names move from the text to a tooltip on the count. */
const MAX_INLINE_AGENT_NAMES = 5;

/**
 * A sentence about the agents of a collection. Up to five agents, `namedKey` gets
 * `count` and `names`. Above that, `tooltipKey` gets `agents`: the count, with the
 * names in a tooltip. Both keys also get `interpolate`.
 */
const props = defineProps<{
	agents: KnowledgeCollectionAgentDto[];
	namedKey: BaseTextKey;
	tooltipKey: BaseTextKey;
	interpolate?: Record<string, string>;
	testIdPrefix: string;
}>();

const i18n = useI18n();

function joinAgentNames(list: KnowledgeCollectionAgentDto[]) {
	const names = list.map((agent) => agent.name);

	return new Intl.ListFormat(i18n.locale, { type: 'unit', style: 'short' }).format(names);
}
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
						i18n.baseText('settings.context.collections.delete.agentsTooltip.count', {
							interpolate: { count: props.agents.length },
						})
					}}</span
				>
				<template #content>
					<ul :class="$style.list" :data-test-id="`${props.testIdPrefix}-list`">
						<li v-for="(agent, index) in props.agents" :key="agent.id">
							{{ agent.name
							}}<span v-if="index < props.agents.length - 1" :class="$style.srOnly">, </span>
						</li>
					</ul>
				</template>
			</N8nTooltip>
		</template>
	</I18nT>
	<template v-else>
		{{
			i18n.baseText(props.namedKey, {
				interpolate: {
					...props.interpolate,
					count: props.agents.length,
					names: joinAgentNames(props.agents),
				},
				adjustToNumber: props.agents.length,
			})
		}}
	</template>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/utils';

.trigger {
	text-decoration: underline;

	@include focus.focus-visible-ring;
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
