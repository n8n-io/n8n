import { nextTick, reactive, readonly } from 'vue';
import { useRouter } from 'vue-router';

import { MCP_SERVERS_LIST_VIEW, PROJECT_MCP_SERVERS } from '../mcp-servers.constants';

// Module state, so that the project header of the shell can open the dialog of the list view.
const state = reactive<{ open: boolean; projectId: string | undefined }>({
	open: false,
	projectId: undefined,
});

/** Without a project id, the dialog lets the builder pick the project. */
function openCreateMcpServerDialog(projectId?: string) {
	state.projectId = projectId;
	state.open = true;
}

export function useCreateMcpServerDialog() {
	return {
		state: readonly(state),
		open: openCreateMcpServerDialog,
		close: () => {
			state.open = false;
		},
	};
}

/**
 * Opens the create dialog from any page. Only the list view mounts the dialog, so this goes to
 * the MCP servers list first: of the project, or of Overview without a project id.
 */
export function useOpenCreateMcpServerDialog() {
	const router = useRouter();

	return async (projectId?: string) => {
		const targetName = projectId === undefined ? MCP_SERVERS_LIST_VIEW : PROJECT_MCP_SERVERS;
		const current = router.currentRoute.value;
		const onTarget =
			current.name === targetName &&
			(projectId === undefined || current.params.projectId === projectId);

		if (!onTarget) {
			const failure = await router.push(
				projectId === undefined
					? { name: MCP_SERVERS_LIST_VIEW }
					: { name: PROJECT_MCP_SERVERS, params: { projectId } },
			);
			// A route guard can send the builder elsewhere. Then there is no dialog to open.
			if (failure || router.currentRoute.value.name !== targetName) return;
			// The dialog closes on a route change. Let that run first, so it does not close this open.
			await nextTick();
		}

		openCreateMcpServerDialog(projectId);
	};
}
