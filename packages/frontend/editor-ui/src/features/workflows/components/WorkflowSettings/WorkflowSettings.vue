<script setup lang="ts">
import {
	ref,
	computed,
	watch,
	onMounted,
	onBeforeUnmount,
	nextTick,
	h,
	useCssModule,
	useTemplateRef,
} from 'vue';
import { useToast } from '@n8n/composables/useToast';
import { usePostHog } from '@/app/stores/posthog.store';
import type { ITimeoutHMS, IWorkflowSettings } from '@/Interface';
import type { WorkflowDataUpdate } from '@n8n/rest-api-client/api/workflows';
import { useUIStore } from '@/app/stores/ui.store';
import {
	EnterpriseEditionFeature,
	EXECUTION_DATA_REDACTION_DOCS_URL,
	WORKFLOW_SETTINGS_MODAL_KEY,
	NODE_CREATOR_OPEN_SOURCES,
	TIME_SAVED_NODE_TYPE,
	EXECUTE_WORKFLOW_NODE_TYPE,
} from '@/app/constants';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import { EXECUTION_LOGIC_V2_EXPERIMENT } from '@/app/constants/experiments';
import {
	N8nBadge,
	N8nButton,
	N8nCombobox,
	N8nComboboxItem,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIcon,
	N8nInput,
	N8nInputNumber,
	N8nLink,
	N8nIconButton,
	N8nSelect2,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nSwitch,
	N8nText,
	N8nTooltip,
	type ComboboxOptionBase,
} from '@n8n/design-system';
import type {
	ICustomTelemetryTag,
	WorkflowSettings,
	WorkflowSettingsBinaryMode,
} from 'n8n-workflow';
import {
	BINARY_MODE_COMBINED,
	BINARY_MODE_SEPARATE,
	channelsToPolicy,
	pickVersionedSettings,
	policyToChannels,
} from 'n8n-workflow';
import { SYSTEM_RESOLVER_ID } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useWorkflowsEEStore } from '@/app/stores/workflows.ee.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useExternalHooks } from '@/app/composables/useExternalHooks';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { getResourcePermissions } from '@n8n/permissions';
import { useI18n } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useMcp } from '@n8n/frontend-module-mcp';
import RedactionMembersModal from '@/features/workflows/components/WorkflowSettings/RedactionMembersModal.vue';
import { useGlobalLinkActions } from '@/app/composables/useGlobalLinkActions';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { useCredentialResolvers } from '@/features/resolvers/composables/useCredentialResolvers';
import { useDynamicCredentials } from '@/features/resolvers/composables/useDynamicCredentials';
import * as securitySettingsApi from '@n8n/rest-api-client/api/security-settings';
import type { RedactionFloor } from '@n8n/api-types';
import { hasPermission } from '@/app/utils/rbac/permissions';
import WorkflowCustomTelemetryTags from '@/features/workflows/components/WorkflowSettings/WorkflowCustomTelemetryTags.vue';
import WorkflowRedactionRules from '@/features/workflows/components/WorkflowSettings/WorkflowRedactionRules.vue';
import WorkflowSettingsRowTitle from '@/features/workflows/components/WorkflowSettings/WorkflowSettingsRowTitle.vue';
import { useWorkflowSettingsLayout } from '@/features/workflows/components/WorkflowSettings/useWorkflowSettingsLayout';
import { useRemoteSearch } from '@n8n/composables/useRemoteSearch';
import {
	confirmEngineV2Switch,
	findEngineV2Issues,
	hasBlockingGroup,
} from '@n8n/frontend-module-engine-v2';
import { useOpenEngineV2Findings } from '@/app/composables/useOpenEngineV2Findings';
import { useSelfHealingEntry } from '@/features/shared/selfHealing/useSelfHealingEntry';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';

const i18n = useI18n();
const externalHooks = useExternalHooks();
const toast = useToast();
const telemetry = useTelemetry();
const { trackMcpAccessEnabledForWorkflow } = useMcp();
const { registerCustomAction, unregisterCustomAction } = useGlobalLinkActions();
const pageRedirectionHelper = usePageRedirectionHelper();
const { isEnabled: isCredentialResolverEnabled } = useDynamicCredentials();
const instanceRedactionFloor = ref<RedactionFloor>('off');
// Stored redaction policy captured on open, before the floor-coercion watch can mutate it. (ENT-35)
const originalRedactionPolicy = ref<WorkflowSettings.RedactionPolicy | undefined>(undefined);
// Stored `redactionRulesManual` captured on open, so that Save only sends the key when the
// workflow already had it or the user turned it on.
const originalRedactionRulesManual = ref<boolean | undefined>(undefined);
const canListCredentialResolvers = hasPermission(['rbac'], {
	rbac: { scope: 'credentialResolver:list' },
});
const canCreateCredentialResolver = hasPermission(['rbac'], {
	rbac: { scope: 'credentialResolver:create' },
});
const canUpdateCredentialResolver = hasPermission(['rbac'], {
	rbac: { scope: 'credentialResolver:update' },
});

const rootStore = useRootStore();
const settingsStore = useSettingsStore();
const nodeTypesStore = useNodeTypesStore();
const sourceControlStore = useSourceControlStore();
const collaborationStore = useCollaborationStore();
const workflowsStore = useWorkflowsStore();
const workflowsListStore = useWorkflowsListStore();
const projectsStore = useProjectsStore();
const workflowDocumentStore = injectWorkflowDocumentStore();
const workflowsEEStore = useWorkflowsEEStore();
const nodeCreatorStore = useNodeCreatorStore();
const posthogStore = usePostHog();
const isLoading = ref(true);
const hasCustomTelemetryTagErrors = ref(false);
const hasRedactionRuleErrors = ref(false);
const workflowCallerPolicyOptions = ref<Array<{ key: string; value: string }>>([]);
const redactionToggleOptions = ref<Array<{ key: string; value: string }>>([
	{
		key: 'default',
		value: i18n.baseText('workflowSettings.redactionOptions.default'),
	},
	{
		key: 'redact',
		value: i18n.baseText('workflowSettings.redactionOptions.redact'),
	},
]);
const saveDataErrorExecutionOptions = ref<Array<{ key: string; value: string }>>([]);
const saveDataSuccessExecutionOptions = ref<Array<{ key: string; value: string }>>([]);
const saveExecutionProgressOptions = ref<Array<{ key: string; value: string }>>([]);
const saveManualOptions = ref<Array<{ key: string; value: string }>>([]);
const executionLogicAllOptions = ref<Array<{ key: string; value: string; description: string }>>([
	{
		key: 'v0',
		value: i18n.baseText('workflowSettings.executionLogic.v0.title'),
		description: i18n.baseText('workflowSettings.executionLogic.v0.description'),
	},
	{
		key: 'v1',
		value: i18n.baseText('workflowSettings.executionLogic.v1.title'),
		description: i18n.baseText('workflowSettings.executionLogic.v1.description'),
	},
	{
		key: 'v2',
		value: i18n.baseText('workflowSettings.executionLogic.v2.title'),
		description: i18n.baseText('workflowSettings.executionLogic.v2.description'),
	},
]);
const timezones = ref<ComboboxOptionBase[]>([]);
const workflowSettings = ref<IWorkflowSettings>({} as IWorkflowSettings);
const credentialResolverOpen = ref(false);
const credentialResolverFieldKey = ref(0);
const credentialResolverSearchTerm = ref('');
const credentialResolverField = useTemplateRef('credentialResolverField');
const CREATE_CREDENTIAL_RESOLVER = '__create_credential_resolver__';
const originalBinaryMode = ref<undefined | WorkflowSettingsBinaryMode>(undefined);

const {
	resolvers: credentialResolvers,
	resolverTypes: credentialResolverTypes,
	fetchResolvers: loadCredentialResolvers,
	fetchResolverTypes: loadCredentialResolverTypes,
	openCreateModal,
	openEditModal,
} = useCredentialResolvers();
const executionTimeout = ref(0);
const maxExecutionTimeout = ref(0);
const timeoutHMS = ref<ITimeoutHMS>({ hours: 0, minutes: 0, seconds: 0 });
const isTimeoutEnabled = computed(() => (workflowSettings.value.executionTimeout ?? -1) > -1);
const isCallerIdsVisible = computed(
	() => workflowSettings.value.callerPolicy === 'workflowsFromAList',
);

const style = useCssModule();
const { rowLayout } = useWorkflowSettingsLayout(useTemplateRef('settingsContainer'));
// Every row: a title column and a control column of equal width.
const rowProps = computed(() => ({
	layout: rowLayout.value,
	actionFill: true,
	class: style.row,
}));

const isSelectedResolverEditable = computed(() => {
	const resolverId = workflowSettings.value.credentialResolverId;
	if (!resolverId) return false;

	const resolver = credentialResolvers.value.find((r) => r.id === resolverId);
	if (!resolver) return false;

	const resolverType = credentialResolverTypes.value.find((t) => t.name === resolver.type);
	return !!resolverType?.options?.length;
});

// Display-only binding for the resolver dropdown. Falls back to the seeded n8n system
// resolver when nothing is explicitly chosen so users see the effective default; writes
// back `undefined` for the system resolver so we don't persist the implicit default.
const selectedResolverId = computed({
	get(): string | undefined {
		const resolverId = workflowSettings.value.credentialResolverId;
		if (resolverId) return resolverId;
		return credentialResolvers.value.some((r) => r.id === SYSTEM_RESOLVER_ID)
			? SYSTEM_RESOLVER_ID
			: undefined;
	},
	set(value: string | undefined) {
		if (value === CREATE_CREDENTIAL_RESOLVER) return;
		// A clear empties the input, but the getter falls back to the system resolver.
		// Remount the field so it shows the label of that fallback.
		if (value === undefined) void remountCredentialResolverFieldAfterClear();
		// Don't persist when the user (re)selects the system resolver — it's the
		// implicit fallback already, and storing the id would tie the workflow to
		// a specific seeded row.
		workflowSettings.value.credentialResolverId = value === SYSTEM_RESOLVER_ID ? undefined : value;
	},
});

