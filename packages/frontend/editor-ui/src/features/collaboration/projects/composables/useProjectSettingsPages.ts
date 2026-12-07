import type { RouteLocationRaw } from 'vue-router';
import { useLocalStorage } from '@vueuse/core';
import type { IconName } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { getResourcePermissions, type Scope } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { VIEWS } from '@/app/constants';
import { useWorkflowReviewsFeature } from '@/features/workflow-reviews/composables/useWorkflowReviewsFeature';
import { isSelfHealingEnabled } from '../projects.utils';

export type ProjectSettingsPageId =
	| 'general'
	| 'members'
	| 'policies'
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
	/** Prototype: the feature is off on this instance, so the page shows sample data. */
	sample: boolean;
};

export type ProjectSettingsGroup = {
	id: ProjectSettingsGroupId;
	title?: string;
	pages: ProjectSettingsPage[];
};

/**
 * Prototype: how the panel reaches a project's settings pages. `expand` opens the
 * "Project settings" row in place; `slide` swaps the panel for the settings pages.
 */
export type ProjectSettingsNavVariant = 'expand' | 'slide';

export const projectSettingsNavVariant = useLocalStorage<ProjectSettingsNavVariant>(
	'N8N_PROTOTYPE_PROJECT_SETTINGS_NAV',
	'expand',
);

/** Prototype: list every settings page, also when its feature is off on this instance. */
const SHOW_ALL_PAGES = true;

const GROUP_TITLES: Record<ProjectSettingsGroupId, BaseTextKey | undefined> = {
	general: undefined,
	people: 'settings.sections.people',
	security: 'settings.sections.security',
	ai: 'settings.sections.ai',
	operations: 'settings.sections.operations',
};

type SettingsProject = { id: string; scopes?: Scope[] };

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

/** The settings pages of a team project that the user can open, in menu order. */
export function useProjectSettingsPages() {
	const i18n = useI18n();
	const settingsStore = useSettingsStore();
	const { isWorkflowReviewsEnabled } = useWorkflowReviewsFeature();

	function pagesFor(project: SettingsProject): ProjectSettingsPage[] {
		const permissions = getResourcePermissions(project.scopes);
		const canUpdate = !!permissions.project.update;
		const canManageMembers = !!permissions.project.manageMembers;
		const canListVaults = !!project.scopes?.includes('externalSecretsProvider:list');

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
				id: 'policies',
				icon: 'shield-check',
				group: 'security',
				usesForm: false,
				allowed: canUpdate,
				// No project-level policies exist yet.
				available: false,
			},
			{
				id: 'reviews',
				icon: 'badge-check',
				group: 'security',
				usesForm: true,
				allowed: canUpdate,
				available: isWorkflowReviewsEnabled.value,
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
				allowed: canUpdate,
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
			.filter((page) => page.allowed && (page.available || SHOW_ALL_PAGES))
			.map((page) => ({
				id: page.id,
				icon: page.icon,
				group: page.group,
				usesForm: page.usesForm,
				sample: !page.available,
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
