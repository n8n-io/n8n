<script setup lang="ts">
import AgentPanel from './AgentPanel.vue';
/**
 * Combined editor for the core agent fields: name, model, and instructions.
 * Credential selection is handled inside the model picker — no separate
 * credential field.
 */
import { computed, reactive, ref, useId, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import { N8nCallout, N8nIconButton, N8nMarkdownEditor, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import { getDebounceTime } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME } from '@/app/constants/durations';
import { useToast } from '@n8n/composables/useToast';
import { useAgentProjectId } from '../composables/useAgentProjectId';
import { useUsersStore } from '@n8n/stores/users.store';
import shared from '../styles/agent-panel.module.scss';
import { AI_GATEWAY_MANAGED_TAG, type AgentCatalogModel } from '@n8n/api-types';
import { useAgentModelCredentials } from '../composables/useAgentModelCredentials';
import { useAgentModelPickerState } from '../composables/useAgentModelPickerState';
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
import {
	CHAT_MODEL_NODE_PROVIDER,
	installedNodeTypeOf,
	type InstalledChatModelSelection,
} from '@/features/agents/model-providers';
import { useInstalledChatModels } from '@/features/agents/composables/useInstalledChatModels';
import { resolveModelCapabilities } from '../provider-capabilities';
import type { AgentJsonConfig } from '../types';
import { parseModelString, modelToString, sanitizeModelId } from '../utils/model-string';
import { normalizeWebSearchForModelChange } from '../utils/nativeWebSearch';
import { normalizePromptCachingForModelChange } from '../utils/promptCaching';
import { normalizeReasoningForModelChange } from '../utils/reasoning';
import AgentModelSelector from './AgentModelSelector.vue';
import AgentModelPicker from './model-picker/AgentModelPicker.vue';
import type {
	ModelPickerProviderId,
	ModelPickerSelection,
} from '@/features/agents/components/model-picker/modelPicker.utils';
import { useAgentModelPickerFlag } from '@/features/agents/composables/useAgentModelPickerFlag';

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
	getCatalogForPicker,
	getDefaultModelForPicker,
	getVerifiedModels,
	getVerificationStatus,
	loadVerifiedModels,
	isLoading,
} = useModelCatalog();

const projectId = useAgentProjectId(() => props.projectId);
const isModelPickerEnabled = useAgentModelPickerFlag();

const {
	credentialsByProvider,
	isLoading: credentialsLoading,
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

const installedChatModels = useInstalledChatModels(projectId, () => props.config?.credential);

/** Set when the agent runs a chat model node from a community package or a custom extension. */
const selectedInstalledModel = computed<InstalledChatModelSelection | null>(() => {
	const parsed = parseModelString(modelToString(props.config?.model));
	const credentialId = props.config?.credential;
	if (parsed?.provider !== CHAT_MODEL_NODE_PROVIDER || !credentialId) return null;
	const nodeType = installedChatModels.groupOfCredential(credentialId)?.nodeType ?? null;
	return { nodeType, model: parsed.name, credentialId };
});

function onInstalledModelChange({ model, credentialId }: InstalledChatModelSelection) {
	defaultModelHint.value = false;
	const modelId = `${CHAT_MODEL_NODE_PROVIDER}/${model}`;
	emit('update:config', {
		model: modelId,
		credential: credentialId,
		// The node's model list has no reasoning flag, so reasoning stays as it is.
		...settingsForModelChange(modelId, undefined),
	});
}

/** Like for Ollama, the credential selects the model list, so a model pick saves it. */
function onSelectInstalledCredential(nodeType: string, credentialId: string) {
	installedChatModels.selectCredential(nodeType, credentialId);
}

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
		// The credential's list can lack the model. The catalog still knows its name.
		name: getModelInfo(parsed.provider, parsed.name)?.name ?? parsed.name,
		description: null,
		createdAt: null,
		metadata: {
			functionCalling: false,
			available: true,
		},
	};
});

function settingsForModelChange(
	model: string,
	supportsReasoning: AgentCatalogModel['reasoning'],
): Partial<AgentJsonConfig> {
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
	const reasoningChanges = normalizeReasoningForModelChange(normalizedConfig, supportsReasoning);
	return { ...webSearchChanges, ...promptCachingChanges, ...reasoningChanges };
}

function onPickerChange(selection: Pick<ModelPickerSelection, 'provider' | 'model'>) {
	const nodeType = installedNodeTypeOf(selection.provider);
	if (nodeType === undefined) {
		if (isAgentModelProvider(selection.provider)) {
			onModelChange({ provider: selection.provider, model: selection.model });
		}
		return;
	}
	const credentialId = installedChatModels.groups.value.find(
		(group) => group.nodeType === nodeType,
	)?.credentialId;
	if (credentialId) onInstalledModelChange({ nodeType, model: selection.model, credentialId });
}