const helpTexts = computed(() => ({
	errorWorkflow: i18n.baseText('workflowSettings.helpTexts.errorWorkflow'),
	timezone: i18n.baseText('workflowSettings.helpTexts.timezone'),
	credentialResolver: i18n.baseText('workflowSettings.helpTexts.credentialResolver'),
	saveDataErrorExecution: i18n.baseText('workflowSettings.helpTexts.saveDataErrorExecution'),
	saveDataSuccessExecution: i18n.baseText('workflowSettings.helpTexts.saveDataSuccessExecution'),
	saveExecutionProgress: i18n.baseText('workflowSettings.helpTexts.saveExecutionProgress'),
	saveManualExecutions: i18n.baseText('workflowSettings.helpTexts.saveManualExecutions'),
	executionTimeoutToggle: i18n.baseText('workflowSettings.helpTexts.executionTimeoutToggle'),
	executionTimeout: i18n.baseText('workflowSettings.helpTexts.executionTimeout'),
	workflowCallerPolicy: i18n.baseText('workflowSettings.helpTexts.workflowCallerPolicy'),
	workflowCallerIds: i18n.baseText('workflowSettings.helpTexts.workflowCallerIds'),
	redactProductionData: i18n.baseText('workflowSettings.helpTexts.redactProductionData'),
	redactManualData: i18n.baseText('workflowSettings.helpTexts.redactManualData'),
	redactCallerExecutions: i18n.baseText('workflowSettings.helpTexts.redactCallerExecutions'),
	engineType: i18n.baseText('workflowSettings.helpTexts.engineType'),
}));

const defaultValues = ref({
	timezone: 'America/New_York',
	saveDataErrorExecution: 'all',
	saveDataSuccessExecution: 'all',
	saveExecutionProgress: false,
	saveManualExecutions: false,
	workflowCallerPolicy: 'workflowsFromSameOwner',
	availableInMCP: false,
	redactCallerExecutions: true,
});

const executionLogic = computed(() => {
	if (workflowSettings.value.binaryMode === BINARY_MODE_COMBINED) {
		return 'v2';
	}
	return workflowSettings.value.executionOrder || 'v0';
});

function toSelectItems(options: ReadonlyArray<{ key: string; value: string }>) {
	return options.map((option) => ({
		value: option.key,
		label: option.value,
	}));
}

function booleanChoiceValue(value: 'DEFAULT' | boolean | undefined) {
	if (value === true) return 'true';
	if (value === false) return 'false';
	return 'DEFAULT';
}

function toBooleanSetting(value: string | number | undefined): 'DEFAULT' | boolean | undefined {
	if (value === 'true') return true;
	if (value === 'false') return false;
	if (value === 'DEFAULT') return 'DEFAULT';
	return undefined;
}

function toRedactionMode(value: string | number | undefined): 'default' | 'redact' | undefined {
	if (value === 'default' || value === 'redact') return value;
	return undefined;
}

const callerPolicyItems = computed(() => toSelectItems(workflowCallerPolicyOptions.value));
const saveDataErrorItems = computed(() => toSelectItems(saveDataErrorExecutionOptions.value));
const saveDataSuccessItems = computed(() => toSelectItems(saveDataSuccessExecutionOptions.value));
const saveManualItems = computed(() => toSelectItems(saveManualOptions.value));
const saveProgressItems = computed(() => toSelectItems(saveExecutionProgressOptions.value));
const redactionItems = computed(() => toSelectItems(redactionToggleOptions.value));

function onCallerPolicyChange(value: string | number | undefined) {
	if (
		value === 'any' ||
		value === 'none' ||
		value === 'workflowsFromAList' ||
		value === 'workflowsFromSameOwner'
	) {
		workflowSettings.value.callerPolicy = value;
	}
}

function onSaveDataErrorChange(value: string | number | undefined) {
	if (value === 'DEFAULT' || value === 'all' || value === 'none') {
		workflowSettings.value.saveDataErrorExecution = value;
	}
}

function onSaveDataSuccessChange(value: string | number | undefined) {
	if (value === 'DEFAULT' || value === 'all' || value === 'none') {
		workflowSettings.value.saveDataSuccessExecution = value;
	}
}

function onSaveManualExecutionsChange(value: string | number | undefined) {
	const next = toBooleanSetting(value);
	if (next !== undefined) workflowSettings.value.saveManualExecutions = next;
}

function onSaveExecutionProgressChange(value: string | number | undefined) {
	const next = toBooleanSetting(value);
	if (next !== undefined) workflowSettings.value.saveExecutionProgress = next;
}

function onRedactProductionDataChange(value: string | number | undefined) {
	const next = toRedactionMode(value);
	if (next !== undefined) redactProductionData.value = next;
}

function onRedactManualDataChange(value: string | number | undefined) {
	const next = toRedactionMode(value);
	if (next !== undefined) redactManualData.value = next;
}

function onTimeSavedModeChange(value: string | number | undefined) {
	if (value === 'fixed' || value === 'dynamic') workflowSettings.value.timeSavedMode = value;
}

const isMCPEnabled = computed(
	() => settingsStore.isModuleActive('mcp') && settingsStore.moduleSettings.mcp?.mcpAccessEnabled,
);
const readOnlyEnv = computed(
	() => sourceControlStore.preferences.branchReadOnly || collaborationStore.shouldBeReadOnly,
);
const workflowName = computed(() => workflowDocumentStore.value.name);
const workflowId = computed(() => workflowDocumentStore.value.workflowId);
const workflow = computed(() => workflowsListStore.getWorkflowById(workflowId.value));
const isSharingEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing],
);
const workflowOwnerName = computed(() => {
	const fallback = i18n.baseText('workflowSettings.callerPolicy.options.workflowsFromSameProject');

	return workflowsEEStore.getWorkflowOwnerName(`${workflowId.value}`, fallback);
});
const workflowPermissions = computed(() => getResourcePermissions(workflow.value?.scopes).workflow);

const projectPermissions = computed(() => {
	const project =
		projectsStore.myProjects.find((p) => p.id === workflow.value?.homeProject?.id) ??
		projectsStore.personalProject;

	return getResourcePermissions(project?.scopes);
});

const selfHealingEntry = useSelfHealingEntry();
const selfHealingStatus = useSelfHealingStatus();
const selfHealingProjectId = computed(() => workflowDocumentStore.value.homeProject?.id);
const selfHealingWorkflowStatus = computed(() =>
	selfHealingStatus.getWorkflowStatus(workflowId.value),
);
// Hidden until the status loads, so the link never offers a duplicate configuration.
// A configuration cannot select an archived workflow.
const isSelfHealingRowVisible = computed(
	() =>
		!workflowDocumentStore.value.isArchived &&
		selfHealingWorkflowStatus.value !== undefined &&
		selfHealingEntry.canConfigure(selfHealingProjectId.value),
);
// Set for an enabled or a paused configuration that selects the workflow.
const selfHealingConfigurationId = computed(
	() => selfHealingWorkflowStatus.value?.configurationId ?? null,
);
const selfHealingLinkLocation = computed(() =>
	selfHealingConfigurationId.value === null
		? selfHealingEntry.getNewConfigurationLocation(selfHealingProjectId.value, {
				scope: 'selected',
				workflowIds: [workflowId.value],
			})
		: selfHealingEntry.getConfigurationLocation(
				selfHealingProjectId.value,
				selfHealingConfigurationId.value,
			),
);

function onSelfHealingLinkClick() {
	selfHealingEntry.trackEntry({
		source: 'workflow_settings',
		action:
			selfHealingConfigurationId.value === null ? 'create_configuration' : 'edit_configuration',
		projectId: selfHealingProjectId.value,
		workflowId: workflowId.value,
		configurationId: selfHealingConfigurationId.value ?? undefined,
	});
	closeDialog();
}

const isDataRedactionLicensed = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.DataRedaction],
);

const isRedactionSettingVisible = computed(() => settingsStore.isModuleActive('redaction'));

const isEngineTypeSettingVisible = computed(() => settingsStore.isModuleActive('engine-v2'));

const engineTypeOptions = computed(() => [
	{
		key: 'v1',
		value: i18n.baseText('workflowSettings.engineType.v1'),
		description: i18n.baseText('workflowSettings.engineType.v1.description'),
	},
	{
		key: 'v2',
		value: i18n.baseText('workflowSettings.engineType.v2'),
		description: i18n.baseText('workflowSettings.engineType.v2.description'),
	},
]);

const engineTypeItems = computed(() =>
	engineTypeOptions.value.map((option) => ({ value: option.key, label: option.value })),
);

function engineTypeDescription(value: string | number) {
	return engineTypeOptions.value.find((option) => option.key === value)?.description ?? '';
}

// The backend runs a workflow without `engineType` on v1. Show that as v1, but write the
// value only when the user selects an option.
const engineType = computed({
	get(): 'v1' | 'v2' {
		return workflowSettings.value.engineType ?? 'v1';
	},
	set(value: 'v1' | 'v2') {
		workflowSettings.value.engineType = value;
	},
});

// Production keeps running the published engine until the user publishes again.
const isEngineTypeChangePendingPublish = computed(() => {
	const activeVersion = workflowDocumentStore.value.activeVersion;
	if (!activeVersion) return false;
	return pickVersionedSettings(activeVersion.settings).engineType !== engineType.value;
});

const openEngineV2Findings = useOpenEngineV2Findings();

// The engine v2 findings of the workflow with the settings that Save would send, whatever the
// selected engine. So the confirmation counts the issues that the saved workflow would have.
const engineV2Issues = computed(() => {
	if (!isEngineTypeSettingVisible.value) return [];
	return findEngineV2Issues({
		nodes: workflowDocumentStore.value.allNodes,
		connections: workflowDocumentStore.value.connectionsBySourceNode,
		settings: settingsToSave(),
	});
});

// A select change, not a watch: loading the settings also writes `engineType`, and that must
// not ask anything.
async function onEngineTypeChange(value: string | number | undefined) {
	if (value !== 'v1' && value !== 'v2') return;
	const previous = workflowSettings.value.engineType;
	engineType.value = value;
	if (value !== 'v2' || previous === 'v2' || engineV2Issues.value.length === 0) return;

	const confirmed = await confirmEngineV2Switch({
		count: engineV2Issues.value.length,
		hasBlocking: hasBlockingGroup(engineV2Issues.value),
		hasPublishedVersion: !!workflowDocumentStore.value.activeVersion,
	});

	if (!confirmed) {
		// Restore the exact value, so Save sends what it would have sent without the change.
		if (previous === undefined) delete workflowSettings.value.engineType;
		else workflowSettings.value.engineType = previous;
		return;
	}

	const hasIssues = engineV2Issues.value.length > 0;
	if ((await saveSettings()) && hasIssues) {
		await openEngineV2Findings(workflowId.value);
	}
}

const isExecutionLogicSettingVisible = computed(
	() => !(isEngineTypeSettingVisible.value && engineType.value === 'v2'),
);

const isProductionRedactionLockedByFloor = computed(
	() => instanceRedactionFloor.value === 'production' || instanceRedactionFloor.value === 'all',
);

const isManualRedactionLockedByFloor = computed(() => instanceRedactionFloor.value === 'all');

type RedactionLockReason = 'floor' | 'permission' | null;

