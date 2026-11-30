import { ref, computed, getCurrentScope, onScopeDispose, watch } from 'vue';
import { type RouteRecordNameGeneric, useRoute, useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { safeParseWorkflowStructure, WorkflowStructureValidationError } from 'n8n-workflow';
import { useToast } from '@n8n/composables/useToast';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { useExternalHooks } from '@/app/composables/useExternalHooks';
import { useCanvasOperations } from '@/app/composables/useCanvasOperations';
import { useParentFolder } from '@/features/core/folders/composables/useParentFolder';
import * as workflowsApi from '@/app/api/workflows';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useEnvironmentsStore } from '@/features/settings/environments.ee/environments.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useHistoryStore } from '@/app/stores/history.store';
import { useBuilderStore } from '@/features/ai/assistant/builder.store';
import { useAITemplatesStarterCollectionStore } from '@/experiments/aiTemplatesStarterCollection/stores/aiTemplatesStarterCollection.store';
import { useReadyToRunWorkflowsStore } from '@/experiments/readyToRunWorkflows/stores/readyToRunWorkflows.store';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useExecutionDebugging } from '@/features/execution/executions/composables/useExecutionDebugging';
import { getSampleWorkflowByTemplateId } from '@/features/workflows/templates/utils/workflowSamples';
import { EnterpriseEditionFeature, VIEWS } from '@/app/constants';
import type { IWorkflowDb } from '@/Interface';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
	disposeWorkflowDocumentStore,
	deriveHomeProject,
} from '@/app/stores/workflowDocument.store';
import { useNDVStore, disposeNDVStore } from '@/features/ndv/shared/ndv.store';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { injectStrict } from '@/app/utils/injectStrict';
import { useWorkflowId } from '@/app/composables/useWorkflowId';
import { hasNewWorkflowQuery, withoutNewWorkflowQuery } from '@/app/utils/workflowUtils';

