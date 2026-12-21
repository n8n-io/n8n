<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type {
	InstanceAiConnectionUpdate,
	InstanceAiModelApiFormat,
	InstanceAiModelConnectionUpdate,
	InstanceAiProviderConnection,
	InstanceAiVerificationFailure,
	InstanceAiVerificationResponse,
} from '@n8n/api-types';
import { hasCustomModelDefaults } from '@n8n/api-types';
import {
	N8nAlertDialog,
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIcon,
	N8nInput,
	N8nInputLabel,
	N8nLink,
	N8nRadioGroup,
	N8nRadioGroupItem,
	N8nCombobox,
	N8nSelect2,
	N8nText,
	type SelectValue,
} from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import {
	CREDENTIAL_EMPTY_VALUE,
	DOMAIN_RESTRICTION_FIELDS,
	type ICredentialDataDecryptedObject,
} from 'n8n-workflow';
import { TIME } from '@/app/constants/durations';
import { provideWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import CredentialInputs from '@/features/credentials/components/CredentialEdit/CredentialInputs.vue';
import { useCredentialForm } from '@/features/credentials/composables/useCredentialForm';
import { useCredentialTypesLoad } from '@/features/credentials/composables/useCredentialTypesLoad';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { SANDBOX_PROVIDER_LABELS } from '../constants';
import { useInstanceCredentialTest } from '../composables/useInstanceCredentialTest';
import { useModelConnectionLabels } from '@/features/ai/instanceAi/composables/useModelConnectionLabels';
import {
	INSTANCE_AI_MODEL_PROVIDERS,
	MODEL_CREDENTIAL_FORMS,
	modelProviderForCredentialType,
	INSTANCE_AI_CURATED_MODELS,
	INSTANCE_AI_SANDBOX_PROVIDERS,
	INSTANCE_AI_SEARCH_PROVIDERS,
	type InstanceAiModelProvider,
	type InstanceAiSearchProvider,
} from '../instanceAiConnection.constants';
import { getAllInstanceAiModelOptions, getInstanceAiModelOptions } from '../instanceAiModelCatalog';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { sanitizeFailureDetail } from './sanitizeFailureDetail';
import type { InstanceAiOnboardingStep } from './useInstanceAiOnboarding';

const DAYTONA_API_URL = 'https://app.daytona.io/api';
const N8N_SANDBOX_HEADER = 'x-api-key';
const STATIC_SECRET_MASK = '••••••••••••';
const SANDBOX_DOCS_URL =
	'https://docs.n8n.io/deploy/host-n8n/configure-n8n/set-up-n8n-assistant#setup-2-self-host-the-sandbox-manually-advanced';
const SEARCH_DOCS_URL =
	'https://docs.n8n.io/deploy/host-n8n/configure-n8n/set-up-n8n-assistant#enable-web-search';
const BRAVE_SEARCH_KEYS_URL = 'https://api-dashboard.search.brave.com/app/keys';
const ENV_DOCS_URL = 'https://docs.n8n.io/deploy/host-n8n/configure-n8n/set-up-n8n-assistant';
const SUCCESS_PAUSE_MS = TIME.SECOND * 1.5;
const DEFAULT_MODEL_PROVIDER = INSTANCE_AI_MODEL_PROVIDERS[0]!;
const DEFAULT_MODEL_NAME = INSTANCE_AI_CURATED_MODELS[DEFAULT_MODEL_PROVIDER.id][0] ?? '';
const CONNECTION_NAME_MIN_LENGTH = 3;
const CONNECTION_NAME_MAX_LENGTH = 128;
type VerificationSuccess = Extract<InstanceAiVerificationResponse, { ok: true }>;
/**
 * What the model step does:
 * - `first`: the form for the first connection.
 * - `new`: the form for one more connection.
 * - `edit`: the form of a saved connection.
 * - `use`: one saved connection and its model, with no connection data.
 * - `locked`: the connection comes from the environment.
 */
type ModelMode = 'first' | 'new' | 'edit' | 'model' | 'locked';
const VERIFICATION_FAILURE_COPY: Record<InstanceAiVerificationFailure, BaseTextKey> = {
	unauthorized: 'instanceAi.onboarding.verification.unauthorized',
	forbidden: 'instanceAi.onboarding.verification.forbidden',
	timeout: 'instanceAi.onboarding.verification.timeout',
	rate_limited: 'instanceAi.onboarding.verification.rate_limited',
	quota_exceeded: 'instanceAi.onboarding.verification.quota_exceeded',
	unreachable: 'instanceAi.onboarding.verification.unreachable',
	invalid_response: 'instanceAi.onboarding.verification.invalid_response',
	provider_error: 'instanceAi.onboarding.verification.provider_error',
};

const props = withDefaults(
	defineProps<{
		open: boolean;
		step: InstanceAiOnboardingStep;
		editMode: boolean;
		sequence: InstanceAiOnboardingStep[];
		modelValue: string;
		sandboxValue: string;
		searchValue: string;
		composeFastPath: boolean;
		surface?: 'onboarding' | 'settings';
		allowUnchanged?: boolean;
		/** What the model step does. Without it, the step picks the mode from the saved state. */
		modelMode?: 'new' | 'edit' | 'model';
		/** The connection that the model step edits or sets as active. The default is the active connection. */
		modelConnectionId?: string;
	}>(),
	{
		surface: 'onboarding',
		allowUnchanged: false,
		modelMode: undefined,
		modelConnectionId: undefined,
	},
);

const emit = defineEmits<{
	'update:open': [value: boolean];
	advance: [];
	back: [];
	edit: [step: Exclude<InstanceAiOnboardingStep, 'done'>];
	completed: [];
}>();

const i18n = useI18n();
const store = useInstanceAiSettingsStore();
const credentialsStore = useCredentialsStore();
const credentialTypesLoad = useCredentialTypesLoad();
// The fields of a credential are node parameter inputs, which read a workflow document
provideWorkflowDocumentStore();
const { credentialTestError, testSavedCredential } = useInstanceCredentialTest();
const { connectionLabel, connectionDescription, newConnectionName, isSupportedConnection } =
	useModelConnectionLabels();

const busy = ref(false);
const failure = ref<InstanceAiVerificationFailure | null>(null);
const failureDetail = ref<string | null>(null);
const success = ref<VerificationSuccess | null>(null);
const modelProvider = ref<InstanceAiModelProvider>('anthropic');
// The sign-in method of an option with more than one credential type. Empty means the first type.
const chosenCredentialType = ref('');
const modelApiKey = ref('');
const modelName = ref<string>(DEFAULT_MODEL_NAME);
const modelApiFormat = ref<InstanceAiModelApiFormat>('auto');
const sandboxProvider = ref<'n8n-sandbox' | 'daytona' | null>(null);
const sandboxServiceUrl = ref('');
const sandboxApiKey = ref('');
const daytonaApiKey = ref('');
const searchProvider = ref<InstanceAiSearchProvider | 'native' | null>(null);
const searchInput = ref('');
const selectedExistingCredentialId = ref('');
const connectionName = ref('');
/** The name that the form started with. A default name follows the provider until the user edits it. */
const initialConnectionName = ref('');
const connectionNameEdited = ref(false);
/** The wizard has no list, so "Add another connection" changes the mode of the step. */
const addsAnotherConnection = ref(false);
const discardDialogOpen = ref(false);
/** The saved data of an edited connection whose form shows only some of its fields. A save keeps the others. */
const savedConnectionData = ref<ICredentialDataDecryptedObject>({});
const baseline = ref('');
/** The form holds the saved state. Before that, a difference from the baseline is not input. */
const hydrated = ref(false);
let hydrationGeneration = 0;

const modelConfig = computed(
	() =>
		INSTANCE_AI_MODEL_PROVIDERS.find(({ id }) => id === modelProvider.value) ??
		DEFAULT_MODEL_PROVIDER,
);
// An option without an API key shows the fields of its credential type
const inlineCredentialType = computed(() => {
	const { placeholder, credentialTypes } = modelConfig.value;
	// An edit of an old custom endpoint, which is an OpenAI credential with a URL, keeps its type
	if (chosenCredentialType.value === 'openAiApi') return 'openAiApi';
	if (placeholder !== undefined) return undefined;
	return credentialTypes.find((type) => type === chosenCredentialType.value) ?? credentialTypes[0];
});
// The form holds the fields of that type, and the wizard saves them
const inlineCredential = useCredentialForm({ mode: 'new', activeId: inlineCredentialType });
const inlineCredentialForm = computed(() =>
	inlineCredentialType.value ? MODEL_CREDENTIAL_FORMS[inlineCredentialType.value] : undefined,
);

const modelConnectionLocked = computed(() => store.settings?.envManaged?.model?.provider === true);
const readOnly = computed(() => !store.canManageInstanceCredentials);
// The mode and its connection are set when the step opens. A save changes the saved state,
// and the step must not change its mode while it closes.
const activeModelMode = ref<ModelMode>('first');
/** The saved connection that the step edits or sets as active. */
const targetModelConnection = ref<InstanceAiProviderConnection>();
const targetIsActive = ref(false);
/** A connection was active when the step opened. */
const hadActiveModelConnection = ref(false);

function resolveModelMode(): void {
	const active = store.instanceModelCredentials.find(
		({ id }) => id === store.settings?.modelCredentialId,
	);
	const target = props.modelConnectionId
		? store.instanceModelCredentials.find(({ id }) => id === props.modelConnectionId)
		: active;
	let mode: ModelMode;
	if (modelConnectionLocked.value) mode = 'locked';
	else if (props.modelMode === 'new') mode = 'new';
	else if (!target) mode = 'first';
	else if (props.modelMode) mode = props.modelMode;
	else if (addsAnotherConnection.value) mode = 'new';
	// A user without credential rights cannot read the connection data, and the form cannot show each type
	else mode = readOnly.value || !isSupportedConnection(target) ? 'model' : 'edit';
	activeModelMode.value = mode;
	// In the wizard, "Back to {name}" needs the active connection while the form is for a new one
	targetModelConnection.value = mode === 'locked' || mode === 'first' ? undefined : target;
	targetIsActive.value = target !== undefined && target.id === active?.id;
	hadActiveModelConnection.value = active !== undefined;
}
const showConnectionName = computed(
	() =>
		props.step === 'model' && (activeModelMode.value === 'new' || activeModelMode.value === 'edit'),
);
const connectionNameValid = computed(() => {
	const { length } = connectionName.value.trim();
	return length >= CONNECTION_NAME_MIN_LENGTH && length <= CONNECTION_NAME_MAX_LENGTH;
});
const inlineCredentialFields = computed(() => {
	const { fields, requiredFields = [] } = inlineCredentialForm.value ?? {};
	return inlineCredential.credentialProperties.value.flatMap((field) => {
		const shown = fields
			? fields.includes(field.name)
			: // The domain restriction of a credential limits the HTTP Request node, which the Assistant does not use
				!DOMAIN_RESTRICTION_FIELDS.some(({ name }) => name === field.name);
		if (!shown) return [];
		return requiredFields.includes(field.name) ? [{ ...field, required: true }] : [field];
	});
});
const inlineCredentialFilled = computed(() => {
	const data = inlineCredential.credentialData.value;
	const requiredFields = inlineCredentialForm.value?.requiredFields ?? [];
	return (
		inlineCredentialFields.value.length > 0 &&
		inlineCredential.requiredPropertiesFilled.value &&
		requiredFields.every((name) => Boolean(data[name]))
	);
});
const inlineCredentialEditable = computed(
	() =>
		inlineCredentialType.value !== undefined &&
		!modelConnectionLocked.value &&
		!selectedExistingCredentialId.value,
);
const signInItems = computed(() =>
	modelConfig.value.credentialTypes.map((type) => {
		const label = MODEL_CREDENTIAL_FORMS[type]?.label;
		return { value: type, label: label ? i18n.baseText(label) : type };
	}),
);
const modelNameLocked = computed(() => store.settings?.envManaged?.model?.model === true);
const modelApiFormatLocked = computed(() => store.settings?.envManaged?.model?.apiFormat === true);
// Only an option whose endpoint can serve both APIs has a choice of API format.
// A model with built-in defaults always uses Chat Completions, so it has none.
const showModelApiFormat = computed(
	() =>
		modelConfig.value.apiFormatHint !== undefined &&
		// A saved connection of a type that the form cannot show has no choice
		(!selectedExistingCredential.value ||
			isSupportedConnection(selectedExistingCredential.value)) &&
		!modelConnectionLocked.value &&
		!hasCustomModelDefaults(modelName.value),
);
// A hidden or environment-managed control leaves the choice out of the requests.
const chosenModelApiFormat = computed<InstanceAiModelApiFormat>(() =>
	showModelApiFormat.value && !modelApiFormatLocked.value ? modelApiFormat.value : 'auto',
);
const modelApiFormatItems = computed<Array<{ value: InstanceAiModelApiFormat; label: string }>>(
	() => [
		{ value: 'auto', label: i18n.baseText('instanceAi.onboarding.model.apiFormat.auto') },
		{
			value: 'responses',
			label: i18n.baseText('instanceAi.onboarding.model.apiFormat.responses'),
		},
		{ value: 'chat', label: i18n.baseText('instanceAi.onboarding.model.apiFormat.chat') },
	],
);
const modelHint = computed(() => {
	const key = modelConfig.value.modelHint;
	return key ? i18n.baseText(key) : undefined;
});
const modelOptions = computed(() =>
	modelConnectionLocked.value
		? getAllInstanceAiModelOptions(store.modelCatalog, modelName.value)
		: getInstanceAiModelOptions(modelProvider.value, store.modelCatalog, modelName.value),
);
const sandboxEnvManaged = computed(() => store.settings?.sandboxEnvConfigured === true);
const searchEnvManaged = computed(() => store.settings?.searchEnvConfigured === true);
const nativeSearchAvailable = computed(
	() =>
		!store.isProxyEnabled &&
		!store.isCloudManaged &&
		!searchEnvManaged.value &&
		store.settings?.searchNativeAvailable === true &&
		(!store.isEnvManagedPermission('webSearch') ||
			store.getPermission('webSearch') === 'always_allow'),
);
const searchOptions = computed(() => [
	...(nativeSearchAvailable.value
		? [
				{
					id: 'native',
					label: i18n.baseText('instanceAi.onboarding.search.native'),
					description: i18n.baseText('instanceAi.onboarding.search.nativeDescription'),
					badge: i18n.baseText('settings.n8nAgent.search.recommended'),
				},
			]
		: []),
	...INSTANCE_AI_SEARCH_PROVIDERS.map(({ id, label }) => ({
		id,
		label,
		description:
			id === 'searxng'
				? i18n.baseText('instanceAi.onboarding.search.searxngDescription')
				: i18n.baseText('instanceAi.onboarding.search.braveDescription'),
		badge:
			id === 'searxng' && !nativeSearchAvailable.value
				? i18n.baseText('instanceAi.onboarding.search.free')
				: undefined,
	})),
	{
		id: 'disabled',
		label: i18n.baseText('instanceAi.onboarding.search.disable'),
		description: i18n.baseText('instanceAi.onboarding.search.disabledDescription'),
		badge: undefined,
	},
]);
const isProxyDaytonaSelection = computed(
	() =>
		props.step === 'sandbox' &&
		store.isProxyEnabled &&
		sandboxProvider.value === 'daytona' &&
		!selectedExistingCredentialId.value,
);

function assignedCredentialId(): string | null {
	if (props.step === 'model') return store.settings?.modelCredentialId ?? null;
	if (props.step === 'sandbox') {
		return store.settings?.sandboxProvider === 'daytona'
			? (store.settings?.daytonaCredentialId ?? null)
			: (store.settings?.n8nSandboxCredentialId ?? null);
	}
	if (props.step === 'search') return store.settings?.searchCredentialId ?? null;
	return null;
}

function credentialProviderLabel(credential: InstanceAiProviderConnection): string {
	if (credential.type === 'daytonaApi') return SANDBOX_PROVIDER_LABELS.daytona;
	if (credential.type === 'httpHeaderAuth') return SANDBOX_PROVIDER_LABELS['n8n-sandbox'];
	return credentialsStore.getCredentialTypeByName(credential.type)?.displayName ?? credential.type;
}

const allCompatibleCredentials = computed(() => {
	if (props.step === 'done') return [];
	const credentials =
		props.step === 'model' ? store.instanceModelCredentials : store.serviceCredentials;
	const allowedTypes = new Set<string>(
		props.step === 'model'
			? INSTANCE_AI_MODEL_PROVIDERS.flatMap(({ credentialTypes }) => credentialTypes)
			: props.step === 'sandbox'
				? ['daytonaApi', 'httpHeaderAuth']
				: INSTANCE_AI_SEARCH_PROVIDERS.map(({ credentialType }) => credentialType),
	);
	return credentials.filter((credential) => allowedTypes.has(credential.type));
});

const compatibleCredentials = computed(() => {
	const assignedId = assignedCredentialId();
	return allCompatibleCredentials.value.filter(
		(credential) => readOnly.value || credential.id !== assignedId,
	);
});

// The model step has no select, so its connection can be the active connection
const selectedExistingCredential = computed(() =>
	(props.step === 'model' ? store.instanceModelCredentials : compatibleCredentials.value).find(
		({ id }) => id === selectedExistingCredentialId.value,
	),
);
const editableConnectionLabel = computed(() =>
	assignedCredentialId()
		? i18n.baseText('instanceAi.onboarding.existingConnection.current')
		: i18n.baseText('instanceAi.onboarding.existingConnection.new'),
);
const environmentManaged = computed(() => {
	if (props.step === 'model') return modelConnectionLocked.value;
	if (props.step === 'sandbox') return sandboxEnvManaged.value;
	if (props.step === 'search') return searchEnvManaged.value;
	return false;
});
// Only the sandbox and web search steps have this select. The model step starts from the Settings page.
const showExistingCredentialSelect = computed(
	() =>
		props.surface === 'settings' &&
		props.step !== 'model' &&
		!environmentManaged.value &&
		allCompatibleCredentials.value.length > 1,
);

function formSnapshot(): string {
	return JSON.stringify({
		connectionName: connectionName.value.trim(),
		modelProvider: modelProvider.value,
		inlineCredentialType: inlineCredentialType.value,
		modelApiKey: modelApiKey.value,
		inlineCredential: inlineCredential.credentialData.value,
		modelName: modelName.value,
		modelApiFormat: modelApiFormat.value,
		sandboxProvider: sandboxProvider.value,
		sandboxServiceUrl: sandboxServiceUrl.value,
		sandboxApiKey: sandboxApiKey.value,
		daytonaApiKey: daytonaApiKey.value,
		searchProvider: searchProvider.value,
		searchValue: searchInput.value,
		selectedExistingCredentialId: selectedExistingCredentialId.value,
	});
}

const changed = computed(() => formSnapshot() !== baseline.value);
/** A switch to a saved connection needs no change in the form. */
const switchesConnection = computed(
	() => props.step === 'model' && activeModelMode.value === 'model' && !targetIsActive.value,
);
const stepReady = computed(() => {
	if (props.step === 'done') return true;
	if (props.step === 'model') {
		if (modelConnectionLocked.value)
			return modelNameLocked.value || modelName.value.trim().length > 0;
		if (selectedExistingCredentialId.value) return modelName.value.trim().length > 0;
		return Boolean(
			modelName.value.trim() &&
				(inlineCredentialType.value ? inlineCredentialFilled.value : modelApiKey.value.trim()),
		);
	}
	if (props.step === 'sandbox') {
		if (sandboxEnvManaged.value) return true;
		if (selectedExistingCredentialId.value) {
			return sandboxProvider.value === 'n8n-sandbox'
				? Boolean(sandboxServiceUrl.value.trim())
				: true;
		}
		if (isProxyDaytonaSelection.value) return true;
		if (sandboxProvider.value === 'daytona') return Boolean(daytonaApiKey.value.trim());
		if (sandboxProvider.value === 'n8n-sandbox') {
			return Boolean(sandboxServiceUrl.value.trim() && sandboxApiKey.value.trim());
		}
		return false;
	}
	if (searchEnvManaged.value) return true;
	if (selectedExistingCredentialId.value) return true;
	if (searchProvider.value === 'native') return nativeSearchAvailable.value;
	if (searchProvider.value === 'disabled') return true;
	return Boolean(searchProvider.value && searchInput.value.trim());
});
const primaryDisabled = computed(
	() =>
		busy.value ||
		!stepReady.value ||
		(props.editMode &&
			environmentManaged.value &&
			(props.step !== 'model' || modelNameLocked.value)) ||
		(props.editMode && !props.allowUnchanged && !changed.value && !switchesConnection.value),
);
const canGoBack = computed(() => {
	if (props.editMode) return false;
	return props.sequence.indexOf(props.step) > 0 && props.step !== 'done';
});
const visibleSetupSteps = computed(() => props.sequence.filter((step) => step !== 'done'));
const primaryLabel = computed(() => {
	if (busy.value) return i18n.baseText('instanceAi.onboarding.wizard.testing');
	if (props.step === 'done') return i18n.baseText('instanceAi.onboarding.wizard.startUsing');
	if (!props.editMode) return i18n.baseText('instanceAi.onboarding.wizard.continue');
	if (props.step === 'model' && activeModelMode.value === 'new') {
		return i18n.baseText('instanceAi.modelConnections.action.add');
	}
	if (switchesConnection.value)
		return i18n.baseText('instanceAi.modelConnections.action.setActive');
	return i18n.baseText('generic.save');
});
const settingsTestPrefix = computed(() =>
	props.step === 'done' ? 'n8n-agent' : `n8n-agent-${props.step}`,
);
const dialogTestId = computed(() =>
	props.surface === 'settings' ? `${settingsTestPrefix.value}-dialog` : 'assistant-setup-wizard',
);
const primaryTestId = computed(() =>
	props.surface === 'settings' ? `${settingsTestPrefix.value}-dialog-save` : 'wizard-primary',
);
const cancelTestId = computed(() =>
	props.surface === 'settings' ? `${settingsTestPrefix.value}-dialog-cancel` : 'wizard-cancel',
);
const backTestId = computed(() =>
	props.surface === 'settings' ? `${settingsTestPrefix.value}-dialog-back` : 'wizard-back',
);
const progressTestId = computed(() =>
	props.surface === 'settings' ? `${settingsTestPrefix.value}-dialog-step` : 'wizard-progress',
);
const existingCredentialTestId = computed(() =>
	props.surface === 'settings'
		? `${settingsTestPrefix.value}-existing-credential-select`
		: 'assistant-existing-credential',
);

function readString(data: unknown, field: string): string {
	if (typeof data !== 'object' || data === null) return '';
	const value = Reflect.get(data, field);
	return typeof value === 'string' ? value : '';
}

async function credentialData(
	id: string | null | undefined,
): Promise<ICredentialDataDecryptedObject | undefined> {
	if (!id) return undefined;
	try {
		const credential = await credentialsStore.getCredentialData({ id });
		if (!credential || typeof credential.data !== 'object') return undefined;
		return credential.data;
	} catch {
		return undefined;
	}
}

function applyExistingCredential(credential: InstanceAiProviderConnection): void {
	selectedExistingCredentialId.value = credential.id;
	if (props.step === 'model') {
		// A type that the form cannot show has no model list, as the custom option
		modelProvider.value = modelProviderForCredentialType(credential.type) ?? 'custom';
		// The model that this connection ran last, when n8n has a record of it
		modelName.value =
			credential.modelName ||
			(credential.id === assignedCredentialId() ? store.settings?.modelName : null) ||
			INSTANCE_AI_CURATED_MODELS[modelProvider.value][0] ||
			'';
		modelApiFormat.value =
			credential.modelApiFormat ??
			(credential.id === assignedCredentialId() ? store.settings?.modelApiFormat : undefined) ??
			'auto';
	} else if (props.step === 'sandbox') {
		sandboxProvider.value = credential.type === 'daytonaApi' ? 'daytona' : 'n8n-sandbox';
	} else if (props.step === 'search') {
		searchProvider.value = credential.type === 'braveSearchApi' ? 'brave' : 'searxng';
	}
}

async function selectExistingCredential(value: unknown): Promise<void> {
	const credential = compatibleCredentials.value.find(({ id }) => id === value);
	if (credential) {
		applyExistingCredential(credential);
		return;
	}
	selectedExistingCredentialId.value = '';
	const generation = ++hydrationGeneration;
	if (props.step === 'model') await hydrateModel(generation);
	if (props.step === 'sandbox') await hydrateSandbox(generation);
	if (props.step === 'search') await hydrateSearch(generation);
}

/** Fills the credential fields with the saved values, and each other field with its default. */
function setInlineCredential(saved: ICredentialDataDecryptedObject = {}): void {
	// A saved credential also carries values that are not fields, such as its owner
	const fields = new Set(inlineCredential.mergedProperties.value.map(({ name }) => name));
	const values = inlineCredentialForm.value?.toFormData?.(saved) ?? saved;
	inlineCredential.credentialData.value = {
		...Object.fromEntries(
			// A saved empty secret comes back as a placeholder, which is not a value
			Object.entries(values).filter(
				([name, value]) => fields.has(name) && value !== CREDENTIAL_EMPTY_VALUE,
			),
		),
		// The fixed values also decide which fields the form shows
		...inlineCredentialForm.value?.fixedValues,
	};
	inlineCredential.setCredentialPropertyDefaults();
}

// The credential types can load after the wizard opens. The fields take their defaults then.
watch(inlineCredential.credentialType, () => inlineCredential.setCredentialPropertyDefaults());

function setConnectionName(name: string): void {
	connectionName.value = name;
	initialConnectionName.value = name;
	connectionNameEdited.value = false;
}

function onConnectionNameInput(value: string): void {
	connectionName.value = value;
	connectionNameEdited.value = true;
}

async function hydrateModel(generation: number): Promise<void> {
	resolveModelMode();
	selectedExistingCredentialId.value = '';
	modelProvider.value = 'anthropic';
	chosenCredentialType.value = '';
	modelApiKey.value = '';
	setInlineCredential();
	savedConnectionData.value = {};
	setConnectionName('');
	modelName.value = store.settings?.modelName || DEFAULT_MODEL_NAME;
	modelApiFormat.value = store.settings?.modelApiFormat ?? 'auto';
	if (modelConnectionLocked.value) {
		if (modelNameLocked.value) modelName.value = '';
		return;
	}
	const mode = activeModelMode.value;
	const connection = targetModelConnection.value;
	if (mode === 'model' && connection) {
		applyExistingCredential(connection);
		return;
	}
	if (mode !== 'edit' || !connection) {
		if (mode === 'new') {
			modelName.value = DEFAULT_MODEL_NAME;
			modelApiFormat.value = 'auto';
		}
		setConnectionName(newConnectionName(modelProvider.value, store.instanceModelCredentials));
		return;
	}
	// The options without an API key take the names of their fields from the credential type
	const [data] = await Promise.all([
		credentialData(connection.id),
		credentialTypesLoad.whenSettled(),
	]);
	if (generation !== hydrationGeneration) return;
	const url = readString(data, 'url');
	modelProvider.value = modelProviderForCredentialType(connection.type) ?? 'openai';
	// The form of a type without its own fields shows the key, or the URL and the key
	if (!inlineCredentialType.value) savedConnectionData.value = data ?? {};
	if (inlineCredentialType.value) {
		chosenCredentialType.value = connection.type;
		setInlineCredential(data);
	} else if (connection.type === 'openAiApi' && url) {
		// Before the custom option had its own credential type, it saved an OpenAI credential with a URL.
		// An edit keeps that type. The key keeps its placeholder, also an empty one, so the server restores it.
		const apiKey = readString(data, 'apiKey');
		modelProvider.value = 'custom';
		chosenCredentialType.value = connection.type;
		inlineCredential.credentialData.value = { url, apiKey: apiKey || CREDENTIAL_EMPTY_VALUE };
	} else {
		modelApiKey.value = readString(data, 'apiKey');
	}
	setConnectionName(connectionLabel(connection));
	const active = connection.id === store.settings?.modelCredentialId;
	modelName.value = connection.modelName || (active ? store.settings?.modelName : null) || '';
	modelApiFormat.value =
		connection.modelApiFormat ?? (active ? store.settings?.modelApiFormat : undefined) ?? 'auto';
}

async function hydrateSandbox(generation: number): Promise<void> {
	selectedExistingCredentialId.value = '';
	sandboxProvider.value = null;
	sandboxServiceUrl.value = store.settings?.n8nSandboxServiceUrl ?? '';
	sandboxApiKey.value = '';
	daytonaApiKey.value = '';
	if (sandboxEnvManaged.value) return;
	const isDaytona = store.settings?.sandboxProvider === 'daytona';
	const credentialId = isDaytona
		? store.settings?.daytonaCredentialId
		: store.settings?.n8nSandboxCredentialId;
	if (!credentialId) return;
	sandboxProvider.value = isDaytona ? 'daytona' : 'n8n-sandbox';
	const assigned = store.serviceCredentials.find(({ id }) => id === credentialId);
	if (readOnly.value && assigned) {
		applyExistingCredential(assigned);
		return;
	}
	const data = await credentialData(credentialId);
	if (generation !== hydrationGeneration) return;
	if (isDaytona) daytonaApiKey.value = readString(data, 'apiKey');
	else sandboxApiKey.value = readString(data, 'value');
}

async function hydrateSearch(generation: number): Promise<void> {
	selectedExistingCredentialId.value = '';
	searchProvider.value = store.settings?.searchDisabled ? 'disabled' : null;
	searchInput.value = '';
	if (searchEnvManaged.value) return;
	if (store.settings?.searchNative && !store.settings.searchDisabled) {
		if (nativeSearchAvailable.value && store.settings.permissions?.webSearch === 'always_allow') {
			searchProvider.value = 'native';
		}
		return;
	}
	const assigned = store.serviceCredentials.find(
		({ id }) => id === store.settings?.searchCredentialId,
	);
	if (!assigned) return;
	if (readOnly.value) {
		applyExistingCredential(assigned);
		return;
	}
	const data = await credentialData(assigned.id);
	if (generation !== hydrationGeneration) return;
	searchProvider.value = assigned.type === 'braveSearchApi' ? 'brave' : 'searxng';
	searchInput.value = readString(data, assigned.type === 'braveSearchApi' ? 'apiKey' : 'apiUrl');
}

async function hydrate(): Promise<void> {
	const generation = ++hydrationGeneration;
	hydrated.value = false;
	failure.value = null;
	failureDetail.value = null;
	success.value = null;
	if (props.step === 'model') await hydrateModel(generation);
	if (props.step === 'sandbox') await hydrateSandbox(generation);
	if (props.step === 'search') await hydrateSearch(generation);
	if (generation !== hydrationGeneration) return;
	await nextTick();
	baseline.value = formSnapshot();
	hydrated.value = true;
}

watch(
	() => [props.open, props.step] as const,
	async ([open]) => {
		if (!open) return;
		addsAnotherConnection.value = false;
		discardDialogOpen.value = false;
		await hydrate();
		if (props.step === 'model' && !inlineCredentialType.value) {
			void store.loadModelCatalog();
		}
	},
	{ immediate: true },
);

watch(
	[
		modelProvider,
		inlineCredentialType,
		modelApiKey,
		() => JSON.stringify(inlineCredential.credentialData.value),
		modelName,
		modelApiFormat,
		sandboxProvider,
		sandboxServiceUrl,
		sandboxApiKey,
		daytonaApiKey,
		searchProvider,
		searchInput,
		selectedExistingCredentialId,
	],
	() => {
		failure.value = null;
		failureDetail.value = null;
		success.value = null;
		credentialTestError.value = '';
	},
);

function selectModelProvider(provider: unknown): void {
	const next = INSTANCE_AI_MODEL_PROVIDERS.find(({ id }) => id === provider);
	if (!next) return;
	selectedExistingCredentialId.value = '';
	modelProvider.value = next.id;
	chosenCredentialType.value = '';
	modelApiKey.value = '';
	setInlineCredential();
	modelName.value = INSTANCE_AI_CURATED_MODELS[next.id][0] ?? '';
	modelApiFormat.value = 'auto';
	// A default name follows the provider. A name that the user typed stays.
	if (!connectionNameEdited.value) {
		connectionName.value = newConnectionName(next.id, store.instanceModelCredentials);
	}
	if (!inlineCredentialType.value) void store.loadModelCatalog();
}

/** The wizard has no list of connections, so it changes between the active connection and a new one. */
async function setAddsAnotherConnection(value: boolean): Promise<void> {
	addsAnotherConnection.value = value;
	await hydrate();
	if (!inlineCredentialType.value) void store.loadModelCatalog();
}

function selectSignIn(value: unknown): void {
	const next = modelConfig.value.credentialTypes.find((type) => type === value);
	if (!next || next === inlineCredentialType.value) return;
	const current = inlineCredential.credentialData.value;
	chosenCredentialType.value = next;
	// The types of one option share fields, such as the region, so their values stay
	setInlineCredential(current);
}

function selectModelApiFormat(format: unknown): void {
	const next = modelApiFormatItems.value.find(({ value }) => value === format);
	if (next) modelApiFormat.value = next.value;
}

/** Stages the API format of the connection. The server saves it with the model of that connection. */
function stageModelApiFormat(): void {
	if (modelApiFormatLocked.value) return;
	// A hidden control gives no choice, so a model change keeps the saved format of the active connection
	if (!showModelApiFormat.value && activeModelMode.value === 'model' && targetIsActive.value)
		return;
	store.setField('modelApiFormat', chosenModelApiFormat.value);
}

function selectSandboxProvider(provider: unknown): void {
	const next = INSTANCE_AI_SANDBOX_PROVIDERS.find(({ id }) => id === provider);
	if (next) {
		selectedExistingCredentialId.value = '';
		sandboxProvider.value = next.id;
	}
}

function selectSearchProvider(provider: unknown): void {
	if (busy.value) return;
	selectedExistingCredentialId.value = '';
	if (provider === 'disabled' || (provider === 'native' && nativeSearchAvailable.value)) {
		searchProvider.value = provider;
		return;
	}
	const next = INSTANCE_AI_SEARCH_PROVIDERS.find(({ id }) => id === provider);
	if (next) searchProvider.value = next.id;
}

/**
 * The connection with its target. `id: null` creates a connection, and an ID updates that
 * connection. `use: false` saves without a switch of the Assistant.
 */
function modelConnection(): InstanceAiModelConnectionUpdate {
	const connection = modelCredentialPayload();
	const target = targetModelConnection.value;
	const name = connectionName.value.trim();
	if (activeModelMode.value === 'edit' && target) {
		return {
			...connection,
			id: target.id,
			// An unchanged name stays as it is saved, so an old connection keeps its old name
			...(name !== initialConnectionName.value ? { name } : {}),
			use: false,
		};
	}
	const keepsActiveConnection =
		activeModelMode.value === 'new' &&
		props.surface === 'settings' &&
		hadActiveModelConnection.value;
	return { ...connection, id: null, name, ...(keepsActiveConnection ? { use: false } : {}) };
}

function modelCredentialPayload(): InstanceAiConnectionUpdate {
	const type = inlineCredentialType.value;
	if (type) {
		const values = inlineCredential.credentialData.value;
		if (!inlineCredentialForm.value?.fields) return { type, data: values };
		// Only the shown fields go out, so a value typed for another sign-in method is not saved
		const data = Object.fromEntries(
			inlineCredentialFields.value.flatMap(({ name }) =>
				name in values ? [[name, values[name]]] : [],
			),
		);
		const { fixedValues } = inlineCredentialForm.value;
		return { type, data: { ...savedConnectionData.value, ...fixedValues, ...data } };
	}
	const data: Record<string, unknown> = { ...savedConnectionData.value };
	if (modelApiKey.value.trim()) data.apiKey = modelApiKey.value.trim();
	return { type: modelConfig.value.credentialTypes[0], data };
}

function sandboxConnection(): InstanceAiConnectionUpdate | undefined {
	if (sandboxProvider.value === 'daytona') {
		return {
			type: 'daytonaApi',
			data: { apiUrl: DAYTONA_API_URL, apiKey: daytonaApiKey.value.trim() },
		};
	}
	if (sandboxProvider.value === 'n8n-sandbox') {
		return {
			type: 'httpHeaderAuth',
			data: { name: N8N_SANDBOX_HEADER, value: sandboxApiKey.value.trim() },
		};
	}
	return undefined;
}

function searchConnection(): InstanceAiConnectionUpdate | undefined {
	const provider = INSTANCE_AI_SEARCH_PROVIDERS.find(({ id }) => id === searchProvider.value);
	if (!provider) return undefined;
	return {
		type: provider.credentialType,
		data: {
			[provider.id === 'brave' ? 'apiKey' : 'apiUrl']: searchInput.value.trim(),
		},
	};
}

async function saveVerifiedModel(): Promise<boolean> {
	if (modelConnectionLocked.value) {
		if (!modelNameLocked.value) store.setField('modelName', modelName.value.trim());
	} else {
		store.setField('modelConnection', modelConnection());
		store.setField('modelName', modelName.value.trim());
		stageModelApiFormat();
	}
	if (sandboxEnvManaged.value && store.settings?.sandboxEnabled !== true) {
		store.setField('sandboxEnabled', true);
	}
	const saved = await store.save(false);
	if (saved) await store.refreshInstanceModelCredentials();
	return saved;
}

async function saveVerifiedSandbox(connection: InstanceAiConnectionUpdate): Promise<boolean> {
	store.setField('sandboxConnection', connection);
	store.setField('sandboxProvider', sandboxProvider.value ?? undefined);
	store.setField('sandboxEnabled', true);
	if (sandboxProvider.value === 'n8n-sandbox') {
		store.setField('n8nSandboxServiceUrl', sandboxServiceUrl.value.trim());
	}
	const saved = await store.save(false);
	if (saved) await store.refreshCredentials();
	return saved;
}

async function saveSearchDecision(connection?: InstanceAiConnectionUpdate): Promise<boolean> {
	if (searchProvider.value === 'native') {
		if (!nativeSearchAvailable.value) return false;
		store.setField('searchNative', true);
		store.setField('searchDisabled', false);
		store.setPermission('webSearch', 'always_allow');
	} else if (searchProvider.value === 'disabled') {
		store.setField('searchDisabled', true);
	} else if (connection) {
		store.setField('searchConnection', connection);
		store.setField('searchDisabled', false);
	}
	const saved = await store.save(false);
	if (saved) await store.refreshCredentials();
	return saved;
}

async function saveExistingCredential(): Promise<boolean> {
	const credential = selectedExistingCredential.value;
	if (!credential) return false;
	if (props.step === 'model') {
		store.setField('modelCredentialId', credential.id);
		store.setField('modelName', modelName.value.trim());
		stageModelApiFormat();
	} else if (props.step === 'sandbox') {
		const provider = credential.type === 'daytonaApi' ? 'daytona' : 'n8n-sandbox';
		store.setField('daytonaCredentialId', provider === 'daytona' ? credential.id : null);
		store.setField('n8nSandboxCredentialId', provider === 'n8n-sandbox' ? credential.id : null);
		store.setField('sandboxProvider', provider);
		store.setField('sandboxEnabled', true);
		if (provider === 'n8n-sandbox') {
			store.setField('n8nSandboxServiceUrl', sandboxServiceUrl.value.trim());
		}
	} else if (props.step === 'search') {
		store.setField('searchCredentialId', credential.id);
		store.setField('searchDisabled', false);
	}
	const saved = await store.save(false);
	if (!saved) return false;
	if (props.step === 'model') await store.refreshInstanceModelCredentials();
	else await store.refreshCredentials();
	return true;
}

async function verifyExistingCredential(): Promise<InstanceAiVerificationResponse> {
	const credential = selectedExistingCredential.value;
	if (!credential) return { ok: false, failure: 'provider_error' };
	return (await testSavedCredential(credential.id, credential.name, credential.type))
		? { ok: true }
		: {
				ok: false,
				failure: 'provider_error',
				error: credentialTestError.value
					? sanitizeFailureDetail(credentialTestError.value)
					: undefined,
			};
}

/** `skipped` means that no check runs for the choice, so the wizard shows no success message. */
async function runVerification(): Promise<InstanceAiVerificationResponse | 'skipped' | null> {
	// The model check sends a real request, which the test of a credential does not always do
	if (props.step === 'model' && selectedExistingCredentialId.value) {
		return await store.verifyModel({
			credentialId: selectedExistingCredentialId.value,
			modelName: modelName.value.trim(),
			...(chosenModelApiFormat.value !== 'auto'
				? { modelApiFormat: chosenModelApiFormat.value }
				: {}),
		});
	}
	if (selectedExistingCredentialId.value) return await verifyExistingCredential();
	if (props.step === 'model') {
		return await store.verifyModel({
			...(modelConnectionLocked.value ? {} : { connection: modelConnection() }),
			modelName: modelName.value.trim(),
			...(chosenModelApiFormat.value !== 'auto'
				? { modelApiFormat: chosenModelApiFormat.value }
				: {}),
		});
	}
	if (props.step === 'sandbox') {
		if (sandboxEnvManaged.value) {
			return await store.verifySandbox({ provider: store.settings?.sandboxProvider });
		}
		if (isProxyDaytonaSelection.value) return 'skipped';
		const connection = sandboxConnection();
		if (!connection || !sandboxProvider.value) return null;
		return await store.verifySandbox({
			provider: sandboxProvider.value,
			connection,
			...(sandboxProvider.value === 'n8n-sandbox'
				? { serviceUrl: sandboxServiceUrl.value.trim() }
				: {}),
		});
	}
	if (props.step === 'search') {
		if (searchEnvManaged.value || searchProvider.value === 'disabled') return 'skipped';
		if (searchProvider.value === 'native') return await store.verifySearch({ native: true });
		const connection = searchConnection();
		return connection ? await store.verifySearch({ connection }) : null;
	}
	return 'skipped';
}

async function handlePrimary(): Promise<void> {
	if (props.step === 'done') {
		emit('completed');
		return;
	}
	if (showConnectionName.value && !connectionNameValid.value) {
		document.getElementById('assistant-model-connection-name')?.focus();
		return;
	}
	busy.value = true;
	failure.value = null;
	failureDetail.value = null;
	success.value = null;
	try {
		const result = await runVerification();
		if (result !== 'skipped' && !result?.ok) {
			failure.value = result?.failure ?? 'provider_error';
			failureDetail.value = result?.ok === false ? (result.error ?? null) : null;
			return;
		}
		let saved = true;
		if (selectedExistingCredentialId.value) {
			saved = await saveExistingCredential();
		} else if (props.step === 'model') {
			saved = await saveVerifiedModel();
		} else if (props.step === 'sandbox') {
			if (sandboxEnvManaged.value) {
				store.setField('sandboxEnabled', true);
				saved = await store.save(false);
			} else if (isProxyDaytonaSelection.value) {
				store.setField('sandboxProvider', 'daytona');
				saved = await store.save(false);
			} else {
				const connection = sandboxConnection();
				saved = connection ? await saveVerifiedSandbox(connection) : false;
			}
		} else if (props.step === 'search' && !searchEnvManaged.value) {
			saved = await saveSearchDecision(searchConnection());
		}
		if (saved) {
			if (result !== 'skipped') {
				success.value = result;
				if (props.surface === 'onboarding') {
					await nextTick();
					await new Promise((resolve) => window.setTimeout(resolve, SUCCESS_PAUSE_MS));
				}
			}
			emit('advance');
		}
	} catch (error) {
		failure.value = 'provider_error';
		failureDetail.value =
			error instanceof Error && error.message ? sanitizeFailureDetail(error.message) : null;
	} finally {
		busy.value = false;
	}
}

// The wizard shows these controls when the form is for the active connection, or for a new one beside it
const showOnboardingConnectionSwitch = computed(
	() =>
		props.surface === 'onboarding' &&
		props.modelMode === undefined &&
		targetIsActive.value &&
		!readOnly.value &&
		['edit', 'new', 'model'].includes(activeModelMode.value),
);
// A switch or a model change needs no credential rights, so its model field stays editable
const modelFieldReadOnly = computed(() => readOnly.value && activeModelMode.value !== 'model');
const showMissingModelHint = computed(
	() => activeModelMode.value === 'model' && !modelNameLocked.value && !modelName.value.trim(),
);

const hasUnsavedConnectionInput = computed(
	() =>
		props.step === 'model' &&
		['first', 'new', 'edit'].includes(activeModelMode.value) &&
		hydrated.value &&
		changed.value &&
		!success.value,
);

function handleOpenChange(value: boolean): void {
	if (!value && busy.value) return;
	// The form of a connection can hold typed secrets, so a close asks first
	if (!value && hasUnsavedConnectionInput.value) {
		discardDialogOpen.value = true;
		return;
	}
	emit('update:open', value);
}

function discardChanges(): void {
	discardDialogOpen.value = false;
	emit('update:open', false);
}

// Reka's focus trap otherwise focuses the first tabbable field, which makes a
// filterable select open its dropdown as soon as the wizard appears. Focus the
// dialog itself instead so keyboard navigation still starts inside it.
function focusDialogInsteadOfFirstField(event: Event): void {
	event.preventDefault();
	if (event.target instanceof HTMLElement) event.target.focus();
}

const failureKey = computed(() => VERIFICATION_FAILURE_COPY[failure.value ?? 'provider_error']);
const successMessage = computed(() => {
	if (!success.value) return '';
	if (props.step === 'model') {
		return i18n.baseText('instanceAi.onboarding.model.success', {
			interpolate: { latency: String(success.value.latencyMs ?? 0) },
		});
	}
	if (props.step === 'sandbox') {
		return i18n.baseText('instanceAi.onboarding.sandbox.success', {
			interpolate: { seconds: ((success.value.startupMs ?? 0) / 1000).toFixed(1) },
		});
	}
	if (searchProvider.value === 'native')
		return i18n.baseText('instanceAi.onboarding.search.nativeSuccess');
	return i18n.baseText('instanceAi.onboarding.search.success', {
		interpolate: { count: String(success.value.resultCount ?? 0) },
	});
});
const modelProviderLabel = (provider: (typeof INSTANCE_AI_MODEL_PROVIDERS)[number]) =>
	provider.label ?? i18n.baseText('instanceAi.onboarding.model.customProvider');
const existingCredentialLabel = (credential: InstanceAiProviderConnection) =>
	`${credential.name} · ${credentialProviderLabel(credential)}`;

/** The new select rejects an empty string. This value means "edit this connection". */
const EDITABLE_CONNECTION = 'editable';

const existingCredentialItems = computed(() => {
	const items = compatibleCredentials.value.map((credential) => ({
		value: credential.id,
		label: existingCredentialLabel(credential),
	}));
	if (!readOnly.value) {
		items.unshift({ value: EDITABLE_CONNECTION, label: editableConnectionLabel.value });
	}
	return items;
});

const existingCredentialValue = computed(() => {
	if (selectedExistingCredentialId.value) return selectedExistingCredentialId.value;
	// A read-only list omits the editable sentinel, so the trigger stays empty.
	if (readOnly.value) return undefined;
	return EDITABLE_CONNECTION;
});

function onExistingCredentialSelect(value: SelectValue | undefined) {
	if (typeof value !== 'string') return;
	void selectExistingCredential(value === EDITABLE_CONNECTION ? '' : value);
}

const modelProviderItems = computed(() =>
	INSTANCE_AI_MODEL_PROVIDERS.map((provider) => ({
		value: provider.id,
		label: modelProviderLabel(provider),
	})),
);

function onModelProviderSelect(value: SelectValue | undefined) {
	if (typeof value !== 'string') return;
	selectModelProvider(value);
}

const modelNameItems = computed(() =>
	modelOptions.value.map((model) => ({
		value: model.id,
		label: model.recommended
			? `${model.name} · ${i18n.baseText('instanceAi.onboarding.recommended')}`
			: model.name,
	})),
);

function onModelNameSelect(value: string | string[] | undefined) {
	if (typeof value !== 'string') return;
	modelName.value = value;
}

const MODEL_MODE_TITLE: Partial<Record<ModelMode, BaseTextKey>> = {
	new: 'instanceAi.modelConnections.title.new',
	edit: 'instanceAi.modelConnections.title.edit',
};

const stepTitle = computed(() => {
	if (props.step === 'model') {
		if (activeModelMode.value === 'model') {
			return i18n.baseText(
				targetIsActive.value
					? 'instanceAi.modelConnections.title.changeModel'
					: 'instanceAi.modelConnections.title.setActive',
			);
		}
		return i18n.baseText(
			MODEL_MODE_TITLE[activeModelMode.value] ?? 'instanceAi.onboarding.model.title',
		);
	}
	if (props.step === 'sandbox') return i18n.baseText('instanceAi.onboarding.sandbox.title');
	if (props.step === 'search') return i18n.baseText('instanceAi.onboarding.search.title');
	return '';
});

const stepLede = computed(() => {
	if (props.step === 'model') {
		if (activeModelMode.value === 'new') {
			// In Settings a new connection waits for "Use". The wizard has no list, so it switches.
			return i18n.baseText(
				props.surface === 'settings' && hadActiveModelConnection.value
					? 'instanceAi.modelConnections.new.lede'
					: 'instanceAi.modelConnections.new.ledeActive',
			);
		}
		if (activeModelMode.value === 'edit') {
			return i18n.baseText(
				targetIsActive.value
					? 'instanceAi.modelConnections.edit.ledeActive'
					: 'instanceAi.modelConnections.edit.lede',
			);
		}
		return i18n.baseText('instanceAi.onboarding.model.lede');
	}
	if (props.step === 'sandbox') return i18n.baseText('instanceAi.onboarding.sandbox.lede');
	if (props.step === 'search') return i18n.baseText('instanceAi.onboarding.search.lede');
	return '';
});
</script>

<template>
	<N8nDialog
		:open="open"
		:size="step === 'done' && composeFastPath ? 'small' : 'large'"
		:show-close-button="!busy && step !== 'done'"
		:aria-label="i18n.baseText('instanceAi.onboarding.wizard.ariaLabel')"
		:data-test-id="dialogTestId"
		:close-on-overlay-click="false"
		@update:open="handleOpenChange"
		@open-auto-focus="focusDialogInsteadOfFirstField"
	>
		<N8nDialogHeader v-if="stepTitle">
			<div :class="$style.heading">
				<N8nDialogTitle>{{ stepTitle }}</N8nDialogTitle>
				<N8nText v-if="stepLede" tag="p" :class="$style.description">
					{{ stepLede }}
				</N8nText>
			</div>
		</N8nDialogHeader>
		<N8nDialogBody>
			<div :class="$style.body">
				<template v-if="step === 'model'">
					<N8nCallout v-if="modelConnectionLocked" theme="warning">
						<span>{{ i18n.baseText('instanceAi.onboarding.env.title') }}</span>
						{{ i18n.baseText('instanceAi.onboarding.env.description') }}
						<N8nLink :to="ENV_DOCS_URL" size="small" new-window>
							{{ i18n.baseText('instanceAi.onboarding.env.docs') }}
						</N8nLink>
					</N8nCallout>

					<!-- The wizard has no list of connections. These controls change between the active connection and a new one. -->
					<div v-if="showOnboardingConnectionSwitch" :class="$style.connectionSwitch">
						<N8nText step="xs" color="text-light">
							{{ i18n.baseText('instanceAi.modelConnections.onboarding.settingsHint') }}
						</N8nText>
						<N8nButton
							v-if="activeModelMode !== 'new'"
							variant="ghost"
							size="small"
							icon="plus"
							:label="i18n.baseText('instanceAi.modelConnections.onboarding.addAnother')"
							:disabled="busy"
							data-test-id="assistant-model-add-another"
							@click="setAddsAnotherConnection(true)"
						/>
						<N8nButton
							v-else-if="targetModelConnection"
							variant="ghost"
							size="small"
							icon="arrow-left"
							:label="
								i18n.baseText('instanceAi.modelConnections.onboarding.back', {
									interpolate: { name: connectionLabel(targetModelConnection) },
								})
							"
							:disabled="busy"
							data-test-id="assistant-model-back-to-connection"
							@click="setAddsAnotherConnection(false)"
						/>
					</div>

					<div :class="$style.fields">
						<N8nInputLabel
							v-if="showConnectionName"
							:class="$style.compactLabel"
							:label="i18n.baseText('generic.name')"
							input-name="assistant-model-connection-name"
						>
							<N8nInput
								id="assistant-model-connection-name"
								:model-value="connectionName"
								:placeholder="i18n.baseText('instanceAi.modelConnections.name.placeholder')"
								:maxlength="CONNECTION_NAME_MAX_LENGTH"
								autocomplete="off"
								:aria-invalid="!connectionNameValid"
								:aria-describedby="
									connectionNameValid ? undefined : 'assistant-model-connection-name-error'
								"
								data-test-id="assistant-model-connection-name"
								@update:model-value="onConnectionNameInput"
							/>
						</N8nInputLabel>
						<N8nText
							v-if="showConnectionName && !connectionNameValid"
							id="assistant-model-connection-name-error"
							step="xs"
							color="danger"
							:class="$style.fieldHint"
							data-test-id="assistant-model-connection-name-error"
						>
							{{ i18n.baseText('instanceAi.modelConnections.name.invalid') }}
						</N8nText>

						<!-- A switch or a model change shows the connection and sends no connection data -->
						<template v-if="activeModelMode === 'model' && selectedExistingCredential">
							<N8nInputLabel
								:class="$style.compactLabel"
								:label="i18n.baseText('instanceAi.onboarding.existingConnection.label')"
								input-name="assistant-model-connection-summary"
							>
								<N8nInput
									id="assistant-model-connection-summary"
									:model-value="connectionLabel(selectedExistingCredential)"
									disabled
									data-test-id="assistant-model-connection-summary"
								/>
							</N8nInputLabel>
							<N8nText step="xs" color="text-light" :class="$style.fieldHint">
								{{ connectionDescription(selectedExistingCredential) }}
							</N8nText>
						</template>
						<N8nInputLabel
							v-else
							:class="$style.compactLabel"
							:label="i18n.baseText('instanceAi.onboarding.model.provider')"
							input-name="assistant-model-provider"
						>
							<N8nInput
								v-if="modelConnectionLocked || readOnly"
								id="assistant-model-provider"
								:model-value="STATIC_SECRET_MASK"
								disabled
								:data-test-id="
									surface === 'settings' ? 'n8n-agent-model-provider-input' : undefined
								"
							/>
							<N8nSelect2
								v-else
								id="assistant-model-provider"
								:model-value="modelProvider"
								:items="modelProviderItems"
								size="large"
								:disabled="activeModelMode === 'edit'"
								:data-test-id="
									surface === 'settings'
										? 'n8n-agent-model-provider-select'
										: 'assistant-model-provider'
								"
								@update:model-value="onModelProviderSelect"
							/>
						</N8nInputLabel>

						<N8nInputLabel
							v-if="inlineCredentialEditable && signInItems.length > 1"
							:class="$style.compactLabel"
							:label="i18n.baseText('instanceAi.onboarding.model.signIn.label')"
							input-name="assistant-model-sign-in"
						>
							<N8nSelect2
								id="assistant-model-sign-in"
								:model-value="inlineCredentialType"
								:items="signInItems"
								size="large"
								:disabled="activeModelMode === 'edit'"
								:aria-label="i18n.baseText('instanceAi.onboarding.model.signIn.label')"
								data-test-id="assistant-model-sign-in"
								@update:model-value="selectSignIn"
							/>
						</N8nInputLabel>
						<N8nText
							v-if="activeModelMode === 'edit'"
							step="xs"
							color="text-light"
							:class="$style.fieldHint"
							data-test-id="assistant-model-locked-hint"
						>
							{{ i18n.baseText('instanceAi.modelConnections.edit.lockedHint') }}
						</N8nText>

						<CredentialInputs
							v-if="inlineCredentialEditable && inlineCredentialType"
							:class="[$style.inlineCredentialFields, 'ph-no-capture']"
							documentation-url=""
							data-test-id="assistant-model-credential-fields"
							:credential-type="inlineCredentialType"
							:credential-properties="inlineCredentialFields"
							:credential-data="inlineCredential.credentialData.value"
							@update="inlineCredential.onDataChange"
						/>

						<!-- An option without an API key shows no key field. A switch or a model change sends no key, so it shows none. -->
						<N8nInputLabel
							v-else-if="
								activeModelMode !== 'model' &&
								(modelConfig.placeholder !== undefined || modelProvider === 'custom')
							"
							:class="$style.compactLabel"
							:label="i18n.baseText('instanceAi.onboarding.model.apiKey')"
							input-name="assistant-model-api-key"
						>
							<N8nInput
								id="assistant-model-api-key"
								v-model="modelApiKey"
								class="ph-no-capture"
								type="password"
								autocomplete="off"
								:spellcheck="false"
								:disabled="modelConnectionLocked || readOnly"
								:placeholder="
									modelConnectionLocked || readOnly ? STATIC_SECRET_MASK : modelConfig.placeholder
								"
								:data-test-id="
									surface === 'settings'
										? 'n8n-agent-model-api-key-input'
										: 'assistant-model-api-key'
								"
							/>
						</N8nInputLabel>

						<N8nInputLabel
							:class="$style.compactLabel"
							:label="i18n.baseText('instanceAi.onboarding.model.model')"
							input-name="assistant-model-name"
						>
							<N8nCombobox
								v-if="modelOptions.length && !modelNameLocked"
								id="assistant-model-name"
								:model-value="modelName"
								:items="modelNameItems"
								size="large"
								:disabled="modelFieldReadOnly"
								:data-test-id="
									surface === 'settings' ? 'n8n-agent-model-name-input' : 'assistant-model-name'
								"
								@update:model-value="onModelNameSelect"
							/>
							<N8nInput
								v-else
								id="assistant-model-name"
								v-model="modelName"
								class="ph-no-capture"
								:disabled="modelNameLocked || modelFieldReadOnly"
								:placeholder="modelNameLocked ? STATIC_SECRET_MASK : modelConfig.modelPlaceholder"
								:spellcheck="false"
								:data-test-id="
									surface === 'settings' ? 'n8n-agent-model-name-input' : 'assistant-model-name'
								"
							/>
						</N8nInputLabel>
						<N8nText
							v-if="showMissingModelHint"
							step="xs"
							color="text-light"
							:class="$style.fieldHint"
							data-test-id="assistant-model-missing-hint"
						>
							{{ i18n.baseText('instanceAi.modelConnections.model.missingHint') }}
						</N8nText>
						<N8nText
							v-if="modelHint && !modelNameLocked"
							step="xs"
							color="text-light"
							:class="$style.fieldHint"
						>
							{{ modelHint }}
						</N8nText>

						<N8nInputLabel
							v-if="showModelApiFormat"
							:class="$style.compactLabel"
							:label="i18n.baseText('instanceAi.onboarding.model.apiFormat.label')"
							input-name="assistant-model-api-format"
						>
							<N8nInput
								v-if="modelApiFormatLocked"
								id="assistant-model-api-format"
								:model-value="STATIC_SECRET_MASK"
								disabled
								data-test-id="assistant-model-api-format"
							/>
							<N8nSelect2
								v-else
								id="assistant-model-api-format"
								:model-value="modelApiFormat"
								:items="modelApiFormatItems"
								size="large"
								:aria-label="i18n.baseText('instanceAi.onboarding.model.apiFormat.label')"
								data-test-id="assistant-model-api-format"
								@update:model-value="selectModelApiFormat"
							/>
						</N8nInputLabel>
						<N8nText
							v-if="showModelApiFormat && !modelApiFormatLocked"
							step="xs"
							color="text-light"
							:class="$style.fieldHint"
						>
							{{ modelConfig.apiFormatHint ? i18n.baseText(modelConfig.apiFormatHint) : '' }}
						</N8nText>
					</div>

					<N8nCallout
						v-if="inlineCredentialEditable && modelProvider === 'custom'"
						theme="warning"
						icon="triangle-alert"
					>
						{{ i18n.baseText('instanceAi.onboarding.model.weakModelWarning') }}
					</N8nCallout>
				</template>

				<template v-else-if="step === 'sandbox'">
					<N8nCallout v-if="sandboxEnvManaged" theme="warning">
						<span>{{ i18n.baseText('instanceAi.onboarding.env.title') }}</span>
						{{ i18n.baseText('instanceAi.onboarding.env.description') }}
					</N8nCallout>
					<N8nInputLabel
						v-if="showExistingCredentialSelect"
						:class="$style.compactLabel"
						:label="i18n.baseText('instanceAi.onboarding.existingConnection.label')"
						input-name="assistant-existing-sandbox-credential"
					>
						<N8nSelect2
							id="assistant-existing-sandbox-credential"
							:model-value="existingCredentialValue"
							:items="existingCredentialItems"
							size="large"
							:data-test-id="existingCredentialTestId"
							@update:model-value="onExistingCredentialSelect"
						/>
					</N8nInputLabel>
					<N8nRadioGroup
						v-if="!sandboxEnvManaged && !readOnly && !selectedExistingCredentialId"
						:model-value="sandboxProvider ?? undefined"
						orientation="vertical"
						:class="$style.joinedCards"
						:data-test-id="surface === 'settings' ? 'n8n-agent-sandbox-provider-select' : undefined"
						@update:model-value="selectSandboxProvider"
					>
						<div
							v-for="provider in INSTANCE_AI_SANDBOX_PROVIDERS"
							:key="provider.id"
							:class="$style.optionCard"
							:data-test-id="`assistant-sandbox-${provider.id}`"
							@click="selectSandboxProvider(provider.id)"
						>
							<N8nRadioGroupItem
								:id="`assistant-sandbox-radio-${provider.id}`"
								:value="provider.id"
								:aria-label="provider.onboardingLabel"
								:class="$style.optionControl"
							/>
							<span :class="$style.optionCopy">
								<span :class="$style.optionTitle">
									<N8nText bold step="sm">{{ provider.onboardingLabel }}</N8nText>
									<N8nBadge
										:variant="provider.id === 'n8n-sandbox' ? 'secondary' : 'outline'"
										:class="$style.optionBadge"
									>
										{{
											provider.id === 'n8n-sandbox'
												? i18n.baseText('instanceAi.onboarding.sandbox.freeRecommended')
												: i18n.baseText('instanceAi.onboarding.sandbox.paid')
										}}
									</N8nBadge>
								</span>
								<N8nText color="text-base" step="sm" :class="$style.optionDescription">
									{{
										provider.id === 'n8n-sandbox'
											? i18n.baseText('instanceAi.onboarding.sandbox.n8nDescription')
											: i18n.baseText('instanceAi.onboarding.sandbox.daytonaDescription')
									}}
								</N8nText>
							</span>
						</div>
					</N8nRadioGroup>

					<div
						v-if="!sandboxEnvManaged && sandboxProvider === 'n8n-sandbox'"
						:class="$style.fields"
						:data-test-id="
							surface === 'settings' ? 'n8n-agent-sandbox-connection-fields' : undefined
						"
					>
						<N8nText step="xs">
							{{ i18n.baseText('instanceAi.onboarding.sandbox.installDescription') }}
							<N8nLink :to="SANDBOX_DOCS_URL" new-window>
								{{ i18n.baseText('instanceAi.onboarding.sandbox.installLink') }}
							</N8nLink>
						</N8nText>
						<N8nInputLabel
							:class="$style.compactLabel"
							:label="i18n.baseText('instanceAi.onboarding.sandbox.serviceUrl')"
							input-name="assistant-sandbox-url"
						>
							<N8nInput
								id="assistant-sandbox-url"
								v-model="sandboxServiceUrl"
								class="ph-no-capture"
								type="text"
								autocomplete="off"
								:spellcheck="false"
								:disabled="readOnly"
								placeholder="http://sandbox.internal:3200"
								data-test-id="assistant-sandbox-url"
							/>
						</N8nInputLabel>
						<N8nInputLabel
							v-if="!selectedExistingCredentialId"
							:class="$style.compactLabel"
							:label="i18n.baseText('instanceAi.onboarding.sandbox.apiKey')"
							input-name="assistant-sandbox-api-key"
						>
							<N8nInput
								id="assistant-sandbox-api-key"
								v-model="sandboxApiKey"
								class="ph-no-capture"
								type="password"
								autocomplete="off"
								:spellcheck="false"
								:placeholder="i18n.baseText('instanceAi.onboarding.sandbox.apiKeyPlaceholder')"
								:data-test-id="
									surface === 'settings'
										? 'n8n-agent-sandbox-api-key-input'
										: 'assistant-sandbox-api-key'
								"
							/>
						</N8nInputLabel>
					</div>
					<div
						v-else-if="
							!sandboxEnvManaged &&
							sandboxProvider === 'daytona' &&
							!selectedExistingCredentialId &&
							!isProxyDaytonaSelection
						"
						:class="$style.fields"
						:data-test-id="
							surface === 'settings' ? 'n8n-agent-sandbox-connection-fields' : undefined
						"
					>
						<N8nInputLabel
							:class="$style.compactLabel"
							:label="i18n.baseText('instanceAi.onboarding.sandbox.apiKey')"
							input-name="assistant-daytona-api-key"
						>
							<N8nInput
								id="assistant-daytona-api-key"
								v-model="daytonaApiKey"
								class="ph-no-capture"
								type="password"
								autocomplete="off"
								:spellcheck="false"
								placeholder="dtn_…"
								data-test-id="assistant-daytona-api-key"
							/>
						</N8nInputLabel>
						<N8nText step="xs" color="text-light">
							{{ i18n.baseText('instanceAi.onboarding.sandbox.daytonaKey') }}
							<N8nLink to="https://app.daytona.io" new-window>
								{{ i18n.baseText('instanceAi.onboarding.sandbox.daytonaDashboard') }} </N8nLink
							>.
						</N8nText>
					</div>
				</template>

				<template v-else-if="step === 'search'">
					<N8nCallout
						v-if="
							store.settings?.searchNative &&
							!store.settings.searchNativeAvailable &&
							!searchEnvManaged
						"
						theme="warning"
					>
						{{ i18n.baseText('instanceAi.onboarding.search.unavailable') }}
					</N8nCallout>
					<N8nCallout v-if="searchEnvManaged" theme="warning">
						<span>{{ i18n.baseText('instanceAi.onboarding.env.title') }}</span>
						{{ i18n.baseText('instanceAi.onboarding.env.description') }}
					</N8nCallout>
					<N8nInputLabel
						v-if="showExistingCredentialSelect"
						:class="$style.compactLabel"
						:label="i18n.baseText('instanceAi.onboarding.existingConnection.label')"
						input-name="assistant-existing-search-credential"
					>
						<N8nSelect2
							id="assistant-existing-search-credential"
							:disabled="busy"
							:model-value="existingCredentialValue"
							:items="existingCredentialItems"
							size="large"
							:data-test-id="existingCredentialTestId"
							@update:model-value="onExistingCredentialSelect"
						/>
					</N8nInputLabel>
					<N8nRadioGroup
						v-if="!searchEnvManaged && !readOnly && !selectedExistingCredentialId"
						:model-value="searchProvider ?? undefined"
						:disabled="busy"
						orientation="vertical"
						:class="$style.joinedCards"
						:data-test-id="surface === 'settings' ? 'n8n-agent-search-provider-select' : undefined"
						@update:model-value="selectSearchProvider"
					>
						<div
							v-for="provider in searchOptions"
							:key="provider.id"
							:class="$style.optionCard"
							:data-test-id="`assistant-search-${provider.id}`"
							@click="selectSearchProvider(provider.id)"
						>
							<N8nRadioGroupItem
								:id="`assistant-search-radio-${provider.id}`"
								:value="provider.id"
								:aria-label="provider.label"
								:class="$style.optionControl"
							/>
							<span :class="$style.optionCopy">
								<span :class="$style.optionTitle">
									<N8nText bold step="sm">{{ provider.label }}</N8nText>
									<N8nBadge v-if="provider.badge" variant="secondary" :class="$style.optionBadge">
										{{ provider.badge }}
									</N8nBadge>
								</span>
								<N8nText color="text-base" step="sm" :class="$style.optionDescription">
									{{ provider.description }}
								</N8nText>
							</span>
						</div>
					</N8nRadioGroup>
					<div
						v-if="
							!searchEnvManaged &&
							!selectedExistingCredentialId &&
							(searchProvider === 'brave' || searchProvider === 'searxng')
						"
						:class="$style.fields"
						:data-test-id="
							surface === 'settings' ? 'n8n-agent-search-connection-fields' : undefined
						"
					>
						<N8nText v-if="searchProvider === 'searxng'" step="xs">
							{{ i18n.baseText('instanceAi.onboarding.search.installDescription') }}
							<N8nLink :to="SEARCH_DOCS_URL" new-window>
								{{ i18n.baseText('instanceAi.onboarding.search.installLink') }} </N8nLink
							>,
							{{ i18n.baseText('instanceAi.onboarding.search.searxngInstallSuffix') }}
						</N8nText>
						<N8nText v-else step="xs">
							{{ i18n.baseText('instanceAi.onboarding.search.braveKeyDescription') }}
							<N8nLink :to="BRAVE_SEARCH_KEYS_URL" new-window>
								{{ i18n.baseText('instanceAi.onboarding.search.braveKeyLink') }} </N8nLink
							>,
							{{ i18n.baseText('instanceAi.onboarding.search.braveKeySuffix') }}
						</N8nText>
						<N8nInputLabel
							:class="$style.compactLabel"
							:label="
								searchProvider === 'brave'
									? i18n.baseText('instanceAi.onboarding.search.apiKey')
									: i18n.baseText('instanceAi.onboarding.search.instanceUrl')
							"
							input-name="assistant-search-value"
						>
							<N8nInput
								id="assistant-search-value"
								v-model="searchInput"
								class="ph-no-capture"
								:type="searchProvider === 'brave' ? 'password' : 'text'"
								autocomplete="off"
								:spellcheck="false"
								:placeholder="searchProvider === 'brave' ? 'BSA…' : 'http://searxng.internal:8080'"
								data-test-id="assistant-search-value"
							/>
						</N8nInputLabel>
					</div>
				</template>

				<template v-else>
					<div :class="$style.done">
						<N8nIcon icon="circle-check" :size="32" :class="$style.successIcon" />
						<N8nDialogTitle>
							{{ i18n.baseText('instanceAi.onboarding.done.title') }}
						</N8nDialogTitle>
						<div v-if="!composeFastPath" :class="$style.summary">
							<component
								:is="item.locked ? 'div' : 'button'"
								v-for="item in [
									{
										id: 'model' as const,
										label: i18n.baseText('instanceAi.onboarding.model.label'),
										description: i18n.baseText('instanceAi.onboarding.model.description'),
										value: modelValue,
										locked: false,
									},
									{
										id: 'sandbox' as const,
										label: i18n.baseText('instanceAi.onboarding.sandbox.label'),
										description: i18n.baseText('instanceAi.onboarding.sandbox.description'),
										value: sandboxValue,
										locked: false,
									},
									{
										id: 'search' as const,
										label: i18n.baseText('instanceAi.onboarding.search.label'),
										description: searchEnvManaged
											? i18n.baseText('instanceAi.onboarding.env.title')
											: i18n.baseText('instanceAi.onboarding.search.description'),
										value: props.searchValue,
										locked: searchEnvManaged,
									},
								]"
								:key="item.id"
								:class="$style.summaryRow"
								v-bind="item.locked ? {} : { type: 'button', onClick: () => emit('edit', item.id) }"
							>
								<span :class="$style.summaryCopy">
									<N8nText bold>{{ item.label }}</N8nText>
									<N8nText step="xs" color="text-light">{{ item.description }}</N8nText>
								</span>
								<N8nText step="xs" color="text-light" :class="$style.mono">
									{{ item.value }}
								</N8nText>
								<N8nIcon v-if="!item.locked" icon="chevron-right" size="small" color="text-light" />
							</component>
						</div>
						<N8nText size="small" color="text-light" align="center">
							{{ i18n.baseText('instanceAi.onboarding.done.footnote') }}
						</N8nText>
						<N8nButton
							v-if="composeFastPath"
							variant="solid"
							:label="primaryLabel"
							data-test-id="wizard-primary"
							:class="$style.inlineDoneAction"
							@click="handlePrimary"
						/>
					</div>
				</template>

				<Transition name="onboarding-callout">
					<N8nCallout
						v-if="success"
						theme="success"
						icon="circle-check"
						data-test-id="assistant-verification-success"
					>
						{{ successMessage }}
					</N8nCallout>
				</Transition>

				<Transition name="onboarding-callout">
					<N8nCallout
						v-if="failure"
						theme="danger"
						icon="circle-x"
						:data-test-id="
							surface === 'settings'
								? `${settingsTestPrefix}-credential-test-error`
								: 'assistant-verification-error'
						"
					>
						<div>
							{{ i18n.baseText(failureKey) }}
							<div
								v-if="failureDetail"
								:class="$style.failureDetail"
								data-test-id="assistant-verification-error-details"
							>
								{{
									i18n.baseText('instanceAi.onboarding.verification.errorDetails', {
										interpolate: { details: failureDetail },
									})
								}}
							</div>
						</div>
					</N8nCallout>
				</Transition>
			</div>
		</N8nDialogBody>

		<N8nDialogFooter
			v-if="!(step === 'done' && composeFastPath)"
			:class="[$style.footer, editMode && $style.editFooter]"
		>
			<N8nButton
				v-if="editMode"
				variant="outline"
				size="medium"
				:label="i18n.baseText('generic.cancel')"
				:disabled="busy"
				:data-test-id="cancelTestId"
				@click="handleOpenChange(false)"
			/>
			<N8nButton
				v-if="canGoBack"
				variant="outline"
				size="medium"
				:label="i18n.baseText('generic.back')"
				:disabled="busy"
				:data-test-id="backTestId"
				@click="emit('back')"
			/>
			<div
				v-if="step !== 'done' && !editMode && visibleSetupSteps.length > 1"
				:class="$style.dots"
				:data-test-id="progressTestId"
				aria-hidden="true"
			>
				<span
					v-for="setupStep in visibleSetupSteps"
					:key="setupStep"
					:class="[$style.dot, setupStep === step && $style.activeDot]"
				/>
			</div>
			<N8nButton
				variant="solid"
				size="medium"
				:label="primaryLabel"
				:loading="busy"
				:disabled="primaryDisabled"
				:data-test-id="primaryTestId"
				@click="handlePrimary"
			/>
		</N8nDialogFooter>
	</N8nDialog>
	<N8nAlertDialog
		v-model:open="discardDialogOpen"
		stacked
		:title="i18n.baseText('instanceAi.modelConnections.discard.title')"
		:description="i18n.baseText('instanceAi.modelConnections.discard.description')"
		:action-label="i18n.baseText('instanceAi.modelConnections.discard.confirm')"
		action-variant="destructive"
		:cancel-label="i18n.baseText('generic.keepEditing')"
		data-test-id="assistant-model-discard-dialog"
		@action="discardChanges"
	/>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	min-width: 0;
	// The dialog body scrolls. Overflow here clips the focus outline.
}