// Floor lock wins over permission — an admin cannot override an instance-level policy.
function resolveRedactionLockReason(
	currentValue: string,
	lockedByFloor: boolean,
): RedactionLockReason {
	if (!isDataRedactionLicensed.value) return null;
	if (lockedByFloor) return 'floor';
	if (
		currentValue === 'default'
			? !projectPermissions.value.workflow.enableRedaction
			: !projectPermissions.value.workflow.disableRedaction
	)
		return 'permission';
	return null;
}

const productionRedactionLockReason = computed(() =>
	resolveRedactionLockReason(redactProductionData.value, isProductionRedactionLockedByFloor.value),
);

const manualRedactionLockReason = computed(() =>
	resolveRedactionLockReason(redactManualData.value, isManualRedactionLockedByFloor.value),
);

const isProductionRedactionLocked = computed(() => productionRedactionLockReason.value !== null);
const isManualRedactionLocked = computed(() => manualRedactionLockReason.value !== null);

// Turning the setting off lowers redaction, and turning it on raises it.
const isCallerRedactionLocked = computed(() => {
	if (!isDataRedactionLicensed.value) return false;
	return workflowSettings.value.redactCallerExecutions !== false
		? !projectPermissions.value.workflow.disableRedaction
		: !projectPermissions.value.workflow.enableRedaction;
});

const redactionMembersModalOpen = ref(false);

function goToDataRedactionUpgrade() {
	void pageRedirectionHelper.goToUpgrade('workflow-settings', 'upgrade-data-redaction');
}

const workflowHasDynamicCredentials = computed(
	() => isCredentialResolverEnabled.value && !!workflowSettings.value.credentialResolverId,
);

const isWorkflowSettingsReadOnly = computed(
	() => readOnlyEnv.value || !workflowPermissions.value.update,
);

/**
 * Projects a stored `redactionPolicy` onto its runtime-effective channels.
 * Matches `RedactionContextHook`, which upgrades legacy `manual-only` policies
 * to redact both production and manual executions.
 */
function effectivePolicyChannels(policy: WorkflowSettings.RedactionPolicy | undefined) {
	const channels = policyToChannels(policy ?? 'none');
	return {
		production: channels.production || channels.manual,
		manual: channels.manual,
	};
}

/**
 * Maps the two redaction toggles to/from the single `redactionPolicy` field.
 *
 * | Production | Manual  | → redactionPolicy |
 * |------------|---------|-------------------|
 * | default    | default | none              |
 * | redact     | redact  | all               |
 * | redact     | default | non-manual        |
 *
 * A stored `manual-only` policy reads as `redact` on both channels to match
 * runtime behavior. Turning production off always resets both channels to `none`.
 */
const redactProductionData = computed({
	get(): string {
		if (workflowHasDynamicCredentials.value) return 'redact';
		return effectivePolicyChannels(workflowSettings.value.redactionPolicy).production
			? 'redact'
			: 'default';
	},
	set(val: string) {
		if (val === 'redact') {
			const manualRedacted = redactManualData.value === 'redact';
			workflowSettings.value.redactionPolicy = manualRedacted ? 'all' : 'non-manual';
		} else {
			workflowSettings.value.redactionPolicy = 'none';
		}
	},
});

const redactManualData = computed({
	get(): string {
		return effectivePolicyChannels(workflowSettings.value.redactionPolicy).manual
			? 'redact'
			: 'default';
	},
	set(val: string) {
		const productionRedacted = redactProductionData.value === 'redact';
		if (val === 'redact') {
			workflowSettings.value.redactionPolicy = productionRedacted ? 'all' : 'manual-only';
		} else {
			workflowSettings.value.redactionPolicy = productionRedacted ? 'non-manual' : 'none';
		}
	},
});

// Only a workflow that redacts a channel has redaction to pass to its callers.
const isCallerRedactionSettingVisible = computed(
	() => redactProductionData.value === 'redact' || redactManualData.value === 'redact',
);

// Workflow-level invariant: manual redaction requires production redaction
// (mirrors the instance-level "production-only or production+manual" rule).
const isManualRedactionDisabledByProduction = computed(
	() => redactProductionData.value !== 'redact',
);

watch(redactProductionData, (newVal) => {
	if (newVal !== 'redact' && redactManualData.value === 'redact') {
		redactManualData.value = 'default';
	}
});

// Coerce the locked select(s) to 'redact' when an instance floor applies.
// No `immediate: true` — the natural change of `instanceRedactionFloor` from
// its `'off'` default to the fetched value triggers this after both the
// floor and workflow settings have settled in `onMounted`.
watch(
	[isProductionRedactionLockedByFloor, isManualRedactionLockedByFloor],
	([prodLocked, manualLocked]) => {
		if (prodLocked && redactProductionData.value !== 'redact') {
			redactProductionData.value = 'redact';
		}
		if (manualLocked && redactManualData.value !== 'redact') {
			redactManualData.value = 'redact';
		}
	},
);

const mcpToggleDisabled = computed(() => {
	return readOnlyEnv.value || !workflowPermissions.value.update;
});

const mcpToggleTooltip = computed(() => {
	return i18n.baseText('workflowSettings.availableInMCP.tooltip');
});

const savedTimeNodes = computed(() => {
	if (!workflow?.value?.nodes) return [];
	return workflow.value.nodes.filter(
		(node) => node.type === TIME_SAVED_NODE_TYPE && node.disabled !== true,
	);
});

const hasSavedTimeNodes = computed(() => {
	return savedTimeNodes.value.length > 0;
});

const timeSavedModeOptions = computed(() => [
	{
		label: i18n.baseText('workflowSettings.timeSavedPerExecution.tab.fixed'),
		value: 'fixed',
	},
	{
		label: i18n.baseText('workflowSettings.timeSavedPerExecution.tab.dynamic'),
		value: 'dynamic',
	},
]);

const executionLogicOptions = computed(() => {
	if (workflowSettings.value.binaryMode === BINARY_MODE_COMBINED) {
		return executionLogicAllOptions.value;
	}

	const isV2Enabled = posthogStore.isVariantEnabled(
		EXECUTION_LOGIC_V2_EXPERIMENT.name,
		EXECUTION_LOGIC_V2_EXPERIMENT.variant,
	);

	if (isV2Enabled) {
		return executionLogicAllOptions.value;
	}

	return executionLogicAllOptions.value.filter((option) => option.key !== 'v2');
});

const executionLogicItems = computed(() =>
	executionLogicOptions.value.map((option) => ({ value: option.key, label: option.value })),
);

function executionLogicDescription(value: string | number) {
	return executionLogicOptions.value.find((option) => option.key === value)?.description ?? '';
}

const onCallerIdsInput = (str: string) => {
	workflowSettings.value.callerIds = /^[a-zA-Z0-9,\s_-]+$/.test(str)
		? str
		: str.replace(/[^a-zA-Z0-9,\s_-]/g, '');
};

const uiStore = useUIStore();

const modalOpen = computed(() => uiStore.modalsById[WORKFLOW_SETTINGS_MODAL_KEY]?.open === true);

const closeDialog = () => {
	uiStore.closeModal(WORKFLOW_SETTINGS_MODAL_KEY);
	void externalHooks.run('workflowSettings.dialogVisibleChanged', {
		dialogVisible: false,
	});
};

const onDialogOpenChange = (open: boolean) => {
	if (!open) closeDialog();
};

const setTheTimeout = (key: string, value: string) => {
	const time = value ? parseInt(value, 10) : 0;

	timeoutHMS.value = {
		...timeoutHMS.value,
		[key]: time,
	};
};

const loadWorkflowCallerPolicyOptions = async () => {
	workflowCallerPolicyOptions.value = [
		{
			key: 'none',
			value: i18n.baseText('workflowSettings.callerPolicy.options.none'),
		},
		{
			key: 'workflowsFromSameOwner',
			value: i18n.baseText(
				workflow.value?.homeProject?.type === ProjectTypes.Personal
					? 'workflowSettings.callerPolicy.options.workflowsFromPersonalProject'
					: 'workflowSettings.callerPolicy.options.workflowsFromTeamProject',
				{
					interpolate: {
						projectName: workflowOwnerName.value,
					},
				},
			),
		},
		{
			key: 'workflowsFromAList',
			value: i18n.baseText('workflowSettings.callerPolicy.options.workflowsFromAList'),
		},
		{
			key: 'any',
			value: i18n.baseText('workflowSettings.callerPolicy.options.any'),
		},
	];
};

const loadSaveDataErrorExecutionOptions = async () => {
	saveDataErrorExecutionOptions.value = [
		{
			key: 'DEFAULT',
			value: i18n.baseText('workflowSettings.saveDataErrorExecutionOptions.defaultSave', {
				interpolate: {
					defaultValue:
						defaultValues.value.saveDataErrorExecution === 'all'
							? i18n.baseText('workflowSettings.saveDataErrorExecutionOptions.save')
							: i18n.baseText('workflowSettings.saveDataErrorExecutionOptions.doNotSave'),
				},
			}),
		},
		{
			key: 'all',
			value: i18n.baseText('workflowSettings.saveDataErrorExecutionOptions.save'),
		},
		{
			key: 'none',
			value: i18n.baseText('workflowSettings.saveDataErrorExecutionOptions.doNotSave'),
		},
	];
};

const loadSaveDataSuccessExecutionOptions = async () => {
	saveDataSuccessExecutionOptions.value = [
		{
			key: 'DEFAULT',
			value: i18n.baseText('workflowSettings.saveDataSuccessExecutionOptions.defaultSave', {
				interpolate: {
					defaultValue:
						defaultValues.value.saveDataSuccessExecution === 'all'
							? i18n.baseText('workflowSettings.saveDataSuccessExecutionOptions.save')
							: i18n.baseText('workflowSettings.saveDataSuccessExecutionOptions.doNotSave'),
				},
			}),
		},
		{
			key: 'all',
			value: i18n.baseText('workflowSettings.saveDataSuccessExecutionOptions.save'),
		},
		{
			key: 'none',
			value: i18n.baseText('workflowSettings.saveDataSuccessExecutionOptions.doNotSave'),
		},
	];
};

const loadSaveExecutionProgressOptions = async () => {
	saveExecutionProgressOptions.value = [
		{
			key: 'DEFAULT',
			value: i18n.baseText('workflowSettings.saveExecutionProgressOptions.defaultSave', {
				interpolate: {
					defaultValue: defaultValues.value.saveExecutionProgress
						? i18n.baseText('workflowSettings.saveExecutionProgressOptions.save')
						: i18n.baseText('workflowSettings.saveExecutionProgressOptions.doNotSave'),
				},
			}),
		},
		{
			key: 'true',
			value: i18n.baseText('workflowSettings.saveExecutionProgressOptions.save'),
		},
		{
			key: 'false',
			value: i18n.baseText('workflowSettings.saveExecutionProgressOptions.doNotSave'),
		},
	];
};

