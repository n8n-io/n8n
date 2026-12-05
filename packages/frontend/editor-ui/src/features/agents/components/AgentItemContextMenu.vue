<script setup lang="ts">
import type { AgentConfigValidationIssue } from '@n8n/api-types';
import { N8nContextMenu, N8nIcon, type ContextMenuNode } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { Slot } from 'reka-ui';
import { computed, ref } from 'vue';

import AgentValidationTooltip from './AgentValidationTooltip.vue';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
	defineProps<{
		disabled?: boolean;
		enabled?: boolean;
		removeLabel?: string;
		/** Shows `Test now` first when set. `false` shows it disabled. */
		testable?: boolean;
		/** Why `Test now` is disabled. Shown in a tooltip on the item. */
		testDisabledReason?: string;
		/** The problems that keep the agent from running. Listed in the tooltip of the disabled item. */
		testDisabledIssues?: AgentConfigValidationIssue[];
	}>(),
	{ enabled: undefined, testable: undefined },
);
const emit = defineEmits<{ remove: []; 'update:enabled': [enabled: boolean]; test: [] }>();
const i18n = useI18n();
const open = ref(false);

type Action = 'test' | 'remove' | 'toggle-activation' | 'destructive';

const items = computed<Array<ContextMenuNode<Action>>>(() => {
	const actions: Array<ContextMenuNode<Action>> = [];
	if (props.testable !== undefined) {
		actions.push({
			type: 'item',
			id: 'test',
			label: i18n.baseText('agents.builder.contextMenu.testNow'),
			icon: { type: 'icon', value: 'flask-conical' },
			disabled: props.disabled || !props.testable,
		});
	}
	if (props.enabled !== undefined) {
		actions.push({
			type: 'item',
			id: 'toggle-activation',
			label: i18n.baseText(
				props.enabled
					? 'agents.builder.contextMenu.deactivate'
					: 'agents.builder.contextMenu.activate',
			),
			icon: { type: 'icon', value: props.enabled ? 'timer' : 'play' },
			disabled: props.disabled,
		});
	}
	actions.push({
		type: 'group',
		id: 'destructive',
		children: [
			{
				type: 'item',
				id: 'remove',
				label: props.removeLabel ?? i18n.baseText('agents.builder.contextMenu.remove'),
				icon: { type: 'icon', value: 'trash-2' },
				variant: 'destructive',
				disabled: props.disabled,
			},
		],
	});
	return actions;
});

function select(action: Action) {
	if (props.disabled) return;
	if (action === 'test' && props.testable) emit('test');
	else if (action === 'remove') emit('remove');
	else if (action === 'toggle-activation' && props.enabled !== undefined)
		emit('update:enabled', !props.enabled);
}

function preventEditWhileOpen(event: MouseEvent) {
	if (!open.value) return;
	// A touch release after a long press must not open the editor.
	event.preventDefault();
	event.stopPropagation();
}
</script>

<template>
	<N8nContextMenu :items="items" :disabled="disabled" @select="select" @update:open="open = $event">
		<template #trigger>
			<Slot v-bind="$attrs" :class="$style.trigger" @click.capture="preventEditWhileOpen">
				<slot />
			</Slot>
		</template>
		<template #item-trailing="{ item, ui }">
			<AgentValidationTooltip
				v-if="item.id === 'test' && item.disabled && testDisabledReason"
				:disabled="false"
				:fallback="testDisabledReason"
				action="preview"
				placement="right"
				:issues="testDisabledIssues"
			>
				<N8nIcon
					icon="info"
					:class="ui.class"
					color="text-light"
					data-test-id="agent-context-menu-test-disabled-reason"
				/>
			</AgentValidationTooltip>
		</template>
	</N8nContextMenu>
</template>

<style module>
.trigger {
	user-select: none;
}
</style>
