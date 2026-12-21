<script setup lang="ts">
/** Advanced settings for memory and execution behavior. */
import { ref, computed, watch, useId } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import {
	AGENT_REASONING_LEVELS,
	getModelPromptCachingCapability,
	isAzureFoundryAnthropicModel,
	resolveAgentSandboxEgressEnabled,
	type AgentReasoningLevel,
} from '@n8n/api-types';
import { N8nCallout, N8nInputNumber, N8nSelect2, N8nSwitch, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import AgentMemoryModelSetting from './AgentMemoryModelSetting.vue';
import AgentPanel from './AgentPanel.vue';

import { useModelCatalog } from '../composables/useModelCatalog';
import type { AgentJsonConfig } from '../types';
import { ANTHROPIC_CACHE_TTL_OPTIONS, type AnthropicCacheTtl } from '../provider-capabilities';
import { modelToString, parseModelString } from '../utils/model-string';
import { getMemoryWindowWarnings } from '@/features/agents/utils/memory-context-window';
import shared from '../styles/agent-panel.module.scss';

const i18n = useI18n();
const settingsStore = useSettingsStore();
const { catalog, getModelInfo, ensureLoaded } = useModelCatalog();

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

const memoryContextWindowId = useId();
const memoryContextWindow = computed(
	() => props.config?.memory?.observationalMemory?.windowShares?.maxContextWindowTokens,
);
const memoryWindowWarnings = computed(() => getMemoryWindowWarnings(props.config, catalog.value));

function onMemoryContextWindowChange(value: number | undefined) {
	const memory = props.config?.memory;
	if (props.disabled || !memory?.enabled || memory.observationalMemory?.enabled === false) return;
	const cleared = value === undefined || Number.isNaN(value);
	if (!cleared && (!Number.isSafeInteger(value) || value < 0)) return;

	const observationalMemory = { ...memory.observationalMemory };
	const windowShares = { ...observationalMemory.windowShares };
	if (cleared) {
		delete windowShares.maxContextWindowTokens;
	} else {
		windowShares.maxContextWindowTokens = value;
	}
	if (Object.keys(windowShares).length) {
		observationalMemory.windowShares = windowShares;
	} else {
		delete observationalMemory.windowShares;
	}
	emit('update:config', { memory: { ...memory, observationalMemory } });
}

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

				<div :class="shared.settingRow">
					<label :for="memoryContextWindowId" :class="shared.settingLabel">
						<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
							i18n.baseText('agents.builder.advanced.memoryContextWindow.label')
						}}</N8nText>
						<N8nText size="small" :class="shared.dataEntrySubLabel">
							{{ i18n.baseText('agents.builder.advanced.memoryContextWindow.hint') }}
						</N8nText>
					</label>
					<N8nInputNumber
						:id="memoryContextWindowId"
						:model-value="memoryContextWindow"
						:max="Number.MAX_SAFE_INTEGER"
						:min="0"
						:precision="0"
						:controls="false"
						:placeholder="i18n.baseText('agents.builder.advanced.memoryContextWindow.automatic')"
						:disabled="
							props.disabled ||
							!props.config?.memory?.enabled ||
							props.config.memory.observationalMemory?.enabled === false
						"
						:class="shared.settingControlShort"
						data-testid="agent-memory-context-window-input"
						data-attr="agent-memory-context-window-input"
						@update:model-value="onMemoryContextWindowChange"
					/>
				</div>
				<div v-if="memoryWindowWarnings.length" :class="$style.settingGroup">
					<N8nCallout
						v-for="warning in memoryWindowWarnings"
						:key="warning.role"
						:class="$style.memoryWarning"
						role="status"
						theme="warning"
						slim
						:data-testid="`agent-memory-context-window-${warning.role}-warning`"
					>
						{{
							i18n.baseText(
								`agents.builder.advanced.memoryContextWindow.${warning.role}.${warning.reason}`,
								{
									interpolate: { tokens: warning.tokens ?? '', context: warning.context ?? '' },
								},
							)
						}}
					</N8nCallout>
				</div>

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
							{{ i18n.baseText('agents.builder.advanced.responsesApi.hint') }}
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

.memoryWarning {
	--callout--color--text--warning: var(--text-color--warning);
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
