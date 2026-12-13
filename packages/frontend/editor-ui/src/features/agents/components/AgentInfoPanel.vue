<script setup lang="ts">
import AgentPanel from './AgentPanel.vue';
/**
 * Combined editor for the core agent fields: name, model, and instructions.
 * Credential selection is handled inside the model picker — no separate
 * credential field.
 */
import { computed, ref, useId, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import { N8nCallout, N8nIconButton, N8nMarkdownEditor, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import { getDebounceTime } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME } from '@/app/constants/durations';
import { useToast } from '@n8n/composables/useToast';
import { useAgentProjectId } from '../composables/useAgentProjectId';
import { useUsersStore } from '@n8n/stores/users.store';
import shared from '../styles/agent-panel.module.scss';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { useAgentModelCredentials } from '../composables/useAgentModelCredentials';
import { useModelCatalog } from '../composables/useModelCatalog';
import {
	AGENT_MODEL_PROVIDERS,
	type AgentModelOption,
	type AgentCredentialsByProvider,
	type AgentModelProvider,
	type AgentModelSelection,
	isAgentModelProvider,
	type AgentModelsByProvider,
} from '../model-providers';
import { resolveModelCapabilities } from '../provider-capabilities';
import type { AgentJsonConfig } from '../types';
import { parseModelString, modelToString, sanitizeModelId } from '../utils/model-string';
import { normalizeWebSearchForModelChange } from '../utils/nativeWebSearch';
import { normalizePromptCachingForModelChange } from '../utils/promptCaching';
import { normalizeReasoningForModelChange } from '../utils/reasoning';
import AgentModelSelector from './AgentModelSelector.vue';
import AgentModelPicker from './model-picker/AgentModelPicker.vue';
import { toPickerModels, type ModelPickerProvider } from './model-picker/modelPicker.utils';
import { useAgentModelPickerFlag } from '@/features/agents/composables/useAgentModelPickerFlag';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { getAiGatewayBalancePill } from '@/app/utils/formatters/aiGatewayBalanceFormatter';
import { useSettingsStore } from '@n8n/stores/settings.store';

const props = withDefaults(
	defineProps<{
		config: AgentJsonConfig | null;
		disabled?: boolean;
		embedded?: boolean;
		projectId?: string;
		showModel?: boolean;
		showInstructions?: boolean;
		/**
		 * Emit instructions edits per keystroke instead of debounced. For hosts
		 * whose updates are cheap local writes (inline agent → node parameter);
		 * autosaving hosts (builder) keep the debounce.
		 */
		immediateUpdates?: boolean;
	}>(),
	{
		disabled: false,
		embedded: false,
		showModel: true,
		showInstructions: true,
		immediateUpdates: false,
	},
);
const emit = defineEmits<{
	'update:config': [changes: Partial<AgentJsonConfig>, meta?: { source: 'auto' }];
	'draft:config': [];
}>();

const i18n = useI18n();
const instructionsEditorId = useId();
const usersStore = useUsersStore();
const { showError } = useToast();
const {
	getModelInfo,
	ensureLoaded,
	getModelsForPicker,
	getDefaultModelForPicker,
	getVerificationStatus,
	isLoading,
} = useModelCatalog();

const projectId = useAgentProjectId(() => props.projectId);
const isModelPickerEnabled = useAgentModelPickerFlag();
const credentialsStore = useCredentialsStore();

const aiGatewayStore = useAiGatewayStore();
const settingsStore = useSettingsStore();

const {
	credentialsByProvider,
	getCredentialsForProvider,
	selectCredential,
	supportsManagedCredits,
} = useAgentModelCredentials(usersStore.currentUserId ?? 'anonymous', projectId);

watch(
	projectId,
	(id) => {
		if (id) void ensureLoaded(id);
	},
	{ immediate: true },
);

// The old selector loads these when it mounts. The new picker needs them for
// the Gateway credits option and its balance.
watch(
	isModelPickerEnabled,
	(enabled) => {
		if (!enabled || !settingsStore.isAiGatewayEnabled) return;
		void aiGatewayStore.fetchConfig();
		void aiGatewayStore.fetchWallet();
	},
	{ immediate: true },
);

const configProvider = computed<AgentModelProvider | null>(() => {
	const parsed = parseModelString(modelToString(props.config?.model));
	return parsed && isAgentModelProvider(parsed.provider) ? parsed.provider : null;
});

// The agent's persisted `config.credential` is the source of truth for the selected
// model's provider. `credentialsByProvider` only tracks manual (localStorage) selections,
// so a builder-created agent — which writes `config` but not localStorage — would fall
// back to the managed default and read as "credentials missing". Overlay the config value.
const effectiveCredentials = computed(() => {
	const base = credentialsByProvider.value;
	if (!base) return base;
	const provider = configProvider.value;
	const credential = props.config?.credential;
	if (!provider || !credential) return base;
	return { ...base, [provider]: credential };
});

const pendingOllamaCredential = ref<string | null>(null);
const pickerCredentials = computed(() =>
	pendingOllamaCredential.value
		? { ...effectiveCredentials.value, ollama: pendingOllamaCredential.value }
		: effectiveCredentials.value,
);

const pendingDefaultProvider = ref<AgentModelProvider | null>(null);
// True while the current model was auto-applied by the resolver (not yet
// touched by the user). Drives the “you can change it” hint under the picker.
const defaultModelHint = ref(false);
/** Set when a credential switch replaced a model that the new credential cannot run. */
const modelChangedNotice = ref<{ model: string; credential: string; replacement: string } | null>(
	null,
);

const filteredAgents = computed<AgentModelsByProvider>(() =>
	getModelsForPicker(effectiveCredentials.value),
);

const pickerModels = computed(() =>
	pendingOllamaCredential.value
		? getModelsForPicker(pickerCredentials.value)
		: filteredAgents.value,
);

const selectedAgent = computed<AgentModelOption | null>(() => {
	const modelStr = modelToString(props.config?.model);
	if (!modelStr) return null;
	const parsed = parseModelString(modelStr);
	if (!parsed || !isAgentModelProvider(parsed.provider)) return null;

	const registryEntry = filteredAgents.value[parsed.provider]?.models.find(
		(m) => m.model === parsed.name,
	);
	if (registryEntry) return registryEntry;

	return {
		provider: parsed.provider,
		model: parsed.name,
		name: parsed.name,
		description: null,
		createdAt: null,
		metadata: {
			functionCalling: false,
			available: true,
		},
	};
});

const pickerRows = computed(() => toPickerModels(pickerModels.value));

/** Personal credentials win. With none, the managed fallback is OpenAI only. */
function defaultProviderFor(
	credentials: AgentCredentialsByProvider,
): AgentModelProvider | undefined {
	return (
		AGENT_MODEL_PROVIDERS.find(
			(candidate) => credentials[candidate] && credentials[candidate] !== AI_GATEWAY_MANAGED_TAG,
		) ?? (credentials.openai === AI_GATEWAY_MANAGED_TAG ? 'openai' : undefined)
	);
}

/** The default model that a new agent gets. The new picker recommends it. */
const defaultModelKey = computed(() => {
	const credentials = effectiveCredentials.value;
	const provider = credentials ? defaultProviderFor(credentials) : undefined;
	const model = provider ? getDefaultModelForPicker(credentials, provider) : undefined;
	return model ? `${model.provider}/${model.model}` : undefined;
});

const gatewayCreditsName = computed(() =>
	i18n.baseText('aiGateway.credentialMode.n8nConnect.title'),
);

const selectedCredentialName = computed(() => {
	const provider = selectedAgent.value?.provider;
	const credentialId = provider ? pickerCredentials.value?.[provider] : undefined;
	if (!credentialId) return undefined;
	return credentialId === AI_GATEWAY_MANAGED_TAG
		? gatewayCreditsName.value
		: credentialsStore.getCredentialById(credentialId)?.name;
});

/** Each provider with a way to pay for it: Gateway credits first, then the credentials. */
const pickerProviders = computed<ModelPickerProvider[]>(() =>
	AGENT_MODEL_PROVIDERS.flatMap((provider) => {
		const selectedId = pickerCredentials.value?.[provider] ?? null;
		const credentials = [
			...(supportsManagedCredits(provider) || selectedId === AI_GATEWAY_MANAGED_TAG
				? [{ id: AI_GATEWAY_MANAGED_TAG, name: gatewayCreditsName.value }]
				: []),
			...getCredentialsForProvider(provider).map(({ id, name }) => ({ id, name })),
		];
		return credentials.length > 0 ? [{ provider, credentials, selectedId }] : [];
	}),
);

const gatewayBalance = computed(() => getAiGatewayBalancePill(aiGatewayStore.balance, i18n));

/**
 * The agent has no credential that it can run with: the bound credential is
 * gone, or the agent has none. An unbound Gateway credits default does not count.
 */
const isCredentialMissing = computed(() => {
	if (!selectedAgent.value || credentialsByProvider.value === null) return false;
	const bound = props.config?.credential;
	return !(
		bound === AI_GATEWAY_MANAGED_TAG ||
		(bound && credentialsStore.getCredentialById(bound))
	);
});

function onModelChange(
	selection: AgentModelSelection,
	source: 'user' | 'auto' = 'user',
	credentialOverride?: string,
) {
	const credentialId =
		credentialOverride ??
		(source === 'user'
			? pickerCredentials.value?.[selection.provider]
			: effectiveCredentials.value?.[selection.provider]);
	if (!credentialId) {
		showError(new Error(i18n.baseText('credentials.noResults')), i18n.baseText('error'));
		return;
	}
	const modelName = sanitizeModelId(selection.provider, selection.model);
	const model = `${selection.provider}/${modelName}`;
	const capabilities = resolveModelCapabilities(model);
	const webSearchChanges = normalizeWebSearchForModelChange(props.config, capabilities.webSearch);
	const webSearchConfig =
		'config' in webSearchChanges ? webSearchChanges.config : props.config?.config;
	const promptCachingChanges = normalizePromptCachingForModelChange(
		webSearchConfig,
		capabilities.promptCaching,
	);
	const normalizedConfig =
		'config' in promptCachingChanges ? promptCachingChanges.config : webSearchConfig;
	const reasoningChanges = normalizeReasoningForModelChange(
		normalizedConfig,
		getModelInfo(selection.provider, modelName, credentialId)?.reasoning,
	);
	// A default applied by the resolver surfaces a hint so the user knows they
	// can change it; any explicit user pick clears the hint.
	defaultModelHint.value = source === 'auto';
	modelChangedNotice.value = null;
	if (selection.provider === 'ollama' && pendingOllamaCredential.value) {
		selectCredential('ollama', credentialId);
		pendingOllamaCredential.value = null;
	}
	emit(
		'update:config',
		{
			model,
			credential: credentialId,
			...webSearchChanges,
			...promptCachingChanges,
			...reasoningChanges,
		},
		// A pending agent must not be persisted just because a default model was
		// auto-applied — let the host apply it to the draft without autosaving.
		source === 'auto' ? { source: 'auto' } : undefined,
	);
}

watch(
	() =>
		pendingDefaultProvider.value
			? getDefaultModelForPicker(effectiveCredentials.value, pendingDefaultProvider.value)
			: null,
	(defaultModel) => {
		const currentModel = parseModelString(modelToString(props.config?.model));
		if (
			!defaultModel ||
			props.disabled ||
			(currentModel?.provider === defaultModel.provider && currentModel.name === defaultModel.model)
		) {
			pendingDefaultProvider.value = null;
			return;
		}

		pendingDefaultProvider.value = null;
		onModelChange(defaultModel, 'auto');
	},
);

// An empty draft can mount with a credential already available (localStorage
// pick, managed n8n credits, or an existing credential), where no picker event
// ever fires — seed default resolution from that initial state once, so the
// agent starts with a working model instead of a blank choice. Mirrors the
// backend creation resolver: personal credentials win, and with none the
// managed fallback is OpenAI only (n8n credits serves other providers too,
// but the agreed no-credential default is openai/gpt-5-mini).
const initialDefaultSeeded = ref(false);
watch(
	[effectiveCredentials, () => props.config],
	([credentials, config]) => {
		if (initialDefaultSeeded.value || props.disabled) return;
		if (!credentials || !config || modelToString(config.model)) return;

		const provider = defaultProviderFor(credentials);
		if (!provider) return;

		initialDefaultSeeded.value = true;
		pendingDefaultProvider.value = provider;
	},
	{ immediate: true },
);

function onSelectCredential(provider: AgentModelProvider, credentialId: string | null) {
	if (provider === 'ollama') {
		pendingOllamaCredential.value = credentialId;
		return;
	}
	selectCredential(provider, credentialId);
	const parsed = parseModelString(modelToString(props.config?.model));
	if (parsed?.provider === provider && credentialId) {
		emit('update:config', { credential: credentialId });
	}
}

/**
 * A credential switch for the provider of the agent's model. It waits for the
 * models of the new credential, so that the agent never saves a model that the
 * credential cannot run.
 */
const pendingCredentialSwitch = ref<{ provider: AgentModelProvider; credentialId: string } | null>(
	null,
);

function onPickerSelectCredential(provider: AgentModelProvider, credentialId: string) {
	const current = parseModelString(modelToString(props.config?.model));
	if (provider === 'ollama' || current?.provider !== provider) {
		onSelectCredential(provider, credentialId);
		return;
	}
	selectCredential(provider, credentialId);
	pendingCredentialSwitch.value = { provider, credentialId };
}

watch(
	() => {
		const pending = pendingCredentialSwitch.value;
		if (!pending || !projectId.value) return null;
		const credentials = { ...pickerCredentials.value, [pending.provider]: pending.credentialId };
		return {
			...pending,
			status: getVerificationStatus(projectId.value, pending.provider, pending.credentialId),
			models: getModelsForPicker(credentials)[pending.provider]?.models ?? [],
			defaultModel: getDefaultModelForPicker(credentials, pending.provider),
		};
	},
	(state) => {
		if (!state || state.status === 'idle' || state.status === 'loading') return;
		pendingCredentialSwitch.value = null;

		const current = parseModelString(modelToString(props.config?.model));
		// The list falls back to the public catalog when the provider cannot verify
		// the credential, so a model in the list is the best answer there is.
		const replacement =
			current && !state.models.some((model) => model.model === current.name)
				? (state.defaultModel ?? state.models[0])
				: undefined;
		if (!current || !replacement) {
			emit('update:config', { credential: state.credentialId });
			return;
		}

		const credentialName =
			state.credentialId === AI_GATEWAY_MANAGED_TAG
				? gatewayCreditsName.value
				: (credentialsStore.getCredentialById(state.credentialId)?.name ?? state.credentialId);
		const previousName = selectedAgent.value?.name ?? current.name;
		onModelChange(replacement, 'user', state.credentialId);
		modelChangedNotice.value = {
			model: previousName,
			credential: credentialName,
			replacement: replacement.name,
		};
	},
);

const instructions = ref(props.config?.instructions ?? '');
const instructionsEditor = ref<InstanceType<typeof N8nMarkdownEditor>>();
const modelSelector = ref<InstanceType<typeof AgentModelSelector>>();
const modelPicker = ref<InstanceType<typeof AgentModelPicker>>();

// Keep the local editor stable while external config updates arrive.
watch(
	() => props.config?.instructions ?? '',
	(value) => {
		if (value !== instructions.value) instructions.value = value;
	},
);

const emitInstructionsDebounced = useDebounceFn(() => {
	emit('update:config', { instructions: instructions.value });
}, getDebounceTime(DEBOUNCE_TIME.API.HEAVY_OPERATION));

function focusInstructions() {
	instructionsEditor.value?.focus();
}

function focusModel() {
	(modelPicker.value ?? modelSelector.value)?.open();
}

function onInstructionsInput(value: string) {
	instructions.value = value;
	emit('draft:config');
	if (props.immediateUpdates) {
		emit('update:config', { instructions: value });
		return;
	}
	void emitInstructionsDebounced();
}
defineExpose({ focusInstructions, focusModel });
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agents.builder.agent.title')"
		header-visibility="visually-hidden"
		data-testid="agent-info-panel"
	>
		<div :class="$style.panels">
			<div v-if="props.showModel" data-testid="agent-model-panel">
				<div :class="$style.field">
					<div :class="[$style.label, props.disabled && shared.disabled]">
						<N8nText step="sm" bold :class="shared.dataEntryLabel">
							{{ i18n.baseText('agents.builder.agent.model.label') }}
							<N8nText step="sm" bold color="danger">*</N8nText>
						</N8nText>
						<N8nText step="sm" color="text-light">
							{{ i18n.baseText('agents.builder.agent.model.description') }}
						</N8nText>
					</div>
					<AgentModelPicker
						v-if="isModelPickerEnabled"
						ref="modelPicker"
						:disabled="props.disabled"
						:models="pickerRows"
						:selected="selectedAgent"
						:credential-name="selectedCredentialName"
						:credential-missing="isCredentialMissing"
						:providers="pickerProviders"
						:gateway-balance="gatewayBalance"
						:default-model-key="defaultModelKey"
						:is-loading="isLoading"
						data-testid="agent-model-picker"
						@change="onModelChange"
						@select-credential="onPickerSelectCredential"
					/>
					<AgentModelSelector
						v-else
						ref="modelSelector"
						:disabled="props.disabled"
						:selected-model="selectedAgent"
						:credentials="pickerCredentials"
						:models-by-provider="pickerModels"
						:is-loading="isLoading"
						:project-id="projectId"
						:warn-missing-credentials="true"
						:bound-credential-id="props.config?.credential ?? null"
						require-bound-managed-credential
						data-testid="agent-model-selector"
						@change="onModelChange"
						@select-credential="onSelectCredential"
						@close="pendingOllamaCredential = null"
					/>
					<N8nCallout
						v-if="defaultModelHint && !props.disabled"
						theme="info"
						slim
						:class="$style.defaultHint"
						data-testid="agent-default-model-hint"
					>
						<div :class="$style.defaultHintBody">
							<span :class="$style.defaultHintText">
								<strong>{{
									i18n.baseText('agents.builder.agent.model.defaultSelected.title')
								}}</strong>
								{{ i18n.baseText('agents.builder.agent.model.defaultSelected.description') }}
							</span>
							<N8nIconButton
								icon="x"
								variant="ghost"
								size="small"
								:title="i18n.baseText('agents.builder.agent.model.defaultSelected.dismiss')"
								data-testid="agent-default-model-hint-dismiss"
								@click="defaultModelHint = false"
							/>
						</div>
					</N8nCallout>
					<N8nCallout
						v-if="modelChangedNotice && !props.disabled"
						theme="info"
						slim
						:class="$style.defaultHint"
						data-testid="agent-model-changed-notice"
					>
						<div :class="$style.defaultHintBody">
							<span :class="$style.defaultHintText">
								<strong>{{ i18n.baseText('agents.modelPicker.modelChanged.title') }}</strong>
								{{
									i18n.baseText('agents.modelPicker.modelChanged.description', {
										interpolate: modelChangedNotice,
									})
								}}
							</span>
							<N8nIconButton
								icon="x"
								variant="ghost"
								size="small"
								:title="i18n.baseText('agents.builder.agent.model.defaultSelected.dismiss')"
								data-testid="agent-model-changed-notice-dismiss"
								@click="modelChangedNotice = null"
							/>
						</div>
					</N8nCallout>
				</div>
			</div>
			<div
				v-if="props.showModel && props.showInstructions"
				:class="$style.divider"
				aria-hidden="true"
			></div>
			<div
				v-if="props.showInstructions"
				:class="$style.field"
				data-testid="agent-instructions-panel"
			>
				<div :class="[$style.label, props.disabled && shared.disabled]">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{ i18n.baseText('agents.builder.agent.instructions.label') }}
						<N8nText step="sm" bold color="danger">*</N8nText>
					</N8nText>
					<N8nText step="sm" color="text-light">
						{{ i18n.baseText('agents.builder.agent.instructions.description') }}
					</N8nText>
				</div>
				<N8nMarkdownEditor
					ref="instructionsEditor"
					:id="instructionsEditorId"
					:class="$style.instructionsDocument"
					:model-value="instructions"
					:disabled="props.disabled"
					:placeholder="i18n.baseText('agents.builder.agent.instructions.placeholder')"
					show-toolbar="floating"
					expanded-view-toolbar-mode="always"
					expanded-view-min-height="min(60dvh, calc(var(--height--5xl) * 5))"
					variant="contained"
					allowExpandedView
					data-testid="agent-instructions-document"
					@update:model-value="onInstructionsInput"
				/>
			</div>
		</div>
	</AgentPanel>
</template>

<style module>
.panels {
	display: flex;
	align-items: stretch;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
}

.panels > * {
	flex: 1;
	min-width: 0;
}

.instructionsDocument {
	display: block;
	width: 100%;
}

.instructionsDocument:disabled {
	opacity: 0.5;
	pointer-events: none;
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.label {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	user-select: none;
}

.defaultHint {
	margin-top: var(--spacing--3xs);
}

.defaultHintBody {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
}

.defaultHintText {
	flex: 1;
	min-width: 0;
}

.divider {
	flex: initial;
	height: 1px;
	background-color: var(--border-color--subtle);
	margin-inline: calc(var(--spacing--sm) * -1);
}
</style>
