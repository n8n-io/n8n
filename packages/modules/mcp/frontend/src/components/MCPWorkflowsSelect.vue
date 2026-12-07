<script setup lang="ts">
import { useMCPStore } from '../mcp.store';
import { LOADING_INDICATOR_TIMEOUT } from '../mcp.constants';
import { N8nCombobox2 } from '@n8n/design-system';
import { computed, onMounted, ref, useCssModule } from 'vue';
import type { McpWorkflow } from '../mcp.types';
import WorkflowLocation from './WorkflowLocation.vue';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';

defineProps<{
	placeholder?: string;
	disabled?: boolean;
}>();

const i18n = useI18n();
const toast = useToast();

const modelValue = defineModel<string[]>({ default: () => [] });

const emit = defineEmits<{
	ready: [];
	confirm: [];
}>();

const mcpStore = useMCPStore();

const isLoading = ref(false);
const hasFetched = ref(false);
const isDropdownVisible = ref(false);
const selectRef = ref<{ focusOnInput: () => void } | null>(null);
const workflowOptions = ref<McpWorkflow[]>([]);
const knownWorkflows = ref(new Map<string, McpWorkflow>());
let loadingTimeoutId: ReturnType<typeof setTimeout> | null = null;

const showEmptyState = computed(() => {
	return !isLoading.value && hasFetched.value && workflowOptions.value.length === 0;
});

const items = computed(() => {
	const listed = new Set(workflowOptions.value.map((workflow) => workflow.id));
	const retained = modelValue.value.flatMap((id) => {
		if (listed.has(id)) return [];
		const workflow = knownWorkflows.value.get(id);
		return workflow ? [workflow] : [];
	});
	return [...retained, ...workflowOptions.value].flatMap((workflow) => {
		if (!workflow.id || !workflow.name) return [];
		return [{ value: workflow.id, label: workflow.name }];
	});
});

const $style = useCssModule();

const contentClass = computed(() =>
	[
		isLoading.value ? $style['mcp-workflows-select-loading'] : '',
		showEmptyState.value ? $style['mcp-workflows-select-empty'] : '',
	]
		.filter(Boolean)
		.join(' '),
);

function rememberWorkflows(workflows: McpWorkflow[]) {
	const next = new Map(knownWorkflows.value);
	for (const workflow of workflows) {
		if (workflow.id) next.set(workflow.id, workflow);
	}
	knownWorkflows.value = next;
}

async function searchWorkflows(query?: string) {
	if (loadingTimeoutId) {
		clearTimeout(loadingTimeoutId);
		loadingTimeoutId = null;
	}
	isLoading.value = true;
	hasFetched.value = false;
	try {
		const response = await mcpStore.getMcpEligibleWorkflows({
			take: 10,
			query: query ?? undefined,
		});
		workflowOptions.value = response?.data ?? [];
		rememberWorkflows(workflowOptions.value);
	} catch (e) {
		toast.showError(e, i18n.baseText('settings.mcp.connectWorkflows.error'));
	} finally {
		await waitFor(LOADING_INDICATOR_TIMEOUT);
		isLoading.value = false;
		hasFetched.value = true;
	}
}

async function waitFor(timeout: number) {
	await new Promise<void>((resolve) => {
		setTimeout(() => {
			resolve();
		}, timeout);
	});
}

function focusOnInput() {
	selectRef.value?.focusOnInput();
}

function onSearchTerm(value: string) {
	void searchWorkflows(value.trim() ? value : undefined);
}

function onKeydownCapture(event: KeyboardEvent) {
	if (event.key === 'Enter' && !isDropdownVisible.value && modelValue.value.length > 0) {
		event.preventDefault();
		event.stopPropagation();
		emit('confirm');
	}
}

onMounted(async () => {
	await searchWorkflows();
	emit('ready');
});

defineExpose({
	focusOnInput,
});
</script>

<template>
	<div @keydown.enter.capture="onKeydownCapture">
		<N8nCombobox2
			ref="selectRef"
			v-model="modelValue"
			v-model:open="isDropdownVisible"
			data-test-id="mcp-workflows-select"
			:placeholder="placeholder"
			:disabled="disabled"
			:loading="isLoading"
			multiple
			remote
			:items="items"
			:empty-text="
				showEmptyState ? i18n.baseText('settings.mcp.connectWorkflows.emptyState') : undefined
			"
			size="medium"
			:content-class="contentClass"
			:teleported="false"
			@update:search-term="onSearchTerm"
		>
			<template #item-label="{ item }">
				<WorkflowLocation
					v-if="knownWorkflows.get(item.value)"
					:workflow-id="item.value"
					:workflow-name="knownWorkflows.get(item.value)?.name ?? item.label"
					:home-project="knownWorkflows.get(item.value)?.homeProject"
					:parent-folder="knownWorkflows.get(item.value)?.parentFolder"
				/>
			</template>
		</N8nCombobox2>
	</div>
</template>

<style module lang="scss">
.mcp-workflows-select-loading,
.mcp-workflows-select-empty {
	display: flex;
	min-height: var(--spacing--5xl);
	align-items: center;
	justify-content: space-around;
}
</style>
