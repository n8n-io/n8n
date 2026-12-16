import type { RouteLocationRaw } from 'vue-router';
import type { IconName } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { getResourcePermissions, type Scope } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useWorkflowReviewsFeature } from '@/features/workflow-reviews/composables/useWorkflowReviewsFeature';
import {
	canConfigureSelfHealing,
	isSelfHealingEnabled,
} from '@/features/collaboration/projects/projects.utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import {
	ProjectTypes,
	type Project,
	type ProjectListItem,
} from '@/features/collaboration/projects/projects.types';

export type ProjectSettingsPageId =
	| 'general'
	| 'members'
	| 'reviews'
	| 'external-secrets'
	| 'self-healing'
	| 'worker-pool'
	| 'span-attributes';

/** The instance settings groups a project's pages sit under, with the same titles. */
export type ProjectSettingsGroupId = 'general' | 'people' | 'security' | 'ai' | 'operations';

export type ProjectSettingsPage = {
	id: ProjectSettingsPageId;
	label: string;
	description: string;
	icon: IconName;
	group: ProjectSettingsGroupId;
	to: RouteLocationRaw;
	/** The page edits the project form, so changes wait for the save bar. */
	usesForm: boolean;
};

export type ProjectSettingsGroup = {
	id: ProjectSettingsGroupId;
	title?: string;
	pages: ProjectSettingsPage[];
};

const GROUP_TITLES: Record<ProjectSettingsGroupId, BaseTextKey | undefined> = {
	general: undefined,
	people: 'settings.sections.people',
	security: 'settings.sections.security',
	ai: 'settings.sections.ai',
	operations: 'settings.sections.operations',
};

type SettingsProject = Pick<Project, 'id' | 'type'> & {
	scopes?: Scope[];
} & Partial<Pick<Project, 'relations'> & Pick<ProjectListItem, 'role'>>;

type PageDefinition = {
	id: ProjectSettingsPageId;
	icon: IconName;
	group: ProjectSettingsGroupId;
	usesForm: boolean;
	/** Who may open the page. */
	allowed: boolean;
	/** Whether the feature behind the page is on. */
	available: boolean;
};

/**
 * The settings pages of a project that the user can open, in menu order. A personal
 * project has only the self-healing page.
 */
export function useProjectSettingsPages() {
	const i18n = useI18n();
	const settingsStore = useSettingsStore();
	const projectsStore = useProjectsStore();
	const { isWorkflowReviewsEnabled } = useWorkflowReviewsFeature();

	/**
	 * The open project's Reviews page waits for its stored setting, so it never opens empty.
	 * The route changes before the current project loads, so both name the open project.
	 */
	function areReviewSettingsLoaded(projectId: string) {
		const isOpen =
			projectId === projectsStore.currentProjectId ||
			projectId === projectsStore.currentProject?.id;
		if (!isOpen) return true;
		return (
			projectId === projectsStore.currentProject?.id &&
			projectsStore.currentProjectWorkflowReviewSettings !== null
		);
	}

	function pagesFor(project: SettingsProject): ProjectSettingsPage[] {
		const isTeam = project.type === ProjectTypes.Team;
		const permissions = getResourcePermissions(project.scopes);
		// A personal project has no team sections, whatever its scopes say.
		const canUpdate = isTeam && !!permissions.project.update;
		const canManageMembers = isTeam && !!permissions.project.manageMembers;
		const canListVaults = isTeam && !!project.scopes?.includes('externalSecretsProvider:list');

		const definitions: PageDefinition[] = [
			{
				id: 'general',
				icon: 'sliders-horizontal',
				group: 'general',
				usesForm: true,
				allowed: canUpdate,
				available: true,
			},
			{
				id: 'members',
				icon: 'users',
				group: 'people',
				usesForm: true,
				allowed: canUpdate || canManageMembers,
				available: true,
			},
			{
				id: 'reviews',
				icon: 'badge-check',
				group: 'security',
				usesForm: true,
				allowed: canUpdate,
				available: isWorkflowReviewsEnabled.value && areReviewSettingsLoaded(project.id),
			},
			{
				id: 'external-secrets',
				icon: 'vault',
				group: 'security',
				usesForm: false,
				allowed: canUpdate || canListVaults,
				available: !!settingsStore.moduleSettings['external-secrets']?.forProjects && canListVaults,
			},
			{
				id: 'self-healing',
				icon: 'wrench',
				group: 'ai',
				usesForm: false,
				allowed: isTeam ? canUpdate : canConfigureSelfHealing(project),
				available: isSelfHealingEnabled(),
			},
			{
				id: 'worker-pool',
				icon: 'server',
				group: 'operations',
				usesForm: true,
				allowed: canUpdate,
				available: settingsStore.isWorkerPoolsEnabled,
			},
			{
				id: 'span-attributes',
				icon: 'tags',
				group: 'operations',
				usesForm: true,
				allowed: canUpdate,
				available: settingsStore.isOtelCustomSpanAttributesEnabled,
			},
		];

		return definitions
			.filter((page) => page.allowed && page.available)
			.map((page) => ({
				id: page.id,
				icon: page.icon,
				group: page.group,
				usesForm: page.usesForm,
				label: i18n.baseText(`projects.settings.page.${page.id}.label` as BaseTextKey),
				description: i18n.baseText(`projects.settings.page.${page.id}.description` as BaseTextKey),
				to: { name: VIEWS.PROJECT_SETTINGS, params: { projectId: project.id, section: page.id } },
			}));
	}

	/** The pages under the instance settings group titles, leaving out empty groups. */
	function groupsFor(project: SettingsProject): ProjectSettingsGroup[] {
		const pages = pagesFor(project);
		return (Object.keys(GROUP_TITLES) as ProjectSettingsGroupId[])
			.map((id) => {
				const title = GROUP_TITLES[id];
				return {
					id,
					title: title ? i18n.baseText(title) : undefined,
					pages: pages.filter((page) => page.group === id),
				};
			})
			.filter((group) => group.pages.length > 0);
	}

	return { pagesFor, groupsFor };
}
