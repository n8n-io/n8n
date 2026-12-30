import type { WorkflowExecutionBlockCause, WorkflowExecutionBlockCounts } from '@n8n/api-types';
import { DEFAULT_WORKFLOW_PAGE_SIZE } from '@/app/constants';
import { TIME } from '@/app/constants/durations';
import { STORES } from '@n8n/stores';
import type { IWorkflowDb, IWorkflowsMap, WorkflowListResource } from '@/Interface';
import { defineStore } from 'pinia';
import { deepCopy } from 'n8n-workflow';
import { useRootStore } from '@n8n/stores/useRootStore';
import * as workflowsApi from '@/app/api/workflows';
import { makeRestApiRequest, type WorkflowHistory } from '@n8n/rest-api-client';
import { computed, ref } from 'vue';
import { isPresent } from '@/app/utils/typesUtils';
import { useFavoritesStore } from '@/app/stores/favorites.store';

export type WorkflowListFilters = {
	query?: string;
	tags?: string[];
	active?: boolean;
	isArchived?: boolean;
	parentFolderId?: string;
	availableInMCP?: boolean;
	triggerNodeTypes?: string[];
	executionBlockedBy?: WorkflowExecutionBlockCause[];
};

const ALL_PROJECTS_KEY = '__all_projects__';
const PREFETCHED_WORKFLOW_MAX_AGE = 30 * TIME.SECOND;

