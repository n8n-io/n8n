<script setup lang="ts">
/** Advanced settings for memory and execution behavior. */
import { ref, computed, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import {
	AGENT_REASONING_LEVELS,
	getModelPromptCachingCapability,
	isAzureFoundryAnthropicModel,
	resolveAgentSandboxEgressEnabled,
	type AgentReasoningLevel,
} from '@n8n/api-types';
import { useRemoteSearch } from '@n8n/composables/useRemoteSearch';
import { useToast } from '@n8n/composables/useToast';
import { N8nCombobox, N8nInputNumber, N8nItem, N8nSelect2, N8nSwitch } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import AgentMemoryModelSetting from './AgentMemoryModelSetting.vue';
import AgentPanel from './AgentPanel.vue';

import { useModelCatalog } from '../composables/useModelCatalog';
import type { AgentJsonConfig } from '../types';
import { ANTHROPIC_CACHE_TTL_OPTIONS, type AnthropicCacheTtl } from '../provider-capabilities';
import { modelToString, parseModelString } from '../utils/model-string';
import shared from '../styles/agent-panel.module.scss';

const i18n = useI18n();
const settingsStore = useSettingsStore();
const toast = useToast();
const workflowsListStore = useWorkflowsListStore();
const { getModelInfo, ensureLoaded } = useModelCatalog();

function normalizeReasoningLevel(value: unknown): AgentReasoningLevel {
	return AGENT_REASONING_LEVELS.find((level) => level === value) ?? 'medium';
}

const props = withDefaults(
	defineProps<{
		config: AgentJsonConfig | null;
		disabled?: boolean;
		projectId?: string;
	}>(),
	{
		disabled: false,
	},
);
const emit = defineEmits<{ 'update:config': [changes: Partial<AgentJsonConfig>] }>();

const selectedModel = computed(() => parseModelString(modelToString(props.config?.model)));
const selectedCatalogModel = computed(() => {
	if (!selectedModel.value) return undefined;
	return getModelInfo(
		selectedModel.value.provider,
		selectedModel.value.name,
		props.config?.credential,
	);
});
const isReasoningUnavailable = computed(
	() => !selectedModel.value || selectedCatalogModel.value?.reasoning === false,
);
const reasoningHintKey = computed(() => {
	if (!selectedModel.value) return 'agents.builder.advanced.reasoning.noModelHint';
	if (selectedCatalogModel.value?.reasoning === false) {
		return 'agents.builder.advanced.reasoning.unsupportedHint';
	}
	return 'agents.builder.advanced.reasoning.hint';
});
const promptCachingCapability = computed(() =>
	getModelPromptCachingCapability(modelToString(props.config?.model)),
);

watch(
	() => props.projectId,
	(projectId) => {
		if (projectId) void ensureLoaded(projectId);
	},
	{ immediate: true },
);

// ---------------------------------------------------------------------------
// Generic helper for numeric config fields
// ---------------------------------------------------------------------------

type ConfigObj = NonNullable<AgentJsonConfig['config']>;

/** Keys of the config object whose value type is `number | undefined`. */
type NumberConfigKey = keyof {
	[K in keyof ConfigObj as ConfigObj[K] extends number | undefined ? K : never]: unknown;
};

type NumberFieldOptions =
	| number
	| {
			displayDefault: number;
	  };

/**
 * Creates a ref, debounced config-emit, change handler, and watch-sync
 * function for one numeric field inside `config`. Designed for N8nInputNumber
 * which emits numbers directly (NaN when the field is cleared).
 *
 * Pass a number for fields that always persist their fallback (e.g. concurrency).
 * Pass `{ displayDefault }` for optional fields that show a runtime default in
 * the UI but omit the key from saved config when cleared.
 */
function makeNumberField(key: NumberConfigKey, options: NumberFieldOptions) {
	const displayDefault = typeof options === 'number' ? options : options.displayDefault;
	const persistFallback = typeof options === 'number';

	const resolveDisplay = (cfg: AgentJsonConfig | null) => cfg?.config?.[key] ?? displayDefault;

	const value = ref(resolveDisplay(props.config));

	const debouncedEmit = useDebounceFn(() => {
		const cfg = { ...(props.config?.config ?? {}) };
		if (value.value === undefined) {
			delete (cfg as Partial<ConfigObj>)[key];
		} else {
			(cfg as ConfigObj)[key] = value.value;
		}
		emit('update:config', { config: cfg });
	}, 500);

	const emitConfig = (nextValue: number | undefined) => {
		const cfg = { ...(props.config?.config ?? {}) };
		if (nextValue === undefined) {
			delete (cfg as Partial<ConfigObj>)[key];
		} else {
			(cfg as ConfigObj)[key] = nextValue;
		}
		emit('update:config', { config: cfg });
	};

	return {
		modelValue: value,
		onChange(n: number) {
			if (persistFallback) {
				value.value = isNaN(n) ? displayDefault : n;
				void debouncedEmit();
				return;
			}

			if (isNaN(n)) {
				value.value = displayDefault;
				emitConfig(undefined);
				return;
			}

			value.value = n;
			emitConfig(n);
		},
		sync(cfg: AgentJsonConfig | null) {
			value.value = resolveDisplay(cfg);
		},
	};
}

// ---------------------------------------------------------------------------
// Numeric config fields — add new ones here
// ---------------------------------------------------------------------------

const CONCURRENCY_MIN = 1;
const CONCURRENCY_MAX = 100;
const CONCURRENCY_DEFAULT = 1;
const MAX_ITERATIONS_MIN = 1;
const MAX_ITERATIONS_MAX = 200;
const MAX_ITERATIONS_DEFAULT = 100;
const PROMPT_CACHING_TTL_DEFAULT: AnthropicCacheTtl = '1h';

const {
	modelValue: concurrencyModelValue,
	onChange: onConcurrencyChange,
	sync: syncConcurrency,
} = makeNumberField('toolCallConcurrency', CONCURRENCY_DEFAULT);

const {
	modelValue: maxIterationsModelValue,
	onChange: onMaxIterationsChange,
	sync: syncMaxIterations,
} = makeNumberField('maxIterations', { displayDefault: MAX_ITERATIONS_DEFAULT });

// ---------------------------------------------------------------------------
// Reasoning
// ---------------------------------------------------------------------------

const reasoningEnabled = ref(props.config?.config?.reasoning !== undefined);
const reasoningLevel = ref<AgentReasoningLevel>(
	normalizeReasoningLevel(props.config?.config?.reasoning),
);

function anthropicTtlFrom(cfg: AgentJsonConfig | null): AnthropicCacheTtl {
	return cfg?.config?.promptCaching?.anthropic?.ttl ?? PROMPT_CACHING_TTL_DEFAULT;
}

const anthropicTtl = ref<AnthropicCacheTtl>(anthropicTtlFrom(props.config));
// Caching is on by default for supported models; only an explicit `enabled: false` turns it off.
const promptCachingEnabled = computed(() => props.config?.config?.promptCaching?.enabled !== false);

watch(
	() => props.config,
	(config) => {
		if (!config) return;
		reasoningEnabled.value = config.config?.reasoning !== undefined;
		reasoningLevel.value = normalizeReasoningLevel(config.config?.reasoning);
		anthropicTtl.value = anthropicTtlFrom(config);
		syncConcurrency(config);
		syncMaxIterations(config);
	},
	{ deep: true },
);

function emitReasoning() {
	emit('update:config', {
		config: { ...props.config?.config, reasoning: reasoningLevel.value },
	});
}

function onReasoningToggle(value: boolean) {
	reasoningEnabled.value = value;
	if (!value) {
		const rest = { ...(props.config?.config ?? {}) };
		delete rest.reasoning;
		emit('update:config', { config: rest });
		return;
	}
	emitReasoning();
}

const reasoningLevelItems = AGENT_REASONING_LEVELS.map((level) => ({
	value: level,
	label: level,
}));

function onReasoningLevelChange(value: string | number | undefined) {
	const level = AGENT_REASONING_LEVELS.find((item) => item === value);
	if (!level) return;
	reasoningLevel.value = level;
	emitReasoning();
}

const showResponsesApiToggle = computed(() => {
	const model = modelToString(props.config?.model);
	const parsed = parseModelString(model);
	return parsed?.provider === 'azure-openai' && !isAzureFoundryAnthropicModel(model);
});
const responsesApiEnabled = computed(() => props.config?.config?.responsesApiEnabled === true);

function onResponsesApiToggle(enabled: boolean) {
	const rest = { ...(props.config?.config ?? {}) };
	if (enabled) {
		emit('update:config', { config: { ...rest, responsesApiEnabled: true } });
		return;
	}
	delete rest.responsesApiEnabled;
	emit('update:config', { config: rest });
}

// The switch is hidden for this model. Remove the stored flag. A later Foundry
// deployment then starts with the switch off.
watch(
	() => modelToString(props.config?.model),
	(model, previous) => {
		if (props.disabled || previous === undefined || model === previous) return;
		if (showResponsesApiToggle.value || props.config?.config?.responsesApiEnabled !== true) {
			return;
		}
		onResponsesApiToggle(false);
	},
);

function emitPromptCaching(enabled: boolean) {
	const ttl = props.config?.config?.promptCaching?.anthropic?.ttl;
	emit('update:config', {
		config: {
			...props.config?.config,
			promptCaching: { enabled, ...(ttl ? { anthropic: { ttl } } : {}) },
		},
	});
}

const anthropicTtlItems = ANTHROPIC_CACHE_TTL_OPTIONS.map((ttl) => ({
	value: ttl,
	label: ttl,
}));

function onAnthropicTtlChange(value: string | number | undefined) {
	const ttl = ANTHROPIC_CACHE_TTL_OPTIONS.find((item) => item === value);
	if (!ttl) return;
	anthropicTtl.value = ttl;
	emit('update:config', {
		config: {
			...props.config?.config,
			promptCaching: { enabled: true, anthropic: { ttl } },
		},
	});
}

// ---------------------------------------------------------------------------
// Sandbox internet access
// ---------------------------------------------------------------------------

const isSandboxEnabled = computed(
	() => settingsStore.moduleSettings.agents?.sandboxEnabled === true,
);
const sandboxEgressPolicy = computed(
	() => settingsStore.moduleSettings.agents?.sandboxEgressPolicy ?? 'opt-in',
);
const isSandboxEgressLockedByInstance = computed(() => sandboxEgressPolicy.value === 'disabled');
const sandboxEgressEnabled = computed(() =>
	resolveAgentSandboxEgressEnabled(sandboxEgressPolicy.value, props.config?.config?.sandboxEgress),
);
const sandboxEgressHintKey = computed(() =>
	isSandboxEgressLockedByInstance.value
		? 'agents.builder.advanced.sandboxEgress.disabledHint'
		: 'agents.builder.advanced.sandboxEgress.hint',
);

function onSandboxEgressToggle(enabled: boolean) {
	if (isSandboxEgressLockedByInstance.value) return;
	emit('update:config', {
		config: {
			...props.config?.config,
			sandboxEgress: enabled,
		},
	});
}

type ErrorWorkflowChoice = {
	id: string;
	name: string;
	active?: boolean;
};

const errorHandlingEnabled = computed(() => props.config?.config?.errorHandling?.enabled === true);
const errorHandlingWorkflowId = computed(
	() => props.config?.config?.errorHandling?.workflowId ?? '',
);

function emitErrorHandling(next: { enabled: boolean; workflowId?: string } | undefined) {
	const cfg = { ...(props.config?.config ?? {}) };
	if (!next) {
		delete cfg.errorHandling;
	} else {
		cfg.errorHandling = next.workflowId
			? { enabled: true, workflowId: next.workflowId }
			: { enabled: true };
	}
	emit('update:config', { config: cfg });
}

function onErrorHandlingToggle(enabled: boolean) {
	if (!enabled) {
		emitErrorHandling(undefined);
		return;
	}
	emitErrorHandling({
		enabled: true,
		workflowId: props.config?.config?.errorHandling?.workflowId,
	});
}

function onErrorHandlingWorkflowChange(workflowId: unknown) {
	emitErrorHandling({
		enabled: true,
		workflowId: typeof workflowId === 'string' && workflowId ? workflowId : undefined,
	});
}

async function fetchErrorWorkflows(query: string): Promise<ErrorWorkflowChoice[]> {
	const matches = await workflowsListStore.searchWorkflows({
		query: query || undefined,
		isArchived: false,
		triggerNodeTypes: ['n8n-nodes-base.errorTrigger'],
	});
	const choices: ErrorWorkflowChoice[] = matches.map((workflow) => ({
		id: workflow.id,
		name: workflow.name,
		active: workflow.active,
	}));
	choices.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
	return choices;
}

async function fetchSelectedErrorWorkflow(
	id: string | undefined,
): Promise<ErrorWorkflowChoice | undefined> {
	if (!id) return undefined;
	try {
		const [workflow] = await workflowsListStore.searchWorkflows({
			ids: [id],
			select: ['id', 'name', 'active'],
		});
		if (workflow?.id !== id) return undefined;
		return { id: workflow.id, name: workflow.name, active: workflow.active };
	} catch (error) {
		console.debug('Failed to load the selected error workflow', error);
		return undefined;
	}
}

function showErrorWorkflowsLoadError(error: unknown) {
	toast.showError(error, i18n.baseText('agents.builder.advanced.errorHandling.loadError.title'), {
		message: i18n.baseText('agents.builder.advanced.errorHandling.loadError.message'),
	});
}

const {
	results: errorWorkflows,
	loading: errorWorkflowsLoading,
	load: loadErrorWorkflows,
	search: searchErrorWorkflows,
} = useRemoteSearch<ErrorWorkflowChoice>({
	fetch: fetchErrorWorkflows,
	onError: showErrorWorkflowsLoadError,
});

const selectedErrorWorkflow = ref<ErrorWorkflowChoice>();
let requestedErrorWorkflowQuery = '';

watch([errorWorkflows, errorHandlingWorkflowId], ([workflows, id]) => {
	selectedErrorWorkflow.value =
		workflows.find((workflow) => workflow.id === id) ??
		(selectedErrorWorkflow.value?.id === id ? selectedErrorWorkflow.value : undefined);
});

const errorWorkflowItems = computed(() => {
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

function onErrorWorkflowSearchTerm(term: string) {
	const selectedId = errorHandlingWorkflowId.value;
	const selectedName = errorWorkflowItems.value.find((item) => item.value === selectedId)?.label;
	const query = term === selectedId || term === selectedName ? '' : term;
	if (query === requestedErrorWorkflowQuery) return;
	requestedErrorWorkflowQuery = query;
	searchErrorWorkflows(query);
}

watch(
	errorHandlingEnabled,
	(enabled) => {
		if (enabled) void loadErrorWorkflows();
	},
	{ immediate: true },
);

watch(
	errorHandlingWorkflowId,
	(id) => {
		void fetchSelectedErrorWorkflow(id || undefined).then((workflow) => {
			if (workflow) selectedErrorWorkflow.value = workflow;
		});
	},
	{ immediate: true },
);
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agents.builder.advanced.title')"
		:description="i18n.baseText('agents.builder.advanced.description')"
		data-testid="agent-behavior-panel"
	>
		<AgentMemoryModelSetting
			:config="props.config"
			:disabled="props.disabled"
			:project-id="props.projectId"
			@update:config="emit('update:config', $event)"
		/>

		<N8nItem
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.reasoning.label')"
			:description="i18n.baseText(reasoningHintKey)"
			data-testid="agent-reasoning-row"
		>
			<template #actions>
				<N8nSwitch
					:model-value="reasoningEnabled"
					:disabled="props.disabled || isReasoningUnavailable"
					:class="$style.switchControl"
					data-testid="agent-reasoning-toggle"
					@update:model-value="(v) => onReasoningToggle(Boolean(v))"
				/>
			</template>
		</N8nItem>

		<N8nItem
			v-if="reasoningEnabled"
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.reasoningEffort.label')"
			data-testid="agent-reasoning-settings"
		>
			<template #actions>
				<div :class="shared.settingControlShort">
					<N8nSelect2
						:model-value="reasoningLevel"
						:items="reasoningLevelItems"
						size="medium"
						:disabled="props.disabled || isReasoningUnavailable"
						data-testid="agent-reasoning-effort-select"
						@update:model-value="onReasoningLevelChange"
					/>
				</div>
			</template>
		</N8nItem>

		<N8nItem
			v-if="showResponsesApiToggle"
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.responsesApi.label')"
			:description="i18n.baseText('agents.builder.advanced.responsesApi.hint')"
			data-testid="agent-responses-api-row"
		>
			<template #actions>
				<N8nSwitch
					:model-value="responsesApiEnabled"
					:disabled="props.disabled"
					:class="$style.switchControl"
					data-testid="agent-responses-api-toggle"
					data-attr="agent-responses-api-toggle"
					@update:model-value="(v) => onResponsesApiToggle(Boolean(v))"
				/>
			</template>
		</N8nItem>

		<N8nItem
			v-if="promptCachingCapability"
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.promptCaching.label')"
			:description="i18n.baseText('agents.builder.advanced.promptCaching.hint')"
		>
			<template #actions>
				<N8nSwitch
					:model-value="promptCachingEnabled"
					:disabled="props.disabled"
					:class="$style.switchControl"
					data-testid="agent-prompt-caching-toggle"
					data-attr="agent-prompt-caching-toggle"
					@update:model-value="(v) => emitPromptCaching(Boolean(v))"
				/>
			</template>
		</N8nItem>

		<N8nItem
			v-if="promptCachingEnabled && promptCachingCapability === 'ttl'"
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.promptCachingTtl.label')"
		>
			<template #actions>
				<div :class="shared.settingControlShort">
					<N8nSelect2
						:model-value="anthropicTtl"
						:items="anthropicTtlItems"
						size="medium"
						:disabled="props.disabled"
						data-testid="agent-prompt-caching-ttl-select"
						@update:model-value="onAnthropicTtlChange"
					/>
				</div>
			</template>
		</N8nItem>

		<N8nItem
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.concurrency.label')"
			:description="i18n.baseText('agents.builder.advanced.concurrency.hint')"
		>
			<template #actions>
				<N8nInputNumber
					:model-value="concurrencyModelValue"
					:min="CONCURRENCY_MIN"
					:max="CONCURRENCY_MAX"
					:precision="0"
					:controls="false"
					:disabled="props.disabled"
					:class="shared.settingControlShort"
					data-testid="agent-concurrency-input"
					@update:model-value="onConcurrencyChange"
				/>
			</template>
		</N8nItem>

		<N8nItem
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.maxIterations.label')"
			:description="i18n.baseText('agents.builder.advanced.maxIterations.hint')"
		>
			<template #actions>
				<N8nInputNumber
					:model-value="maxIterationsModelValue"
					:min="MAX_ITERATIONS_MIN"
					:max="MAX_ITERATIONS_MAX"
					:precision="0"
					:controls="false"
					:disabled="props.disabled"
					:class="shared.settingControlShort"
					data-testid="agent-max-iterations-input"
					@update:model-value="onMaxIterationsChange"
				/>
			</template>
		</N8nItem>

		<N8nItem
			v-if="isSandboxEnabled"
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.sandboxEgress.label')"
			:description="i18n.baseText(sandboxEgressHintKey)"
			data-testid="agent-sandbox-egress-row"
		>
			<template #actions>
				<N8nSwitch
					:model-value="sandboxEgressEnabled"
					:disabled="props.disabled || isSandboxEgressLockedByInstance"
					:class="$style.switchControl"
					data-testid="agent-sandbox-egress-toggle"
					data-attr="agent-sandbox-egress-toggle"
					@update:model-value="(v) => onSandboxEgressToggle(Boolean(v))"
				/>
			</template>
		</N8nItem>

		<N8nItem
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.errorHandling.label')"
			:description="i18n.baseText('agents.builder.advanced.errorHandling.hint')"
			data-divider="none"
			data-testid="agent-error-handling-row"
		>
			<template #actions>
				<N8nSwitch
					:model-value="errorHandlingEnabled"
					:disabled="props.disabled"
					:class="$style.switchControl"
					data-testid="agent-error-handling-toggle"
					data-attr="agent-error-handling-toggle"
					@update:model-value="(v) => onErrorHandlingToggle(Boolean(v))"
				/>
			</template>
		</N8nItem>

		<N8nItem
			v-if="errorHandlingEnabled"
			:class="shared.agentItem"
			:title="i18n.baseText('agents.builder.advanced.errorHandling.workflow.label')"
			data-testid="agent-error-handling-workflow-row"
		>
			<template #actions>
				<div :class="shared.settingControlWide">
					<N8nCombobox
						:model-value="errorHandlingWorkflowId"
						size="medium"
						clearable
						:items="errorWorkflowItems"
						:loading="errorWorkflowsLoading"
						:placeholder="
							i18n.baseText('agents.builder.advanced.errorHandling.workflow.placeholder')
						"
						ignore-filter
						:disabled="props.disabled"
						data-testid="agent-error-handling-workflow"
						@update:model-value="onErrorHandlingWorkflowChange"
						@update:search-term="onErrorWorkflowSearchTerm"
					/>
				</div>
			</template>
		</N8nItem>
	</AgentPanel>
</template>

<style module>
.switchControl:not([data-disabled]) {
	cursor: pointer;
}
</style>
