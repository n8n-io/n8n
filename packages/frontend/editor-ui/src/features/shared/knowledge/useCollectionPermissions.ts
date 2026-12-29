import type { KnowledgeCollectionDto } from '@n8n/api-types';
import type { Scope } from '@n8n/permissions';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { computed } from 'vue';

import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectSharingData } from '@/features/collaboration/projects/projects.types';

/** The rules for who can create a collection, and who can rename, describe or delete one. */
export function useCollectionPermissions() {
	const projectsStore = useProjectsStore();
	const rbacStore = useRBACStore();

	// This permission will change once we have specific knowledge permissions
	const updateScope = 'agent:update';

	const hasUpdateScope = (scopes: Scope[] | undefined) => scopes?.includes(updateScope) === true;

	// The server checks the update scope in the project of the create request.
	// The create dialog selects the first project, so the personal project comes first.
	const creatableProjects = computed<ProjectSharingData[]>(() => {
		const personal = projectsStore.personalProject;
		const teams = projectsStore.myProjects.filter(
			(project) => project.type === 'team' && hasUpdateScope(project.scopes),
		);
		return personal && hasUpdateScope(personal.scopes) ? [personal, ...teams] : teams;
	});

	const canCreate = computed(() => creatableProjects.value.length > 0);

	function canCreateIn(projectId: string): boolean {
		return creatableProjects.value.some((project) => project.id === projectId);
	}

	function projectScopes(projectId: string) {
		const personal = projectsStore.personalProject;
		if (personal?.id === projectId) {
			return personal.scopes;
		}

		return projectsStore.myProjects.find((project) => project.id === projectId)?.scopes;
	}

	// The server checks the update scope in the home project, or the global scope of an instance owner.
	function canChange(collection: KnowledgeCollectionDto): boolean {
		const hasGlobalScope = rbacStore.hasScope(updateScope);
		if (hasGlobalScope) {
			return true;
		}

		return hasUpdateScope(projectScopes(collection.homeProject.id));
	}

	return { creatableProjects, canCreate, canCreateIn, canChange };
}
