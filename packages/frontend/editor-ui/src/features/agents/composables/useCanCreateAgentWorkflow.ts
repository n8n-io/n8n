import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue';
import { getResourcePermissions } from '@n8n/permissions';
import { useUsersStore } from '@n8n/stores/users.store';

import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

/** Whether the user can create a workflow in the project from an agent form. */
export function useCanCreateAgentWorkflow(
	projectId: MaybeRefOrGetter<string | undefined>,
): ComputedRef<boolean> {
	const projectsStore = useProjectsStore();
	const usersStore = useUsersStore();
	const sourceControlStore = useSourceControlStore();

	return computed(() => {
		const id = toValue(projectId);
		if (!id || sourceControlStore.preferences.branchReadOnly) return false;

		const projectScopes = projectsStore.myProjects.find((project) => project.id === id)?.scopes;
		const projectPermission = getResourcePermissions(projectScopes).workflow.create;
		const globalPermission = getResourcePermissions(usersStore.currentUser?.globalScopes).workflow
			.create;

		return Boolean(globalPermission ?? projectPermission);
	});
}
