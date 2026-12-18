import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import type {
	CollectionPicker,
	CreateEnvironmentVariable,
	CreateSampleSubworkflow,
	CredentialEditorOptions,
	ResourceEditorKind,
	SkillPicker,
	KnowledgeFileViewer,
	SkillViewer,
	VariableEditorOptions,
} from '@n8n/frontend-module-sdk';

import type { IWorkflowSettings, ModalKey } from '@/Interface';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useModalPrefetch } from '@/app/composables/usePrefetchModals';
import { useWorkflowDocument } from '@/app/composables/useWorkflowDocument';
import { useUIStore } from '@/app/stores/ui.store';
import {
	createWorkflowDocumentId,
	useExistingWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { VARIABLE_MODAL_KEY } from '@/features/settings/environments.ee/environments.constants';
import { useEnvironmentsVersionSwitch } from '@/features/shared/promotions/useEnvironmentsVersionSwitch';
import { isPromotionsEnabled } from '@/features/shared/promotions/usePromotionsEnabled';
import { useTagsStore } from '@/features/shared/tags/tags.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useExposeAllWorkflowsToMcpStore } from '@/experiments/exposeAllWorkflowsToMcp/stores/exposeAllWorkflowsToMcp.store';
import { useSelfHealingChatHandoff } from '@/features/ai/instanceAi/composables/useSelfHealingChatHandoff';
import { useAppAssistantHandoff } from '@/features/ai/instanceAi/composables/useAppAssistantHandoff';
import { useMcpServerAssistantHandoff } from '@/features/ai/instanceAi/composables/useMcpServerAssistantHandoff';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import { mcpDiscoverySettings } from '@/experiments/surfaceMcpToClaudeTrialUsers/mcpDiscoverySettings';
// EOF Experiment cleanup
import { mcpPreferencesEntryPoints } from '@/experiments/mcpPreferencesEntryPoints/mcpPreferencesEntryPoints';
import { customMcpServersFlagEnabled } from '@/experiments/customMcpServers/customMcpServersEnabled';
import { useIsCollectionsEnabled } from '@/features/shared/knowledge/useCollectionsAvailability';
import { isDataWorkerEnabled } from '@/app/workers/isDataWorkerEnabled';

const knowledgeCollectionsEnabled = () => useIsCollectionsEnabled().value;

/**
 * Shell actions that a module calls but cannot import — the counterpart to
 * `componentSlots.manifest.ts` for the `capabilityRegistry`.
 *
 * Module-level, so a replayed registration provides the same identity and the
 * registry stays silent. Each method reads the store when it is called: this
 * file is evaluated before `app.use(pinia)`.
 */
const modalOpeners = {
	openModal: (name: ModalKey) => useUIStore().openModal(name),
	openModalWithData: (payload: { name: ModalKey; data: Record<string, unknown> }) =>
		useUIStore().openModalWithData(payload),
};

const modalCloser = {
	closeModal: (name: ModalKey) => useUIStore().closeModal(name),
};

const syncWorkflowMcpAccess = (workflowIds: string[], availableInMCP: boolean) => {
	const workflowsListStore = useWorkflowsListStore();

	for (const workflowId of workflowIds) {
		const existing = workflowsListStore.workflowsById[workflowId];
		if (existing) {
			if (existing.settings) {
				existing.settings.availableInMCP = availableInMCP;
			} else {
				existing.settings = { availableInMCP } as IWorkflowSettings;
			}
		}

		// Only an open document needs the value. A document opened later loads it from the server.
		useExistingWorkflowDocumentStore(createWorkflowDocumentId(workflowId))?.mergeSettings({
			availableInMCP,
		});
	}
};

// The offer loads lazily: it reaches the MCP store, which the boot chunk does not need.
const mcpExposeAllOffer = {
	isEnabled: () => useExposeAllWorkflowsToMcpStore().isEnabled,
	offer: async (onExposed: () => Promise<void> | void) => {
		const { useExposeAllWorkflowsToMcpOffer } = await import(
			'@/experiments/exposeAllWorkflowsToMcp/composables/useExposeAllWorkflowsToMcpOffer'
		);
		return await useExposeAllWorkflowsToMcpOffer().offerToExposeAllWorkflows(onExposed);
	},
};

// The flag payload holds the form address, so the form can change without a release.
const APPS_FEEDBACK_FORM_URL_REMOTE_CONFIG_KEY = 'config_apps_feedback_form_url';

const appsFeedbackFormUrl = () => {
	const payload = usePostHog().getFeatureFlagPayload(APPS_FEEDBACK_FORM_URL_REMOTE_CONFIG_KEY);
	return typeof payload === 'string' ? payload : undefined;
};

const projectPermissions = {
	scopesFor: (projectId: string) => [
		...(useUsersStore().currentUser?.globalScopes ?? []),
		...(useProjectsStore().myProjects.find((project) => project.id === projectId)?.scopes ?? []),
	],
	defaultProjectId: () =>
		useProjectsStore().currentProject?.id ?? useProjectsStore().personalProject?.id,
	isReadOnly: () => useSourceControlStore().preferences.branchReadOnly,
};

const projectContext = {
	currentProject: () => useProjectsStore().currentProject,
	currentProjectId: () => useProjectsStore().currentProjectId,
	personalProject: () => useProjectsStore().personalProject,
	setCurrentProject: (project: Project) => useProjectsStore().setCurrentProject(project),
	hasTeamProjectQuota: () => useProjectsStore().hasTeamProjectQuota,
	getMyProjects: async () => await useProjectsStore().getMyProjects(),
	getProjectsCount: async () => await useProjectsStore().getProjectsCount(),
	getAllProjects: async () => await useProjectsStore().getAllProjects(),
};

const editorModalKeys = {
	credential: CREDENTIAL_EDIT_MODAL_KEY,
	variable: VARIABLE_MODAL_KEY,
} as const;

// The credentials and variables stores load lazily: the boot chunk does not need them.
const resourceEditors = {
	hasCredentialType: async (type: string) => {
		const { useCredentialsStore } = await import('@/features/credentials/credentials.store');
		const credentialsStore = useCredentialsStore();
		await credentialsStore.fetchCredentialTypes(false);
		return credentialsStore.getCredentialTypeByName(type) !== undefined;
	},
	loadVariables: async () => {
		const { useEnvironmentsStore } = await import(
			'@/features/settings/environments.ee/environments.store'
		);
		await useEnvironmentsStore().fetchAllVariables();
	},
	createVariable: async (variable: CreateEnvironmentVariable) => {
		const { useEnvironmentsStore } = await import(
			'@/features/settings/environments.ee/environments.store'
		);
		return await useEnvironmentsStore().createVariable(variable);
	},
	openCredentialEditor: (type: string, options: CredentialEditorOptions) =>
		useUIStore().openNewCredential(
			type,
			false,
			true,
			undefined,
			undefined,
			undefined,
			undefined,
			options,
		),
	openVariableEditor: (options: VariableEditorOptions) =>
		useUIStore().openModalWithData({
			name: VARIABLE_MODAL_KEY,
			data: { ...options, mode: 'new' },
		}),
	isEditorOpen: (editor: ResourceEditorKind) =>
		useUIStore().modalsById[editorModalKeys[editor]]?.open === true,
	closeEditor: (editor: ResourceEditorKind) => useUIStore().closeModal(editorModalKeys[editor]),
};

const environmentsSettings = {
	isPromotionsEnabled,
	isProtected: () => useSourceControlStore().preferences.branchReadOnly,
	loadPreferences: async () => {
		await useSourceControlStore().getPreferences();
	},
	setProtected: async (value: boolean) => {
		await useSourceControlStore().updatePreferences({ branchReadOnly: value });
	},
	useVersionSwitch: useEnvironmentsVersionSwitch,
};

const dataWorker = { isEnabled: isDataWorkerEnabled };

const tagNames = {
	load: async () => {
		await useTagsStore().fetchAll();
	},
	nameOf: (id: string) => useTagsStore().tagsById[id]?.name,
};

// The stores share a load that runs, so callers that start together send one request per type list. This promise
// waits for both requests, also after one fails, so a retry does not repeat a request that still runs.
let typeDescriptionsLoad: Promise<void> | undefined;

const typeDescriptions = {
	load: async () => {
		typeDescriptionsLoad ??= Promise.allSettled([
			useNodeTypesStore().loadNodeTypesIfNotLoaded(),
			useCredentialsStore().fetchCredentialTypes(false),
		])
			.then((results) => {
				const failed = results.find(
					(result): result is PromiseRejectedResult => result.status === 'rejected',
				);
				if (failed) throw failed.reason;
			})
			.finally(() => {
				typeDescriptionsLoad = undefined;
			});
		await typeDescriptionsLoad;
	},
	nodeTypes: () => useNodeTypesStore().allNodeTypes,
	toolNodeTypes: async () => {
		const { useAgentToolCatalog } = await import(
			'@/features/agents/composables/useAgentToolCatalog'
		);
		return useAgentToolCatalog().availableToolTypes.value;
	},
	credentialTypeDisplayName: (name: string) =>
		useCredentialsStore().getCredentialTypeByName(name)?.displayName,
};

const createSampleSubworkflow: CreateSampleSubworkflow = async ({ projectId }) => {
	const [{ createSampleSubworkflowInProject }, { SAMPLE_SUBWORKFLOW_TRIGGER_ID }] =
		await Promise.all([import('@/app/utils/sampleSubworkflow'), import('@/app/constants/samples')]);
	const workflow = await createSampleSubworkflowInProject(projectId);
	return {
		id: workflow.id,
		name: workflow.name,
		triggerNodeId: SAMPLE_SUBWORKFLOW_TRIGGER_ID,
	};
};

// The skill modal code loads lazily: the boot chunk does not need it.
// The file viewer code loads lazily too, as the skill modal does.
const knowledgeFileViewer: KnowledgeFileViewer = {
	open: async (options) => {
		const { openKnowledgeFileViewer } = await import('@/features/agents/knowledgeFileViewer');
		openKnowledgeFileViewer(options);
	},
};

const skillPicker: SkillPicker = {
	open: async (options) => {
		const { openSkillPicker } = await import('@/features/agents/skillPicker');
		openSkillPicker(options);
	},
};

// The collection picker code loads lazily too, as the skill modal does.
const collectionPicker: CollectionPicker = {
	open: async (options) => {
		const { openCollectionPicker } = await import('@/features/agents/collectionPicker');
		openCollectionPicker(options);
	},
};

const skillViewer: SkillViewer = {
	open: async (options) => {
		// A failure, such as an editor chunk that does not load, must not reject: the caller shows
		// its fallback only when this resolves false.
		try {
			const { openSkill } = await import('@/features/shared/skills/openSkill');
			return await openSkill(options);
		} catch {
			return false;
		}
	},
};

const assistantUsageAvailable = () => useInstanceAiSettingsStore().canViewUsage;

export const registerShellCapabilities = () => {
	capabilityRegistry.provide(capabilities.modalOpeners, modalOpeners);
	capabilityRegistry.provide(capabilities.modalCloser, modalCloser);
	capabilityRegistry.provide(capabilities.modalPrefetch, useModalPrefetch);
	capabilityRegistry.provide(capabilities.workflowDocument, useWorkflowDocument);
	capabilityRegistry.provide(capabilities.projectPermissions, projectPermissions);
	capabilityRegistry.provide(capabilities.workflowMcpAccessSync, syncWorkflowMcpAccess);
	capabilityRegistry.provide(capabilities.mcpExposeAllOffer, mcpExposeAllOffer);
	capabilityRegistry.provide(capabilities.createSelfHealingChatHandoff, useSelfHealingChatHandoff);
	capabilityRegistry.provide(capabilities.projectContext, projectContext);
	capabilityRegistry.provide(capabilities.resourceEditors, resourceEditors);
	capabilityRegistry.provide(capabilities.environmentsSettings, environmentsSettings);
	capabilityRegistry.provide(capabilities.tagNames, tagNames);
	capabilityRegistry.provide(capabilities.typeDescriptions, typeDescriptions);
	capabilityRegistry.provide(capabilities.dataWorker, dataWorker);
	capabilityRegistry.provide(capabilities.createAppAssistantHandoff, useAppAssistantHandoff);
	capabilityRegistry.provide(
		capabilities.createMcpServerAssistantHandoff,
		useMcpServerAssistantHandoff,
	);
	capabilityRegistry.provide(capabilities.createSampleSubworkflow, createSampleSubworkflow);
	capabilityRegistry.provide(capabilities.skillPicker, skillPicker);
	capabilityRegistry.provide(capabilities.collectionPicker, collectionPicker);
	capabilityRegistry.provide(capabilities.knowledgeFileViewer, knowledgeFileViewer);
	capabilityRegistry.provide(capabilities.skillViewer, skillViewer);
	capabilityRegistry.provide(capabilities.appsFeedbackFormUrl, appsFeedbackFormUrl);
	capabilityRegistry.provide(capabilities.customMcpServersEnabled, customMcpServersFlagEnabled);
	capabilityRegistry.provide(capabilities.knowledgeCollectionsEnabled, knowledgeCollectionsEnabled);
	capabilityRegistry.provide(capabilities.assistantUsageAvailable, assistantUsageAvailable);
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	capabilityRegistry.provide(capabilities.mcpDiscoverySettings, mcpDiscoverySettings);
	// EOF Experiment cleanup
	capabilityRegistry.provide(capabilities.mcpPreferencesEntryPoints, mcpPreferencesEntryPoints);
};