export function useWorkflowInitialization(
	options: {
		/** Shows a failed workflow load in place. Without it, the app opens an error page. */
		onLoadError?: (error: unknown, workflowId: string) => void;
	} = {},
) {
	const route = useRoute();
	const router = useRouter();
	const i18n = useI18n();
	const toast = useToast();
	const documentTitle = useDocumentTitle();
	const externalHooks = useExternalHooks();

	const rootStore = useRootStore();
	const workflowsStore = useWorkflowsStore();
	const workflowsListStore = useWorkflowsListStore();
	const uiStore = useUIStore();
	const nodeTypesStore = useNodeTypesStore();
	const credentialsStore = useCredentialsStore();
	const environmentsStore = useEnvironmentsStore();
	const settingsStore = useSettingsStore();
	const projectsStore = useProjectsStore();
	const historyStore = useHistoryStore();
	const builderStore = useBuilderStore();
	const aiTemplatesStarterCollectionStore = useAITemplatesStarterCollectionStore();
	const readyToRunWorkflowsStore = useReadyToRunWorkflowsStore();
	const telemetry = useTelemetry();
	const workflowId = useWorkflowId();
	const currentWorkflowDocumentStore = injectStrict(WorkflowDocumentStoreKey);

	const DEMO_ROUTES: RouteRecordNameGeneric[] = [VIEWS.DEMO, VIEWS.DEMO_DIFF];

	const {
		resetWorkspace,
		initializeWorkspace,
		fitView,
		openWorkflowTemplate,
		openWorkflowTemplateFromJSON,
	} = useCanvasOperations();
	const { applyExecutionData, invalidatePendingExecutionData } = useExecutionDebugging();

	const isLoading = ref(true);
	const initializedWorkflowId = ref<string | undefined>();

	const { fetchParentFolder } = useParentFolder();

	function disposeCurrentWorkflowDocumentStore() {
		const workflowDocumentStore = currentWorkflowDocumentStore.value;

		if (workflowDocumentStore) {
			disposeNDVStore(useNDVStore(workflowDocumentStore.documentId));
			disposeWorkflowDocumentStore(workflowDocumentStore);
		}

		currentWorkflowDocumentStore.value = null;
	}

	const isNewWorkflowRoute = computed(() => route.query.new === 'true');
	const isDemoRoute = computed(() => DEMO_ROUTES.includes(route.name));
	const isTemplateRoute = computed(() => route.name === VIEWS.TEMPLATE_IMPORT);
	const isOnboardingRoute = computed(() => route.name === VIEWS.WORKFLOW_ONBOARDING);
	const isDebugRoute = computed(() => route.name === VIEWS.EXECUTION_DEBUG);

	async function loadCredentials() {
		let options: { workflowId: string } | { projectId: string };

		if (workflowId.value && !isNewWorkflowRoute.value) {
			options = { workflowId: workflowId.value };
		} else {
			const queryParam =
				typeof route.query?.projectId === 'string' ? route.query?.projectId : undefined;
			const projectId = queryParam ?? projectsStore.personalProject?.id;
			if (projectId === undefined) {
				throw new Error(
					'Could not find projectId in the query nor could I find the personal project in the project store',
				);
			}

			options = { projectId };
		}

		await credentialsStore.fetchUsableCredentials(options);
	}

	/**
	 * Handle template import route (VIEWS.TEMPLATE_IMPORT)
	 * Returns true if template was handled, false otherwise
	 */
	async function handleTemplateImportRoute(): Promise<boolean> {
		if (!isTemplateRoute.value) return false;

		const templateId = route.params.id;
		if (!templateId) return false;

		disposeCurrentWorkflowDocumentStore();

		// Load credentials and credential types for template import
		try {
			await Promise.all([loadCredentials(), credentialsStore.fetchCredentialTypes(true)]);
		} catch (error) {
			toast.showError(error, i18n.baseText('nodeView.showError.mounted1.title'), {
				message: i18n.baseText('nodeView.showError.mounted1.message') + ':',
			});
		}

		const loadWorkflowFromJSON = route.query.fromJson === 'true';

		if (loadWorkflowFromJSON) {
			const workflow = getSampleWorkflowByTemplateId(templateId.toString());
			if (!workflow) {
				toast.showError(
					new Error(i18n.baseText('nodeView.couldntLoadWorkflow.invalidWorkflowObject')),
					i18n.baseText('nodeView.couldntImportWorkflow'),
				);
				await router.replace({ name: VIEWS.NEW_WORKFLOW });
				return true;
			}

			const templateValidation = safeParseWorkflowStructure({
				nodes: workflow.nodes,
				connections: workflow.connections,
			});

			if (!templateValidation.success) {
				toast.showError(
					new WorkflowStructureValidationError(templateValidation.issues),
					i18n.baseText('nodeView.showError.openWorkflow.title'),
					{ message: i18n.baseText('openWorkflow.workflowDataInvalidError') },
				);
				return true;
			}

			await openWorkflowTemplateFromJSON(workflow);
		} else {
			await openWorkflowTemplate(templateId.toString());
		}

		// Create document store for template workflow (empty tags initially)
		// The workflow ID was set during the template import
		const currentWorkflowId = workflowId.value;
		if (currentWorkflowId) {
			const workflowDocumentId = createWorkflowDocumentId(currentWorkflowId);
			const workflowDocumentStore = useWorkflowDocumentStore(workflowDocumentId);
			currentWorkflowDocumentStore.value = workflowDocumentStore;
			documentTitle.setDocumentTitle(workflowDocumentStore.name, 'IDLE');

			// The header derives every permission from the document store scopes.
			// Without them, the first save turns the whole header read-only
			// (Publish and Save hidden, actions menu disabled).
			try {
				await projectsStore.refreshCurrentProject();
			} catch (error) {
				// A stale project is recoverable; a rejection here would leave the
				// route handler's caller with isLoading stuck on the loading view.
				console.error('Failed to refresh current project during template import', { error });
			}

			// Navigation during the refresh can dispose or replace the store.
			// Only stamp the store this import created.
			if (currentWorkflowDocumentStore.value === workflowDocumentStore) {
				const { currentProject, personalProject } = projectsStore;
				workflowDocumentStore.setHomeProject(currentProject ?? personalProject ?? null);
				workflowDocumentStore.setScopes(currentProject?.scopes ?? personalProject?.scopes ?? []);
			}
		}

		return true;
	}

	let debugRouteInvocationId = 0;

	function getRouteWorkflowId(): string | undefined {
		const rawWorkflowId = route.params.workflowId;
		return Array.isArray(rawWorkflowId) ? rawWorkflowId[0] : rawWorkflowId;
	}

	function getDebugRouteKey(): string | null {
		if (!isDebugRoute.value) {
			return null;
		}
		const rawExecutionId = route.params.executionId;
		const routeExecutionId = Array.isArray(rawExecutionId) ? rawExecutionId[0] : rawExecutionId;
		return `${getRouteWorkflowId() ?? ''}:${routeExecutionId ?? ''}`;
	}

	function invalidatePendingDebugRoute() {
		debugRouteInvocationId++;
		invalidatePendingExecutionData();
	}

	if (getCurrentScope()) {
		watch(
			getDebugRouteKey,
			(newKey, oldKey) => {
				if (oldKey !== null && newKey !== oldKey) {
					invalidatePendingDebugRoute();
				}
			},
			{ flush: 'sync' },
		);
		onScopeDispose(invalidatePendingDebugRoute);
	}

	/**
	 * Handle debug mode route (VIEWS.EXECUTION_DEBUG)
	 * Loads execution data for debugging
	 */
	async function handleDebugModeRoute() {
		if (!isDebugRoute.value || !currentWorkflowDocumentStore.value) return;

		const targetWorkflowId = workflowId.value;
		const routeWorkflowId = getRouteWorkflowId();
		if (
			!targetWorkflowId ||
			currentWorkflowDocumentStore.value.workflowId !== targetWorkflowId ||
			(routeWorkflowId !== undefined && routeWorkflowId !== targetWorkflowId)
		) {
			return;
		}

		const invocationId = ++debugRouteInvocationId;
		const executionStateStore = useWorkflowExecutionStateStore(
			createWorkflowDocumentId(targetWorkflowId),
		);
		if (!executionStateStore.isInDebugMode) {
			const executionId = route.params.executionId;
			if (typeof executionId === 'string') {
				await applyExecutionData(executionId);
				// applyExecutionData redirects back to preview when editing is blocked,
				// or aborts if navigation swapped the active workflow or superseded this call.
				const currentRouteWorkflowId = getRouteWorkflowId();
				if (
					invocationId !== debugRouteInvocationId ||
					route.name !== VIEWS.EXECUTION_DEBUG ||
					route.params.executionId !== executionId ||
					workflowId.value !== targetWorkflowId ||
					currentWorkflowDocumentStore.value?.workflowId !== targetWorkflowId ||
					(currentRouteWorkflowId !== undefined && currentRouteWorkflowId !== targetWorkflowId)
				) {
					return;
				}
				executionStateStore.setIsInDebugMode(true);
			}
		}

		documentTitle.setDocumentTitle(currentWorkflowDocumentStore.value?.name ?? '', 'DEBUG');
	}

	async function initializeData() {
		const isPreviewPage = settingsStore.isPreviewMode && isDemoRoute.value;
		const loadPromises = (() => {
			if (isPreviewPage) return [];

			const promises: Array<Promise<unknown>> = [
				workflowsListStore.fetchActiveWorkflows(),
				credentialsStore.fetchCredentialTypes(true),
				loadCredentials(),
			];

			if (settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables]) {
				promises.push(environmentsStore.fetchAllVariables());
			}

			return promises;
		})();

		// Joins the node types load that startup began, so the canvas sends no second request.
		// A new instance on each call retries a load that failed.
		loadPromises.push(useNodeTypesLoad().whenLoaded());

		try {
			// important to load community nodes to render them correctly
			if (isPreviewPage) {
				loadPromises.push(nodeTypesStore.fetchCommunityNodePreviews());
			} else {
				//We don't need to await this as community node previews are not critical and needed only in nodes search panel
				void nodeTypesStore.fetchCommunityNodePreviews();
			}
			await Promise.all(loadPromises);
		} catch (error) {
			toast.showError(error, i18n.baseText('nodeView.showError.mounted1.title'), {
				message: i18n.baseText('nodeView.showError.mounted1.message') + ':',
			});
		}
	}

	async function openWorkflow(data: IWorkflowDb) {
		invalidatePendingDebugRoute();
		const validationResult = safeParseWorkflowStructure({
			nodes: data.nodes,
			connections: data.connections,
		});

		if (!validationResult.success) {
			toast.showError(
				new WorkflowStructureValidationError(validationResult.issues),
				i18n.baseText('nodeView.showError.openWorkflow.title'),
				{ message: i18n.baseText('openWorkflow.workflowDataInvalidError') },
			);
		}

		// Capture the outgoing workflow id before disposal nulls the current document
		// store, so teardown targets the workflow being left (not the route's next one).
		const outgoingWorkflowId = currentWorkflowDocumentStore.value?.workflowId;
		disposeCurrentWorkflowDocumentStore();
		resetWorkspace(outgoingWorkflowId);

		if (builderStore.streaming) {
			documentTitle.setDocumentTitle(data.name, 'AI_BUILDING');
		} else {
			documentTitle.setDocumentTitle(data.name, 'IDLE');
		}

		try {
			const { workflowDocumentStore } = await initializeWorkspace(data);
			currentWorkflowDocumentStore.value = workflowDocumentStore;
		} catch (error) {
			// Using error instead of warn so that unexpected errors are captured by Sentry
			console.error('Failed to initialize workspace for workflow', {
				workflowId: data.id,
				error,
			});
			toast.showError(error, i18n.baseText('nodeView.showError.openWorkflow.title'));

			// Set up a minimal document store so the UI stays functional
			workflowsStore.setWorkflowId(data.id);
			const workflowDocumentId = createWorkflowDocumentId(data.id);
			currentWorkflowDocumentStore.value = useWorkflowDocumentStore(workflowDocumentId);
			currentWorkflowDocumentStore.value.setName(data.name);
			currentWorkflowDocumentStore.value.setHomeProject(deriveHomeProject(data));
			currentWorkflowDocumentStore.value.setScopes(data.scopes ?? []);
			return;
		}

		void externalHooks.run('workflow.open', {
			workflowId: data.id,
			workflowName: data.name,
		});

		fitView();
	}

	async function initializeWorkspaceForNewWorkflow() {
		// Capture the outgoing workflow id before disposal nulls the current document
		// store, so teardown targets the workflow being left (not the route's next one).
		const outgoingWorkflowId = currentWorkflowDocumentStore.value?.workflowId;
		disposeCurrentWorkflowDocumentStore();
		resetWorkspace(outgoingWorkflowId);

		const parentFolderId = route.query.parentFolderId as string | undefined;

		workflowsStore.setWorkflowId(workflowId.value);

		const workflowDocumentId = createWorkflowDocumentId(workflowId.value);
		currentWorkflowDocumentStore.value = useWorkflowDocumentStore(workflowDocumentId);

		// Sync document store name → list cache (mirrors initializeWorkflowDocument)
		currentWorkflowDocumentStore.value.onNameChange(({ payload }) => {
			workflowsListStore.updateWorkflowInCache(workflowId.value, { name: payload.name });
		});

		const workflowData = await workflowsApi.getNewWorkflowData(
			rootStore.restApiContext,
			undefined,
			projectsStore.currentProjectId,
			parentFolderId,
		);
		currentWorkflowDocumentStore.value.setName(workflowData.name);
		documentTitle.setDocumentTitle(workflowData.name, 'IDLE');

		await projectsStore.refreshCurrentProject();

		const { currentProject, personalProject } = projectsStore;
		// Must read the project after the refresh: a `?projectId=` deep link isn't fetched
		// into the store until then, so an earlier read stamps personal as the owner.
		currentWorkflowDocumentStore.value.setHomeProject(currentProject ?? personalProject ?? null);
		currentWorkflowDocumentStore.value.setScopes(
			currentProject?.scopes ?? personalProject?.scopes ?? [],
		);

		const parentFolder = await fetchParentFolder(parentFolderId);
		currentWorkflowDocumentStore.value?.setParentFolder(parentFolder);
		currentWorkflowDocumentStore.value.setHydrated(true);

		uiStore.nodeViewInitialized = true;
		initializedWorkflowId.value = workflowId.value;

		fitView();
	}

	async function initializeWorkspaceForExistingWorkflow(id: string): Promise<boolean> {
		try {
			// Before the load: a route change resets the project navigation.
			if (hasNewWorkflowQuery(route.query)) {
				await router.replace({
					name: route.name,
					params: route.params,
					query: withoutNewWorkflowQuery(route.query),
				});
			}

			const workflowData = await workflowsListStore.fetchWorkflow(id);

			await openWorkflow(workflowData);

			// Track telemetry for onboarding and experiment workflows
			if (workflowData.meta?.onboardingId) {
				telemetry.track(
					`User opened workflow from onboarding template with ID ${workflowData.meta.onboardingId}`,
					{ workflow_id: id },
				);
			}

			if (workflowData.meta?.templateId?.startsWith('035_template_onboarding')) {
				aiTemplatesStarterCollectionStore.trackUserOpenedWorkflow(
					workflowData.meta.templateId.split('-').pop() ?? '',
				);
			}

			if (workflowData.meta?.templateId?.startsWith('37_onboarding_experiments_batch_aug11')) {
				readyToRunWorkflowsStore.trackOpenWorkflow(
					workflowData.meta.templateId.split('-').pop() ?? '',
				);
			}

			await projectsStore.setProjectNavActiveIdByWorkflowHomeProject(
				workflowData.homeProject,
				workflowData.sharedWithProjects,
			);
			void workflowsStore.fetchLastSuccessfulExecution();
			return true;
		} catch (error) {
			if (options.onLoadError) {
				options.onLoadError(error, id);
				return false;
			}
			if ((error as { httpStatusCode?: number }).httpStatusCode === 404) {
				await router.replace({
					name: VIEWS.ENTITY_NOT_FOUND,
					params: { entityType: 'workflow' },
				});
				return false;
			}
			if ((error as { httpStatusCode?: number }).httpStatusCode === 403) {
				await router.replace({
					name: VIEWS.ENTITY_UNAUTHORIZED,
					params: { entityType: 'workflow' },
				});
				return false;
			}

			toast.showError(error, i18n.baseText('openWorkflow.workflowNotFoundError'));
			void router.push({
				name: VIEWS.NEW_WORKFLOW,
			});
			return false;
		} finally {
			uiStore.nodeViewInitialized = true;
			initializedWorkflowId.value = workflowId.value;
		}
	}

	async function initializeWorkflow(force = false) {
		invalidatePendingDebugRoute();

		// Handle blank redirect (used by template import to prevent double initialization)
		// The flag is set by openWorkflowTemplate before navigation. We clear it here
		// when detected, ensuring WorkflowLayout doesn't interfere with template import.
		if (uiStore.isBlankRedirect) {
			uiStore.isBlankRedirect = false;
			isLoading.value = false;
			return;
		}

		// Handle template import route first - this has its own navigation flow
		// Must be checked before workflowId since template routes use route.params.id, not name
		const handledTemplate = await handleTemplateImportRoute();
		if (handledTemplate) {
			isLoading.value = false;
			return;
		}

		// Skip if no workflowId (shouldn't happen for non-template routes in WorkflowLayout)
		if (!workflowId.value) {
			isLoading.value = false;
			return;
		}

		const isAlreadyInitialized =
			!force && initializedWorkflowId.value && initializedWorkflowId.value === workflowId.value;

		if (isAlreadyInitialized) {
			// Still need to handle debug mode when navigating to debug route
			// even if the workflow is already initialized (e.g., from executions tab)
			await handleDebugModeRoute();
			isLoading.value = false;
			return;
		}

		isLoading.value = true;

		try {
			historyStore.reset();

			if (isDemoRoute.value) {
				await initializeWorkspaceForNewWorkflow();
				return;
			}

			if (isNewWorkflowRoute.value) {
				const exists = await workflowsListStore.checkWorkflowExists(workflowId.value);
				if (!exists && route.meta?.nodeView === true) {
					await initializeWorkspaceForNewWorkflow();
					return;
				}
			}

			const initialized = await initializeWorkspaceForExistingWorkflow(workflowId.value);

			// Handle debug mode after workflow is loaded
			if (initialized) {
				await handleDebugModeRoute();
			}
		} finally {
			isLoading.value = false;
		}
	}

	function cleanup() {
		invalidatePendingDebugRoute();
		// Capture the outgoing workflow id before disposal nulls the current document
		// store, so teardown targets the workflow being left (not the route's next one).
		const outgoingWorkflowId = currentWorkflowDocumentStore.value?.workflowId;
		disposeCurrentWorkflowDocumentStore();
		resetWorkspace(outgoingWorkflowId);
		uiStore.nodeViewInitialized = false;
	}

	return {
		isLoading,
		initializedWorkflowId,
		workflowId,
		currentWorkflowDocumentStore,
		isNewWorkflowRoute,
		isDemoRoute,
		isTemplateRoute,
		isOnboardingRoute,
		isDebugRoute,
		loadCredentials,
		initializeData,
		openWorkflow,
		initializeWorkspaceForNewWorkflow,
		initializeWorkspaceForExistingWorkflow,
		handleTemplateImportRoute,
		handleDebugModeRoute,
		initializeWorkflow,
		cleanup,
	};
}