export const useWorkflowsListStore = defineStore(STORES.WORKFLOWS_LIST, () => {
	const rootStore = useRootStore();

	// State
	const totalWorkflowCount = ref(0);
	/** The listed workflows that each selected "Won't execute" cause matches. */
	const executionBlockedCounts = ref<WorkflowExecutionBlockCounts | undefined>();
	const workflowsById = ref<Record<string, IWorkflowDb>>({});
	const activeWorkflows = ref<string[]>([]);
	let prefetchedWorkflow: { id: string; load: Promise<IWorkflowDb>; startedAt: number } | undefined;
	// Set once fetchAllWorkflows resolves — distinguishes "no workflows" from "not fetched yet"
	const allWorkflowsFetched = ref(false);
	const allWorkflowsFetchedByProjectKey = ref<Record<string, true>>({});

	// Computed
	const allWorkflows = computed(() =>
		Object.values(workflowsById.value).sort((a, b) => a.name.localeCompare(b.name)),
	);

	// Methods - Getters
	// Returns undefined for a workflow that was never paged into the cache.
	function getWorkflowById(id: string): IWorkflowDb | undefined {
		return workflowsById.value[id];
	}

	// Methods - Cache Management
	function setWorkflows(workflows: IWorkflowDb[]) {
		workflowsById.value = workflows.reduce<IWorkflowsMap>((acc, workflow: IWorkflowDb) => {
			if (workflow.id) {
				acc[workflow.id] = workflow;
			}
			return acc;
		}, {});
	}

	function addWorkflow(workflow: IWorkflowDb) {
		workflowsById.value = {
			...workflowsById.value,
			[workflow.id]: {
				...workflowsById.value[workflow.id],
				...deepCopy(workflow),
			},
		};
	}

	function removeWorkflow(id: string) {
		const { [id]: _, ...workflows } = workflowsById.value;
		workflowsById.value = workflows;
	}

	function updateWorkflowInCache(id: string, updates: Partial<IWorkflowDb>) {
		if (workflowsById.value[id]) {
			workflowsById.value[id] = {
				...workflowsById.value[id],
				...updates,
			};
		}
	}

	function getAllWorkflowsFetchedKey(projectId?: string) {
		return projectId ?? ALL_PROJECTS_KEY;
	}

	function markAllWorkflowsFetched(projectId?: string) {
		allWorkflowsFetchedByProjectKey.value = {
			...allWorkflowsFetchedByProjectKey.value,
			[getAllWorkflowsFetchedKey(projectId)]: true,
		};
	}

	function hasFetchedAllWorkflows(projectId?: string) {
		return Boolean(allWorkflowsFetchedByProjectKey.value[getAllWorkflowsFetchedKey(projectId)]);
	}

	// Methods - Active Workflows Cache
	function setWorkflowActiveInCache(targetWorkflowId: string, activeVersion: WorkflowHistory) {
		if (activeWorkflows.value.indexOf(targetWorkflowId) === -1) {
			activeWorkflows.value.push(targetWorkflowId);
		}

		const cachedWorkflow = workflowsById.value[targetWorkflowId];
		if (cachedWorkflow) {
			cachedWorkflow.active = true;
			cachedWorkflow.activeVersionId = activeVersion.versionId;
			cachedWorkflow.activeVersion = activeVersion;
		}
	}

	function setWorkflowInactiveInCache(targetWorkflowId: string) {
		const index = activeWorkflows.value.indexOf(targetWorkflowId);
		if (index !== -1) {
			activeWorkflows.value.splice(index, 1);
		}
		const targetWorkflow = workflowsById.value[targetWorkflowId];
		if (targetWorkflow) {
			targetWorkflow.active = false;
			targetWorkflow.activeVersionId = null;
			targetWorkflow.activeVersion = null;
		}
	}

	// Methods - Fetching
	async function fetchWorkflowsPageWithCount(
		projectId?: string,
		page = 1,
		pageSize = DEFAULT_WORKFLOW_PAGE_SIZE,
		sortBy?: string,
		filters: WorkflowListFilters = {},
		includeFolders = false,
		onlySharedWithMe = false,
	): Promise<{ data: WorkflowListResource[]; count: number }> {
		const filter = { ...filters, projectId };
		const options = {
			skip: (page - 1) * pageSize,
			take: pageSize,
			sortBy,
		};

		const response = await workflowsApi.getWorkflowsAndFolders(
			rootStore.restApiContext,
			Object.keys(filter).length ? filter : undefined,
			Object.keys(options).length ? options : undefined,
			includeFolders ? includeFolders : undefined,
			onlySharedWithMe ? onlySharedWithMe : undefined,
		);
		const { count, data } = response;
		totalWorkflowCount.value = count;
		executionBlockedCounts.value = response.executionBlockedCounts;
		// Also set fetched workflows to store
		// When fetching workflows from overview page, they don't have resource property
		// so in order to filter out folders, we need to check if resource is not folder
		data
			.filter((item) => item.resource !== 'folder')
			.forEach((item) => {
				addWorkflow({
					...item,
					nodes: [],
					connections: {},
					versionId: '',
				});
			});
		return { data, count };
	}

	async function fetchWorkflowsPage(
		projectId?: string,
		page = 1,
		pageSize = DEFAULT_WORKFLOW_PAGE_SIZE,
		sortBy?: string,
		filters: WorkflowListFilters = {},
		includeFolders = false,
		onlySharedWithMe = false,
	): Promise<WorkflowListResource[]> {
		const { data } = await fetchWorkflowsPageWithCount(
			projectId,
			page,
			pageSize,
			sortBy,
			filters,
			includeFolders,
			onlySharedWithMe,
		);
		return data;
	}

	// Callable rows can belong to workflows the user cannot read, so they are not
	// added to the workflows cache.
	async function fetchCallableSubworkflowsPage(
		parentWorkflowId: string,
		page = 1,
		pageSize = DEFAULT_WORKFLOW_PAGE_SIZE,
		query?: string,
	) {
		return await workflowsApi.getCallableSubworkflows(rootStore.restApiContext, parentWorkflowId, {
			query,
			skip: (page - 1) * pageSize,
			take: pageSize,
		});
	}

	async function searchWorkflows({
		projectId,
		ids,
		query,
		nodeTypes,
		tags,
		select,
		isArchived,
		triggerNodeTypes,
		excludePersonalProjectsOfOthers,
		options,
	}: {
		projectId?: string;
		ids?: string[];
		query?: string;
		nodeTypes?: string[];
		tags?: string[];
		select?: string[];
		isArchived?: boolean;
		triggerNodeTypes?: string[];
		excludePersonalProjectsOfOthers?: boolean;
		options?: workflowsApi.GetWorkflowsOptions;
	}): Promise<IWorkflowDb[]> {
		if (ids?.length === 0) return [];

		const filter = {
			projectId,
			ids,
			query,
			nodeTypes,
			tags,
			isArchived,
			triggerNodeTypes,
			excludePersonalProjectsOfOthers,
		};

		// Check if filter has meaningful values (not just undefined, null, or empty arrays/strings)
		const hasFilter = Object.values(filter).some(
			(v) => isPresent(v) && (Array.isArray(v) ? v.length > 0 : v !== ''),
		);

		const { data: workflows } = await workflowsApi.getWorkflows(
			rootStore.restApiContext,
			hasFilter ? filter : undefined,
			options,
			select,
		);
		return workflows;
	}

	async function fetchAllWorkflows(projectId?: string): Promise<IWorkflowDb[]> {
		const workflows = await searchWorkflows({ projectId });
		setWorkflows(workflows);
		allWorkflowsFetched.value = true;
		markAllWorkflowsFetched(projectId);
		return workflows;
	}

	/**
	 * Starts the load of a workflow that is about to open, while the editor code loads.
	 * Resolves when the load ends, also when it fails: the editor handles the failure.
	 */
	async function prefetchWorkflow(id: string) {
		if (!hasPrefetchedWorkflow(id)) {
			const load = workflowsApi.getWorkflow(rootStore.restApiContext, id);
			prefetchedWorkflow = { id, load, startedAt: Date.now() };
		}
		await prefetchedWorkflow?.load.catch(() => {});
	}

	function hasPrefetchedWorkflow(id: string) {
		return (
			prefetchedWorkflow?.id === id &&
			Date.now() - prefetchedWorkflow.startedAt < PREFETCHED_WORKFLOW_MAX_AGE
		);
	}

	/** Each prefetch gives its load to one caller only. */
	async function takePrefetchedWorkflow(id: string) {
		const prefetched = hasPrefetchedWorkflow(id) ? prefetchedWorkflow : undefined;
		prefetchedWorkflow = undefined;
		return await (prefetched?.load ?? workflowsApi.getWorkflow(rootStore.restApiContext, id));
	}

	/** `usePrefetched` takes the load that `prefetchWorkflow` started, if there is one. */
	async function fetchWorkflow(
		id: string,
		{ usePrefetched = false }: { usePrefetched?: boolean } = {},
	): Promise<IWorkflowDb> {
		const workflowData = usePrefetched
			? await takePrefetchedWorkflow(id)
			: await workflowsApi.getWorkflow(rootStore.restApiContext, id);
		addWorkflow(workflowData);
		return workflowData;
	}

	async function fetchWorkflowsWithNodesIncluded(nodeTypes: string[]) {
		return await workflowsApi.getWorkflowsWithNodesIncluded(rootStore.restApiContext, nodeTypes);
	}

	async function fetchActiveWorkflows(): Promise<string[]> {
		const data = await workflowsApi.getActiveWorkflows(rootStore.restApiContext);
		activeWorkflows.value = data;
		return data;
	}

	async function checkWorkflowExists(id: string): Promise<boolean> {
		const result = await workflowsApi.workflowExists(rootStore.restApiContext, id);
		return result.exists;
	}

	// Methods - API + Cache Operations
	async function deleteWorkflow(id: string) {
		await makeRestApiRequest(rootStore.restApiContext, 'DELETE', `/workflows/${id}`);
		removeWorkflow(id);
		useFavoritesStore().removeFavoriteLocally(id, 'workflow');
	}

	async function archiveWorkflowInList(
		id: string,
		expectedChecksum?: string,
	): Promise<IWorkflowDb> {
		const updatedWorkflow = await makeRestApiRequest<IWorkflowDb>(
			rootStore.restApiContext,
			'POST',
			`/workflows/${id}/archive`,
			{ expectedChecksum },
		);
		if (!updatedWorkflow.checksum) {
			throw new Error('Failed to archive workflow');
		}
		if (workflowsById.value[id]) {
			workflowsById.value[id].isArchived = true;
			workflowsById.value[id].versionId = updatedWorkflow.versionId;
		}
		setWorkflowInactiveInCache(id);
		return updatedWorkflow;
	}

	async function unarchiveWorkflowInList(id: string): Promise<IWorkflowDb> {
		const updatedWorkflow = await makeRestApiRequest<IWorkflowDb>(
			rootStore.restApiContext,
			'POST',
			`/workflows/${id}/unarchive`,
		);
		if (!updatedWorkflow.checksum) {
			throw new Error('Failed to unarchive workflow');
		}
		if (workflowsById.value[id]) {
			workflowsById.value[id].isArchived = false;
			workflowsById.value[id].versionId = updatedWorkflow.versionId;
		}
		return updatedWorkflow;
	}

	return {
		// State
		totalWorkflowCount,
		executionBlockedCounts,
		workflowsById,
		activeWorkflows,
		allWorkflowsFetched,

		// Computed
		allWorkflows,

		// Getters
		getWorkflowById,

		// Cache Management
		setWorkflows,
		addWorkflow,
		removeWorkflow,
		updateWorkflowInCache,
		hasFetchedAllWorkflows,
		setWorkflowActiveInCache,
		setWorkflowInactiveInCache,

		// Fetching
		fetchWorkflowsPageWithCount,
		fetchWorkflowsPage,
		fetchCallableSubworkflowsPage,
		searchWorkflows,
		fetchAllWorkflows,
		prefetchWorkflow,
		fetchWorkflow,
		fetchWorkflowsWithNodesIncluded,
		fetchActiveWorkflows,
		checkWorkflowExists,

		// API + Cache Operations
		deleteWorkflow,
		archiveWorkflowInList,
		unarchiveWorkflowInList,
	};
});