.heading {
	display: flex;
	flex: 1 1 auto;
	flex-direction: column;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.description {
	margin: 0;
	line-height: var(--line-height--lg);
}

.fields {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
}

// The credential fields keep the spacing of the fields around them
.inlineCredentialFields {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);

	> form {
		margin-bottom: 0;
	}
}

.compactLabel :global(.n8n-input-label) {
	padding-bottom: var(--spacing--4xs);
}

.fieldHint {
	margin-top: calc(var(--spacing--2xs) * -1);
}

.connectionSwitch {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
}

.joinedCards {
	position: relative;
	width: 100%;
	gap: 0;
	border-radius: var(--radius--md);
}

.joinedCards::after {
	position: absolute;
	inset: 0;
	z-index: 1;
	border: var(--border-width, 1px) solid var(--border-color--subtle);
	border-radius: inherit;
	pointer-events: none;
	content: '';
}

.optionCard {
	position: relative;
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	width: 100%;
	box-sizing: border-box;
	padding: var(--spacing--sm);
	border: 0;
	border-radius: 0;
	background: var(--background--surface);
	color: var(--text-color);
	text-align: left;
	cursor: pointer;
	user-select: none;
}

.optionCard:first-child {
	border-radius: var(--radius--md) var(--radius--md) 0 0;
}