function onPickerSelectCredential(provider: ModelPickerProviderId, credentialId: string) {
	const nodeType = installedNodeTypeOf(provider);
	if (nodeType === undefined) {
		if (isAgentModelProvider(provider)) onSelectCredential(provider, credentialId);
		return;
	}
	onSelectInstalledCredential(nodeType, credentialId);
	// Like a built-in provider in the new picker, the node that the agent runs binds it at once.
	if (selectedInstalledModel.value?.nodeType === nodeType) {
		emit('update:config', { credential: credentialId });
	}
}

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

function onModelChange(selection: AgentModelSelection, source: 'user' | 'auto' = 'user') {
	const credentialId =
		source === 'user'
			? pickerCredentials.value?.[selection.provider]
			: effectiveCredentials.value?.[selection.provider];
	if (!credentialId) {
		showError(new Error(i18n.baseText('credentials.noResults')), i18n.baseText('error'));
		return;
	}
	const modelName = sanitizeModelId(selection.provider, selection.model);
	const model = `${selection.provider}/${modelName}`;
	const settingsChanges = settingsForModelChange(
		model,
		getModelInfo(selection.provider, modelName, credentialId)?.reasoning,
	);
	// A default applied by the resolver surfaces a hint so the user knows they
	// can change it; any explicit user pick clears the hint.
	defaultModelHint.value = source === 'auto';
	if (selection.provider === 'ollama' && pendingOllamaCredential.value) {
		selectCredential('ollama', credentialId);
		pendingOllamaCredential.value = null;
	}
	emit(
		'update:config',
		{
			model,
			credential: credentialId,
			...settingsChanges,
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

/**
 * A new agent has no model until its default arrives: first the credentials, then the model
 * list of the default provider. The picker shows its placeholders meanwhile, not an empty choice.
 * A failed fetch ends the wait, so the user can pick a model.
 */
const defaultModelLoading = computed(() => {
	if (props.disabled || modelToString(props.config?.model)) return false;
	if (!initialDefaultSeeded.value) return credentialsLoading.value;
	const provider = pendingDefaultProvider.value;
	const credentialId = provider ? effectiveCredentials.value?.[provider] : undefined;
	if (!provider || !credentialId || !projectId.value) return false;
	const status = getVerificationStatus(projectId.value, provider, credentialId);
	return status === 'idle' || status === 'loading';
});

function onSelectCredential(provider: AgentModelProvider, credentialId: string | null) {
	// The old selector stages an Ollama credential until the user picks a model of that server.
	// The new picker binds it at once when the agent runs Ollama, as for other providers.
	if (provider === 'ollama' && !(isModelPickerEnabled.value && configProvider.value === 'ollama')) {
		pendingOllamaCredential.value = credentialId;
		return;
	}
	applyCredential(provider, credentialId);
}

/** Makes the credential the one its provider uses, and binds it when it serves the agent's model. */
function applyCredential(provider: AgentModelProvider, credentialId: string | null) {
	selectCredential(provider, credentialId);
	const parsed = parseModelString(modelToString(props.config?.model));
	if (parsed?.provider === provider && credentialId) {
		emit('update:config', { credential: credentialId });
	}
}

// Reactive, so the template reads its refs without .value.
const picker = reactive(
	useAgentModelPickerState({
		projectId,
		selected: selectedAgent,
		installedGroups: installedChatModels.groups,
		installedSelected: selectedInstalledModel,
		boundCredential: () => props.config?.credential,
		credentials: pickerCredentials,
		models: pickerModels,
		modelCredentials: {
			credentialsByProvider,
			isLoading: credentialsLoading,
			getCredentialsForProvider,
			supportsManagedCredits,
		},
		catalog: { getCatalogForPicker, getVerifiedModels, loadVerifiedModels },
		// Not onSelectCredential: it only stages an Ollama credential.
		useCredential: (provider, credentialId) => {
			// A staged Ollama credential would override the new one in the picker.
			if (provider === 'ollama') pendingOllamaCredential.value = null;
			applyCredential(provider, credentialId);
		},
	}),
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
						:models="picker.rows"
						:catalog="picker.catalog"
						:selected="picker.selection"
						:credential-name="picker.selectedCredentialName"
						:credential-missing="picker.isCredentialMissing"
						:model-unavailable="picker.isModelUnavailable"
						:providers="picker.providers"
						:gateway-balance="picker.gatewayBalance"
						:default-model-key="defaultModelKey"
						:can-create-credential="picker.canCreateCredential"
						:providers-loading="picker.providersLoading"
						:default-loading="defaultModelLoading"
						:project-id="projectId"
						:is-loading="isLoading"
						data-testid="agent-model-picker"
						@change="onPickerChange"
						@select-credential="onPickerSelectCredential"
						@credential-created="picker.onCredentialCreated"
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
						:installed-chat-models="installedChatModels.groups.value"
						:selected-installed-model="selectedInstalledModel"
						data-testid="agent-model-selector"
						@change="onModelChange"
						@select-credential="onSelectCredential"
						@change-installed="onInstalledModelChange"
						@select-installed-credential="onSelectInstalledCredential"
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
