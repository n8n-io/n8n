<script lang="ts" setup>
import { computed, onMounted, reactive, ref, useId } from 'vue';
import {
	N8nAlertDialog,
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nEmptyState,
	N8nEnterpriseReadinessBadge,
	N8nExternalLink,
	N8nLink,
	N8nSelect2,
	N8nSettingsEnableRow,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowConfigure,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nSwitch,
	N8nText,
	N8nTooltip,
	type EmptyStateIconCards,
	type SelectValue,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import {
	DEFAULT_INSTANCE_AI_PERMISSIONS,
	type InstanceAiPermissions,
	type InstanceAiPermissionMode,
} from '@n8n/api-types';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useAsyncState } from '@vueuse/core';
import { MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { useMessage } from '@/app/composables/useMessage';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
// Experiment cleanup: remove with openWorkflowInAssistant.
import DefaultEditorSetting from '@/experiments/openWorkflowInAssistant/components/DefaultEditorSetting.vue';
import { useInstanceAiCloudBrowserExperiment } from '@/experiments/instanceAiCloudBrowser';
import { isContextSkillsEnabled } from '@/features/settings/context/context.utils';
import { customMcpServersEnabled } from '@/experiments/customMcpServers/customMcpServersEnabled';
import { useEnvManagedSwitches } from '../composables/useEnvManagedSwitches';
import { useInstanceAiConfiguration } from '../composables/useInstanceAiConfiguration';
import { useInstanceCredentialTest } from '../composables/useInstanceCredentialTest';
import { useModelConnectionLabels } from '@/features/ai/instanceAi/composables/useModelConnectionLabels';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { useSetupPageViewTelemetry } from '../instanceAiSetup.telemetry';
import {
	INSTANCE_AI_PERMISSIONS_ENV_VAR,
	INSTANCE_AI_SWITCH_ENV_VARS,
	type InstanceAiConnectionKind,
} from '../constants';
import ConnectionDialog from '../components/settings/ConnectionDialog.vue';
import LockableSwitchSettingsRow from '../components/settings/LockableSwitchSettingsRow.vue';
import ModelConnectionRows from '@/features/ai/instanceAi/components/settings/ModelConnectionRows.vue';
import SandboxSettingsRow from '../components/settings/SandboxSettingsRow.vue';
import SavedLoginsSettingsRows from '@/features/ai/instanceAi/components/settings/SavedLoginsSettingsRows.vue';

const i18n = useI18n();
const documentTitle = useDocumentTitle();
const message = useMessage();
const toast = useToast();
const telemetry = useTelemetry();
const settingsStore = useSettingsStore();
const credentialsStore = useCredentialsStore();
const store = useInstanceAiSettingsStore();
const { isTestingCredential, testSavedCredential } = useInstanceCredentialTest();
const { connectionLabel } = useModelConnectionLabels();
const {
	modelCredential,
	modelConfigured: isModelConfigured,
	sandboxCredentialId,
	sandboxConfigured: isSandboxConfigured,
	searchCredential,
	searchState,
	nativeSearchWarning,
} = useInstanceAiConfiguration();

const {
	isEnvManaged,
	envManagedReason,
	permissionEnvManagedReason,
	modelTrainingEnvManagedReason,
	isSandboxLockedOff,
} = useEnvManagedSwitches();

// A locked select can't take focus, so its tooltip never opens; screen readers get the group's reason instead.
const permissionEnvReasonIdPrefix = useId();
const permissionEnvReasonId = (groupId: string) => `${permissionEnvReasonIdPrefix}-${groupId}-env`;

const { isEnabled: isCloudBrowserExperimentEnabled } = useInstanceAiCloudBrowserExperiment();

const DOCS_URL = 'https://docs.n8n.io/deploy/host-n8n/configure-n8n/set-up-n8n-assistant';
const VIRTUAL_BROWSER_DOCS_URL =
	'https://docs.n8n.io/build/ways-of-building-workflows/n8n-assistant/virtual-browser';
const DATA_SHARING_DOCS_URL =
	'https://docs.n8n.io/build/ways-of-building-workflows/use-the-ai-assistant#ai-usage-settings';

const isAdmin = computed(() => store.canManage);
// The usage page is a tab of Insights.
const showUsageInsights = computed(
	() => store.canViewUsage && settingsStore.isModuleActive('insights'),
);
const isEnabled = computed(
	() => store.settings?.enabled ?? settingsStore.moduleSettings?.['instance-ai']?.enabled ?? false,
);
const isOff = computed(() => !isEnabled.value);
const showCloudBrowserRow = computed(
	() =>
		isCloudBrowserExperimentEnabled.value &&
		settingsStore.isAiGatewayEnabled &&
		settingsStore.isAiGatewayCloudUbbEnabled &&
		!settingsStore.isMultiMain,
);
// Next to the virtual browser row, the browser use row is named "Local browser".
const browserUseText = computed(() =>
	showCloudBrowserRow.value
		? {
				label: i18n.baseText('settings.n8nAgent.localBrowser.label'),
				description: i18n.baseText('settings.n8nAgent.localBrowser.description'),
			}
		: {
				label: i18n.baseText('settings.n8nAgent.browserUse.label'),
				description: i18n.baseText('settings.n8nAgent.browserUse.description'),
			},
);
const isCloudBrowserOn = computed(
	() => !isOff.value && (store.settings?.cloudBrowserEnabled ?? true),
);
const isMcpAccessEnabled = computed(() => store.settings?.mcpAccessEnabled ?? true);
const isSelfManaged = computed(() => !store.isProxyEnabled && !store.isCloudManaged);
const showCredentialsRows = computed(() => isAdmin.value && isSelfManaged.value);
const showSandboxRow = computed(() => isAdmin.value && !store.isCloudManaged);
const isModelConnectionEnvManaged = computed(
	() =>
		isSelfManaged.value &&
		(store.settings?.envManaged?.model.provider ?? store.settings?.modelEnvConfigured ?? false),
);
const isModelNameEnvManaged = computed(
	() => isSelfManaged.value && (store.settings?.envManaged?.model.model ?? false),
);
const isModelReadOnly = computed(
	() => isModelConnectionEnvManaged.value && isModelNameEnvManaged.value,
);
const isSandboxEnvManaged = computed(
	() => isSelfManaged.value && (store.settings?.sandboxEnvConfigured ?? false),
);
const isSearchEnvManaged = computed(
	() => isSelfManaged.value && (store.settings?.searchEnvConfigured ?? false),
);

/** The saved model connections: the active one, then the others by label. */
const modelConnections = computed(() => {
	const activeId = store.settings?.modelCredentialId;
	return (
		store.instanceModelCredentials
			.map((connection) => ({ connection, label: connectionLabel(connection) }))
			// Old connections share one name, so the ID keeps their order the same after each save
			.sort(
				(a, b) =>
					Number(b.connection.id === activeId) - Number(a.connection.id === activeId) ||
					a.label.localeCompare(b.label) ||
					a.connection.id.localeCompare(b.connection.id),
			)
			.map(({ connection }) => connection)
	);
});
// A connection from the environment replaces the saved connections, so the list does not apply
const showModelConnectionRows = computed(
	() =>
		showCredentialsRows.value &&
		!isModelConnectionEnvManaged.value &&
		modelConnections.value.length > 0,
);

const modelValue = computed(() => {
	if (isModelConnectionEnvManaged.value)
		return i18n.baseText('instanceAi.onboarding.foundOnServer');
	if (store.settings?.modelCredentialId) {
		const typeLabel = modelCredential.value ? credentialTypeLabel(modelCredential.value.type) : '';
		const modelName = store.settings.modelName ?? '';
		return [typeLabel, modelName].filter(Boolean).join(' · ');
	}
	return i18n.baseText('settings.n8nAgent.modelCredential.env.value');
});
const modelDescription = computed<{ key: BaseTextKey; warning: boolean } | null>(() => {
	if (isModelConnectionEnvManaged.value)
		return { key: 'settings.n8nAgent.modelCredential.env.description', warning: false };
	if ((store.settings?.modelCredentialId && store.settings.modelName) || isOff.value) return null;
	return { key: 'settings.n8nAgent.modelConnections.empty.description', warning: true };
});
// The section has the title "Model", so the row names the state
const modelRowTitle = computed<BaseTextKey>(() => {
	if (isModelConnectionEnvManaged.value) return 'settings.n8nAgent.modelConnections.env.title';
	if (!isModelConfigured.value) return 'settings.n8nAgent.modelConnections.empty.title';
	return 'settings.n8nAgent.modelCredential.label';
});
/** Connections are saved and none is active, so the Assistant does not respond. */
const modelSectionWarning = computed(
	() => showModelConnectionRows.value && !isModelConfigured.value,
);

const nativeSearch = computed(() => isSelfManaged.value && searchState.value === 'native');
const searchDescription = computed(() => {
	const envDescription = i18n.baseText('settings.n8nAgent.search.env.description');
	if (!nativeSearch.value) {
		return isSearchEnvManaged.value
			? envDescription
			: i18n.baseText('settings.n8nAgent.search.description');
	}
	if (nativeSearchWarning.value) return i18n.baseText(nativeSearchWarning.value);
	const description = i18n.baseText('settings.n8nAgent.search.nativeDescription');
	return isSearchEnvManaged.value ? `${description} ${envDescription}` : description;
});
const searchValue = computed(() => {
	if (nativeSearch.value) return i18n.baseText('instanceAi.onboarding.search.nativeValue');
	if (searchState.value === 'disabled') return i18n.baseText('instanceAi.onboarding.disabled');
	if (isSearchEnvManaged.value) return i18n.baseText('instanceAi.onboarding.foundOnServer');
	return searchCredential.value ? credentialTypeLabel(searchCredential.value.type) : '';
});

/** Mirrors the backend `setupCompleted`: only a direct self-managed instance needs setup. */
const isSetupComplete = computed(
	() =>
		!showCredentialsRows.value ||
		(isModelConfigured.value && isSandboxConfigured.value && searchState.value !== 'notset'),
);
const neverConfigured = computed(() => {
	// The empty state offers to turn it on, which an env var that keeps it off would refuse.
	if (isEnabled.value || isEnvManaged('enabled')) return false;
	if (!isSelfManaged.value || !store.settings) return true;
	return !isModelConfigured.value && !isSandboxConfigured.value && searchState.value === 'notset';
});

const emptyStateIcon: EmptyStateIconCards = {
	type: 'cards',
	center: 'sparkles',
	sides: ['workflow', 'message-square', 'search', 'bot'],
};

const PERMISSION_OPTIONS: InstanceAiPermissionMode[] = [
	'require_approval',
	'always_allow',
	'blocked',
];

const ALLOW_OR_BLOCK_OPTIONS: InstanceAiPermissionMode[] = ['always_allow', 'blocked'];

const PERMISSION_OPTION_LABEL: Record<InstanceAiPermissionMode, BaseTextKey> = {
	require_approval: 'settings.n8nAgent.permissions.needsApproval',
	always_allow: 'settings.n8nAgent.permissions.alwaysAllow',
	blocked: 'settings.n8nAgent.permissions.blocked',
};

interface PermissionGroup {
	id: string;
	labelKey: BaseTextKey;
	descriptionKey?: BaseTextKey;
	keys: Array<keyof InstanceAiPermissions>;
}

const PERMISSION_GROUPS: PermissionGroup[] = [
	{
		id: 'workflows',
		labelKey: 'settings.n8nAgent.permissions.group.workflows',
		keys: [
			'createWorkflow',
			'updateWorkflow',
			'runWorkflow',
			'publishWorkflow',
			'deleteWorkflow',
			'restoreWorkflowVersion',
			'tagWorkflow',
			'moveWorkflowToFolder',
		],
	},
	{
		id: 'nodes',
		labelKey: 'settings.n8nAgent.permissions.group.nodes',
		keys: ['executeNode'],
	},
	{
		id: 'folders',
		labelKey: 'settings.n8nAgent.permissions.group.folders',
		keys: ['createFolder', 'deleteFolder'],
	},
	{
		id: 'dataTables',
		labelKey: 'settings.n8nAgent.permissions.group.dataTables',
		keys: ['createDataTable', 'mutateDataTableSchema', 'mutateDataTableRows', 'deleteDataTable'],
	},
	{
		id: 'credentials',
		labelKey: 'settings.n8nAgent.permissions.group.credentials',
		keys: ['createCredential', 'deleteCredential'],
	},
	{
		id: 'system',
		labelKey: 'settings.n8nAgent.permissions.group.system',
		keys: ['cleanupTestExecutions'],
	},
	{
		id: 'web',
		labelKey: 'settings.n8nAgent.permissions.group.web',
		keys: ['fetchUrl', 'webSearch'],
	},
	{
		id: 'mcp',
		labelKey: 'settings.n8nAgent.permissions.group.mcp',
		descriptionKey: 'settings.n8nAgent.permissions.group.mcpDescription',
		keys: ['mcpRead', 'mcpWrite'],
	},
	{
		id: 'preferences',
		labelKey: 'settings.n8nAgent.permissions.group.preferences',
		keys: ['createPreference'],
	},
];

const SKILLS_PERMISSION_GROUP: PermissionGroup = {
	id: 'skills',
	labelKey: 'settings.n8nAgent.permissions.group.skills',
	keys: ['createSkill', 'updateSkill', 'deleteSkill'],
};

const CUSTOM_MCP_SERVERS_PERMISSION_GROUP: PermissionGroup = {
	id: 'customMcpServers',
	labelKey: 'settings.n8nAgent.permissions.group.customMcpServers',
	keys: ['deleteMcpServer'],
};

const permissionGroups = computed(() => [
	...PERMISSION_GROUPS,
	...(isContextSkillsEnabled() ? [SKILLS_PERMISSION_GROUP] : []),
	...(settingsStore.isModuleActive('mcp-servers') && customMcpServersEnabled()
		? [CUSTOM_MCP_SERVERS_PERMISSION_GROUP]
		: []),
]);

const expandedGroups = reactive<Record<string, boolean>>({});

function isGroupLocked(group: PermissionGroup) {
	return isOff.value || (group.id === 'mcp' && !isMcpAccessEnabled.value);
}

function groupSummary(group: PermissionGroup) {
	if (group.id === 'mcp' && !isMcpAccessEnabled.value)
		return i18n.baseText('settings.n8nAgent.permissions.group.mcpDisabled');
	// Each key has its own default, so compare against that one. Comparing
	// against `require_approval` counts an untouched Preferences group, whose
	// default is `always_allow`, as an exception.
	const exceptions = group.keys.filter(
		(key) => effectivePermission(key) !== DEFAULT_INSTANCE_AI_PERMISSIONS[key],
	).length;
	if (exceptions === 0) return i18n.baseText('settings.n8nAgent.permissions.group.default');
	if (exceptions === 1) return i18n.baseText('settings.n8nAgent.permissions.group.exception');
	return i18n.baseText('settings.n8nAgent.permissions.group.exceptions', {
		interpolate: { count: exceptions },
	});
}

function effectivePermission(key: keyof InstanceAiPermissions) {
	const mode = store.getPermission(key);
	// Native search cannot ask for approval. Do not change the saved permission.
	if (key === 'webSearch' && nativeSearch.value && mode === 'require_approval') return 'blocked';
	return mode;
}

function permissionOptionsFor(key: keyof InstanceAiPermissions) {
	if (key === 'createPreference' || (key === 'webSearch' && nativeSearch.value)) {
		return ALLOW_OR_BLOCK_OPTIONS;
	}
	return PERMISSION_OPTIONS;
}

function permissionItems(key: keyof InstanceAiPermissions) {
	return permissionOptionsFor(key).map((option) => ({
		value: option,
		label: i18n.baseText(PERMISSION_OPTION_LABEL[option]),
	}));
}

/** Exactly one dialog can be active; transitions between steps never observe an all-closed state. */
const activeDialog = ref<InstanceAiConnectionKind | null>(null);
/** True while walking through the missing setup items, so saving one dialog opens the next. */
const setupChain = ref(false);
/** The switch shows on while the walkthrough runs; `enabled` is saved only once setup is complete. */
const isEnabling = ref(false);
const isSwitchOn = computed(() => isEnabled.value || isEnabling.value);
/** Saved credentials that turning on still has to test. Each one is tested at most once. */
let credentialsToTest = new Set<'model' | 'sandbox'>();

function setDialogOpen(kind: InstanceAiConnectionKind, isOpen: boolean) {
	if (isOpen) {
		activeDialog.value = kind;
	} else if (activeDialog.value === kind) {
		// Dialogs in the walkthrough don't close themselves, so this is a cancel.
		activeDialog.value = null;
		setupChain.value = false;
		isEnabling.value = false;
	}
}

/** What the model dialog does. Without a mode, the dialog picks the mode from the saved state. */
type ModelDialogMode = 'new' | 'edit' | 'model';
const modelDialogMode = ref<ModelDialogMode>();
const modelDialogConnectionId = ref<string>();
/** The active connection when the dialog opened, to tell a switch from a model change. */
let modelDialogPreviousActiveId: string | null = null;

function openModelDialog(mode?: ModelDialogMode, connectionId?: string) {
	if (isModelReadOnly.value) return;
	setupChain.value = false;
	modelDialogMode.value = mode;
	modelDialogConnectionId.value = connectionId;
	modelDialogPreviousActiveId = store.settings?.modelCredentialId ?? null;
	activeDialog.value = 'model';
}

function showModelDialogResult() {
	const mode = modelDialogMode.value;
	if (mode === 'new') {
		toast.showMessage({
			title: i18n.baseText('settings.n8nAgent.modelConnections.toast.added'),
			type: 'success',
		});
	} else if (mode === 'edit') {
		toast.showMessage({
			title: i18n.baseText('settings.n8nAgent.modelConnections.toast.saved'),
			type: 'success',
		});
	} else if (mode === 'model' && modelDialogConnectionId.value !== modelDialogPreviousActiveId) {
		const connection = modelConnections.value.find(
			({ id }) => id === modelDialogConnectionId.value,
		);
		if (!connection) return;
		toast.showMessage({
			title: i18n.baseText('settings.n8nAgent.modelConnections.toast.setActive', {
				interpolate: { name: connectionLabel(connection) },
			}),
			type: 'success',
		});
	}
}

function onConnectionAction(action: string, id: string) {
	if (action === 'delete') askToDeleteConnection(id);
	else openModelDialog(action === 'edit' ? 'edit' : 'model', id);
}

const connectionToDelete = ref<{ id: string; name: string } | null>(null);
const isDeletingConnection = ref(false);

function askToDeleteConnection(id: string) {
	const connection = modelConnections.value.find((candidate) => candidate.id === id);
	if (!connection || id === store.settings?.modelCredentialId) return;
	connectionToDelete.value = { id, name: connectionLabel(connection) };
}

function onDeleteDialogOpenChange(open: boolean) {
	if (!open && !isDeletingConnection.value) connectionToDelete.value = null;
}

async function deleteConnection() {
	const connection = connectionToDelete.value;
	if (!connection) return;
	isDeletingConnection.value = true;
	try {
		if (!(await credentialsStore.deleteCredential({ id: connection.id }))) throw new Error();
		await store.refreshInstanceModelCredentials();
		toast.showMessage({
			title: i18n.baseText('settings.n8nAgent.modelConnections.toast.deleted'),
			type: 'success',
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.n8nAgent.modelConnections.toast.deleteError'));
	} finally {
		isDeletingConnection.value = false;
		connectionToDelete.value = null;
	}
}

function openSandboxDialog() {
	if (isSandboxEnvManaged.value) return;
	setupChain.value = false;
	activeDialog.value = 'sandbox';
}

function openSearchDialog() {
	if (isSearchEnvManaged.value) return;
	setupChain.value = false;
	activeDialog.value = 'search';
}

/** A saved credential can stop working, so turning on tests it once. Other paths skip the test. */
async function savedCredentialWorks(kind: 'model' | 'sandbox'): Promise<boolean> {
	if (!isEnabling.value || !credentialsToTest.delete(kind)) return true;
	if (kind === 'model') {
		const id = store.settings?.modelCredentialId;
		const credential = modelCredential.value;
		if (!id) return true;
		return !!credential && (await testSavedCredential(id, credential.name, credential.type));
	}
	if (!sandboxCredentialId.value) return true;
	const type = store.settings?.sandboxProvider === 'daytona' ? 'daytonaApi' : 'httpHeaderAuth';
	return await testSavedCredential(sandboxCredentialId.value, 'n8n Assistant sandbox', type);
}

async function nextSetupDialog(): Promise<InstanceAiConnectionKind | null> {
	if (
		showCredentialsRows.value &&
		(!isModelConfigured.value || !(await savedCredentialWorks('model')))
	) {
		return 'model';
	}
	// An environment-configured sandbox has no dialog. It only needs to be switched on.
	if (!(await enableEnvironmentSandboxIfNeeded())) return null;
	if (
		showSandboxRow.value &&
		!isSandboxEnvManaged.value &&
		!isSandboxLockedOff.value &&
		(!isSandboxConfigured.value || !(await savedCredentialWorks('sandbox')))
	) {
		return 'sandbox';
	}
	if (showCredentialsRows.value && searchState.value === 'notset') return 'search';
	return null;
}

/**
 * Opens the dialog for the first missing setup item. When none is left, it closes the
 * walkthrough and saves a pending switch-on.
 */
async function continueSetup() {
	setupChain.value = true;
	const next = await nextSetupDialog();
	if (!setupChain.value) return;
	setupChain.value = next !== null;
	if (next === 'model') {
		modelDialogMode.value = undefined;
		modelDialogConnectionId.value = undefined;
	}
	activeDialog.value = next;
	// The admin saves this credential in its dialog, so the walkthrough does not test it again.
	if (next === 'model' || next === 'sandbox') credentialsToTest.delete(next);
	if (next !== null || !isEnabling.value) return;
	if (isSetupComplete.value) await store.persistEnabled(true);
	isEnabling.value = false;
}

async function handleDialogSaved(kind: InstanceAiConnectionKind) {
	if (setupChain.value) await continueSetup();
	else if (kind === 'model') showModelDialogResult();
}

function credentialTypeLabel(type: string) {
	return credentialsStore.getCredentialTypeByName(type)?.displayName ?? type;
}

async function enableEnvironmentSandboxIfNeeded(): Promise<boolean> {
	if (!isSandboxEnvManaged.value || isSandboxConfigured.value) return true;
	store.setField('sandboxEnabled', true);
	return await store.save();
}

useSetupPageViewTelemetry('settings');

// Ask first can be confirmed by the automatic check of Auto mode.
const permissionsDescription = computed(
	() =>
		`${i18n.baseText('settings.n8nAgent.permissions.description')} ${i18n.baseText('settings.n8nAgent.permissions.askFirst.description')}`,
);

onMounted(() => {
	documentTitle.set(i18n.baseText('settings.n8nAgent'));
	void store.fetch();
	void credentialsStore.fetchCredentialTypes(false);
});

async function enable() {
	// Setup needs a sandbox, so it can't finish while an env var keeps the sandbox off.
	if (showCredentialsRows.value && isSandboxLockedOff.value) {
		toast.showMessage({
			title: i18n.baseText('settings.n8nAgent.envManaged.sandboxOff.title'),
			message: i18n.baseText('settings.n8nAgent.envManaged.sandboxOff.description', {
				interpolate: { envVar: INSTANCE_AI_SWITCH_ENV_VARS.sandboxEnabled },
			}),
			type: 'warning',
		});
		return;
	}
	credentialsToTest = new Set(
		showCredentialsRows.value && store.canManageInstanceCredentials ? ['model', 'sandbox'] : [],
	);
	if (isSetupComplete.value && credentialsToTest.size === 0) {
		await store.persistEnabled(true);
		return;
	}
	isEnabling.value = true;
	await continueSetup();
}

function onEnabledChange(value: boolean) {
	if (value) {
		void enable();
		return;
	}
	void confirmDisable();
}

async function confirmDisable() {
	const confirmed = await message.confirm(
		i18n.baseText('settings.n8nAgent.status.disable.description'),
		{
			title: i18n.baseText('settings.n8nAgent.status.disable.title'),
			confirmButtonText: i18n.baseText('settings.n8nAgent.status.disable'),
			cancelButtonText: i18n.baseText('generic.cancel'),
		},
	);
	if (confirmed === MODAL_CONFIRM) await store.persistEnabled(false);
}

function handleBrowserUseToggle(value: boolean) {
	store.setField('browserUseEnabled', value);
	void store.save();
}

function handleSandboxEgressToggle(value: boolean) {
	store.setField('sandboxEgressEnabled', value);
	void store.save();
}

function handleCloudBrowserToggle(value: boolean) {
	store.setField('cloudBrowserEnabled', value);
	void store.save();
}

function handleMcpAccessToggle(value: boolean) {
	store.setField('mcpAccessEnabled', value);
	void store.save();
}

function handlePermissionChange(key: keyof InstanceAiPermissions, value: SelectValue | undefined) {
	const mode = permissionOptionsFor(key).find((option) => option === value);
	if (mode === undefined) return;
	store.setPermission(key, mode);
	void store.save();
}

// Data sharing is an instance-wide AI setting, not part of the assistant's own
// settings, so it is read and saved through the settings store.
const isDataSharingEnabled = computed(() => settingsStore.isAiDataSharingEnabled);
const { isLoading: isSavingDataSharing, executeImmediate: enableDataSharing } = useAsyncState(
	async () => await settingsStore.updateAiDataSharingSettings(true),
	undefined,
	{
		immediate: false,
		onSuccess: () => {
			toast.showMessage({ title: i18n.baseText('settings.ai.updated.success'), type: 'success' });
			telemetry.track('User changed AI Usage settings', { allow_sending_parameter_values: true });
		},
		onError: (error) => toast.showError(error, i18n.baseText('settings.ai.updated.error')),
	},
);
const canToggleDataSharing = computed(
	() =>
		!isOff.value &&
		store.canManageAiUsage &&
		!isDataSharingEnabled.value &&
		!isSavingDataSharing.value,
);

// The setting is deprecated: it can only be turned on, so the switch locks once it is.
async function handleDataSharingToggle(value: boolean) {
	if (!value || !canToggleDataSharing.value) return;
	await enableDataSharing();
}

const isModelTrainingAllowed = computed(
	() => settingsStore.settings.ai?.allowModelTraining === true,
);
const { isLoading: isSavingModelTraining, executeImmediate: handleModelTrainingToggle } =
	useAsyncState(
		async (value: boolean) => await settingsStore.updateModelTrainingSettings(value),
		undefined,
		{
			immediate: false,
			onSuccess: () =>
				toast.showMessage({ title: i18n.baseText('settings.ai.updated.success'), type: 'success' }),
			onError: (error) => toast.showError(error, i18n.baseText('settings.ai.updated.error')),
		},
	);
</script>

<template>
	<N8nSettingsLayout data-test-id="n8n-agent-settings">
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.n8nAgent')"
			:description="i18n.baseText('settings.n8nAgent.description')"
			:docs-url="DOCS_URL"
			:docs-label="i18n.baseText('settings.n8nAgent.docsLabel')"
		>
			<template v-if="settingsStore.isEnterprisePlan" #titleTrailing>
				<N8nEnterpriseReadinessBadge
					size="xsmall"
					data-test-id="n8n-agent-enterprise-readiness-badge"
				/>
			</template>
		</N8nSettingsPageHeader>

		<N8nLoading v-if="store.isLoading" :rows="3" :shrink-last="false" />

		<N8nEmptyState
			v-else-if="neverConfigured"
			:icon="emptyStateIcon"
			:heading="i18n.baseText('settings.n8nAgent.empty.title')"
			:description="i18n.baseText('settings.n8nAgent.empty.description')"
			:button-text="isAdmin ? i18n.baseText('settings.n8nAgent.empty.enable') : undefined"
			:button-disabled="store.isSaving || isEnabling || isTestingCredential"
			button-variant="solid"
			@click:button="enable"
		>
			<template v-if="isAdmin" #additionalContent>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('settings.n8nAgent.empty.footnote') }}
				</N8nText>
			</template>
		</N8nEmptyState>

		<template v-else-if="isAdmin">
			<N8nSettingsSection>
				<N8nSettingsRowGroup>
					<N8nSettingsEnableRow
						:title="i18n.baseText('settings.n8nAgent.enable.label')"
						:description="i18n.baseText('settings.n8nAgent.enable.description')"
						:enabled="isSwitchOn"
						:disabled="
							store.isSaving || isEnabling || isTestingCredential || isEnvManaged('enabled')
						"
						:disabled-reason="envManagedReason('enabled')"
						switch-test-id="n8n-agent-enable-toggle"
						@update:enabled="onEnabledChange"
					/>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<!-- The connections have their own section, so a long list does not push the other settings apart. -->
			<N8nSettingsSection
				v-if="isEnabled && showCredentialsRows"
				data-test-id="n8n-agent-model-section"
			>
				<!-- The title slot holds the whole header, so the button sits to the right of the title and the description. -->
				<template #title>
					<div :class="$style.sectionHeader">
						<div :class="$style.sectionHeading">
							<N8nText tag="h2" step="md" color="text-dark">
								{{ i18n.baseText('settings.n8nAgent.modelCredential.label') }}
							</N8nText>
							<N8nText
								size="small"
								:color="modelSectionWarning ? 'warning' : 'text-base'"
								data-test-id="n8n-agent-model-section-description"
							>
								{{
									modelSectionWarning
										? i18n.baseText('settings.n8nAgent.modelCredential.missing.description')
										: i18n.baseText('settings.n8nAgent.modelConnections.description')
								}}
							</N8nText>
						</div>
						<N8nButton
							v-if="showModelConnectionRows && store.canManageInstanceCredentials"
							variant="outline"
							size="medium"
							:label="i18n.baseText('instanceAi.modelConnections.action.add')"
							data-test-id="n8n-agent-model-connections-add"
							@click="openModelDialog('new')"
						/>
					</div>
				</template>
				<ModelConnectionRows
					v-if="showModelConnectionRows"
					:connections="modelConnections"
					:active-id="store.settings?.modelCredentialId ?? null"
					:can-manage="store.canManageInstanceCredentials"
					@action="onConnectionAction"
				/>
				<N8nSettingsRowGroup v-else>
					<N8nSettingsRow
						:clickable="isModelConfigured && !isModelReadOnly"
						data-test-id="n8n-agent-model-row"
						@click="openModelDialog()"
					>
						<template #info>
							<N8nText bold size="medium" color="text-dark">
								{{ i18n.baseText(modelRowTitle) }}
							</N8nText>
							<N8nText
								v-if="modelDescription"
								size="small"
								:color="modelDescription.warning ? 'warning' : 'text-light'"
							>
								{{ i18n.baseText(modelDescription.key) }}
							</N8nText>
						</template>
						<template #action>
							<N8nButton
								v-if="!isModelConfigured"
								variant="solid"
								size="medium"
								:label="i18n.baseText('settings.n8nAgent.modelCredential.add')"
								:disabled="store.isSaving"
								data-test-id="n8n-agent-model-add"
								@click="continueSetup"
							/>
							<N8nText
								v-else-if="isModelReadOnly"
								size="small"
								color="text-light"
								data-test-id="n8n-agent-model-env-value"
							>
								{{ modelValue }}
							</N8nText>
							<N8nSettingsRowConfigure v-else :value="modelValue" />
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection
				v-if="isEnabled && showSandboxRow"
				:title="i18n.baseText('settings.n8nAgent.sandbox.label')"
				:description="i18n.baseText('settings.n8nAgent.sandbox.description')"
				data-test-id="n8n-agent-sandbox-section"
			>
				<N8nSettingsRowGroup>
					<SandboxSettingsRow
						titled
						@configure="openSandboxDialog"
						@enable="enableEnvironmentSandboxIfNeeded"
					/>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<!-- Experiment cleanup: remove with openWorkflowInAssistant. -->
			<DefaultEditorSetting v-if="isEnabled" />

			<N8nSettingsSection
				v-if="isEnabled"
				:title="i18n.baseText('settings.n8nAgent.capabilities.title')"
				:description="i18n.baseText('settings.n8nAgent.capabilities.description')"
			>
				<N8nSettingsRowGroup>
					<N8nSettingsRow
						v-if="showCredentialsRows"
						:clickable="!isOff && searchState !== 'notset' && !isSearchEnvManaged"
						data-test-id="n8n-agent-search-row"
						@click="openSearchDialog"
					>
						<template #info>
							<span :class="$style.titleWithTag">
								<N8nText bold size="medium" color="text-dark">
									{{ i18n.baseText('settings.n8nAgent.search.label') }}
								</N8nText>
								<N8nBadge variant="success" size="xsmall">
									{{ i18n.baseText('settings.n8nAgent.search.recommended') }}
								</N8nBadge>
							</span>
							<N8nText size="small" color="text-light">
								{{ searchDescription }}
							</N8nText>
						</template>
						<template v-if="!isOff" #action>
							<N8nButton
								v-if="searchState === 'notset'"
								variant="outline"
								size="medium"
								:label="i18n.baseText('settings.n8nAgent.search.setup')"
								:disabled="store.isSaving"
								data-test-id="n8n-agent-search-setup"
								@click="openSearchDialog"
							/>
							<N8nText
								v-else-if="isSearchEnvManaged"
								size="small"
								color="text-light"
								data-test-id="n8n-agent-search-env-value"
							>
								{{ searchValue }}
							</N8nText>
							<N8nSettingsRowConfigure v-else :value="searchValue" />
						</template>
					</N8nSettingsRow>

					<LockableSwitchSettingsRow
						v-if="store.settings?.sandboxEnabled"
						:title="i18n.baseText('settings.n8nAgent.sandboxEgress.label')"
						:description="i18n.baseText('settings.n8nAgent.sandboxEgress.description')"
						:enabled="!isOff && (store.settings?.sandboxEgressEnabled ?? true)"
						:disabled="store.isSaving || isOff"
						:lock-reason="isOff ? undefined : envManagedReason('sandboxEgressEnabled')"
						switch-test-id="n8n-agent-sandbox-egress-toggle"
						reason-test-id="n8n-agent-sandbox-egress-env-reason"
						@update:enabled="handleSandboxEgressToggle"
					/>

					<LockableSwitchSettingsRow
						:title="browserUseText.label"
						:description="browserUseText.description"
						:enabled="!isOff && (store.settings?.browserUseEnabled ?? true)"
						:disabled="store.isSaving || isOff"
						:lock-reason="isOff ? undefined : envManagedReason('browserUseEnabled')"
						switch-test-id="n8n-agent-browser-use-toggle"
						reason-test-id="n8n-agent-browser-use-env-reason"
						@update:enabled="handleBrowserUseToggle"
					/>

					<LockableSwitchSettingsRow
						v-if="showCloudBrowserRow"
						:class="{ [$style.dim]: isOff }"
						:title="i18n.baseText('settings.n8nAgent.cloudBrowser.label')"
						:description="i18n.baseText('settings.n8nAgent.cloudBrowser.description')"
						preview
						:docs-url="VIRTUAL_BROWSER_DOCS_URL"
						:enabled="!isOff && (store.settings?.cloudBrowserEnabled ?? true)"
						:disabled="store.isSaving || isOff"
						:lock-reason="isOff ? undefined : envManagedReason('cloudBrowserEnabled')"
						switch-test-id="n8n-agent-cloud-browser-toggle"
						reason-test-id="n8n-agent-cloud-browser-env-reason"
						@update:enabled="handleCloudBrowserToggle"
					/>

					<SavedLoginsSettingsRows v-if="showCloudBrowserRow" :disabled="!isCloudBrowserOn" />
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection
				v-if="isEnabled"
				:title="i18n.baseText('settings.n8nAgent.mcp.title')"
				:description="i18n.baseText('settings.n8nAgent.mcp.description')"
			>
				<N8nSettingsRowGroup>
					<LockableSwitchSettingsRow
						:title="i18n.baseText('settings.n8nAgent.mcpAccess.label')"
						:description="i18n.baseText('settings.n8nAgent.mcpAccess.description')"
						:enabled="!isOff && isMcpAccessEnabled"
						:disabled="store.isSaving || isOff"
						:lock-reason="isOff ? undefined : envManagedReason('mcpAccessEnabled')"
						switch-test-id="n8n-agent-mcp-access-toggle"
						reason-test-id="n8n-agent-mcp-access-env-reason"
						@update:enabled="handleMcpAccessToggle"
					/>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection
				v-if="isEnabled"
				:title="i18n.baseText('settings.n8nAgent.permissions.title')"
				:description="permissionsDescription"
			>
				<N8nSettingsRowGroup>
					<N8nSettingsRow
						v-for="group in permissionGroups"
						:key="group.id"
						v-model="expandedGroups[group.id]"
						:class="{ [$style.dim]: !isOff && isGroupLocked(group) }"
						:title="i18n.baseText(group.labelKey)"
						:expandable="!isGroupLocked(group)"
						:expand-label="groupSummary(group)"
						:collapse-label="groupSummary(group)"
						:data-test-id="`n8n-agent-permission-group-${group.id}`"
					>
						<template v-if="isGroupLocked(group)" #action>
							<N8nText size="small" color="text-light">{{ groupSummary(group) }}</N8nText>
						</template>
						<template #expanded>
							<div :class="$style.permissionList">
								<N8nText
									v-if="group.descriptionKey"
									:class="$style.permissionDescription"
									size="small"
									color="text-light"
								>
									{{ i18n.baseText(group.descriptionKey) }}
								</N8nText>
								<div v-for="key in group.keys" :key="key" :class="$style.permissionRow">
									<N8nText size="small" color="text-dark">
										{{ i18n.baseText(`settings.n8nAgent.permissions.${key}` as BaseTextKey) }}
									</N8nText>
									<div :class="$style.permissionSelect">
										<N8nTooltip
											:disabled="!permissionEnvManagedReason(key)"
											:content="permissionEnvManagedReason(key)"
										>
											<N8nSelect2
												:items="permissionItems(key)"
												:model-value="effectivePermission(key)"
												size="small"
												:disabled="
													store.isSaving ||
													isGroupLocked(group) ||
													store.isEnvManagedPermission(key)
												"
												:aria-describedby="
													store.isEnvManagedPermission(key)
														? permissionEnvReasonId(group.id)
														: undefined
												"
												:data-test-id="`n8n-agent-permission-${key}`"
												@update:model-value="handlePermissionChange(key, $event)"
											/>
										</N8nTooltip>
									</div>
								</div>
								<N8nText
									v-if="group.keys.some((key) => store.isEnvManagedPermission(key))"
									:id="permissionEnvReasonId(group.id)"
									size="small"
									color="text-light"
									:data-test-id="`n8n-agent-permission-group-${group.id}-env-reason`"
								>
									{{
										i18n.baseText('settings.n8nAgent.permissions.envManaged', {
											interpolate: { envVar: INSTANCE_AI_PERMISSIONS_ENV_VAR },
										})
									}}
								</N8nText>
							</div>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection
				v-if="isEnabled"
				:title="i18n.baseText('settings.n8nAgent.dataSharing.title')"
			>
				<template #description>
					<N8nText size="small" color="text-base">
						{{
							i18n.baseText(
								store.isModelTrainingOptOutAvailable
									? 'settings.n8nAgent.dataSharing.description.withModelTraining'
									: 'settings.n8nAgent.dataSharing.description',
							)
						}}
						<!-- Same docs phrase as N8nSettingsPageHeader: lead-in, inline external link, icon. -->
						<span :class="$style.docsPhrase">
							{{ i18n.baseText('settings.n8nAgent.dataSharing.docsLeadingText') }}
							<N8nExternalLink
								inline
								size="xsmall"
								:href="DATA_SHARING_DOCS_URL"
								data-test-id="n8n-agent-data-sharing-docs-link"
							>
								{{ i18n.baseText('settings.n8nAgent.dataSharing.docsLabel') }}
							</N8nExternalLink>
						</span>
					</N8nText>
				</template>
				<N8nSettingsRowGroup>
					<N8nSettingsRow
						:title="i18n.baseText('settings.ai.allowSendingSchema.label')"
						:description="i18n.baseText('settings.ai.allowSendingSchema.description')"
						data-test-id="n8n-agent-data-sharing-schema-row"
					>
						<template #action>
							<N8nSwitch
								:model-value="!isOff"
								disabled
								:aria-label="i18n.baseText('settings.ai.allowSendingSchema.label')"
								data-test-id="n8n-agent-data-sharing-schema-toggle"
							/>
						</template>
					</N8nSettingsRow>
					<N8nSettingsRow
						:title="i18n.baseText('settings.ai.allowSendingParameterValues.label')"
						:description="i18n.baseText('settings.n8nAgent.dataSharing.values.description')"
						data-test-id="n8n-agent-data-sharing-values-row"
					>
						<template #action>
							<N8nSwitch
								:model-value="!isOff && isDataSharingEnabled"
								:disabled="!canToggleDataSharing"
								:aria-label="i18n.baseText('settings.ai.allowSendingParameterValues.label')"
								data-test-id="n8n-agent-data-sharing-values-toggle"
								@update:model-value="handleDataSharingToggle"
							/>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
				<N8nCallout
					v-if="!isDataSharingEnabled"
					theme="warning"
					data-test-id="n8n-agent-data-sharing-deprecation-notice"
				>
					{{ i18n.baseText('settings.ai.allowSendingParameterValues.deprecated') }}
					<template v-if="!settingsStore.isCloudDeployment">
						{{ i18n.baseText('settings.ai.allowSendingParameterValues.deprecated.envVar') }}
					</template>
				</N8nCallout>
			</N8nSettingsSection>

			<!-- A separate section, so the data sent to the model does not read as training data. -->
			<N8nSettingsSection
				v-if="isEnabled && store.isModelTrainingOptOutAvailable"
				:title="i18n.baseText('settings.n8nAgent.modelTraining.title')"
				data-test-id="n8n-agent-model-training-section"
			>
				<N8nSettingsRowGroup>
					<LockableSwitchSettingsRow
						:title="i18n.baseText('settings.n8nAgent.modelTraining.label')"
						:description="i18n.baseText('settings.n8nAgent.modelTraining.description')"
						:max-description-lines="3"
						:enabled="isModelTrainingAllowed"
						:disabled="!store.canManageAiUsage || isSavingModelTraining"
						:lock-reason="modelTrainingEnvManagedReason"
						data-test-id="n8n-agent-model-training-row"
						switch-test-id="n8n-agent-model-training-toggle"
						reason-test-id="n8n-agent-model-training-env-reason"
						@update:enabled="handleModelTrainingToggle"
					/>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>

			<N8nSettingsSection
				v-if="showUsageInsights"
				:title="i18n.baseText('settings.n8nAgent.usageInsights.title')"
				data-test-id="n8n-agent-usage-insights-section"
			>
				<N8nSettingsRowGroup>
					<N8nSettingsRow
						:title="i18n.baseText('settings.n8nAgent.usageInsights.label')"
						:description="i18n.baseText('settings.n8nAgent.usageInsights.description')"
					>
						<template #action>
							<N8nLink
								:to="{ name: VIEWS.INSIGHTS_ASSISTANT }"
								bold
								data-test-id="n8n-agent-usage-insights-link"
								data-attr="n8n-agent-usage-insights-link"
							>
								{{ i18n.baseText('settings.n8nAgent.usageInsights.link') }}
							</N8nLink>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</N8nSettingsSection>
		</template>

		<!-- Experiment cleanup: remove with openWorkflowInAssistant. Members see
		none of the admin sections above, so they get the row on its own. -->
		<DefaultEditorSetting v-if="!isAdmin && !store.isLoading && !neverConfigured && isEnabled" />

		<ConnectionDialog
			v-if="showCredentialsRows && !isModelReadOnly"
			kind="model"
			:open="activeDialog === 'model'"
			:setup="setupChain"
			:model-mode="modelDialogMode"
			:model-connection-id="modelDialogConnectionId"
			@update:open="setDialogOpen('model', $event)"
			@saved="handleDialogSaved('model')"
		/>
		<ConnectionDialog
			v-if="showSandboxRow && !isSandboxEnvManaged"
			kind="sandbox"
			:open="activeDialog === 'sandbox'"
			:setup="showCredentialsRows && setupChain"
			@update:open="setDialogOpen('sandbox', $event)"
			@saved="handleDialogSaved('sandbox')"
		/>
		<ConnectionDialog
			v-if="showCredentialsRows && !isSearchEnvManaged"
			kind="search"
			:open="activeDialog === 'search'"
			:setup="setupChain"
			@update:open="setDialogOpen('search', $event)"
			@saved="handleDialogSaved('search')"
		/>
		<N8nAlertDialog
			:open="connectionToDelete !== null"
			:title="i18n.baseText('instanceAi.modelConnections.delete.title')"
			:description="
				i18n.baseText('instanceAi.modelConnections.delete.description', {
					interpolate: { name: connectionToDelete?.name ?? '' },
				})
			"
			:action-label="i18n.baseText('instanceAi.modelConnections.delete.confirm')"
			action-variant="destructive"
			:cancel-label="i18n.baseText('generic.cancel')"
			:loading="isDeletingConnection"
			data-test-id="n8n-agent-model-connection-delete-dialog"
			@action="deleteConnection"
			@update:open="onDeleteDialogOpenChange"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.titleWithTag {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

// The header of the Model section: the title and the description on the left, the action on the right
.sectionHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.sectionHeading {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.dim {
	opacity: 0.5;
	pointer-events: none;
}

/* Keeps "lead-in + link + icon" on one line, as the page header does. */
.docsPhrase {
	white-space: nowrap;
}

.permissionList {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	padding: var(--spacing--2xs) var(--spacing--sm);
}

.permissionDescription {
	padding-bottom: var(--spacing--2xs);
}

.permissionRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

// The select root is full width. This box keeps the control on the right.
// The tooltip trigger must fill the box, or the select shrinks inside it.
.permissionSelect {
	flex: 0 0 11rem;
}
</style>
