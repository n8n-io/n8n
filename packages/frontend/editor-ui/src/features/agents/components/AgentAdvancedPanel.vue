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
import { N8nInputNumber, N8nSelect2, N8nSwitch, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import AgentMemoryModelSetting from './AgentMemoryModelSetting.vue';
import AgentPanel from './AgentPanel.vue';

import { useModelCatalog } from '../composables/useModelCatalog';
import type { AgentJsonConfig } from '../types';
import { ANTHROPIC_CACHE_TTL_OPTIONS, type AnthropicCacheTtl } from '../provider-capabilities';
import { normalizeWebSearchForModelChange } from '../utils/nativeWebSearch';
import { modelToString, parseModelString } from '../utils/model-string';
import shared from '../styles/agent-panel.module.scss';

const i18n = useI18n();
const settingsStore = useSettingsStore();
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

const isOpenAiModel = computed(() => selectedModel.value?.provider === 'openai');
const isFoundryOpenAiModel = computed(() => {
	const model = modelToString(props.config?.model);
	return selectedModel.value?.provider === 'azure-openai' && !isAzureFoundryAnthropicModel(model);
});
const showResponsesApiToggle = computed(() => isOpenAiModel.value || isFoundryOpenAiModel.value);
const responsesApiEnabled = computed(() => {
	const stored = props.config?.config?.responsesApiEnabled;
	if (isOpenAiModel.value) return stored !== false;
	return stored === true;
});
const responsesApiHintKey = computed(() =>
	isOpenAiModel.value
		? 'agents.builder.advanced.responsesApi.openAiHint'
		: 'agents.builder.advanced.responsesApi.hint',
);

function clearResponsesApiEnabled() {
	const rest = { ...(props.config?.config ?? {}) };
	delete rest.responsesApiEnabled;
	emit('update:config', { config: rest });
}

function onResponsesApiToggle(enabled: boolean) {
	if (isOpenAiModel.value) {
		if (enabled) {
			clearResponsesApiEnabled();
			return;
		}
		const webSearchChanges = normalizeWebSearchForModelChange(props.config, false);
		const rest = { ...(webSearchChanges.config ?? props.config?.config ?? {}) };
		emit('update:config', {
			...webSearchChanges,
			config: { ...rest, responsesApiEnabled: false },
		});
		return;
	}
	if (enabled) {
		const rest = { ...(props.config?.config ?? {}) };
		emit('update:config', { config: { ...rest, responsesApiEnabled: true } });
		return;
	}
	clearResponsesApiEnabled();
}

// The switch is hidden for this model. Remove the stored flag so a later
// OpenAI or Foundry model starts with its default API.
watch(
	() => modelToString(props.config?.model),
	(model, previous) => {
		if (props.disabled || previous === undefined || model === previous) return;
		if (showResponsesApiToggle.value || props.config?.config?.responsesApiEnabled === undefined) {
			return;
		}
		clearResponsesApiEnabled();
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
</script>

<template>
	<div :class="$style.panels" data-testid="agent-behavior-panel">
		<AgentPanel
			:header="i18n.baseText('agents.builder.advanced.title')"
			:description="i18n.baseText('agents.builder.advanced.description')"
		>
			<div :class="$style.content">
				<AgentMemoryModelSetting
					:config="props.config"
					:disabled="props.disabled"
					:project-id="props.projectId"
					@update:config="emit('update:config', $event)"
				/>

				<div :class="$style.settingGroup">
					<div :class="shared.settingRow">
						<div :class="shared.settingLabel">
							<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
								i18n.baseText('agents.builder.advanced.reasoning.label')
							}}</N8nText>
							<N8nText
								size="small"
								:class="shared.dataEntrySubLabel"
								data-testid="agent-reasoning-hint"
							>
								{{ i18n.baseText(reasoningHintKey) }}
							</N8nText>
						</div>
						<N8nSwitch
							:model-value="reasoningEnabled"
							:disabled="props.disabled || isReasoningUnavailable"
							:class="[$style.switchControl, shared.settingControl]"
							data-testid="agent-reasoning-toggle"
							@update:model-value="(v) => onReasoningToggle(Boolean(v))"
						/>
					</div>

					<div
						v-if="reasoningEnabled"
						:class="$style.subSettings"
						data-testid="agent-reasoning-settings"
					>
						<div :class="shared.settingRow">
							<div :class="shared.settingLabel">
								<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
									i18n.baseText('agents.builder.advanced.reasoningEffort.label')
								}}</N8nText>
							</div>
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
						</div>
					</div>
				</div>

				<div
					v-if="showResponsesApiToggle"
					:class="shared.settingRow"
					data-testid="agent-responses-api-row"
				>
					<div :class="shared.settingLabel">
						<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
							i18n.baseText('agents.builder.advanced.responsesApi.label')
						}}</N8nText>
						<N8nText size="small" :class="shared.dataEntrySubLabel">
							{{ i18n.baseText(responsesApiHintKey) }}
						</N8nText>
					</div>
					<N8nSwitch
						:model-value="responsesApiEnabled"
						:disabled="props.disabled"
						:class="[$style.switchControl, shared.settingControl]"
						data-testid="agent-responses-api-toggle"
						data-attr="agent-responses-api-toggle"
						@update:model-value="(v) => onResponsesApiToggle(Boolean(v))"
					/>
				</div>

				<div v-if="promptCachingCapability" :class="$style.settingGroup">
					<div :class="shared.settingRow">
						<div :class="shared.settingLabel">
							<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
								i18n.baseText('agents.builder.advanced.promptCaching.label')
							}}</N8nText>
							<N8nText size="small" :class="shared.dataEntrySubLabel">
								{{ i18n.baseText('agents.builder.advanced.promptCaching.hint') }}
							</N8nText>
						</div>
						<N8nSwitch
							:model-value="promptCachingEnabled"
							:disabled="props.disabled"
							:class="[$style.switchControl, shared.settingControl]"
							data-testid="agent-prompt-caching-toggle"
							data-attr="agent-prompt-caching-toggle"
							@update:model-value="(v) => emitPromptCaching(Boolean(v))"
						/>
					</div>

					<div
						v-if="promptCachingEnabled && promptCachingCapability === 'ttl'"
						:class="$style.subSettings"
					>
						<div :class="shared.settingRow">
							<div :class="shared.settingLabel">
								<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
									i18n.baseText('agents.builder.advanced.promptCachingTtl.label')
								}}</N8nText>
							</div>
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
						</div>
					</div>
				</div>

				<div :class="shared.settingRow">
					<div :class="shared.settingLabel">
						<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
							i18n.baseText('agents.builder.advanced.concurrency.label')
						}}</N8nText>
						<N8nText size="small" :class="shared.dataEntrySubLabel">
							{{ i18n.baseText('agents.builder.advanced.concurrency.hint') }}
						</N8nText>
					</div>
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
				</div>

				<div :class="shared.settingRow">
					<div :class="shared.settingLabel">
						<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
							i18n.baseText('agents.builder.advanced.maxIterations.label')
						}}</N8nText>
						<N8nText size="small" :class="shared.dataEntrySubLabel">
							{{ i18n.baseText('agents.builder.advanced.maxIterations.hint') }}
						</N8nText>
					</div>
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
				</div>

				<div
					v-if="isSandboxEnabled"
					:class="shared.settingRow"
					data-testid="agent-sandbox-egress-row"
				>
					<div :class="shared.settingLabel">
						<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
							i18n.baseText('agents.builder.advanced.sandboxEgress.label')
						}}</N8nText>
						<N8nText
							size="small"
							:class="shared.dataEntrySubLabel"
							data-testid="agent-sandbox-egress-hint"
						>
							{{ i18n.baseText(sandboxEgressHintKey) }}
						</N8nText>
					</div>
					<N8nSwitch
						:model-value="sandboxEgressEnabled"
						:disabled="props.disabled || isSandboxEgressLockedByInstance"
						:class="[$style.switchControl, shared.settingControl]"
						data-testid="agent-sandbox-egress-toggle"
						data-attr="agent-sandbox-egress-toggle"
						@update:model-value="(v) => onSandboxEgressToggle(Boolean(v))"
					/>
				</div>
			</div>
		</AgentPanel>
	</div>
</template>

<style module>
.panels {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
}

.settingGroup {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.subSettings {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding-left: var(--spacing--sm);
	border-left: var(--border);
}

.switchControl:not([data-disabled]) {
	cursor: pointer;
}
</style>
