import { computed } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { RouteLocationNormalized } from 'vue-router';
import { useAgentListStore } from '@/features/agents/agentList.store';
import { useFoldersStore } from '@/features/core/folders/folders.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useEnvironmentsStore } from '@/features/settings/environments.ee/environments.store';
import { useDataTableStore } from '@/features/core/dataTable/dataTable.store';
import { useProjectPages } from '@/features/collaboration/projects/composables/useProjectPages';
import { useRoute } from 'vue-router';

/**
 * Determines if the instance is truly empty and should show the simplified layout
 */
export function useEmptyStateDetection() {
	const agentListStore = useAgentListStore();
	const settingsStore = useSettingsStore();
	const foldersStore = useFoldersStore();
	const credentialsStore = useCredentialsStore();
	const environmentsStore = useEnvironmentsStore();
	const dataTableStore = useDataTableStore();
	const projectPages = useProjectPages();
	const route = useRoute();

	/**
	 * Any store already showing content is enough to keep instant chrome.
	 * Readiness-agnostic by design: counts that haven't loaded yet read as
	 * "no known content", which callers use to defer chrome until resolved.
	 */
	const hasKnownInstanceContent = computed(
		() =>
			foldersStore.totalWorkflowCount > 0 ||
			credentialsStore.allCredentials.length > 0 ||
			environmentsStore.variables.length > 0 ||
			dataTableStore.totalCount > 0 ||
			(settingsStore.isAgentsEnabled && (agentListStore.totalCount ?? 0) > 0),
	);

	/**
	 * Checks if the current state qualifies as "truly empty"
	 * - No workflows exist in the instance
	 * - No credentials exist in the instance
	 * - No variables exist in the instance
	 * - No data tables exist in the instance
	 * - No agents exist, or agents are disabled
	 * - User is on the main workflows view (not in a specific folder)
	 * - User is on the overview page, not the shared page
	 * - No search filters are applied
	 * - Not currently refreshing data
	 */
	const isTrulyEmpty = (currentRoute: RouteLocationNormalized = route) => {
		const hasNoWorkflows =
			foldersStore.workflowsCountLoaded && foldersStore.totalWorkflowCount === 0;
		const hasNoCredentials = credentialsStore.allCredentials.length === 0;
		const hasNoVariables = environmentsStore.variables.length === 0;
		const hasNoDataTables = dataTableStore.totalCount === 0;
		const hasNoAgents = !settingsStore.isAgentsEnabled || agentListStore.totalCount === 0;
		const isNotInSpecificFolder = !currentRoute.params?.folderId;
		// On the shared page the workflow count covers only shared workflows.
		const isMainWorkflowsPage = projectPages.isOverviewSubPage && !projectPages.isSharedSubPage;

		// Check for any search or filter parameters that would indicate filtering is active
		const hasSearchQuery = !!currentRoute.query?.search;
		const hasFilters = !!(
			currentRoute.query?.status ||
			currentRoute.query?.tags ||
			currentRoute.query?.showArchived ||
			currentRoute.query?.homeProject
		);

		return (
			hasNoWorkflows &&
			hasNoCredentials &&
			hasNoVariables &&
			hasNoDataTables &&
			hasNoAgents &&
			isNotInSpecificFolder &&
			isMainWorkflowsPage &&
			!hasSearchQuery &&
			!hasFilters
		);
	};

	return {
		isTrulyEmpty,
		hasKnownInstanceContent,
	};
}