const loadSaveManualOptions = async () => {
	saveManualOptions.value = [
		{
			key: 'DEFAULT',
			value: i18n.baseText('workflowSettings.saveManualOptions.defaultSave', {
				interpolate: {
					defaultValue: defaultValues.value.saveManualExecutions
						? i18n.baseText('workflowSettings.saveManualOptions.save')
						: i18n.baseText('workflowSettings.saveManualOptions.doNotSave'),
				},
			}),
		},
		{
			key: 'true',
			value: i18n.baseText('workflowSettings.saveManualOptions.save'),
		},
		{
			key: 'false',
			value: i18n.baseText('workflowSettings.saveManualOptions.doNotSave'),
		},
	];
};

const loadTimezones = async () => {
	if (timezones.value.length !== 0) {
		// Data got already loaded
		return;
	}

	const timezonesData = await settingsStore.getTimezones();

	const rawDefaultTimezone = timezonesData[defaultValues.value.timezone];
	const defaultTimezoneValue =
		typeof rawDefaultTimezone === 'string'
			? rawDefaultTimezone
			: i18n.baseText('workflowSettings.defaultTimezoneNotValid');

	timezones.value.push({
		value: 'DEFAULT',
		label: i18n.baseText('workflowSettings.defaultTimezone', {
			interpolate: { defaultTimezoneValue },
		}),
	});
	for (const [timezone, label] of Object.entries(timezonesData)) {
		timezones.value.push({
			value: timezone,
			label: typeof label === 'string' ? label : timezone,
		});
	}
};

type ErrorWorkflowChoice = {
	id: string;
	name: string;
	active?: boolean;
};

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

