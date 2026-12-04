import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import { useGlobalEntityCreation } from '@/app/composables/useGlobalEntityCreation';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

/**
 * The "New project" row of the navigation and the project switchers. Creating a project opens
 * its settings, as the create menu of the old sidebar did.
 */
export function useCreateProjectAction(uiContext: string) {
	const i18n = useI18n();
	const projectsStore = useProjectsStore();
	const sourceControlStore = useSourceControlStore();
	const globalEntityCreation = useGlobalEntityCreation();
	const pageRedirectionHelper = usePageRedirectionHelper();

	const showCreateProject = computed(() => projectsStore.isTeamProjectFeatureEnabled);
	// Only the project quota sends the user to the upgrade page. Without permission, or on a
	// protected instance, the create row is disabled and says why.
	const createProjectDisabledReason = computed(() => {
		if (!projectsStore.hasPermissionToCreateProjects) {
			return i18n.baseText('projects.create.permissionDenied');
		}
		if (sourceControlStore.preferences.branchReadOnly) {
			return i18n.baseText('readOnlyEnv.cantAdd.project');
		}
		return undefined;
	});

	function createProject() {
		if (createProjectDisabledReason.value) return;
		if (!projectsStore.hasTeamProjectQuota) {
			void pageRedirectionHelper.goToUpgrade('rbac', 'upgrade-rbac');
			return;
		}
		void globalEntityCreation.createProject(uiContext);
	}

	return { showCreateProject, createProjectDisabledReason, createProject };
}
