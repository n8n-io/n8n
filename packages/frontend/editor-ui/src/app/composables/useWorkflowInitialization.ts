import { ref, computed } from 'vue';
import { type RouteRecordNameGeneric, useRoute, useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import {
	deepCopy,
	safeParseWorkflowStructure,
	WorkflowStructureValidationError,
} from 'n8n-workflow';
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
import { useNodeHelpers } from '@/app/composables/useNodeHelpers';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useCredentialTypesLoad } from '@/features/credentials/composables/useCredentialTypesLoad';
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
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { IWorkflowDb } from '@/Interface';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
	disposeWorkflowDocumentStore,
	deriveHomeProject,
	type WorkflowDocumentStore,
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
	const { applyExecutionData } = useExecutionDebugging();
	const nodeHelpers = useNodeHelpers();

	const isLoading = ref(true);
	const initializedWorkflowId = ref<string | undefined>();
	let latestInitializationRun = 0;
	let pendingBackgroundLoads: ((sendAfter?: Promise<unknown>) => Promise<void>) | undefined;

	const { fetchParentFolder } = useParentFolder();

	function disposeWorkflowDocument(workflowDocumentStore: WorkflowDocumentStore) {
		disposeNDVStore(useNDVStore(workflowDocumentStore.documentId));
		disposeWorkflowDocumentStore(workflowDocumentStore);
	}

	function disposeCurrentWorkflowDocumentStore() {
		const workflowDocumentStore = currentWorkflowDocumentStore.value;

		if (workflowDocumentStore) {
			disposeWorkflowDocument(workflowDocumentStore);
		}

		currentWorkflowDocumentStore.value = null;
	}

	const isNewWorkflowRoute = computed(() => route.query.new === 'true');
	const isDemoRoute = computed(() => DEMO_ROUTES.includes(route.name));
	const isTemplateRoute = computed(() => route.name === VIEWS.TEMPLATE_IMPORT);
	const isOnboardingRoute = computed(() => route.name === VIEWS.WORKFLOW_ONBOARDING);
	const isDebugRoute = computed(() => route.name === VIEWS.EXECUTION_DEBUG);

	/** `sendAfter` delays the request. The store knows immediately that the credentials load. */
	async function loadCredentials(sendAfter?: Promise<unknown>) {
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

		await credentialsStore.fetchUsableCredentials(options, sendAfter);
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

	/**
	 * Handle debug mode route (VIEWS.EXECUTION_DEBUG)
	 * Loads execution data for debugging
	 */
	async function handleDebugModeRoute() {
		if (!isDebugRoute.value) return;

		documentTitle.setDocumentTitle(currentWorkflowDocumentStore.value?.name ?? '', 'DEBUG');

		const executionStateStore = useWorkflowExecutionStateStore(
			createWorkflowDocumentId(workflowId.value),
		);
		if (!executionStateStore.isInDebugMode) {
			const executionId = route.params.executionId;
			if (typeof executionId === 'string') {
				await applyExecutionData(executionId);
				executionStateStore.setIsInDebugMode(true);
			}
		}
	}

	/** Applies the credentials to a workflow that opened before they loaded. */
	async function applyCredentialsAfterLoad(documentStore: WorkflowDocumentStore) {
		const areLoaded = await credentialsStore.waitForUsableCredentials();
		if (currentWorkflowDocumentStore.value !== documentStore) return;

		// After a failure, the store has the credentials of another page: do not match with those.
		for (const node of areLoaded ? documentStore.allNodes : []) {
			if (!node.credentials) continue;
			const matched = { ...node, credentials: deepCopy(node.credentials) };
			nodeHelpers.matchCredentials(matched);
			documentStore.updateNodeById(node.id, { credentials: matched.credentials });
		}
		// The checks skip the selected credentials during the load.
		nodeHelpers.updateNodesCredentialsIssues();
	}

	async function showLoadErrors(loads: Array<Promise<unknown>>) {
		try {
			await Promise.all(loads);
		} catch (error) {
			toast.showError(error, i18n.baseText('nodeView.showError.mounted1.title'), {
				message: i18n.baseText('nodeView.showError.mounted1.message') + ':',
			});
		}
	}

	/**
	 * Resolves when the canvas can render. The other data loads in the background,
	 * after the workflow, so that these requests do not slow down the workflow request.
	 */
	async function initializeData() {
		// Joins the node types load that startup began, so the canvas sends no second request.
		// A new instance on each call retries a load that failed.
		const requiredLoads: Array<Promise<unknown>> = [useNodeTypesLoad().whenLoaded()];

		if (settingsStore.isPreviewMode && isDemoRoute.value) {
			// important to load community nodes to render them correctly
			requiredLoads.push(nodeTypesStore.fetchCommunityNodePreviews());
			return await showLoadErrors(requiredLoads);
		}

		requiredLoads.push(useCredentialTypesLoad().whenLoaded());
		// Only the nodes search panel needs the community node previews.
		void nodeTypesStore.loadCommunityNodePreviewsIfNotLoaded();

		// A new or imported workflow assigns default credentials to its nodes, so it needs them first.
		const needsCredentialsFirst =
			!workflowId.value ||
			isNewWorkflowRoute.value ||
			isDemoRoute.value ||
			isTemplateRoute.value ||
			isDebugRoute.value;
		if (needsCredentialsFirst) requiredLoads.push(loadCredentials());

		pendingBackgroundLoads = async (sendAfter) => {
			const loads: Array<Promise<unknown>> = [];
			if (!needsCredentialsFirst) loads.push(loadCredentials(sendAfter));
			await sendAfter;
			// Only telemetry reads the list, and the workflow list page already loads it.
			if (workflowsListStore.activeWorkflows.length === 0) {
				loads.push(workflowsListStore.fetchActiveWorkflows());
			}
			if (settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables]) {
				loads.push(environmentsStore.fetchAllVariables());
			}
			await showLoadErrors(loads);
		};
		if (needsCredentialsFirst) startBackgroundLoads();

		await showLoadErrors(requiredLoads);
	}

	function startBackgroundLoads(sendAfter?: Promise<unknown>) {
		const load = pendingBackgroundLoads;
		pendingBackgroundLoads = undefined;
		void load?.(sendAfter);
	}

	async function openWorkflow(
		data: IWorkflowDb,
		isSaved?: boolean,
		isSuperseded: () => boolean = () => false,
	) {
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
			const initialization = initializeWorkspace(data, isSaved);
			// The canvas waits for the version details, so no large request competes with that one.
			startBackgroundLoads(initialization.catch(() => {}));
			const { workflowDocumentStore } = await initialization;
			if (isSuperseded()) {
				if (workflowDocumentStore.workflowId !== workflowId.value) {
					disposeWorkflowDocument(workflowDocumentStore);
				}
				return;
			}
			currentWorkflowDocumentStore.value = workflowDocumentStore;
			if (credentialsStore.isWaitingForUsableCredentials) {
				void applyCredentialsAfterLoad(workflowDocumentStore);
			}
		} catch (error) {
			if (isSuperseded()) return;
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

	async function initializeWorkspaceForNewWorkflow(isSuperseded: () => boolean = () => false) {
		// Capture the outgoing workflow id before disposal nulls the current document
		// store, so teardown targets the workflow being left (not the route's next one).
		const outgoingWorkflowId = currentWorkflowDocumentStore.value?.workflowId;
		disposeCurrentWorkflowDocumentStore();
		resetWorkspace(outgoingWorkflowId);

		const parentFolderId = route.query.parentFolderId as string | undefined;

		workflowsStore.setWorkflowId(workflowId.value);

		const newWorkflowId = workflowId.value;
		const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(newWorkflowId));
		currentWorkflowDocumentStore.value = workflowDocumentStore;

		// Sync document store name → list cache (mirrors initializeWorkflowDocument)
		workflowDocumentStore.onNameChange(({ payload }) => {
			workflowsListStore.updateWorkflowInCache(newWorkflowId, { name: payload.name });
		});

		const workflowData = await workflowsApi.getNewWorkflowData(
			rootStore.restApiContext,
			undefined,
			projectsStore.currentProjectId,
			parentFolderId,
		);
		if (isSuperseded()) return;
		workflowDocumentStore.setName(workflowData.name);
		documentTitle.setDocumentTitle(workflowData.name, 'IDLE');

		await projectsStore.refreshCurrentProject();
		if (isSuperseded()) return;

		const { currentProject, personalProject } = projectsStore;
		// Must read the project after the refresh: a `?projectId=` deep link isn't fetched
		// into the store until then, so an earlier read stamps personal as the owner.
		workflowDocumentStore.setHomeProject(currentProject ?? personalProject ?? null);
		workflowDocumentStore.setScopes(currentProject?.scopes ?? personalProject?.scopes ?? []);

		const parentFolder = await fetchParentFolder(parentFolderId);
		if (isSuperseded()) return;
		workflowDocumentStore.setParentFolder(parentFolder);
		workflowDocumentStore.setHydrated(true);

		uiStore.nodeViewInitialized = true;
		initializedWorkflowId.value = newWorkflowId;

		fitView();
	}

	async function initializeWorkspaceForExistingWorkflow(
		id: string,
		isSuperseded: () => boolean = () => false,
	) {
		try {
			// Before the load: a route change resets the project navigation.
			if (hasNewWorkflowQuery(route.query)) {
				await router.replace({
					name: route.name,
					params: route.params,
					query: withoutNewWorkflowQuery(route.query),
				});
			}

			const workflowData = await workflowsListStore.fetchWorkflow(id, { usePrefetched: true });
			if (isSuperseded()) return;

			await openWorkflow(workflowData, undefined, isSuperseded);
			if (isSuperseded()) return;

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

			// The canvas does not wait for the project: only the navigation shows it.
			void projectsStore
				.setProjectNavActiveIdByWorkflowHomeProject(
					workflowData.homeProject,
					workflowData.sharedWithProjects,
				)
				.catch((error: unknown) => {
					console.error('Failed to load the home project of the workflow', error);
				});
			void workflowsStore.fetchLastSuccessfulExecution();
		} catch (error) {
			if (isSuperseded()) return;
			if (options.onLoadError) {
				options.onLoadError(error, id);
				return;
			}
			if ((error as { httpStatusCode?: number }).httpStatusCode === 404) {
				return await router.replace({
					name: VIEWS.ENTITY_NOT_FOUND,
					params: { entityType: 'workflow' },
				});
			}
			if ((error as { httpStatusCode?: number }).httpStatusCode === 403) {
				return await router.replace({
					name: VIEWS.ENTITY_UNAUTHORIZED,
					params: { entityType: 'workflow' },
				});
			}

			toast.showError(error, i18n.baseText('openWorkflow.workflowNotFoundError'));
			void router.push({
				name: VIEWS.NEW_WORKFLOW,
			});
		} finally {
			if (!isSuperseded()) {
				uiStore.nodeViewInitialized = true;
				initializedWorkflowId.value = workflowId.value;
			}
		}
	}

	async function initializeWorkflow(force = false): Promise<boolean> {
		// Handle blank redirect (used by template import to prevent double initialization)
		// The flag is set by openWorkflowTemplate before navigation. We clear it here
		// when detected, ensuring WorkflowLayout doesn't interfere with template import.
		if (uiStore.isBlankRedirect) {
			latestInitializationRun++;
			uiStore.isBlankRedirect = false;
			isLoading.value = false;
			return true;
		}

		// Handle template import route first - this has its own navigation flow
		// Must be checked before workflowId since template routes use route.params.id, not name
		const handledTemplate = await handleTemplateImportRoute();
		if (handledTemplate) {
			isLoading.value = false;
			return true;
		}

		// Skip if no workflowId (shouldn't happen for non-template routes in WorkflowLayout)
		if (!workflowId.value) {
			isLoading.value = false;
			return true;
		}

		const isAlreadyInitialized =
			!force && initializedWorkflowId.value && initializedWorkflowId.value === workflowId.value;

		if (isAlreadyInitialized) {
			// Still need to handle debug mode when navigating to debug route
			// even if the workflow is already initialized (e.g., from executions tab)
			await handleDebugModeRoute();
			isLoading.value = false;
			return true;
		}

		const run = ++latestInitializationRun;
		const isSuperseded = () => run !== latestInitializationRun;

		isLoading.value = true;

		try {
			historyStore.reset();

			if (isDemoRoute.value) {
				await initializeWorkspaceForNewWorkflow(isSuperseded);
				return !isSuperseded();
			}

			if (isNewWorkflowRoute.value) {
				const exists = await workflowsListStore.checkWorkflowExists(workflowId.value);
				if (isSuperseded()) return false;
				if (!exists && route.meta?.nodeView === true) {
					await initializeWorkspaceForNewWorkflow(isSuperseded);
					return !isSuperseded();
				}
			}

			await initializeWorkspaceForExistingWorkflow(workflowId.value, isSuperseded);
			if (isSuperseded()) return false;

			// Handle debug mode after workflow is loaded
			await handleDebugModeRoute();
			return !isSuperseded();
		} finally {
			startBackgroundLoads();
			if (!isSuperseded()) isLoading.value = false;
		}
	}

	function cleanup() {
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
