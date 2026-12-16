import { computed, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { Scope } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore } from '@/__tests__/utils';
import { ProjectTypes, type Project } from '@/features/collaboration/projects/projects.types';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useProjectSettingsPages } from './useProjectSettingsPages';

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRoute: () => ({ params: {}, query: {} }),
}));

const reviewsEnabled = ref(false);
vi.mock('@/features/workflow-reviews/composables/useWorkflowReviewsFeature', () => ({
	useWorkflowReviewsFeature: () => ({
		isWorkflowReviewsEnabled: computed(() => reviewsEnabled.value),
	}),
}));

const selfHealingEnabled = vi.fn(() => false);
const canConfigureSelfHealing = vi.fn(() => false);
vi.mock('@/features/collaboration/projects/projects.utils', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/features/collaboration/projects/projects.utils')>()),
	isSelfHealingEnabled: () => selfHealingEnabled(),
	canConfigureSelfHealing: () => canConfigureSelfHealing(),
}));

const ALL_FEATURES_PAGES = [
	'general',
	'members',
	'reviews',
	'external-secrets',
	'self-healing',
	'worker-pool',
	'span-attributes',
];

const pageIds = (scopes: Scope[]) =>
	useProjectSettingsPages()
		.pagesFor({ id: 'project-1', type: ProjectTypes.Team, scopes })
		.map((page) => page.id);

describe('useProjectSettingsPages', () => {
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;

	const enableAllFeatures = () => {
		reviewsEnabled.value = true;
		selfHealingEnabled.mockReturnValue(true);
		settingsStore.moduleSettings = {
			'external-secrets': { forProjects: true, multipleConnections: false, roleBasedAccess: false },
		};
		settingsStore.isWorkerPoolsEnabled = true;
		settingsStore.isOtelCustomSpanAttributesEnabled = true;
	};

	beforeEach(() => {
		setActivePinia(createTestingPinia());
		settingsStore = mockedStore(useSettingsStore);
		settingsStore.moduleSettings = {};
		settingsStore.isWorkerPoolsEnabled = false;
		settingsStore.isOtelCustomSpanAttributesEnabled = false;
		reviewsEnabled.value = false;
		selfHealingEnabled.mockReturnValue(false);
	});

	it('leaves out the pages of features that are off', () => {
		expect(pageIds(['project:update'])).toEqual(['general', 'members']);
	});

	it('shows every page to a user who can update the project when all features are on', () => {
		enableAllFeatures();

		expect(pageIds(['project:update', 'externalSecretsProvider:list'])).toEqual(ALL_FEATURES_PAGES);
	});

	it('shows only the members page to a user who can only manage members', () => {
		enableAllFeatures();

		expect(pageIds(['project:manageMembers'])).toEqual(['members']);
	});

	it('shows the vaults page to a user who can only list vaults', () => {
		enableAllFeatures();

		expect(pageIds(['externalSecretsProvider:list'])).toEqual(['external-secrets']);
	});

	it('leaves out the vaults page when the user cannot list vaults', () => {
		enableAllFeatures();

		expect(pageIds(['project:update'])).not.toContain('external-secrets');
	});

	it('shows no page to a user without project scopes', () => {
		enableAllFeatures();

		expect(pageIds([])).toEqual([]);
	});

	it("leaves out the open project's reviews page until its setting has loaded", () => {
		enableAllFeatures();
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.currentProjectId = 'project-1';
		projectsStore.currentProject = { id: 'project-1' } as Project;
		projectsStore.currentProjectWorkflowReviewSettings = null;

		expect(pageIds(['project:update'])).not.toContain('reviews');

		projectsStore.currentProjectWorkflowReviewSettings = {
			requiredByProject: false,
			requiredByInstance: false,
		};

		expect(pageIds(['project:update'])).toContain('reviews');
	});

	it("leaves out the reviews page of the route's project until that project has loaded", () => {
		enableAllFeatures();
		const projectsStore = mockedStore(useProjectsStore);
		// The route already names the new project, while the previous one and its setting remain.
		projectsStore.currentProjectId = 'project-1';
		projectsStore.currentProject = { id: 'project-2' } as Project;
		projectsStore.currentProjectWorkflowReviewSettings = {
			requiredByProject: false,
			requiredByInstance: false,
		};

		expect(pageIds(['project:update'])).not.toContain('reviews');
	});

	it('groups the pages and leaves out empty groups', () => {
		const groups = useProjectSettingsPages().groupsFor({
			id: 'project-1',
			type: ProjectTypes.Team,
			scopes: ['project:update'],
		});

		expect(groups.map((group) => [group.id, group.pages.map((page) => page.id)])).toEqual([
			['general', ['general']],
			['people', ['members']],
		]);
	});

	it('shows only the self-healing page in a personal project, to an owner who can configure it', () => {
		enableAllFeatures();
		const personalPageIds = () =>
			useProjectSettingsPages()
				.pagesFor({
					id: 'project-1',
					type: ProjectTypes.Personal,
					// A personal owner's scopes must not open the team sections.
					scopes: ['project:update', 'project:manageMembers', 'externalSecretsProvider:list'],
				})
				.map((page) => page.id);

		canConfigureSelfHealing.mockReturnValue(true);
		expect(personalPageIds()).toEqual(['self-healing']);

		canConfigureSelfHealing.mockReturnValue(false);
		expect(personalPageIds()).toEqual([]);
	});
});
