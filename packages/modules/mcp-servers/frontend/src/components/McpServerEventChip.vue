<script setup lang="ts">
import type { McpServerEventTypeResponse } from '@n8n/api-types';
import { N8nIcon, N8nText, N8nTooltip, type IconName } from '@n8n/design-system';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

import { EVENT_SOURCE_ICONS } from '../utils/mcp-server-events';

// One event type chip inside the Events chip row. It has the same look as McpServerToolChip.
const props = withDefaults(
	defineProps<{
		event: McpServerEventTypeResponse;
		/** The event type is new on this page: it was added now, or the latest reload brought it. */
		highlighted?: boolean;
	}>(),
	{ highlighted: false },
);

const emit = defineEmits<{
	click: [];
}>();

const i18n = useI18n();

const icon = computed<IconName>(() => EVENT_SOURCE_ICONS[props.event.source]);
const NodeTypeIcon = computed(() => componentRegistry.get('node-type-icon'));
/** A `trigger` event shows the icon of its trigger node, when the node type is known. */
const nodeTypeDescription = computed(() => {
	const name = props.event.triggerNodeType;
	if (!name) return null;
	const types = capabilityRegistry.tryUse(capabilities.typeDescriptions);
	return types?.nodeTypes().find((nodeType) => nodeType.name === name) ?? null;
});
const hasWarning = computed(() => !props.event.active);

onMounted(() => {
	if (!props.event.triggerNodeType) return;
	void capabilityRegistry
		.tryUse(capabilities.typeDescriptions)
		?.load()
		.catch(() => undefined);
});
</script>

<template>
	<div :class="$style.chipGroup">
		<N8nTooltip :disabled="!hasWarning" placement="top" as-child>
			<!-- Raw button: N8nButton does not support a pill chip with a truncating label and trailing warning icon. -->
			<button
				type="button"
				:class="[
					$style.chip,
					{
						[$style.warning]: hasWarning,
						[$style.highlighted]: highlighted,
					},
				]"
				data-test-id="mcp-event-chip"
				:data-event-name="event.name"
				:data-source="event.source"
				:data-warning="String(hasWarning)"
				:data-highlighted="String(highlighted)"
				@click="emit('click')"
			>
				<span :class="$style.iconWrapper">
					<component
						:is="NodeTypeIcon"
						v-if="NodeTypeIcon && nodeTypeDescription"
						:node-type="nodeTypeDescription"
						:size="16"
					/>
					<N8nIcon v-else :icon="icon" :size="16" :class="$style.icon" />
				</span>
				<N8nText size="small" color="text-dark" :class="$style.text">
					{{ event.name }}
				</N8nText>
				<N8nIcon
					v-if="hasWarning"
					icon="triangle-alert"
					:size="14"
					:class="$style.warningIcon"
					data-test-id="mcp-event-chip-warning"
				/>
			</button>
			<template #content>
				{{ i18n.baseText('mcpServers.events.inactive') }}
			</template>
		</N8nTooltip>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.chipGroup {
	display: inline-flex;
	align-items: center;
	min-width: 0;
	max-width: min(var(--spacing--5xl), 100%);
}

.chip {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
	max-width: 100%;
	height: var(--height--md);
	padding: var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--full);
	background: light-dark(var(--background--surface), var(--background--subtle));
	box-shadow: var(--shadow--xs);
	font-family: inherit;
	cursor: pointer;

	&:hover {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

.warning {
	border-color: var(--border-color--warning);
}

.highlighted {
	animation: highlight var(--duration--slowest) ease-out;
}

@keyframes highlight {
	from {
		background-color: var(--background--success);
	}
}

.iconWrapper {
	display: inline-flex;
	align-items: center;
	flex-shrink: 0;
}

.icon {
	color: var(--text-color--subtler);
}

.text {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	padding-inline-end: var(--spacing--4xs);
}

.warningIcon {
	display: block;
	flex-shrink: 0;
	color: var(--text-color--warning);
}
</style>
