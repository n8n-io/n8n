import { computed, ref } from 'vue';
import {
	NodeConnectionTypes,
	isCommunityPackageName,
	type INodeTypeDescription,
} from 'n8n-workflow';
import {
	AGENT_BUILDER_HIDDEN_AVAILABLE_TOOL_NODE_TYPES,
	getWorkflowToolIncompatibilityReason,
} from '@n8n/api-types';
import nodePopularity from 'virtual:node-popularity-data';

import { useRootStore } from '@n8n/stores/useRootStore';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import type { ToolCategoryKey } from '@/features/shared/toolsConnection/types';
import type { IWorkflowDb } from '@/Interface';
import { getCrossProjectCallableWorkflows } from '../attachableWorkflows.api';
import { isMcpRelatedNodeType } from './useMcpServerAdapter';

const nodePopularityMap = new Map(nodePopularity.map((node) => [node.id, node.popularity]));
const hiddenAvailableToolNodeTypes = new Set<string>(
	AGENT_BUILDER_HIDDEN_AVAILABLE_TOOL_NODE_TYPES,
);

export function hasInputs(nodeType: INodeTypeDescription): boolean {
	const { inputs } = nodeType;
	if (Array.isArray(inputs)) return inputs.length > 0;
	return true;
}

function isHiddenAvailableToolType(nodeType: INodeTypeDescription): boolean {
	return hiddenAvailableToolNodeTypes.has(nodeType.name);
}

export function isWorkflowCompatibleWithAgentTools(workflow: IWorkflowDb): boolean {
	return getWorkflowToolIncompatibilityReason(workflow) === null;
}

/**
 * Local rows win over foreign rows with the same id: a workflow shared with
 * the project AND callable by any project shows up in both lists.
 */
export function mergeWorkflowsById(local: IWorkflowDb[], foreign: IWorkflowDb[]): IWorkflowDb[] {
	const localIds = new Set(local.map((workflow) => workflow.id));
	return [...local, ...foreign.filter((workflow) => !localIds.has(workflow.id))];
}

/**
 * Tab a node type belongs to in the tools connection modal.
 *
 * MCP tools keep their own tab. All other tools use the n8n nodes tab.
 * Community packages are still matched first by provenance so they cannot
 * claim another category through their metadata.
 */
export function toolCategoryForNodeType(nodeType: INodeTypeDescription): ToolCategoryKey {
	if (isCommunityPackageName(nodeType.name)) return 'app-action';
	if (isMcpRelatedNodeType(nodeType.name)) return 'mcp';
	return 'app-action';
}

/**
 * Ordering within a tab, derived from the category so there is one source of
 * truth. Every category `toolCategoryForNodeType` can return must appear here:
 * `indexOf` returns -1 for a missing one, which would sort it ahead of the rest.
 */
const NODE_CATEGORY_ORDER: ToolCategoryKey[] = ['mcp', 'app-action'];

function nodeTypeOrderRank(nodeType: INodeTypeDescription): number {
	return NODE_CATEGORY_ORDER.indexOf(toolCategoryForNodeType(nodeType));
}

/**
 * Catalog of node types and project workflows eligible as agent tools.
 * Node types are sorted by category first, then popularity, so each category
 * tab lists its most-used tools first.
 */
export function useAgentToolCatalog() {
	const nodeTypesStore = useNodeTypesStore();
	const workflowsListStore = useWorkflowsListStore();
	const rootStore = useRootStore();

	/**
	 * Fetched workflows kept local — do NOT write into workflowsListStore's
	 * shared cache (would clobber the Workflows list page).
	 */
	const projectWorkflows = ref<IWorkflowDb[]>([]);

	/**
	 * Callable workflows owned by other projects. Kept separate from
	 * `projectWorkflows` so guardrail usages stay project-scoped.
	 */
	const crossProjectWorkflows = ref<IWorkflowDb[]>([]);

	/**
	 * Falls back to the community preview description so uninstalled verified
	 * community tools (already in the AiTool name index via visibleNodeTypes)
	 * are not dropped — same catalog the canvas Tools picker uses.
	 */
	function resolveToolNodeType(name: string): INodeTypeDescription | null {
		return (
			nodeTypesStore.getNodeType(name) ??
			nodeTypesStore.communityNodeType(name)?.nodeDescription ??
			null
		);
	}

	const availableToolTypes = computed<INodeTypeDescription[]>(() => {
		const names =
			nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames[NodeConnectionTypes.AiTool] ?? [];

		return [...new Set(names)]
			.map((name) => resolveToolNodeType(name))
			.filter(
				(nt): nt is INodeTypeDescription =>
					nt !== null && !nt.hidden && !isHiddenAvailableToolType(nt) && !hasInputs(nt),
			)
			.sort((a, b) => {
				const rankDiff = nodeTypeOrderRank(a) - nodeTypeOrderRank(b);
				if (rankDiff !== 0) return rankDiff;
				const popA = nodePopularityMap.get(a.name) ?? 0;
				const popB = nodePopularityMap.get(b.name) ?? 0;
				return popB - popA;
			});
	});

	const availableWorkflows = computed<IWorkflowDb[]>(() =>
		projectWorkflows.value.filter(
			(workflow) => !workflow.isArchived && isWorkflowCompatibleWithAgentTools(workflow),
		),
	);

	const availableCrossProjectWorkflows = computed<IWorkflowDb[]>(() =>
		crossProjectWorkflows.value.filter(
			(workflow) => !workflow.isArchived && isWorkflowCompatibleWithAgentTools(workflow),
		),
	);

	async function loadWorkflows(projectId?: string, includeCrossProject = false): Promise<boolean> {
		try {
			// `connections` is needed to scope the compatibility check to nodes
			// actually reachable from a supported trigger. A null `activeVersionId`
			// marks unpublished workflows (shown by the tool config panel).
			projectWorkflows.value = await workflowsListStore.searchWorkflows({
				projectId,
				select: [
					'id',
					'name',
					'description',
					'isArchived',
					'activeVersionId',
					'nodes',
					'connections',
					'updatedAt',
				],
			});
		} catch (error) {
			console.warn('[useAgentToolCatalog] failed to load workflows for project', error);
			return false;
		}

		// A failed cross-project load must not cost the project list: the picker
		// still works, it just offers no foreign workflows.
		crossProjectWorkflows.value = [];
		if (includeCrossProject && projectId) {
			try {
				crossProjectWorkflows.value = await getCrossProjectCallableWorkflows(
					rootStore.restApiContext,
					projectId,
				);
			} catch (error) {
				console.warn('[useAgentToolCatalog] failed to load cross-project workflows', error);
			}
		}
		return true;
	}

	return {
		availableToolTypes,
		availableWorkflows,
		availableCrossProjectWorkflows,
		projectWorkflows,
		crossProjectWorkflows,
		loadWorkflows,
		resolveToolNodeType,
	};
}
