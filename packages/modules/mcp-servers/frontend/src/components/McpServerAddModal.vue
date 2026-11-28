<script setup lang="ts">
import {
	componentRegistry,
	type SlotToolCategoryKey,
	type SlotToolConnectionItem,
	type SlotToolsConnectionCreateAction,
} from '@n8n/frontend-module-sdk';
import { computed, ref, watch } from 'vue';

// Two-step add modal shared by MCP server capabilities (workflows, agents, tools, skills).
// Wraps the Agent Builder's AgentModalMultiStep and ToolsConnectionModal from the shell registry
// so every add flow matches the Agent Builder while staying inside the module boundary.
withDefaults(
	defineProps<{
		step: 'select' | 'configure';
		title: string;
		items: SlotToolConnectionItem[];
		categories: SlotToolCategoryKey[];
		searchPlaceholder?: string;
		emptyMessage?: string;
		noResultsMessage?: string;
		createAction?: SlotToolsConnectionCreateAction;
		createActionLoading?: boolean;
		loading?: boolean;
		busy?: boolean;
		showBack?: boolean;
		showFooter?: boolean;
		iconlessRows?: boolean;
		connectLabel?: (item: SlotToolConnectionItem) => string;
		connectAriaLabel?: (item: SlotToolConnectionItem) => string;
		connectedLabel?: (item: SlotToolConnectionItem) => string;
	}>(),
	{
		searchPlaceholder: undefined,
		emptyMessage: undefined,
		noResultsMessage: undefined,
		createAction: undefined,
		createActionLoading: false,
		loading: false,
		busy: false,
		showBack: false,
		showFooter: false,
		iconlessRows: false,
		connectLabel: undefined,
		connectAriaLabel: undefined,
		connectedLabel: undefined,
	},
);

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	select: [item: SlotToolConnectionItem];
	create: [category: SlotToolCategoryKey];
	back: [];
}>();

const AgentModalMultiStep = computed(() => componentRegistry.get('agent-modal-multi-step'));
const ToolsConnectionModal = computed(() => componentRegistry.get('tools-connection-modal'));

/** Reset the picker's search and scroll each time the modal opens, while keeping them on Back. */
const pickerSession = ref(0);
watch(open, (isOpen) => {
	if (isOpen) pickerSession.value++;
});

function onActivate(item: SlotToolConnectionItem) {
	if (item.disabled || item.status === 'connected' || item.status === 'connecting') return;
	emit('select', item);
}
</script>

<template>
	<component
		:is="AgentModalMultiStep"
		v-if="AgentModalMultiStep && ToolsConnectionModal"
		:open="open"
		:step="step"
		:title="title"
		:show-back="showBack"
		:show-footer="showFooter"
		:busy="busy"
		stable-height
		data-test-id="mcp-add-modal"
		@update:open="open = $event"
		@back="emit('back')"
	>
		<template v-if="$slots.headerActions" #headerActions>
			<slot name="headerActions" />
		</template>

		<component
			:is="ToolsConnectionModal"
			v-show="step === 'select'"
			:key="pickerSession"
			:open="open"
			:items="items"
			:categories="categories"
			:search-placeholder="searchPlaceholder"
			:empty-message="emptyMessage"
			:no-results-message="noResultsMessage"
			:create-action="createAction"
			:create-action-loading="createActionLoading"
			:loading="loading"
			:iconless-rows="iconlessRows"
			:connect-label="connectLabel"
			:connect-aria-label="connectAriaLabel"
			:connected-label="connectedLabel"
			embedded
			show-connect-actions
			persistent-scrollbar
			@connect="onActivate"
			@open-detail="onActivate"
			@create="emit('create', $event)"
		>
			<template v-if="$slots['row-footer']" #row-footer="slotProps">
				<slot name="row-footer" v-bind="slotProps" />
			</template>
		</component>

		<slot v-if="step === 'configure'" name="configure" />

		<template v-if="$slots.footerLeft" #footerLeft>
			<slot name="footerLeft" />
		</template>
		<template v-if="$slots.footerActions" #footerActions>
			<slot name="footerActions" />
		</template>
	</component>
</template>