.optionCard:last-child {
	border-radius: 0 0 var(--radius--md) var(--radius--md);
}

.optionCard + .optionCard {
	border-top: var(--border-width, 1px) solid var(--border-color--subtle);
}

.optionCard > :first-child {
	width: auto;
	flex-shrink: 0;
}

@media (hover: hover) and (pointer: fine) {
	.optionCard:hover {
		background: var(--background--hover);
	}
}

.optionControl {
	margin-top: var(--spacing--5xs);
}

.optionCopy {
	min-width: 0;
	display: flex;
	flex: 1;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.optionTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.optionBadge {
	padding: var(--spacing--4xs) var(--spacing--2xs);
	border-radius: var(--radius--full);
}

.optionDescription {
	display: block;
}

.done {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--sm);
}

.successIcon {
	color: var(--text-color--success);
}

.inlineDoneAction {
	margin-top: var(--spacing--2xs);
}

.summary {
	width: 100%;
	overflow: hidden;
	border: var(--border);
	border-radius: var(--radius--md);
	background: var(--background--surface);
}

.summaryRow {
	width: 100%;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	border: 0;
	border-top: var(--border-width--base) var(--border-style--base) var(--border-color--subtle);
	background: transparent;
	color: var(--text-color);
	font: inherit;
	text-align: left;
}

