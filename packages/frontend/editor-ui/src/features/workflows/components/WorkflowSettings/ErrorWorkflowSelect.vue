<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { N8nCombobox2, N8nIcon, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRemoteSearch } from '@n8n/composables/useRemoteSearch';
import { useToast } from '@n8n/composables/useToast';
import { ERROR_TRIGGER_NODE_TYPE } from '@/app/constants';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';

type ErrorWorkflowChoice = {
	id: string;
	name: string;
	active?: boolean;
};

const { disabled = false } = defineProps<{ disabled?: boolean }>();

/** The id of the selected error workflow. Undefined means no error workflow. */
const modelValue = defineModel<string | undefined>();

// The combobox also emits the text that it writes itself (the selected label, or the raw id),
// and it shows the raw id when the selected item leaves `items`.
const selectedErrorWorkflow = ref<ErrorWorkflowChoice>();
let requestedQuery = '';

const i18n = useI18n();
const toast = useToast();
const workflowsListStore = useWorkflowsListStore();
const {
	results: errorWorkflows,
	loading,
	load,
	search,
} = useRemoteSearch<ErrorWorkflowChoice>({
	fetch: fetchErrorWorkflows,
	onError: showLoadError,
});

const items = computed(() => {
	const selected = selectedErrorWorkflow.value;
	const workflows =
		selected && !errorWorkflows.value.some((workflow) => workflow.id === selected.id)
			? [...errorWorkflows.value, selected]
			: errorWorkflows.value;
	return workflows.map((workflow) => ({
		value: workflow.id,
		label: workflow.name ?? '',
		disabled: workflow.active === false,
	}));
});

async function fetchErrorWorkflows(query: string): Promise<ErrorWorkflowChoice[]> {
	const matches = await workflowsListStore.searchWorkflows({
		query: query || undefined,
		isArchived: false,
		triggerNodeTypes: [ERROR_TRIGGER_NODE_TYPE],
	});
	const choices: ErrorWorkflowChoice[] = matches.map((workflow) => ({
		id: workflow.id,
		name: workflow.name,
		active: workflow.active,
	}));
	choices.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
	return choices;
}

function showLoadError(error: unknown) {
	toast.showError(error, i18n.baseText('workflowSettings.showError.loadSettings.title'), {
		message: i18n.baseText('workflowSettings.showError.loadSettings.message'),
	});
}

function onSearchTerm(term: string) {
	const selectedId = modelValue.value;
	const selectedName = items.value.find((item) => item.value === selectedId)?.label;
	const query = term === selectedId || term === selectedName ? '' : term;
	if (query === requestedQuery) return;
	requestedQuery = query;
	search(query);
}

watch([errorWorkflows, modelValue], ([workflows, id]) => {
	selectedErrorWorkflow.value =
		workflows.find((workflow) => workflow.id === id) ??
		(selectedErrorWorkflow.value?.id === id ? selectedErrorWorkflow.value : undefined);
});

onMounted(() => {
	void load();
});
</script>

<template>
	<N8nCombobox2
		v-model="modelValue"
		size="medium"
		clearable
		:items="items"
		:loading="loading"
		:placeholder="i18n.baseText('workflowSettings.errorWorkflow.placeholder')"
		ignore-filter
		:disabled="disabled"
		data-test-id="workflow-settings-error-workflow"
		@update:search-term="onSearchTerm"
	>
		<template #item-trailing="{ item, ui }">
			<N8nTooltip
				v-if="item.disabled"
				as-child
				:content="i18n.baseText('resourceLocator.workflow.inactive.tooltip')"
				placement="top"
			>
				<N8nIcon
					v-bind="ui"
					icon="triangle-alert"
					size="small"
					:class="$style.inactiveIcon"
					data-test-id="error-workflow-disabled"
				/>
			</N8nTooltip>
		</template>
	</N8nCombobox2>
</template>

<style lang="scss" module>
.inactiveIcon {
	color: var(--color--warning);
}
</style>
