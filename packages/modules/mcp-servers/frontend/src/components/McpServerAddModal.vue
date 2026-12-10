<script setup lang="ts">
import {
	componentRegistry,
	type SlotToolCategoryKey,
	type SlotToolConnectionItem,
	type SlotToolsConnectionCreateAction,
} from '@n8n/frontend-module-sdk';
import { computed, nextTick, ref, useTemplateRef, watch, type ComponentPublicInstance } from 'vue';

// Two-step add modal shared by MCP server capabilities (workflows, agents, tools, skills).
// Wraps the Agent Builder's AgentModalMultiStep and ToolsConnectionModal from the shell registry
// so every add flow matches the Agent Builder while staying inside the module boundary.
const props = withDefaults(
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
		/** The footer Cancel button. A picker that saves each row at once needs none. */
		showCancel?: boolean;
		/** Names for the category tabs, for example the project name for `project`. */
		categoryLabels?: Partial<Record<SlotToolCategoryKey, string>>;
		hideEmptyCategories?: boolean;
		iconlessRows?: boolean;
		keepItemOrder?: boolean;
		connectLabel?: (item: SlotToolConnectionItem) => string;
		connectAriaLabel?: (item: SlotToolConnectionItem) => string;
		connectedLabel?: (item: SlotToolConnectionItem) => string;
		editableTitle?: boolean;
		trapFocus?: boolean;
		stableHeight?: boolean;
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
		showCancel: true,
		categoryLabels: undefined,
		hideEmptyCategories: false,
		iconlessRows: false,
		keepItemOrder: false,
		connectLabel: undefined,
		connectAriaLabel: undefined,
		connectedLabel: undefined,
		editableTitle: false,
		trapFocus: true,
		stableHeight: true,
	},
);

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	select: [item: SlotToolConnectionItem];
	/** The Remove action of an added row. The shell picker shows it for collections. */
	remove: [item: SlotToolConnectionItem];
	create: [category: SlotToolCategoryKey];
	back: [];
	/** The search text after the picker's debounce. */
	search: [query: string];
	'update:title': [title: string];
}>();

const AgentModalMultiStep = computed(() => componentRegistry.get('agent-modal-multi-step'));
const ToolsConnectionModal = computed(() => componentRegistry.get('tools-connection-modal'));

/** Reset the picker's search and scroll each time the modal opens, while keeping them on Back. */
const pickerSession = ref(0);
watch(open, (isOpen) => {
	if (isOpen) pickerSession.value++;
});

const picker = useTemplateRef<ComponentPublicInstance>('picker');
const configureBody = useTemplateRef<HTMLElement>('configureBody');

const FOCUSABLE_FIELD =
	'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), button:not([disabled])';

/**
 * A step change hides the element that has focus, for example the Set up button of a row.
 * The browser then moves focus to <body>, outside the dialog, and Escape no longer closes it.
 */
watch(
	() => props.step,
	async (step) => {
		await nextTick();
		const pickerElement: unknown = picker.value?.$el;
		const root =
			step === 'configure'
				? configureBody.value
				: pickerElement instanceof HTMLElement
					? pickerElement
					: null;
		if (!root || root.contains(document.activeElement)) return;
		(root.querySelector<HTMLElement>(FOCUSABLE_FIELD) ?? configureBody.value)?.focus();
	},
);

function onActivate(item: SlotToolConnectionItem) {
	if (item.disabled || item.status === 'connecting') return;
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
		:show-cancel="showCancel"
		:busy="busy"
		:editable-title="editableTitle"
		:trap-focus="trapFocus"
		:disable-outside-pointer-events="trapFocus"
		:stable-height="stableHeight"
		data-test-id="mcp-add-modal"
		@update:open="open = $event"
		@update:title="emit('update:title', $event)"
		@back="emit('back')"
	>
		<template v-if="$slots.titlePrefix" #titlePrefix>
			<slot name="titlePrefix" />
		</template>
		<template v-if="$slots.headerActions" #headerActions>
			<slot name="headerActions" />
		</template>

		<component
			:is="ToolsConnectionModal"
			v-show="step === 'select'"
			ref="picker"
			:key="pickerSession"
			:open="open"
			:items="items"
			:categories="categories"
			:category-labels="categoryLabels"
			:hide-empty-categories="hideEmptyCategories"
			:search-placeholder="searchPlaceholder"
			:empty-message="emptyMessage"
			:no-results-message="noResultsMessage"
			:create-action="createAction"
			:create-action-loading="createActionLoading"
			:loading="loading"
			:iconless-rows="iconlessRows"
			:keep-item-order="keepItemOrder"
			:connect-label="connectLabel"
			:connect-aria-label="connectAriaLabel"
			:connected-label="connectedLabel"
			embedded
			show-connect-actions
			persistent-scrollbar
			@connect="onActivate"
			@disconnect="emit('remove', $event)"
			@open-detail="onActivate"
			@create="emit('create', $event)"
			@update:search-query="emit('search', $event)"
		>
			<template v-if="$slots['row-footer']" #row-footer="slotProps">
				<slot name="row-footer" v-bind="slotProps" />
			</template>
		</component>

		<div
			v-if="step === 'configure'"
			ref="configureBody"
			tabindex="-1"
			:class="$style.configureBody"
			data-test-id="mcp-add-modal-configure"
		>
			<slot name="configure" />
		</div>

		<template v-if="$slots.footerLeft" #footerLeft>
			<slot name="footerLeft" />
		</template>
		<template v-if="$slots.footerActions" #footerActions>
			<slot name="footerActions" />
		</template>
	</component>
</template>

<style lang="scss" module>
.configureBody:focus {
	outline: none;
}
</style>