.summaryRow:enabled {
	cursor: pointer;
}

.summaryRow:first-child {
	border-top: 0;
}

@media (hover: hover) and (pointer: fine) {
	.summaryRow:enabled:hover {
		background: var(--background--hover);
	}
}

.summaryCopy {
	min-width: 0;
	flex: 1;
	display: flex;
	flex-direction: column;
}

.mono {
	font-family: var(--font-family--monospace);
}

.footer {
	position: relative;
	align-items: center;
	justify-content: space-between;
	padding: var(--spacing--sm) var(--spacing--md);
	border-top: var(--border-width--base) var(--border-style--base) var(--border-color--subtle);
}

.footer > :last-child {
	margin-left: auto;
}

.editFooter {
	justify-content: flex-end;
}

.editFooter > :last-child {
	margin-left: 0;
}

.failureDetail {
	margin-top: var(--spacing--4xs);
	overflow-wrap: anywhere;
}

.dots {
	position: absolute;
	left: 50%;
	top: 50%;
	transform: translate(-50%, -50%);
	display: flex;
	gap: var(--spacing--3xs);
}

.dot {
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	border-radius: var(--radius--full);
	background: var(--border-color--strong);
}

.activeDot {
	background: var(--text-color);
}
</style>

<style lang="scss">
.onboarding-callout-enter-active,
.onboarding-callout-leave-active {
	transition:
		opacity var(--duration--snappy) var(--easing--ease-out),
		transform var(--duration--snappy) var(--easing--ease-out);
}

.onboarding-callout-enter-from,
.onboarding-callout-leave-to {
	opacity: 0;
	transform: translateY(calc(var(--spacing--4xs) * -1));
}

@media (prefers-reduced-motion: reduce) {
	.onboarding-callout-enter-active,
	.onboarding-callout-leave-active {
		transition: none;
	}
}
</style>