function showErrorWorkflowsLoadError(error: unknown) {
	toast.showError(error, i18n.baseText('workflowSettings.errorWorkflow.loadError.title'), {
		message: i18n.baseText('workflowSettings.errorWorkflow.loadError.message'),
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

// The combobox also emits the text that it writes itself (the selected label, or the raw id),
// and it shows the raw id when the selected item leaves `items`.
const selectedErrorWorkflow = ref<ErrorWorkflowChoice>();
let requestedErrorWorkflowQuery = '';

watch([errorWorkflows, () => workflowSettings.value.errorWorkflow], ([workflows, id]) => {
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
	const selectedId = workflowSettings.value.errorWorkflow;
	const selectedName = errorWorkflowItems.value.find((item) => item.value === selectedId)?.label;
	const query = term === selectedId || term === selectedName ? '' : term;
	if (query === requestedErrorWorkflowQuery) return;
	requestedErrorWorkflowQuery = query;
	searchErrorWorkflows(query);
}

function remountCredentialResolverField() {
	credentialResolverFieldKey.value += 1;
	credentialResolverSearchTerm.value = '';
}

// The remount drops the old input before the clear handler of the field can focus it.
// Focus the new input, so keyboard users stay in the field.
async function remountCredentialResolverFieldAfterClear() {
	remountCredentialResolverField();
	await nextTick();
	credentialResolverField.value?.focusOnInput();
	// The field opens its list on focus. A clear must leave the list closed.
	credentialResolverOpen.value = false;
}

const handleCreateNewResolver = async () => {
	credentialResolverOpen.value = false;
	// Closing through `open` skips the close step of the field. Remount it, so it drops
	// the search text and shows the label of the resolver that onSave selects.
	remountCredentialResolverField();
	await nextTick();

	openCreateModal({
		onSave: async (resolverId: string) => {
			await loadCredentialResolvers({ includeSystem: true });
			workflowSettings.value.credentialResolverId = resolverId;
		},
	});
};

const handleEditResolver = async () => {
	if (!workflowSettings.value.credentialResolverId) return;

	openEditModal(workflowSettings.value.credentialResolverId, {
		onSave: async () => {
			await loadCredentialResolvers({ includeSystem: true });
		},
		onDelete: async (deletedResolverId: string) => {
			await loadCredentialResolvers({ includeSystem: true });
			if (workflowSettings.value.credentialResolverId === deletedResolverId) {
				workflowSettings.value.credentialResolverId = undefined;
			}
		},
	});
};

const credentialResolverItems = computed(() => {
	const items: Array<ComboboxOptionBase<string>> = credentialResolvers.value.map((resolver) => ({
		value: resolver.id,
		label: resolver.name,
	}));

	if (canCreateCredentialResolver) {
		items.push({
			value: CREATE_CREDENTIAL_RESOLVER,
			label: i18n.baseText('workflowSettings.credentialResolver.createNew'),
			icon: { type: 'icon', value: 'plus' },
			onSelect: (event: Event) => {
				event.preventDefault();
				void handleCreateNewResolver();
			},
		});
	}

	return items;
});

const convertToHMS = (num: number): ITimeoutHMS => {
	if (num > 0) {
		const hours = Math.floor(num / 3600);
		const remainder = num % 3600;
		const minutes = Math.floor(remainder / 60);
		const seconds = remainder % 60;
		return { hours, minutes, seconds };
	}
	return { hours: 0, minutes: 0, seconds: 0 };
};

const saveRedactionRules = async (redactionRules: WorkflowSettings.RedactionRule[]) => {
	try {
		await workflowsStore.updateWorkflow(workflowId.value, {
			settings: { redactionRules },
			expectedChecksum: workflowDocumentStore.value.checksum,
		});
		workflowDocumentStore.value.mergeSettings({ redactionRules });
	} catch (error) {
		toast.showError(error, i18n.baseText('workflowSettings.showError.saveSettings3.title'));
		throw error;
	}
};

const saveCustomTelemetryTags = async (customTelemetryTags: ICustomTelemetryTag[]) => {
	try {
		await workflowsStore.updateWorkflow(workflowId.value, {
			settings: { customTelemetryTags },
			expectedChecksum: workflowDocumentStore.value.checksum,
		});
		workflowDocumentStore.value.mergeSettings({ customTelemetryTags });
	} catch (error) {
		toast.showError(error, i18n.baseText('workflowSettings.showError.saveSettings3.title'));
		throw error;
	}
};

/**
 * Floor-locked redaction channels are display-only: the coercion watch forces the locked
 * select(s) to "redact" for clarity, but that must never be persisted as the workflow's own
 * choice. Rebuild the saved policy from the stored value for floor-locked channels and the
 * current selection for editable ones. (ENT-35)
 */
function redactionPolicyToSave(): WorkflowSettings.RedactionPolicy | undefined {
	const original = effectivePolicyChannels(originalRedactionPolicy.value);
	const production = isProductionRedactionLockedByFloor.value
		? original.production
		: redactProductionData.value === 'redact';
	const manual = isManualRedactionLockedByFloor.value
		? original.manual
		: redactManualData.value === 'redact';
	// Preserve the original value verbatim (including `undefined` and legacy `manual-only`)
	// when nothing the user could edit changed, so we never send a below-floor *change*
	// the backend rejects under enforcement or rewrite an untouched policy.
	const unchanged = production === original.production && manual === original.manual;
	return unchanged ? originalRedactionPolicy.value : channelsToPolicy({ production, manual });
}

/**
 * `undefined` for a workflow that never had the key and has the switch off, so Save does
 * not add it. Otherwise always a boolean: the backend merges settings, so an absent key
 * would keep the saved value. The rules themselves are saved by their own dialog.
 */
function redactionRulesManualToSave(): boolean | undefined {
	const manual = workflowSettings.value.redactionRulesManual === true;
	return manual || originalRedactionRulesManual.value !== undefined ? manual : undefined;
}

/** A copy of the settings as Save sends them, without the checks and messages of Save. */
function settingsToSave(): IWorkflowSettings {
	return {
		...workflowSettings.value,
		...(isRedactionSettingVisible.value && {
			redactionPolicy: redactionPolicyToSave(),
			redactionRulesManual: redactionRulesManualToSave(),
		}),
	};
}

/** Saves the settings and closes the modal. Returns true only when the save succeeds. */
const saveSettings = async (): Promise<boolean> => {
	if (hasCustomTelemetryTagErrors.value || hasRedactionRuleErrors.value) return false;

	// Set that the active state should be changed. Use a copy of the form, so that a failed
	// save keeps the form as it was, with the instance maximum for the next timeout check.
	const data: WorkflowDataUpdate & { settings: IWorkflowSettings } = {
		settings: { ...workflowSettings.value },
	};

	// Convert hours, minutes, seconds into seconds for the workflow timeout
	const { hours, minutes, seconds } = timeoutHMS.value;
	data.settings.executionTimeout =
		data.settings.executionTimeout !== -1 ? hours * 3600 + minutes * 60 + seconds : -1;

	if (data.settings.executionTimeout === 0) {
		toast.showError(
			new Error(i18n.baseText('workflowSettings.showError.saveSettings1.errorMessage')),
			i18n.baseText('workflowSettings.showError.saveSettings1.title'),
			{ message: i18n.baseText('workflowSettings.showError.saveSettings1.message') + ':' },
		);
		return false;
	}

	if (
		workflowSettings.value?.maxExecutionTimeout &&
		data.settings.executionTimeout > workflowSettings.value?.maxExecutionTimeout
	) {
		const convertedMaxExecutionTimeout = convertToHMS(workflowSettings.value.maxExecutionTimeout);
		toast.showError(
			new Error(
				i18n.baseText('workflowSettings.showError.saveSettings2.errorMessage', {
					interpolate: {
						hours: convertedMaxExecutionTimeout.hours.toString(),
						minutes: convertedMaxExecutionTimeout.minutes.toString(),
						seconds: convertedMaxExecutionTimeout.seconds.toString(),
					},
				}),
			),
			i18n.baseText('workflowSettings.showError.saveSettings2.title'),
			{ message: i18n.baseText('workflowSettings.showError.saveSettings2.message') + ':' },
		);
		return false;
	}
	delete data.settings.maxExecutionTimeout;

	// No selection means no error workflow. The field stays empty so the placeholder shows,
	// and the save sends the marker the backend already accepts.
	if (!data.settings.errorWorkflow) {
		data.settings.errorWorkflow = 'DEFAULT';
	}

	// `credentialResolverId` is `undefined` in-memory when the n8n system resolver is
	// selected. The backend merges settings for partial updates, so an absent key keeps
	// the previously-saved id. Send an explicit empty string so the merge clears it
	// (the backend drops the falsy value before persisting).
	if (isCredentialResolverEnabled.value && !data.settings.credentialResolverId) {
		data.settings.credentialResolverId = '';
	}

	if (isRedactionSettingVisible.value) {
		data.settings.redactionPolicy = redactionPolicyToSave();
		data.settings.redactionRulesManual = redactionRulesManualToSave();
	}

	isLoading.value = true;
	data.versionId = workflowDocumentStore.value.versionId;
	data.expectedChecksum = workflowDocumentStore.value.checksum;

	try {
		await workflowsStore.updateWorkflow(workflowId.value, data);
	} catch (error) {
		toast.showError(error, i18n.baseText('workflowSettings.showError.saveSettings3.title'));
		isLoading.value = false;
		return false;
	}

	// Get the settings without the defaults set for local workflow settings
	const localWorkflowSettings = Object.fromEntries(
		Object.entries(data.settings).filter(([, value]) => value !== 'DEFAULT'),
	);

	const oldSettings = workflowDocumentStore.value.getSettingsSnapshot() as IWorkflowSettings;

	workflowDocumentStore.value.setSettings(localWorkflowSettings);

	isLoading.value = false;

	toast.showMessage({
		title: i18n.baseText('workflowSettings.showMessage.saveSettings.title'),
		type: 'success',
	});

	closeDialog();

	void externalHooks.run('workflowSettings.saveSettings', { oldSettings: { ...oldSettings } });
	telemetry.track('User updated workflow settings', {
		workflow_id: workflowDocumentStore.value.workflowId,
		// null and undefined values are removed from the object, but we need the keys to be there
		time_saved: workflowSettings.value.timeSavedPerExecution ?? '',
		time_saved_mode: workflowSettings.value.timeSavedMode ?? 'fixed',
		error_workflow: data.settings.errorWorkflow ?? '',
	});

	if (isMCPEnabled.value && workflowSettings.value.availableInMCP) {
		trackMcpAccessEnabledForWorkflow(workflowId.value);
	}

	if (workflowSettings.value.binaryMode !== originalBinaryMode.value) {
		toast.showMessage({
			title: i18n.baseText('workflowSettings.executionLogic.changed.title'),
			message: h('span', [
				i18n.baseText('workflowSettings.executionLogic.changed.description'),
				h(
					N8nLink,
					{
						to: 'https://docs.n8n.io/data/binary-data/',
						size: 'small',
						newWindow: true,
					},
					() => i18n.baseText('generic.learnMore'),
				),
			]),
			type: 'warning',
			duration: 0,
		});
	}

	return true;
};

const toggleTimeout = () => {
	workflowSettings.value.executionTimeout = workflowSettings.value.executionTimeout === -1 ? 0 : -1;
};

const toggleAvailableInMCP = () => {
	workflowSettings.value.availableInMCP = !workflowSettings.value.availableInMCP;
};

const toggleRedactCallerExecutions = () => {
	workflowSettings.value.redactCallerExecutions =
		workflowSettings.value.redactCallerExecutions === false;
};

const updateTimeSavedPerExecution = (value: number | null | undefined) => {
	const numValue = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : NaN;
	workflowSettings.value.timeSavedPerExecution = Number.isNaN(numValue)
		? undefined
		: numValue < 0
			? 0
			: numValue;
};

const onExecutionLogicModeChange = (value: string) => {
	if (value === 'v0' || value === 'v1') {
		workflowSettings.value.binaryMode = BINARY_MODE_SEPARATE;
		workflowSettings.value.executionOrder = value;
	}

	if (value === 'v2') {
		workflowSettings.value.binaryMode = BINARY_MODE_COMBINED;
		workflowSettings.value.executionOrder = 'v1';
	}
};

function onExecutionLogicSelect(value: string | number | undefined) {
	if (typeof value === 'string') onExecutionLogicModeChange(value);
}

onMounted(async () => {
	executionTimeout.value = rootStore.executionTimeout;
	maxExecutionTimeout.value = rootStore.maxExecutionTimeout;

	if (!workflowsStore.isWorkflowSaved[workflowDocumentStore.value.workflowId]) {
		toast.showMessage({
			title: i18n.baseText('workflowSettings.showMessage.noWorkflowActive.title'),
			message: i18n.baseText('workflowSettings.showMessage.noWorkflowActive.message'),
			type: 'error',
			duration: 0,
		});
		closeDialog();
		return;
	}

	defaultValues.value.saveDataErrorExecution = settingsStore.saveDataErrorExecution;
	defaultValues.value.saveDataSuccessExecution = settingsStore.saveDataSuccessExecution;
	defaultValues.value.saveManualExecutions = settingsStore.saveManualExecutions;
	defaultValues.value.saveExecutionProgress = settingsStore.saveDataProgressExecution;
	defaultValues.value.timezone = rootStore.timezone;
	defaultValues.value.workflowCallerPolicy = settingsStore.workflowCallerPolicyDefaultOption;

	isLoading.value = true;

	let resolversLoaded = false;
	try {
		const promises: Array<Promise<unknown>> = [
			workflowsListStore.fetchWorkflow(workflowId.value),
			loadErrorWorkflows(),
			loadSaveDataErrorExecutionOptions(),
			loadSaveDataSuccessExecutionOptions(),
			loadSaveExecutionProgressOptions(),
			loadSaveManualOptions(),
			loadTimezones(),
			loadWorkflowCallerPolicyOptions(),
			selfHealingStatus.fetchWorkflowStatuses([workflowId.value]),
		];

		if (isCredentialResolverEnabled.value && canListCredentialResolvers) {
			promises.push(
				loadCredentialResolvers({ includeSystem: true }).then((success) => {
					resolversLoaded = success;
				}),
				loadCredentialResolverTypes(),
			);
		}

		await Promise.all(promises);
	} catch (error) {
		toast.showError(error, i18n.baseText('workflowSettings.showError.loadSettings.title'), {
			message: i18n.baseText('workflowSettings.showError.loadSettings.message'),
		});
	}

	const workflowSettingsData =
		workflowDocumentStore.value.getSettingsSnapshot() as IWorkflowSettings;

	if (workflowSettingsData.timeSavedMode === undefined) {
		workflowSettingsData.timeSavedMode = 'fixed';
	}
	// Leave the field empty so its placeholder shows.
	if (!workflowSettingsData.errorWorkflow || workflowSettingsData.errorWorkflow === 'DEFAULT') {
		workflowSettingsData.errorWorkflow = undefined;
	}
	if (workflowSettingsData.timezone === undefined) {
		workflowSettingsData.timezone = 'DEFAULT';
	}
	if (workflowSettingsData.saveDataErrorExecution === undefined) {
		workflowSettingsData.saveDataErrorExecution = 'DEFAULT';
	}
	if (workflowSettingsData.saveDataSuccessExecution === undefined) {
		workflowSettingsData.saveDataSuccessExecution = 'DEFAULT';
	}
	if (workflowSettingsData.saveExecutionProgress === undefined) {
		workflowSettingsData.saveExecutionProgress = 'DEFAULT';
	}
	if (workflowSettingsData.saveManualExecutions === undefined) {
		workflowSettingsData.saveManualExecutions = 'DEFAULT';
	}
	if (workflowSettingsData.callerPolicy === undefined) {
		workflowSettingsData.callerPolicy = defaultValues.value
			.workflowCallerPolicy as WorkflowSettings.CallerPolicy;
	}
	if (nodeTypesStore.isNodeTypeUnavailable(EXECUTE_WORKFLOW_NODE_TYPE)) {
		workflowSettingsData.callerPolicy = 'none';
	}
	if (workflowSettingsData.executionTimeout === undefined) {
		workflowSettingsData.executionTimeout = rootStore.executionTimeout;
	}
	if (workflowSettingsData.maxExecutionTimeout === undefined) {
		workflowSettingsData.maxExecutionTimeout = rootStore.maxExecutionTimeout;
	}
	if (workflowSettingsData.executionOrder === undefined) {
		workflowSettingsData.executionOrder = 'v0';
	}
	if (workflowSettingsData.binaryMode === undefined) {
		workflowSettingsData.binaryMode = BINARY_MODE_SEPARATE;
	}
	if (workflowSettingsData.availableInMCP === undefined) {
		workflowSettingsData.availableInMCP = defaultValues.value.availableInMCP;
	}
	if (workflowSettingsData.redactCallerExecutions === undefined) {
		workflowSettingsData.redactCallerExecutions = defaultValues.value.redactCallerExecutions;
	}

	originalBinaryMode.value = workflowSettingsData.binaryMode;
	workflowSettings.value = workflowSettingsData;
	// Capture the stored redaction policy before the floor-coercion watch can mutate it,
	// so save can preserve the user's own value for floor-locked channels. (ENT-35)
	originalRedactionPolicy.value = workflowSettingsData.redactionPolicy;
	originalRedactionRulesManual.value = workflowSettingsData.redactionRulesManual;

	// Fetch the instance redaction floor AFTER workflowSettings has been assigned, so
	// the floor-coercion watch sees the loaded settings (not the initial empty object).
	// The FE gates this fetch on the `DataRedaction` license, while the endpoint itself is
	// gated by `feat:personalSpacePolicy` or `feat:workflowReviews`, plus
	// `securitySettings:manage`. A license mismatch (one licensed, the other not) is
	// intentionally absorbed by the try/catch fail-open below: the floor stays `'off'`
	// and no enforcement is applied client-side.
	if (isDataRedactionLicensed.value) {
		try {
			const response = await securitySettingsApi.getSecuritySettings(rootStore.restApiContext);
			instanceRedactionFloor.value = response.redactionEnforcement?.floor ?? 'off';
		} catch (error) {
			console.debug('Failed to fetch redaction enforcement state', error);
		}
	}

	// Clear stale credential resolver references (resolver was deleted externally)
	// Only clear if resolvers loaded successfully — on API failure the list is empty
	// and we must not falsely treat a valid ID as stale.
	if (
		resolversLoaded &&
		workflowSettingsData.credentialResolverId &&
		!credentialResolvers.value.some((r) => r.id === workflowSettingsData.credentialResolverId)
	) {
		workflowSettings.value.credentialResolverId = undefined;
		// The field already rendered the missing id. Remount it so it shows the fallback label.
		remountCredentialResolverField();
	}

	timeoutHMS.value = convertToHMS(workflowSettingsData.executionTimeout);
	isLoading.value = false;

	void externalHooks.run('workflowSettings.dialogVisibleChanged', {
		dialogVisible: true,
	});
	telemetry.track('User opened workflow settings', {
		workflow_id: workflowDocumentStore.value.workflowId,
	});

	// Register custom action for opening SavedTime node creator
	registerCustomAction({
		key: 'openSavedTimeNodeCreator',
		action: () => {
			// Close the workflow settings modal
			closeDialog();
			// Open node creator for regular nodes
			nodeCreatorStore.openNodeCreatorForRegularNodes(
				workflowDocumentStore.value.workflowId,
				NODE_CREATOR_OPEN_SOURCES.NODE_CONNECTION_ACTION,
			);
		},
	});
});

onBeforeUnmount(() => {
	unregisterCustomAction('openSavedTimeNodeCreator');
});
</script>

<template>
	<div>
		<N8nDialog :open="modalOpen" size="3xlarge" @update:open="onDialogOpenChange">
			<N8nDialogHeader>
				<N8nDialogTitle>
					{{
						i18n.baseText('workflowSettings.settingsFor', {
							interpolate: { workflowName, workflowId },
						})
					}}
				</N8nDialogTitle>
			</N8nDialogHeader>
			<N8nDialogBody>
				<div
					ref="settingsContainer"
					v-loading="isLoading"
					:class="[$style['workflow-settings'], { [$style.narrow]: rowLayout === 'vertical' }]"
					data-test-id="workflow-settings-dialog"
				>
					<N8nSettingsSection
						:class="$style.section"
						:title="i18n.baseText('workflowSettings.sections.executions')"
					>
						<N8nSettingsRowGroup>
							<N8nSettingsRow
								v-if="isEngineTypeSettingVisible"
								v-bind="rowProps"
								data-test-id="workflow-settings-engine-type"
							>
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.engineType')"
										:tooltip="helpTexts.engineType"
									>
										<template #trailing>
											<N8nTooltip v-if="isEngineTypeChangePendingPublish" placement="top">
												<template #content>
													{{ i18n.baseText('workflowSettings.engineType.appliesOnPublish') }}
												</template>
												<N8nBadge
													variant="warning"
													leading-icon="clock"
													:class="$style['engine-type-pending-badge']"
													data-test-id="workflow-settings-engine-type-pending-publish"
												>
													{{ i18n.baseText('workflowSettings.engineType.appliesOnPublish.badge') }}
												</N8nBadge>
											</N8nTooltip>
										</template>
									</WorkflowSettingsRowTitle>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nSelect2
											size="medium"
											item-overflow="wrap"
											:model-value="engineType"
											:items="engineTypeItems"
											:disabled="isWorkflowSettingsReadOnly"
											data-test-id="workflow-settings-engine-type-select"
											@update:model-value="onEngineTypeChange"
										>
											<template #item-label="{ item }">
												<div class="list-option">
													<div class="option-headline">{{ item.label }}</div>
													<div class="option-description">
														{{ engineTypeDescription(item.value) }}
													</div>
												</div>
											</template>
										</N8nSelect2>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow v-if="isExecutionLogicSettingVisible" v-bind="rowProps">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.executionLogic')"
									/>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nSelect2
											size="medium"
											item-overflow="wrap"
											:model-value="executionLogic"
											:items="executionLogicItems"
											:placeholder="i18n.baseText('workflowSettings.executionLogic.placeholder')"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-execution-order"
											@update:model-value="onExecutionLogicSelect"
										>
											<template #item-label="{ item }">
												<div class="list-option">
													<div class="option-headline">{{ item.label }}</div>
													<div
														v-n8n-html="executionLogicDescription(item.value)"
														class="option-description"
													></div>
												</div>
											</template>
										</N8nSelect2>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow v-bind="rowProps" data-test-id="error-workflow">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.errorWorkflow')"
									>
										<template #tooltip>
											<div v-n8n-html="helpTexts.errorWorkflow"></div>
										</template>
									</WorkflowSettingsRowTitle>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nCombobox
											v-model="workflowSettings.errorWorkflow"
											size="medium"
											clearable
											:items="errorWorkflowItems"
											:loading="errorWorkflowsLoading"
											:placeholder="i18n.baseText('workflowSettings.errorWorkflow.placeholder')"
											ignore-filter
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-error-workflow"
											@update:search-term="onErrorWorkflowSearchTerm"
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
										</N8nCombobox>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow
								v-if="isSelfHealingRowVisible"
								v-bind="rowProps"
								data-test-id="workflow-settings-self-healing"
							>
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.selfHealing')"
									/>
								</template>
								<template #action>
									<div :class="$style.control">
										<N8nLink
											v-if="selfHealingLinkLocation"
											:to="selfHealingLinkLocation"
											theme="text"
											data-test-id="workflow-settings-self-healing-link"
											data-attr="workflow-settings-self-healing-link"
											@click="onSelfHealingLinkClick"
										>
											{{
												selfHealingConfigurationId === null
													? i18n.baseText('workflowSettings.selfHealing.addConfiguration')
													: i18n.baseText('workflowSettings.selfHealing.editConfiguration')
											}}
										</N8nLink>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow
								v-if="isCredentialResolverEnabled"
								v-bind="rowProps"
								data-test-id="credential-resolver"
							>
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.credentialResolver')"
										:tooltip="helpTexts.credentialResolver"
									/>
								</template>
								<template #action>
									<div
										:class="[$style.control, $style['credential-resolver-container']]"
										class="ignore-key-press-canvas"
									>
										<N8nCombobox
											ref="credentialResolverField"
											:key="credentialResolverFieldKey"
											v-model="selectedResolverId"
											v-model:open="credentialResolverOpen"
											:items="credentialResolverItems"
											:placeholder="
												i18n.baseText('workflowSettings.credentialResolver.placeholder')
											"
											size="medium"
											clearable
											:disabled="
												readOnlyEnv || !workflowPermissions.update || !canListCredentialResolvers
											"
											data-test-id="workflow-settings-credential-resolver"
											@update:search-term="credentialResolverSearchTerm = $event"
										>
											<template #item="{ item }">
												<!-- Reka reads the filter text of an item only on mount. Remount the create
										item for each search, so its keyword matches the search and it stays visible. -->
												<N8nComboboxItem
													v-if="item.value === CREATE_CREDENTIAL_RESOLVER"
													:key="credentialResolverSearchTerm"
													v-bind="item"
													:keywords="[credentialResolverSearchTerm]"
												>
													<template #item-label>
														<span data-test-id="workflow-settings-credential-resolver-create-new">
															{{ item.label }}
														</span>
													</template>
												</N8nComboboxItem>
												<N8nComboboxItem v-else v-bind="item" />
											</template>
										</N8nCombobox>
										<N8nIconButton
											v-if="isSelectedResolverEditable && canUpdateCredentialResolver"
											variant="ghost"
											icon="pen"
											size="small"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											:title="i18n.baseText('workflowSettings.credentialResolver.edit')"
											data-test-id="workflow-settings-credential-resolver-edit"
											@click="handleEditResolver"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow v-bind="rowProps">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.timezone')"
										:tooltip="helpTexts.timezone"
									/>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nCombobox
											v-model="workflowSettings.timezone"
											:items="timezones"
											:placeholder="i18n.baseText('workflowSettings.timezone.placeholder')"
											:empty-text="i18n.baseText('workflowSettings.timezone.noMatch')"
											size="medium"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-timezone"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<!-- A row with dependent rows hides its divider while they show. -->
							<N8nSettingsRow v-bind="rowProps" :show-divider="!isTimeoutEnabled">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.timeoutWorkflow')"
										:tooltip="helpTexts.executionTimeoutToggle"
									/>
								</template>
								<template #action>
									<div :class="$style.control">
										<N8nSwitch
											size="large"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											:aria-label="i18n.baseText('workflowSettings.timeoutWorkflow')"
											:model-value="isTimeoutEnabled"
											data-test-id="workflow-settings-timeout-workflow"
											@update:model-value="toggleTimeout"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow
								v-if="isTimeoutEnabled"
								v-bind="rowProps"
								data-test-id="workflow-settings-timeout-form"
							>
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.timeoutAfter')"
										:tooltip="helpTexts.executionTimeout"
									/>
								</template>
								<template #action>
									<div :class="[$style.control, $style['timeout-fields']]">
										<N8nInput
											:disabled="readOnlyEnv || !workflowPermissions.update"
											:model-value="timeoutHMS.hours"
											:min="0"
											data-test-id="workflow-settings-timeout-hours"
											@update:model-value="(value: string) => setTheTimeout('hours', value)"
										>
											<template #append>{{ i18n.baseText('workflowSettings.hours') }}</template>
										</N8nInput>
										<N8nInput
											:disabled="readOnlyEnv || !workflowPermissions.update"
											:model-value="timeoutHMS.minutes"
											:min="0"
											data-test-id="workflow-settings-timeout-minutes"
											:max="60"
											@update:model-value="(value: string) => setTheTimeout('minutes', value)"
										>
											<template #append>{{ i18n.baseText('workflowSettings.minutes') }}</template>
										</N8nInput>
										<N8nInput
											:disabled="readOnlyEnv || !workflowPermissions.update"
											:model-value="timeoutHMS.seconds"
											:min="0"
											data-test-id="workflow-settings-timeout-seconds"
											:max="60"
											@update:model-value="(value: string) => setTheTimeout('seconds', value)"
										>
											<template #append>{{ i18n.baseText('workflowSettings.seconds') }}</template>
										</N8nInput>
									</div>
								</template>
							</N8nSettingsRow>
						</N8nSettingsRowGroup>
					</N8nSettingsSection>
					<N8nSettingsSection
						v-if="isSharingEnabled || isMCPEnabled"
						:class="$style.section"
						:title="i18n.baseText('workflowSettings.sections.access')"
					>
						<N8nSettingsRowGroup>
							<template v-if="isSharingEnabled">
								<N8nSettingsRow
									v-bind="rowProps"
									:show-divider="!isCallerIdsVisible"
									data-test-id="workflow-caller-policy"
								>
									<template #info>
										<WorkflowSettingsRowTitle
											:title="i18n.baseText('workflowSettings.callerPolicy')"
											:tooltip="helpTexts.workflowCallerPolicy"
										/>
									</template>
									<template #action>
										<div :class="$style.control" class="ignore-key-press-canvas">
											<N8nSelect2
												size="medium"
												:model-value="workflowSettings.callerPolicy"
												:items="callerPolicyItems"
												:disabled="
													readOnlyEnv ||
													!workflowPermissions.update ||
													nodeTypesStore.isNodeTypeUnavailable(EXECUTE_WORKFLOW_NODE_TYPE)
												"
												:placeholder="i18n.baseText('workflowSettings.selectOption')"
												data-test-id="workflow-caller-policy-select"
												@update:model-value="onCallerPolicyChange"
											/>
										</div>
									</template>
								</N8nSettingsRow>
								<N8nSettingsRow v-if="isCallerIdsVisible" v-bind="rowProps">
									<template #info>
										<WorkflowSettingsRowTitle
											:title="i18n.baseText('workflowSettings.callerIds')"
											:tooltip="helpTexts.workflowCallerIds"
											nested
										/>
									</template>
									<template #action>
										<div :class="$style.control" class="ignore-key-press-canvas">
											<N8nInput
												v-model="workflowSettings.callerIds"
												:disabled="readOnlyEnv || !workflowPermissions.update"
												:placeholder="i18n.baseText('workflowSettings.callerIds.placeholder')"
												type="text"
												data-test-id="workflow-caller-policy-workflow-ids"
												@update:model-value="onCallerIdsInput"
											/>
										</div>
									</template>
								</N8nSettingsRow>
							</template>
							<N8nSettingsRow
								v-if="isMCPEnabled"
								v-bind="rowProps"
								data-test-id="workflow-settings-available-in-mcp"
							>
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.availableInMCP')"
										:tooltip="mcpToggleTooltip"
										label-for="availableInMCP"
									/>
								</template>
								<template #action>
									<div :class="$style.control">
										<N8nTooltip placement="top" :disabled="!mcpToggleDisabled">
											<template #content>
												{{ mcpToggleTooltip }}
											</template>
											<N8nSwitch
												id="availableInMCP"
												size="large"
												:disabled="mcpToggleDisabled"
												:model-value="workflowSettings.availableInMCP ?? false"
												data-test-id="workflow-settings-available-in-mcp"
												@update:model-value="toggleAvailableInMCP"
											/>
										</N8nTooltip>
									</div>
								</template>
							</N8nSettingsRow>
						</N8nSettingsRowGroup>
					</N8nSettingsSection>
					<N8nSettingsSection
						:class="$style.section"
						:title="i18n.baseText('workflowSettings.sections.executionData')"
					>
						<N8nSettingsRowGroup>
							<N8nSettingsRow v-bind="rowProps">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.saveDataErrorExecution')"
										:tooltip="helpTexts.saveDataErrorExecution"
									/>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nSelect2
											size="medium"
											:model-value="workflowSettings.saveDataErrorExecution"
											:items="saveDataErrorItems"
											:placeholder="i18n.baseText('workflowSettings.selectOption')"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-save-failed-executions"
											@update:model-value="onSaveDataErrorChange"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow v-bind="rowProps">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.saveDataSuccessExecution')"
										:tooltip="helpTexts.saveDataSuccessExecution"
									/>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nSelect2
											size="medium"
											:model-value="workflowSettings.saveDataSuccessExecution"
											:items="saveDataSuccessItems"
											:placeholder="i18n.baseText('workflowSettings.selectOption')"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-save-success-executions"
											@update:model-value="onSaveDataSuccessChange"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow v-bind="rowProps">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.saveManualExecutions')"
										:tooltip="helpTexts.saveManualExecutions"
									/>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nSelect2
											size="medium"
											:model-value="booleanChoiceValue(workflowSettings.saveManualExecutions)"
											:items="saveManualItems"
											:placeholder="i18n.baseText('workflowSettings.selectOption')"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-save-manual-executions"
											@update:model-value="onSaveManualExecutionsChange"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow v-bind="rowProps">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.saveExecutionProgress')"
										:tooltip="helpTexts.saveExecutionProgress"
									/>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nSelect2
											size="medium"
											:model-value="booleanChoiceValue(workflowSettings.saveExecutionProgress)"
											:items="saveProgressItems"
											:placeholder="i18n.baseText('workflowSettings.selectOption')"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-save-execution-progress"
											@update:model-value="onSaveExecutionProgressChange"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<template v-if="isRedactionSettingVisible">
								<N8nSettingsRow
									v-bind="rowProps"
									:show-divider="!workflowHasDynamicCredentials"
									data-test-id="workflow-settings-redaction-policy"
								>
									<template #info>
										<WorkflowSettingsRowTitle
											:title="i18n.baseText('workflowSettings.redactProductionData')"
											:disabled="!isDataRedactionLicensed || isProductionRedactionLocked"
										>
											<N8nIcon
												v-if="isProductionRedactionLocked"
												icon="lock"
												size="xsmall"
												:data-test-id="
													productionRedactionLockReason === 'floor'
														? 'workflow-settings-redaction-floor-lock'
														: undefined
												"
											/>
											<N8nBadge
												v-if="!isDataRedactionLicensed"
												:class="[$style['upgrade-badge'], 'ml-4xs']"
												@click="goToDataRedactionUpgrade"
											>
												{{ i18n.baseText('generic.upgrade') }}
											</N8nBadge>
											<template #tooltip>
												<div>
													{{ helpTexts.redactProductionData }}
													<N8nLink
														:to="EXECUTION_DATA_REDACTION_DOCS_URL"
														size="small"
														new-window
														data-test-id="redact-production-data-docs-link"
													>
														{{ i18n.baseText('generic.learnMore') }}
													</N8nLink>
												</div>
											</template>
										</WorkflowSettingsRowTitle>
									</template>
									<template #action>
										<div
											class="ignore-key-press-canvas"
											:class="[
												$style.control,
												{ [$style['control--disabled']]: isProductionRedactionLocked },
											]"
										>
											<N8nTooltip
												:disabled="!isProductionRedactionLocked"
												:enterable="true"
												placement="top"
											>
												<template #content>
													<span v-if="productionRedactionLockReason === 'floor'">{{
														i18n.baseText('workflowSettings.redactionFloorNotice')
													}}</span>
													<span v-else
														>{{ i18n.baseText('workflowSettings.redactionPermissionNotice') }}
														<span
															:class="$style['permission-notice-link']"
															@click="redactionMembersModalOpen = true"
															>{{
																i18n.baseText(
																	'workflowSettings.redactionPermissionNotice.viewUsers',
																)
															}}</span
														></span
													>
												</template>
												<N8nSelect2
													size="medium"
													:model-value="redactProductionData"
													:items="redactionItems"
													:disabled="
														!isDataRedactionLicensed ||
														readOnlyEnv ||
														isProductionRedactionLocked ||
														workflowHasDynamicCredentials
													"
													:placeholder="i18n.baseText('workflowSettings.selectOption')"
													data-test-id="workflow-settings-redact-production-select"
													@update:model-value="onRedactProductionDataChange"
												/>
											</N8nTooltip>
										</div>
									</template>
								</N8nSettingsRow>
								<N8nSettingsRow
									v-if="workflowHasDynamicCredentials"
									v-bind="rowProps"
									:class="$style['hint-row']"
								>
									<template #action>
										<div :class="$style.control">
											<N8nText size="small" color="text-light" :class="$style.dataRedactionHint">
												{{
													i18n.baseText(
														'workflowSettings.redactProductionData.dynamicCredentialsHint',
													)
												}}
											</N8nText>
										</div>
									</template>
								</N8nSettingsRow>
								<N8nSettingsRow v-bind="rowProps">
									<template #info>
										<WorkflowSettingsRowTitle
											:title="i18n.baseText('workflowSettings.redactManualData')"
											:disabled="
												!isDataRedactionLicensed ||
												isManualRedactionLocked ||
												isManualRedactionDisabledByProduction
											"
										>
											<N8nIcon
												v-if="isManualRedactionLocked"
												icon="lock"
												size="xsmall"
												:data-test-id="
													manualRedactionLockReason === 'floor'
														? 'workflow-settings-redaction-floor-lock'
														: undefined
												"
											/>
											<N8nBadge
												v-if="!isDataRedactionLicensed"
												:class="[$style['upgrade-badge'], 'ml-4xs']"
												@click="goToDataRedactionUpgrade"
											>
												{{ i18n.baseText('generic.upgrade') }}
											</N8nBadge>
											<template #tooltip>
												<div>
													{{ helpTexts.redactManualData }}
													<N8nLink
														:to="EXECUTION_DATA_REDACTION_DOCS_URL"
														size="small"
														new-window
														data-test-id="redact-manual-data-docs-link"
													>
														{{ i18n.baseText('generic.learnMore') }}
													</N8nLink>
												</div>
											</template>
										</WorkflowSettingsRowTitle>
									</template>
									<template #action>
										<div
											class="ignore-key-press-canvas"
											:class="[
												$style.control,
												{
													[$style['control--disabled']]:
														isManualRedactionLocked || isManualRedactionDisabledByProduction,
												},
											]"
										>
											<N8nTooltip
												:disabled="
													!isManualRedactionLocked && !isManualRedactionDisabledByProduction
												"
												:enterable="true"
												placement="top"
											>
												<template #content>
													<span v-if="manualRedactionLockReason === 'floor'">{{
														i18n.baseText('workflowSettings.redactionFloorNotice')
													}}</span>
													<span v-else-if="isManualRedactionLocked"
														>{{ i18n.baseText('workflowSettings.redactionPermissionNotice') }}
														<span
															:class="$style['permission-notice-link']"
															@click="redactionMembersModalOpen = true"
															>{{
																i18n.baseText(
																	'workflowSettings.redactionPermissionNotice.viewUsers',
																)
															}}</span
														></span
													>
													<span v-else-if="isManualRedactionDisabledByProduction">{{
														i18n.baseText(
															'workflowSettings.redactManualData.requiresProductionHint',
														)
													}}</span>
												</template>
												<N8nSelect2
													size="medium"
													:model-value="redactManualData"
													:items="redactionItems"
													:disabled="
														!isDataRedactionLicensed ||
														readOnlyEnv ||
														isManualRedactionLocked ||
														isManualRedactionDisabledByProduction
													"
													:placeholder="i18n.baseText('workflowSettings.selectOption')"
													data-test-id="workflow-settings-redact-manual-select"
													@update:model-value="onRedactManualDataChange"
												/>
											</N8nTooltip>
										</div>
									</template>
								</N8nSettingsRow>
								<N8nSettingsRow
									v-if="isCallerRedactionSettingVisible"
									v-bind="rowProps"
									data-test-id="workflow-settings-redact-caller-executions-row"
								>
									<template #info>
										<WorkflowSettingsRowTitle
											:title="i18n.baseText('workflowSettings.redactCallerExecutions')"
											:disabled="!isDataRedactionLicensed || isCallerRedactionLocked"
										>
											<N8nIcon v-if="isCallerRedactionLocked" icon="lock" size="xsmall" />
											<template #tooltip>
												<div>
													{{ helpTexts.redactCallerExecutions }}
													<N8nLink
														:to="EXECUTION_DATA_REDACTION_DOCS_URL"
														size="small"
														new-window
														data-test-id="redact-caller-executions-docs-link"
													>
														{{ i18n.baseText('generic.learnMore') }}
													</N8nLink>
												</div>
											</template>
										</WorkflowSettingsRowTitle>
									</template>
									<template #action>
										<div :class="$style.control">
											<N8nTooltip
												:disabled="!isCallerRedactionLocked"
												:enterable="true"
												placement="top"
											>
												<template #content>
													{{ i18n.baseText('workflowSettings.redactionPermissionNotice') }}
													<span
														:class="$style['permission-notice-link']"
														@click="redactionMembersModalOpen = true"
														>{{
															i18n.baseText('workflowSettings.redactionPermissionNotice.viewUsers')
														}}</span
													>
												</template>
												<N8nSwitch
													size="large"
													:disabled="
														!isDataRedactionLicensed || readOnlyEnv || isCallerRedactionLocked
													"
													:aria-label="i18n.baseText('workflowSettings.redactCallerExecutions')"
													:model-value="workflowSettings.redactCallerExecutions !== false"
													data-test-id="workflow-settings-redact-caller-executions"
													@update:model-value="toggleRedactCallerExecutions"
												/>
											</N8nTooltip>
										</div>
									</template>
								</N8nSettingsRow>
								<WorkflowRedactionRules
									v-model="workflowSettings.redactionRules"
									:layout="rowLayout"
									:is-read-only="!isDataRedactionLicensed || isWorkflowSettingsReadOnly"
									:save-rules="saveRedactionRules"
									@validity-change="hasRedactionRuleErrors = $event"
								/>
								<N8nSettingsRow v-bind="rowProps">
									<template #info>
										<WorkflowSettingsRowTitle
											:title="i18n.baseText('workflowSettings.redactionRules.manual')"
											:tooltip="i18n.baseText('workflowSettings.redactionRules.manual.tooltip')"
											:disabled="!isDataRedactionLicensed || isWorkflowSettingsReadOnly"
										/>
									</template>
									<template #action>
										<div :class="$style.control">
											<N8nSwitch
												size="large"
												:disabled="!isDataRedactionLicensed || isWorkflowSettingsReadOnly"
												:aria-label="i18n.baseText('workflowSettings.redactionRules.manual')"
												:model-value="workflowSettings.redactionRulesManual === true"
												data-test-id="workflow-settings-redaction-rules-manual"
												@update:model-value="
													workflowSettings.redactionRulesManual = $event === true
												"
											/>
										</div>
									</template>
								</N8nSettingsRow>
							</template>
						</N8nSettingsRowGroup>
					</N8nSettingsSection>
					<N8nSettingsSection
						:class="$style.section"
						:title="i18n.baseText('workflowSettings.sections.insights')"
					>
						<!-- Every row in this group depends on the first one, so the rows have no divider. -->
						<N8nSettingsRowGroup>
							<N8nSettingsRow v-bind="rowProps" :show-divider="false">
								<template #info>
									<WorkflowSettingsRowTitle
										:title="i18n.baseText('workflowSettings.timeSavedPerExecution')"
										:tooltip="i18n.baseText('workflowSettings.timeSavedPerExecution.tooltip')"
										label-for="timeSavedPerExecution"
									/>
								</template>
								<template #action>
									<div :class="$style.control" class="ignore-key-press-canvas">
										<N8nSelect2
											size="medium"
											:model-value="workflowSettings.timeSavedMode"
											:items="timeSavedModeOptions"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-time-saved-mode"
											@update:model-value="onTimeSavedModeChange"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow
								v-if="workflowSettings.timeSavedMode === 'fixed'"
								v-bind="rowProps"
								:class="$style['control-row']"
								:show-divider="false"
							>
								<template #action>
									<div :class="[$style.control, $style['time-saved-input']]">
										<N8nInputNumber
											id="timeSavedPerExecution"
											v-model="workflowSettings.timeSavedPerExecution"
											controls-position="right"
											size="medium"
											:controls="true"
											:class="$style.timeSavedPerExecution"
											:disabled="readOnlyEnv || !workflowPermissions.update"
											data-test-id="workflow-settings-time-saved-per-execution"
											:min="0"
											:precision="0"
											@update:model-value="updateTimeSavedPerExecution"
										/>
										<span>{{ i18n.baseText('workflowSettings.timeSavedPerExecution.hint') }}</span>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow
								v-if="workflowSettings.timeSavedMode === 'fixed' && hasSavedTimeNodes"
								v-bind="rowProps"
								:class="$style['control-row']"
								:show-divider="false"
							>
								<template #action>
									<div :class="[$style.control, $style['time-saved-content']]">
										<div :class="$style['time-saved-warning']">
											<span
												v-n8n-html="
													i18n.baseText('workflowSettings.timeSavedPerExecution.fixedTabWarning', {
														interpolate: {
															link: `<a href='#' class='${$style['time-saved-link']}' data-action='openSavedTimeNodeCreator'>${i18n.baseText('workflowSettings.timeSavedPerExecution.fixedTabWarning.link')}</a>`,
														},
													})
												"
											></span>
										</div>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow
								v-if="workflowSettings.timeSavedMode === 'dynamic' && hasSavedTimeNodes"
								v-bind="rowProps"
								:class="$style['control-row']"
								:show-divider="false"
							>
								<template #action>
									<div :class="[$style.control, $style['time-saved-content']]">
										<div :class="$style['time-saved-nodes-active']">
											<div :class="$style['nodes-active-wrapper']">
												<N8nIcon icon="clock" :class="$style['nodes-active-icon']" />
												<div :class="$style['nodes-active-content']">
													<div :class="$style['nodes-active-title']">
														{{
															i18n.baseText(
																'workflowSettings.timeSavedPerExecution.nodesDetected',
																{
																	interpolate: { count: savedTimeNodes.length },
																},
															)
														}}
													</div>
													<div :class="$style['nodes-active-hint']">
														{{
															i18n.baseText(
																'workflowSettings.timeSavedPerExecution.nodesDetected.hint',
															)
														}}
													</div>
												</div>
											</div>
											<a
												href="#"
												:class="$style['add-more-link']"
												data-action="openSavedTimeNodeCreator"
											>
												{{
													i18n.baseText(
														'workflowSettings.timeSavedPerExecution.nodesDetected.addMore',
													)
												}}
											</a>
										</div>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow
								v-if="workflowSettings.timeSavedMode === 'dynamic' && !hasSavedTimeNodes"
								v-bind="rowProps"
								:class="$style['control-row']"
								:show-divider="false"
							>
								<template #action>
									<div :class="[$style.control, $style['time-saved-content']]">
										<div :class="$style['time-saved-no-nodes']">
											<div :class="$style['no-nodes-title']">
												{{
													i18n.baseText('workflowSettings.timeSavedPerExecution.noNodesDetected')
												}}
											</div>
											<div :class="$style['no-nodes-hint']">
												{{
													i18n.baseText(
														'workflowSettings.timeSavedPerExecution.noNodesDetected.hint',
													)
												}}
											</div>
										</div>
									</div>
								</template>
							</N8nSettingsRow>
						</N8nSettingsRowGroup>
					</N8nSettingsSection>
					<N8nSettingsSection
						v-if="settingsStore.isOtelCustomSpanAttributesEnabled"
						:class="$style.section"
						:title="i18n.baseText('workflowSettings.sections.observability')"
					>
						<N8nSettingsRowGroup>
							<WorkflowCustomTelemetryTags
								v-model="workflowSettings.customTelemetryTags"
								:layout="rowLayout"
								:is-read-only="isWorkflowSettingsReadOnly"
								:save-tags="saveCustomTelemetryTags"
								@validity-change="hasCustomTelemetryTagErrors = $event"
							/>
						</N8nSettingsRowGroup>
					</N8nSettingsSection>
				</div>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton
					variant="outline"
					:label="i18n.baseText('generic.cancel')"
					data-test-id="workflow-settings-cancel-button"
					@click="closeDialog"
				/>
				<N8nButton
					:disabled="
						readOnlyEnv ||
						!workflowPermissions.update ||
						hasCustomTelemetryTagErrors ||
						hasRedactionRuleErrors
					"
					:label="i18n.baseText('workflowSettings.save')"
					data-test-id="workflow-settings-save-button"
					@click="saveSettings"
				/>
			</N8nDialogFooter>
		</N8nDialog>
		<RedactionMembersModal
			v-if="workflowDocumentStore?.homeProject?.id"
			:open="redactionMembersModalOpen"
			:project-id="workflowDocumentStore?.homeProject?.id"
			@update:open="redactionMembersModalOpen = $event"
		/>
	</div>
</template>

<style module lang="scss">
@use './settingsRow' as *;

.workflow-settings {
	font-size: var(--font-size--sm);
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
}

// The dialog is denser than a settings page: 24px between sections and 12px below a title.
// `section` raises the specificity over the margin of `N8nSettingsSection`.
.workflow-settings > section.section {
	margin-block-start: 0;
	gap: var(--spacing--xs);
}

.row {
	@include settings-row;
}

.control-row {
	@include settings-control-row;
}

.hint-row {
	@include settings-hint-row;
}

.control {
	@include settings-control;
}

.control--disabled {
	opacity: 0.5;
}

.dataRedactionHint {
	display: block;
	padding: var(--spacing--5xs) 0 var(--spacing--2xs) var(--spacing--5xs);
}

.engine-type-pending-badge {
	margin-left: var(--spacing--3xs);
}

.permission-notice-link {
	color: var(--color-foreground-xlight);
	text-decoration: underline;
	cursor: pointer;
}

.upgrade-badge {
	cursor: pointer;
}

.timeout-fields {
	display: grid;
	// Each field keeps room for its value and its unit, so the fields wrap.
	grid-template-columns: repeat(auto-fit, minmax(var(--spacing--4xl), 1fr));
	gap: var(--spacing--3xs);
	// The horizontal row has no vertical padding. This keeps wrapped fields off the row edges.
	padding-block: var(--spacing--2xs);

	// The narrow row has its own padding.
	.narrow & {
		padding-block: 0;
	}
}

.time-saved-input {
	display: flex;
	// In a narrow dialog, the hint goes below the input.
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

.timeSavedPerExecution {
	width: var(--spacing--4xl);
	max-width: 100%;
	flex-shrink: 0;
}

.time-saved-content {
	padding: var(--spacing--sm);
	border: var(--border-width) var(--border-style) var(--color--foreground);
	border-radius: var(--radius);
	background-color: var(--color--background--light-2);
}

.time-saved-warning {
	color: var(--color--text);
	line-height: var(--line-height--xl);
}

.time-saved-link {
	color: var(--color--primary);
	text-decoration: none;

	&:hover {
		text-decoration: underline;
	}
}

.time-saved-no-nodes {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.no-nodes-title {
	font-weight: var(--font-weight--medium);
	color: var(--color--text);
}

.no-nodes-hint {
	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--xl);
}

.time-saved-nodes-active {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.nodes-active-wrapper {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
}

.nodes-active-icon {
	color: var(--color--primary);
	margin-top: var(--spacing--5xs);
}

.nodes-active-content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	flex: 1;
}

.nodes-active-title {
	font-weight: var(--font-weight--medium);
	color: var(--color--text);
}

.nodes-active-hint {
	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
}

.add-more-link {
	color: var(--color--primary);
	text-decoration: none;
	font-size: var(--font-size--sm);

	&:hover {
		text-decoration: underline;
	}
}

.inactiveIcon {
	color: var(--color--warning);
}

.credential-resolver-container {
	display: flex;
	align-items: center;

	> :first-child {
		flex: 1;
		min-width: 0;
	}
}
</style>
