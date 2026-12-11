import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useRecentWorkflowsStore } from '@/app/stores/recentWorkflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { listAgentsPage } from '@/features/agents/composables/useAgentApi';
import type { IWorkflowDb } from '@/Interface';
import { onScopeDispose, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue';

import type {
	AssistantMentionBrowseSection,
	AssistantMentionItem,
	MentionSourceProvider,
	WorkflowArtifactReference,
} from '../assistantAtMentions.types';
import {
	buildAgentMentionItem,
	buildArtifactBrowseItems,
	buildArtifactSearchItems,
	buildWorkflowMentionItem,
	MAX_MENTION_RESULTS,
} from '../utils/buildMentionItems';
import { buildGatewayActionItems } from '../utils/buildGatewayActionItems';
import { searchMentionItems } from '../utils/searchMentionItems';
import type { useArtifactMentionIndex } from './useArtifactMentionIndex';

type ArtifactMentionIndex = ReturnType<typeof useArtifactMentionIndex>;
const MAX_WORKFLOW_BROWSE_CANDIDATES = 50;
/** The agents list refuses a longer name filter. */
const MAX_AGENT_QUERY_LENGTH = 128;

export function createArtifactMentionSourceProvider(options: {
	artifacts: MaybeRefOrGetter<readonly WorkflowArtifactReference[]>;
	artifactIndex: ArtifactMentionIndex;
	excludedKeys?: MaybeRefOrGetter<ReadonlySet<string>>;
}): MentionSourceProvider {
	return {
		id: 'artifacts',
		revision: options.artifactIndex.revision,
		async browse() {
			return buildArtifactBrowseItems(
				toValue(options.artifacts),
				options.artifactIndex.getIndex,
				options.excludedKeys ? toValue(options.excludedKeys) : undefined,
			);
		},
		async search(query) {
			await options.artifactIndex.loadAll();
			return searchMentionItems(
				buildArtifactSearchItems(
					toValue(options.artifacts),
					options.artifactIndex.getIndex,
					options.excludedKeys ? toValue(options.excludedKeys) : undefined,
				),
				query,
				MAX_MENTION_RESULTS,
			);
		},
	};
}

export function createWorkflowMentionSourceProvider(options: {
	projectId: MaybeRefOrGetter<string | undefined>;
	artifactWorkflowIds: MaybeRefOrGetter<readonly string[]>;
	excludedWorkflowIds?: MaybeRefOrGetter<readonly string[]>;
}): MentionSourceProvider {
	const recentWorkflowsStore = useRecentWorkflowsStore();
	const workflowsListStore = useWorkflowsListStore();

	function toMentionItems(workflows: readonly IWorkflowDb[]): AssistantMentionItem[] {
		return workflows
			.slice(0, MAX_MENTION_RESULTS)
			.map((workflow) => buildWorkflowMentionItem(workflow, 'workflows'));
	}

	/**
	 * Recently opened workflows of the project, without the excluded ones. A failed
	 * lookup yields no workflows instead of an error, so the project backfill can
	 * still fill the section.
	 */
	async function resolveRecentWorkflows(
		projectId: string,
		excludedWorkflowIds: readonly string[],
	): Promise<IWorkflowDb[]> {
		try {
			return await recentWorkflowsStore.resolveRecentWorkflows(projectId, excludedWorkflowIds);
		} catch {
			return [];
		}
	}

	/** The most recently updated workflows of the project that are not excluded. */
	async function backfillProjectWorkflows(
		projectId: string,
		excludedIds: ReadonlySet<string>,
	): Promise<IWorkflowDb[]> {
		const workflows = await workflowsListStore.searchWorkflows({
			projectId,
			isArchived: false,
			select: ['id', 'name', 'updatedAt'],
			options: {
				take: Math.min(MAX_MENTION_RESULTS + excludedIds.size, MAX_WORKFLOW_BROWSE_CANDIDATES),
				skip: 0,
				sortBy: 'updatedAt:desc',
				includeScopes: false,
			},
		});
		return workflows.filter(({ id }) => !excludedIds.has(id));
	}

	return {
		id: 'workflows',
		async browse() {
			const projectId = toValue(options.projectId)?.trim();
			if (!projectId) return [];

			const artifactWorkflowIds = toValue(options.artifactWorkflowIds);
			const excludedWorkflowIds = options.excludedWorkflowIds
				? toValue(options.excludedWorkflowIds)
				: [];
			const recentWorkflows = await resolveRecentWorkflows(projectId, [
				...artifactWorkflowIds,
				...excludedWorkflowIds,
			]);
			if (recentWorkflows.length >= MAX_MENTION_RESULTS) return toMentionItems(recentWorkflows);

			const excludedIds = new Set([
				...artifactWorkflowIds,
				...excludedWorkflowIds,
				...recentWorkflows.map(({ id }) => id),
			]);
			try {
				const backfillWorkflows = await backfillProjectWorkflows(projectId, excludedIds);
				return toMentionItems([...recentWorkflows, ...backfillWorkflows]);
			} catch (error) {
				// Prefer partial results over an error. Surface the failure only when there
				// is nothing to show, so an empty state never hides a failed request.
				if (recentWorkflows.length === 0) throw error;
				return toMentionItems(recentWorkflows);
			}
		},
		async search(query) {
			const projectId = toValue(options.projectId)?.trim();
			const normalizedQuery = query.trim();
			if (!projectId || !normalizedQuery) return [];
			const excludedWorkflowIds = new Set(
				options.excludedWorkflowIds ? toValue(options.excludedWorkflowIds) : [],
			);

			const workflows = await workflowsListStore.searchWorkflows({
				projectId,
				query: normalizedQuery,
				isArchived: false,
				select: ['id', 'name', 'description', 'updatedAt'],
				options: {
					take: Math.min(
						MAX_MENTION_RESULTS + excludedWorkflowIds.size,
						MAX_WORKFLOW_BROWSE_CANDIDATES,
					),
					skip: 0,
					sortBy: 'updatedAt:desc',
					includeScopes: false,
				},
			});
			return toMentionItems(workflows.filter(({ id }) => !excludedWorkflowIds.has(id)));
		},
	};
}

/**
 * The agents of the project: the most recently updated ones to browse, and a
 * name search. Archived agents are not listed.
 */
export function createAgentMentionSourceProvider(options: {
	projectId: MaybeRefOrGetter<string | undefined>;
}): MentionSourceProvider {
	const rootStore = useRootStore();

	async function listAgents(query?: string): Promise<AssistantMentionItem[]> {
		const projectId = toValue(options.projectId)?.trim();
		if (!projectId) return [];
		const { data } = await listAgentsPage(rootStore.restApiContext, projectId, {
			limit: MAX_MENTION_RESULTS,
			sortBy: 'updatedAt:desc',
			...(query ? { filter: { query: query.slice(0, MAX_AGENT_QUERY_LENGTH) } } : {}),
		});
		return data.map(buildAgentMentionItem);
	}

	return {
		id: 'agents',
		async browse() {
			return await listAgents();
		},
		async search(query) {
			const normalizedQuery = query.trim();
			if (!normalizedQuery) return [];
			return await listAgents(normalizedQuery);
		},
	};
}

/**
 * The node actions that Gateway credits cover. Browse lists all of them, so the
 * picker can show them in one sub-menu. Without Gateway credits, or when its
 * config fails to load, there are none.
 */
export function createGatewayActionMentionSourceProvider(): MentionSourceProvider {
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const nodeTypesStore = useNodeTypesStore();

	async function listActions(): Promise<AssistantMentionItem[]> {
		if (!settingsStore.isAiGatewayEnabled) return [];
		await Promise.all([aiGatewayStore.fetchConfig(), useNodeTypesLoad().whenLoaded()]);
		return buildGatewayActionItems(aiGatewayStore.config, (nodeType) =>
			nodeTypesStore.getNodeType(nodeType),
		);
	}

	return {
		id: 'gatewayActions',
		browseLimit: Number.POSITIVE_INFINITY,
		async browse() {
			return await listActions();
		},
		async search(query) {
			return searchMentionItems(await listActions(), query, MAX_MENTION_RESULTS);
		},
	};
}

export function useAssistantMentionSources(
	providers: readonly MentionSourceProvider[],
	options: { excludedKeys?: MaybeRefOrGetter<ReadonlySet<string>> } = {},
) {
	const browseSections = shallowRef<AssistantMentionBrowseSection[]>([]);
	const searchResults = shallowRef<AssistantMentionItem[]>([]);
	const providerErrors = shallowRef(new Map<MentionSourceProvider['id'], unknown>());
	const isBrowsing = ref(false);
	const isSearching = ref(false);
	const browseItemsByProvider = new Map<MentionSourceProvider['id'], AssistantMentionItem[]>();
	const searchItemsByProvider = new Map<MentionSourceProvider['id'], AssistantMentionItem[]>();
	const providerRequestGenerations = new Map<MentionSourceProvider['id'], number>();
	let latestRequestGeneration = 0;
	let currentQuery = '';
	let currentMode: 'browse' | 'search' | undefined;
	let disposed = false;

	function updateBrowseSections(): void {
		const excludedKeys = options.excludedKeys ? toValue(options.excludedKeys) : undefined;
		browseSections.value = providers.map((provider) => ({
			id: provider.id,
			items: (browseItemsByProvider.get(provider.id) ?? [])
				.filter((item) => !excludedKeys?.has(item.key) || item.hasChildren)
				.slice(0, provider.browseLimit ?? MAX_MENTION_RESULTS),
		}));
	}

	function updateSearchResults(query: string): void {
		const excludedKeys = options.excludedKeys ? toValue(options.excludedKeys) : undefined;
		searchResults.value = searchMentionItems(
			providers
				.flatMap((provider) => searchItemsByProvider.get(provider.id) ?? [])
				.filter((item) => !excludedKeys?.has(item.key)),
			query,
			MAX_MENTION_RESULTS,
		);
	}

	function clearSearchResults(): void {
		latestRequestGeneration++;
		currentQuery = '';
		currentMode = undefined;
		isBrowsing.value = false;
		isSearching.value = false;
		searchItemsByProvider.clear();
		searchResults.value = [];
	}

	function clearProviderError(providerId: MentionSourceProvider['id']): void {
		if (!providerErrors.value.has(providerId)) return;
		const nextErrors = new Map(providerErrors.value);
		nextErrors.delete(providerId);
		providerErrors.value = nextErrors;
	}

	function setProviderError(providerId: MentionSourceProvider['id'], error: unknown): void {
		providerErrors.value = new Map(providerErrors.value).set(providerId, error);
	}

	function nextProviderRequestGeneration(providerId: MentionSourceProvider['id']): number {
		const generation = (providerRequestGenerations.get(providerId) ?? 0) + 1;
		providerRequestGenerations.set(providerId, generation);
		return generation;
	}

	async function loadBrowseProvider(
		provider: MentionSourceProvider,
		generation: number,
	): Promise<void> {
		const providerGeneration = nextProviderRequestGeneration(provider.id);
		try {
			const items = await provider.browse();
			if (
				disposed ||
				generation !== latestRequestGeneration ||
				providerGeneration !== providerRequestGenerations.get(provider.id)
			) {
				return;
			}
			browseItemsByProvider.set(provider.id, items);
			clearProviderError(provider.id);
			updateBrowseSections();
		} catch (error) {
			if (
				disposed ||
				generation !== latestRequestGeneration ||
				providerGeneration !== providerRequestGenerations.get(provider.id)
			) {
				return;
			}
			browseItemsByProvider.set(provider.id, []);
			setProviderError(provider.id, error);
			updateBrowseSections();
		}
	}

	async function browse(): Promise<void> {
		const generation = ++latestRequestGeneration;
		currentQuery = '';
		currentMode = 'browse';
		isSearching.value = false;
		isBrowsing.value = true;
		searchResults.value = [];
		providerErrors.value = new Map();
		browseItemsByProvider.clear();
		updateBrowseSections();
		await Promise.allSettled(
			providers.map(async (provider) => await loadBrowseProvider(provider, generation)),
		);
		if (!disposed && generation === latestRequestGeneration) isBrowsing.value = false;
	}

	async function loadSearchProvider(
		provider: MentionSourceProvider,
		query: string,
		generation: number,
	): Promise<void> {
		const providerGeneration = nextProviderRequestGeneration(provider.id);
		try {
			const items = await provider.search(query);
			if (
				disposed ||
				generation !== latestRequestGeneration ||
				query !== currentQuery ||
				providerGeneration !== providerRequestGenerations.get(provider.id)
			) {
				return;
			}
			searchItemsByProvider.set(provider.id, items);
			clearProviderError(provider.id);
			updateSearchResults(query);
		} catch (error) {
			if (
				disposed ||
				generation !== latestRequestGeneration ||
				query !== currentQuery ||
				providerGeneration !== providerRequestGenerations.get(provider.id)
			) {
				return;
			}
			searchItemsByProvider.set(provider.id, []);
			setProviderError(provider.id, error);
			updateSearchResults(query);
		}
	}

	async function search(query: string): Promise<void> {
		const generation = ++latestRequestGeneration;
		const normalizedQuery = query.trim();
		currentQuery = normalizedQuery;
		currentMode = normalizedQuery ? 'search' : undefined;
		isBrowsing.value = false;
		providerErrors.value = new Map();
		searchItemsByProvider.clear();
		searchResults.value = [];
		if (!normalizedQuery) {
			isSearching.value = false;
			return;
		}

		isSearching.value = true;
		await Promise.allSettled(
			providers.map(
				async (provider) => await loadSearchProvider(provider, normalizedQuery, generation),
			),
		);
		if (!disposed && generation === latestRequestGeneration) isSearching.value = false;
	}

	for (const provider of providers) {
		if (!provider.revision) continue;
		watch(provider.revision, () => {
			if (disposed) return;
			if (currentMode === 'search' && currentQuery) {
				void loadSearchProvider(provider, currentQuery, latestRequestGeneration);
			} else if (currentMode === 'browse') {
				void loadBrowseProvider(provider, latestRequestGeneration);
			}
		});
	}

	function dispose(): void {
		disposed = true;
		latestRequestGeneration++;
	}

	onScopeDispose(dispose);

	return {
		browseSections,
		searchResults,
		providerErrors,
		isBrowsing,
		isSearching,
		browse,
		search,
		clearSearchResults,
		dispose,
	};
}
