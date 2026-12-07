import { computed, defineComponent, nextTick, reactive, ref } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useUIStore } from '@/app/stores/ui.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useInboxStore } from '@n8n/frontend-module-inbox';
import { VIEWS } from '@/app/constants';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import AppNavigation from './AppNavigation.vue';
import type {
	AppNavFavorite,
	AppNavProject,
	AppNavRailItem,
	AppNavSection,
} from './useAppNavigation';
import {
	PEEK_CLOSE_DELAY,
	PEEK_EDGE_BUFFER,
	PEEK_EDGE_LINGER,
	PEEK_OPEN_DELAY,
} from './useNavigationPeek';
import {
	collapsedRailVariant,
	isPanelStripEnabled,
	isRailExpanded,
	projectsNavVariant,
} from './projectsNavVariant';

const activeItemId = ref<string | null>('overview');
const isFullViewPage = ref(false);
const topUp = vi.fn();

// Reactive, so a test can take an item off the rail.
const railItems = reactive<AppNavRailItem[]>([
	{
		id: 'overview',
		label: 'Overview',
		icon: { type: 'icon', value: 'house' },
		to: '/overview',
		group: 'main',
		testId: 'app-nav-overview',
	},
	{
		id: 'project:p1',
		label: 'Marketing',
		icon: { type: 'icon', value: 'layers' },
		to: '/projects/p1',
		group: 'project',
		testId: 'app-nav-project',
	},
]);

const sectionsFor = (itemId: string | null | undefined): AppNavSection[] =>
	itemId
		? [
				{
					id: `${itemId}-pages`,
					links: [
						{
							id: `${itemId}-workflows`,
							label: `${itemId} workflows`,
							icon: 'workflow',
							to: '/workflows',
							active: false,
						},
						{
							id: `${itemId}-favorite`,
							label: 'Starred workflow',
							icon: 'workflow',
							to: '/workflows',
							active: false,
							favorite: { resourceId: 'wf-1', resourceType: 'workflow' },
						},
						{
							id: `${itemId}-top-up`,
							label: 'Top up',
							icon: 'coins',
							action: topUp,
							active: false,
						},
					],
				},
			]
		: [];

vi.mock('./useAppNavigation', async (importOriginal) => ({
	...(await importOriginal<typeof import('./useAppNavigation')>()),
	useAppNavigation: () => ({
		railItems: computed(() => [...railItems]),
		activeItemId: computed(() => activeItemId.value),
		isFullViewPage: computed(() => isFullViewPage.value),
		sectionsFor,
		railItemById: (id: string | null | undefined) => railItems.find((item) => item.id === id),
		projects: computed(() => navProjects.value),
		favorites: computed(() => navFavorites.value),
		panelOverride: computed(() => null),
		panelProjectFor: (id: string | null | undefined) =>
			navProjects.value.find((project) => `project:${project.id}` === id),
		switchTarget: () => '/',
	}),
}));

const navProjects = ref<AppNavProject[]>([]);
const navFavorites = ref<AppNavFavorite[]>([]);
const navProject = (id: string, label: string, isPinned: boolean): AppNavProject => {
	const links = [
		{
			id: `${id}-workflows`,
			label: `${label} workflows`,
			icon: 'workflow',
			to: '/workflows',
			active: false,
		},
	];
	return {
		id,
		label,
		icon: { type: 'icon', value: 'layers' },
		isPersonal: id === 'personal',
		isPinned,
		isCurrent: false,
		links,
		sections: [{ id: `project:${id}-pages`, links }],
	};
};

const createProject = vi.hoisted(() => vi.fn());
const goToUpgrade = vi.hoisted(() => vi.fn());
vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({ goToUpgrade }),
}));
vi.mock('@/app/composables/useGlobalEntityCreation', async () => {
	const { computed } = await import('vue');
	return {
		useGlobalEntityCreation: () => ({
			createProject,
			projectsLimitReachedMessage: computed(() => 'Limit reached'),
		}),
	};
});

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiAvailable: () => ref(false),
}));

const Empty = defineComponent({ template: '<div />' });

const renderComponent = createComponentRenderer(AppNavigation, {
	global: {
		stubs: {
			MainSidebarAccountMenu: { template: '<div data-test-id="account-menu" />' },
			MainSidebarSourceControl: { template: '<div data-test-id="source-control" />' },
			McpDiscoveryEntry: { template: '<div data-test-id="mcp-discovery" />' },
			ProjectIcon: {
				props: ['icon'],
				template: '<span data-test-id="rail-icon" :data-icon="icon.value" />',
			},
		},
	},
});

function setup({ collapsed, before }: { collapsed: boolean; before?: () => void }) {
	createTestingPinia();
	// The projects store reads license settings that these tests do not set.
	const projectsStore = mockedStore(useProjectsStore);
	projectsStore.isTeamProjectFeatureEnabled = false;
	projectsStore.canCreateProjects = false;
	projectsStore.hasPermissionToCreateProjects = false;
	before?.();
	const uiStore = mockedStore(useUIStore);
	uiStore.sidebarMenuCollapsed = collapsed;
	uiStore.toggleSidebarMenuCollapse = vi.fn(() => {
		uiStore.sidebarMenuCollapsed = !uiStore.sidebarMenuCollapsed;
	});

	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			...[
				'/',
				'/overview',
				'/projects/p1',
				'/projects/:projectId/workflows',
				'/workflows',
				'/projects/:projectId/folders/:folderId/workflows',
				'/projects/:projectId/agents/:agentId',
			].map((path) => ({
				path,
				component: Empty,
			})),
			{ path: '/insights', name: VIEWS.INSIGHTS, component: Empty },
		],
	});

	const result = renderComponent({ global: { plugins: [router] } });
	return { ...result, uiStore, router };
}

const panelTitle = (el: HTMLElement) => el.querySelector('h2')?.textContent?.trim();

describe('AppNavigation', () => {
	beforeEach(() => {
		projectsNavVariant.value = 'panel';
		activeItemId.value = 'overview';
		isFullViewPage.value = false;
		isPanelStripEnabled.value = false;
	});

	afterEach(() => {
		vi.useRealTimers();
		createProject.mockClear();
		goToUpgrade.mockClear();
	});

	it('shows the rail items with a divider before the projects, and the account menu', () => {
		const { getByTestId, getAllByRole } = setup({ collapsed: false });

		expect(getByTestId('app-nav-overview')).toHaveAttribute('aria-current', 'page');
		expect(getByTestId('app-nav-project')).not.toHaveAttribute('aria-current');
		// One divider before the projects, one above the account menu.
		expect(getAllByRole('separator')).toHaveLength(2);
		expect(getByTestId('account-menu')).toBeInTheDocument();
	});

	it('shows source control and the MCP entry that the old sidebar had', () => {
		const { getByTestId } = setup({ collapsed: false });

		expect(getByTestId('source-control')).toBeInTheDocument();
		expect(getByTestId('mcp-discovery')).toBeInTheDocument();
	});

	it('shows the read-only lock only on a protected instance', () => {
		const editable = setup({ collapsed: false });
		expect(editable.queryByTestId('read-only-env-icon')).not.toBeInTheDocument();
		editable.unmount();

		const { getByTestId } = setup({
			collapsed: false,
			before: () => {
				mockedStore(useSourceControlStore).preferences = {
					...mockedStore(useSourceControlStore).preferences,
					branchReadOnly: true,
				};
			},
		});
		expect(getByTestId('read-only-env-icon')).toBeInTheDocument();
	});

	it('shows the solid icon of the active item, and the outline icon of the others', async () => {
		const { getByTestId, getAllByTestId } = setup({ collapsed: false });
		const icons = () => getAllByTestId('rail-icon').map((icon) => icon.dataset.icon);

		expect(icons()).toEqual(['house-filled', 'layers']);

		activeItemId.value = 'project:p1';
		await waitFor(() => expect(icons()).toEqual(['house', 'layers-filled']));
		expect(getByTestId('app-nav-project')).toHaveAttribute('aria-current', 'page');
	});

	it('shows the filled version of an n8n icon on the active project', async () => {
		const project = railItems[1];
		const icon = project.icon;
		project.icon = { type: 'icon', value: 'brand:home' };
		try {
			const { getAllByTestId } = setup({ collapsed: false });
			const icons = () => getAllByTestId('rail-icon').map((rail) => rail.dataset.icon);

			expect(icons()).toEqual(['house-filled', 'brand:home']);

			activeItemId.value = 'project:p1';
			await waitFor(() => expect(icons()).toEqual(['house', 'brand:home:filled']));
		} finally {
			project.icon = icon;
		}
	});

	it('shows Insights above the account menu only when the user can open it', async () => {
		const hidden = setup({ collapsed: true });
		expect(hidden.queryByTestId('app-nav-insights')).not.toBeInTheDocument();
		hidden.unmount();

		const { getByTestId, router } = setup({
			collapsed: true,
			before: () => {
				mockedStore(useSettingsStore).isModuleActive = vi.fn(() => true);
				mockedStore(useRBACStore).hasScope = vi.fn(() => true);
			},
		});
		const insights = getByTestId('app-nav-insights');
		expect(insights).toHaveAttribute('aria-label', 'Insights');
		expect(insights).not.toHaveAttribute('aria-current');

		await router.push('/insights');
		await waitFor(() => expect(insights).toHaveAttribute('aria-current', 'page'));
	});

	it('marks the Inbox in the rail while it has open items', async () => {
		railItems.push({
			id: 'inbox',
			label: 'Inbox',
			icon: { type: 'icon', value: 'inbox' },
			to: '/workflows',
			group: 'main',
			testId: 'app-nav-inbox',
		});
		try {
			let inboxStore!: ReturnType<typeof mockedStore<typeof useInboxStore>>;
			const { queryByTestId } = setup({
				collapsed: true,
				before: () => {
					inboxStore = mockedStore(useInboxStore);
					inboxStore.openCount = 3;
				},
			});
			expect(queryByTestId('app-nav-inbox-dot')).toBeInTheDocument();

			inboxStore.openCount = 0;
			await waitFor(() => expect(queryByTestId('app-nav-inbox-dot')).not.toBeInTheDocument());
		} finally {
			railItems.pop();
		}
	});

	it('runs the action of a row without a route, by click or keyboard', async () => {
		topUp.mockClear();
		const { getByText } = setup({ collapsed: false });
		const row = getByText('Top up').closest<HTMLElement>('[data-test-id="app-nav-link"]')!;

		await fireEvent.click(getByText('Top up'));
		expect(topUp).toHaveBeenCalledTimes(1);

		// The row is a button for keyboard users.
		expect(row).toHaveAttribute('role', 'button');
		expect(row).toHaveAttribute('tabindex', '0');
		await fireEvent.keyDown(row, { key: 'Enter' });
		expect(topUp).toHaveBeenCalledTimes(2);
	});

	it('unstars a favorite from its row in the panel', async () => {
		const { getAllByTestId } = setup({
			collapsed: false,
			before: () => {
				mockedStore(useFavoritesStore).toggleFavorite = vi.fn(async () => {});
			},
		});

		const [unstar] = getAllByTestId('app-nav-unfavorite');
		await fireEvent.click(unstar);

		expect(mockedStore(useFavoritesStore).toggleFavorite).toHaveBeenCalledWith('wf-1', 'workflow');
	});

	describe('favorites and projects', () => {
		const projectsItem: AppNavRailItem = {
			id: 'projects',
			label: 'Favorites and projects',
			icon: { type: 'icon', value: 'box' },
			group: 'project',
			testId: 'app-nav-projects',
		};

		beforeEach(() => {
			railItems.splice(1, 0, projectsItem);
			navProjects.value = [
				navProject('personal', 'Personal', true),
				navProject('p1', 'Marketing', true),
				navProject('p2', 'Sales', false),
			];
			navFavorites.value = [];
			localStorage.clear();
		});

		afterEach(() => {
			railItems.splice(railItems.indexOf(projectsItem), 1);
		});

		function setupProjects(before?: () => void, { collapsed = false } = {}) {
			return setup({
				collapsed,
				before: () => {
					const projectsStore = mockedStore(useProjectsStore);
					projectsStore.isTeamProjectFeatureEnabled = true;
					projectsStore.hasTeamProjectQuota = true;
					projectsStore.hasPermissionToCreateProjects = true;
					mockedStore(useFavoritesStore).toggleFavorite = vi.fn(async () => {});
					before?.();
				},
			});
		}

		async function openProjects(result: ReturnType<typeof setupProjects>) {
			await fireEvent.click(result.getByTestId('app-nav-projects'));
			return result.getByTestId('app-nav-projects-list');
		}

		it('docks the Projects panel from the rail button, and a second click keeps it', async () => {
			const result = setupProjects();
			const button = result.getByTestId('app-nav-projects');
			expect(button.tagName).toBe('BUTTON');

			await openProjects(result);

			expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Projects');
			expect(button).toHaveAttribute('aria-expanded', 'true');

			await fireEvent.click(button);
			expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Projects');
		});

		it('floats the Projects panel from the rail button when the user collapsed the panel', async () => {
			const result = setupProjects(undefined, { collapsed: true });

			await openProjects(result);

			expect(result.uiStore.toggleSidebarMenuCollapse).not.toHaveBeenCalled();
			expect(result.queryByTestId('app-nav-docked')).not.toBeInTheDocument();
			expect(result.getByTestId('app-nav-projects-list')).toBeInTheDocument();
		});

		it('opens the workflows of the first project in the list', async () => {
			const result = setupProjects();

			await openProjects(result);

			await waitFor(() =>
				expect(result.router.currentRoute.value.path).toBe('/projects/personal/workflows'),
			);
			expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Projects');
		});

		it('opens the first project also when the user collapsed the panel', async () => {
			const result = setupProjects(undefined, { collapsed: true });

			await openProjects(result);

			await waitFor(() =>
				expect(result.router.currentRoute.value.path).toBe('/projects/personal/workflows'),
			);
			expect(result.queryByTestId('app-nav-docked')).not.toBeInTheDocument();
		});

		it('selects Projects in the rail after its click, also with the panel collapsed', async () => {
			const result = setupProjects(undefined, { collapsed: true });
			const icon = (item: HTMLElement) => within(item).getByTestId('rail-icon').dataset.icon;

			await openProjects(result);
			await waitFor(() =>
				expect(result.router.currentRoute.value.path).toBe('/projects/personal/workflows'),
			);

			expect(icon(result.getByTestId('app-nav-projects'))).toBe('box-filled');
			expect(icon(result.getByTestId('app-nav-overview'))).toBe('house');
		});

		it('keeps a full-view page, such as a shared workflow, open', async () => {
			isFullViewPage.value = true;
			const result = setupProjects();
			await result.router.push('/workflows');

			await openProjects(result);

			expect(result.router.currentRoute.value.path).toBe('/workflows');
		});

		it('keeps the open page while Projects is already the selected item', async () => {
			activeItemId.value = 'projects';
			navProjects.value[2] = { ...navProjects.value[2], isCurrent: true };
			const result = setupProjects();
			await result.router.push('/projects/p2/workflows');

			await openProjects(result);

			expect(result.router.currentRoute.value.path).toBe('/projects/p2/workflows');
			expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Projects');
		});

		it('leaves a project with its own rail item for the first project', async () => {
			activeItemId.value = 'project-p1';
			navProjects.value[1] = { ...navProjects.value[1], isCurrent: true };
			const result = setupProjects();
			await result.router.push('/projects/p1/workflows');

			await openProjects(result);

			await waitFor(() =>
				expect(result.router.currentRoute.value.path).toBe('/projects/personal/workflows'),
			);
		});

		it('returns to the last page the user opened from Projects', async () => {
			const result = setupProjects();
			// The user opens a page of Sales, which has no rail item, so Projects is selected.
			activeItemId.value = 'projects';
			await result.router.push('/projects/p2/workflows?sort=nameAsc');
			// The user then leaves for another page.
			activeItemId.value = 'overview';
			await result.router.push('/overview');

			await openProjects(result);

			await waitFor(() =>
				expect(result.router.currentRoute.value.fullPath).toBe(
					'/projects/p2/workflows?sort=nameAsc',
				),
			);
		});

		it('does not return to a page of a project with its own rail item', async () => {
			localStorage.setItem(
				'appNavigation.lastProjectsPage',
				JSON.stringify({ projectId: 'p1', path: '/projects/p1/workflows?sort=nameAsc' }),
			);
			const result = setupProjects();
			// The docked Projects panel stays selected while the user opens pinned P1 from it.
			activeItemId.value = 'projects';
			await result.router.push('/projects/p1/workflows');
			activeItemId.value = 'overview';
			await result.router.push('/overview');

			await openProjects(result);

			await waitFor(() =>
				expect(result.router.currentRoute.value.path).toBe('/projects/personal/workflows'),
			);
		});

		it('opens the first project when the last page belongs to a project that is gone', async () => {
			localStorage.setItem(
				'appNavigation.lastProjectsPage',
				JSON.stringify({ projectId: 'gone', path: '/projects/gone/workflows' }),
			);
			const result = setupProjects();

			await openProjects(result);

			await waitFor(() =>
				expect(result.router.currentRoute.value.path).toBe('/projects/personal/workflows'),
			);
		});

		it('opens the first project when the last page no longer exists', async () => {
			localStorage.setItem(
				'appNavigation.lastProjectsPage',
				JSON.stringify({ projectId: 'p2', path: '/projects/p2/removed-page' }),
			);
			const result = setupProjects();

			await openProjects(result);

			await waitFor(() =>
				expect(result.router.currentRoute.value.path).toBe('/projects/personal/workflows'),
			);
			expect(localStorage.getItem('appNavigation.lastProjectsPage')).not.toContain('removed-page');
		});

		it('selects Projects in the rail, in place of the open page, while its panel shows', async () => {
			const result = setupProjects();
			const projects = result.getByTestId('app-nav-projects');
			const overview = result.getByTestId('app-nav-overview');
			const icon = (item: HTMLElement) => within(item).getByTestId('rail-icon').dataset.icon;

			await openProjects(result);
			expect(icon(projects)).toBe('box-filled');
			expect(icon(overview)).toBe('house');
			// The open page is still the current page.
			expect(overview).toHaveAttribute('aria-current', 'page');

			await fireEvent.click(projects);
			expect(icon(projects)).toBe('box-filled');

			// The item of the open page brings back its own panel.
			await fireEvent.click(overview);
			await waitFor(() => expect(icon(overview)).toBe('house-filled'));
			expect(icon(projects)).toBe('box');
			expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Overview');
		});

		it('lists every project by name and opens one to show its pages', async () => {
			const result = setupProjects();
			const list = await openProjects(result);

			const rows = within(list).getAllByTestId('app-nav-projects-toggle');
			expect(rows.map((row) => row.textContent?.trim())).toEqual([
				'Personal',
				'Marketing',
				'Sales',
			]);
			// The pages of a shut project stay in the page, out of reach, so they can slide open.
			const salesPages = document.getElementById(rows[2].getAttribute('aria-controls') ?? '');
			expect(rows[2]).toHaveAttribute('aria-expanded', 'false');
			expect(salesPages).toHaveAttribute('inert');

			await fireEvent.click(rows[2]);
			expect(rows[2]).toHaveAttribute('aria-expanded', 'true');
			expect(salesPages).not.toHaveAttribute('inert');
			expect(within(salesPages!).getByText('Sales workflows')).toBeInTheDocument();
		});

		it('opens the project of the open page', async () => {
			navProjects.value[2].isCurrent = true;
			const result = setupProjects();
			const list = await openProjects(result);

			expect(within(list).getByText('Sales workflows')).toBeInTheDocument();
			const entries = within(list).getAllByTestId('app-nav-projects-project');
			expect(entries.map((entry) => entry.dataset.current)).toEqual(['false', 'false', 'true']);
		});

		it('keeps the Projects panel after a page opens from it', async () => {
			navProjects.value[1].isCurrent = true;
			const result = setupProjects();
			const list = await openProjects(result);

			// The open project has a rail item of its own, but the panel stays on Projects.
			activeItemId.value = 'project:p1';
			await fireEvent.click(within(list).getByText('Marketing workflows'));
			await result.router.push('/workflows');

			await waitFor(() =>
				expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Projects'),
			);
		});

		it('keeps the Projects panel while the user moves inside project pages', async () => {
			navProjects.value[1].isCurrent = true;
			const result = setupProjects();
			const list = await openProjects(result);

			activeItemId.value = 'project:p1';
			await fireEvent.click(within(list).getByText('Marketing workflows'));
			await result.router.push('/workflows');
			// A folder in the page's list opens without the panel.
			await result.router.push('/projects/p1/folders/f1/workflows');

			await waitFor(() =>
				expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Projects'),
			);

			// A page outside a project shows the panel of its own item.
			activeItemId.value = 'overview';
			await result.router.push('/overview');
			await waitFor(() =>
				expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Overview'),
			);
		});

		it('docks no panel when a workflow, Agent or data table opens in full view', async () => {
			navProjects.value[1].isCurrent = true;
			const result = setupProjects();
			await openProjects(result);

			// An Agent page is inside its project, but it opens in full view.
			activeItemId.value = null;
			isFullViewPage.value = true;
			await result.router.push('/projects/p1/agents/a1');

			await waitFor(() => expect(result.queryByTestId('app-nav-docked')).not.toBeInTheDocument());
			const rail = result.getByTestId('app-nav-rail');
			expect(rail.querySelector('[aria-current="page"]')).toBeNull();
		});

		it('does not keep the Projects panel for a later navigation after a link to the open page', async () => {
			navProjects.value[1].isCurrent = true;
			const result = setupProjects();
			await result.router.push('/workflows');
			const list = await openProjects(result);

			// The link opens the page that is already open, so no navigation follows.
			await fireEvent.click(within(list).getByText('Marketing workflows'));
			activeItemId.value = 'overview';
			await result.router.push('/overview');

			await waitFor(() =>
				expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Overview'),
			);
		});

		it('keeps the docked Projects panel when it pins the project of the open page', async () => {
			// An unpinned project page selects Projects, which docks its panel.
			activeItemId.value = 'projects';
			const salesItem: AppNavRailItem = {
				id: 'project:p2',
				label: 'Sales',
				icon: { type: 'icon', value: 'layers' },
				to: '/projects/p2',
				group: 'project',
				testId: 'app-nav-project-sales',
			};
			const result = setupProjects(
				() => {
					const favoritesStore = mockedStore(useFavoritesStore);
					favoritesStore.isFavorite = vi.fn(() => false);
					// The pinned project gets its own rail item, and becomes the active item.
					favoritesStore.toggleFavorite = vi.fn(async () => {
						railItems.push(salesItem);
						activeItemId.value = salesItem.id;
					});
				},
				{ collapsed: false },
			);
			expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Projects');

			const list = result.getByTestId('app-nav-projects-list');
			try {
				await fireEvent.click(within(list).getAllByTestId('app-nav-projects-favorite')[1]);

				await waitFor(() => expect(activeItemId.value).toBe(salesItem.id));
				expect(panelTitle(result.getByTestId('app-nav-docked'))).toBe('Projects');
			} finally {
				const index = railItems.findIndex((item) => item.id === salesItem.id);
				if (index !== -1) railItems.splice(index, 1);
			}
		});

		it('starts no pin drag from a page link of a project', async () => {
			const result = setupProjects();
			const list = await openProjects(result);
			const [, , salesToggle] = within(list).getAllByTestId('app-nav-projects-toggle');
			await fireEvent.click(salesToggle);

			const link = within(list).getByText('Sales workflows');
			const setData = vi.fn();
			const event = new Event('dragstart', { bubbles: true, cancelable: true });
			Object.defineProperty(event, 'dataTransfer', { value: { setData } });
			link.dispatchEvent(event);
			await nextTick();

			expect(setData).not.toHaveBeenCalled();
			await fireEvent.dragOver(result.getByTestId('app-nav-rail'));
			expect(result.queryByTestId('app-nav-drop-slot')).not.toBeInTheDocument();
		});

		it('stars and unstars a team project, but not Personal', async () => {
			const result = setupProjects();
			const list = await openProjects(result);

			const stars = within(list).getAllByTestId('app-nav-projects-favorite');
			// Personal is always listed, so only the team projects have a star.
			expect(stars).toHaveLength(2);
			expect(stars[0]).toHaveAttribute('aria-label', 'Unfavorite');
			expect(stars[0]).toHaveAttribute('aria-pressed', 'true');
			expect(stars[1]).toHaveAttribute('aria-label', 'Favorite');

			const favoritesStore = mockedStore(useFavoritesStore);
			favoritesStore.isFavorite = vi.fn((id: string) => id === 'p1');
			await fireEvent.click(stars[1]);
			expect(favoritesStore.toggleFavorite).toHaveBeenCalledWith('p2', 'project');
			await fireEvent.click(stars[0]);
			expect(favoritesStore.toggleFavorite).toHaveBeenCalledWith('p1', 'project');
		});

		it('lists the favorites first, with a starred project under Favorites only', async () => {
			navFavorites.value = [
				{
					id: 'project:p1',
					label: 'Marketing',
					icon: navProjects.value[1].icon,
					to: '/',
					projectId: 'p1',
				},
				{
					id: 'favorite:wf-1',
					label: 'Daily report',
					icon: { type: 'icon', value: 'workflow' },
					to: '/workflows',
					link: {
						id: 'wf-1',
						label: 'Daily report',
						icon: 'workflow',
						to: '/workflows',
						active: false,
						favorite: { resourceId: 'wf-1', resourceType: 'workflow' },
					},
				},
			];
			const result = setupProjects();
			const list = await openProjects(result);

			const favorites = result.getByTestId('app-nav-tree-favorites');
			const projects = result.getByTestId('app-nav-tree-projects');
			const names = (group: HTMLElement) =>
				within(group)
					.queryAllByTestId('app-nav-projects-toggle')
					.map((row) => row.textContent?.trim());
			expect(names(favorites)).toEqual(['Marketing']);
			expect(within(favorites).getByText('Daily report')).toBeInTheDocument();
			expect(names(projects)).toEqual(['Personal', 'Sales']);

			await fireEvent.click(within(list).getByTestId('app-nav-unfavorite'));
			expect(mockedStore(useFavoritesStore).toggleFavorite).toHaveBeenCalledWith(
				'wf-1',
				'workflow',
			);
		});

		it('says how to add favorites while there are none', async () => {
			const result = setupProjects();
			await openProjects(result);

			expect(
				within(result.getByTestId('app-nav-tree-favorites')).getByTestId('app-nav-tree-empty'),
			).toBeInTheDocument();
		});

		it('creates a project from the panel', async () => {
			const result = setupProjects();
			const list = await openProjects(result);

			await fireEvent.click(within(list).getByTestId('app-nav-projects-create'));

			expect(createProject).toHaveBeenCalledWith('navigation_rail');
		});

		it('opens the upgrade page when the instance is at its project limit', async () => {
			const result = setupProjects(() => {
				mockedStore(useProjectsStore).hasTeamProjectQuota = false;
			});
			const list = await openProjects(result);

			await fireEvent.click(within(list).getByTestId('app-nav-projects-create'));

			expect(createProject).not.toHaveBeenCalled();
			expect(goToUpgrade).toHaveBeenCalledWith('rbac', 'upgrade-rbac');
		});

		it.each([
			[
				'the user may not create projects',
				() => {
					mockedStore(useProjectsStore).hasPermissionToCreateProjects = false;
				},
			],
			[
				'the instance is protected',
				() => {
					mockedStore(useSourceControlStore).preferences = {
						...mockedStore(useSourceControlStore).preferences,
						branchReadOnly: true,
					};
				},
			],
		])('disables the create button when %s', async (_, before) => {
			const result = setupProjects(before);
			const list = await openProjects(result);

			const create = within(list).getByTestId('app-nav-projects-create');
			expect(create).toHaveAttribute('aria-disabled', 'true');
			await fireEvent.click(create);

			expect(createProject).not.toHaveBeenCalled();
			expect(goToUpgrade).not.toHaveBeenCalled();
		});

		it('hides the create button without team projects', async () => {
			const result = setupProjects(() => {
				mockedStore(useProjectsStore).isTeamProjectFeatureEnabled = false;
			});
			const list = await openProjects(result);

			expect(within(list).queryByTestId('app-nav-projects-create')).not.toBeInTheDocument();
		});
	});

	describe('expanded', () => {
		it('shows no panel and no active rail item on a page that no item owns', () => {
			activeItemId.value = null;
			const { queryByTestId, getByTestId } = setup({ collapsed: false });

			expect(queryByTestId('app-nav-docked')).not.toBeInTheDocument();
			expect(getByTestId('app-nav-overview')).not.toHaveAttribute('aria-current');
			expect(getByTestId('app-nav-project')).not.toHaveAttribute('aria-current');
		});

		it('floats a hovered panel on a page that no item owns', async () => {
			vi.useFakeTimers();
			activeItemId.value = null;
			const { getByTestId, queryByTestId } = setup({ collapsed: false });

			await fireEvent.mouseEnter(getByTestId('app-nav-project'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);

			await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());
			expect(queryByTestId('app-nav-docked')).not.toBeInTheDocument();
		});

		it('docks the panel of the active item in the layout', () => {
			const { getByTestId, queryByTestId } = setup({ collapsed: false });

			expect(panelTitle(getByTestId('app-nav-panel'))).toBe('Overview');
			expect(getByTestId('app-nav-panel')).toHaveTextContent('overview workflows');
			expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument();
		});

		it('opens no floating panel on hover', async () => {
			vi.useFakeTimers();
			const { getByTestId, queryByTestId } = setup({ collapsed: false });

			await fireEvent.mouseEnter(getByTestId('app-nav-project'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY * 2);

			expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument();
			expect(panelTitle(getByTestId('app-nav-panel'))).toBe('Overview');
		});

		it('collapses with the panel toggle', async () => {
			const { getByTestId, queryByTestId, uiStore } = setup({ collapsed: false });

			await fireEvent.click(getByTestId('app-nav-toggle'));

			expect(uiStore.toggleSidebarMenuCollapse).toHaveBeenCalledTimes(1);
			expect(queryByTestId('app-nav-panel')).not.toBeInTheDocument();
		});

		it('follows the route when the active item changes', async () => {
			const { getByTestId } = setup({ collapsed: false });

			activeItemId.value = 'project:p1';

			await waitFor(() => expect(panelTitle(getByTestId('app-nav-panel'))).toBe('Marketing'));
		});
	});

	describe('collapsed', () => {
		it('shows only the rail', () => {
			const { queryByTestId } = setup({ collapsed: true });

			expect(queryByTestId('app-nav-panel')).not.toBeInTheDocument();
		});

		it('floats the panel of a hovered item after a short delay', async () => {
			vi.useFakeTimers();
			const { getByTestId, queryByTestId } = setup({ collapsed: true });

			await fireEvent.mouseEnter(getByTestId('app-nav-project'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY - 1);
			await Promise.resolve();
			expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument();

			vi.advanceTimersByTime(1);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());
			expect(panelTitle(getByTestId('app-nav-floating'))).toBe('Marketing');
		});

		describe('leaving the floating panel', () => {
			// The panel floats 4px past the rail, from x 56 to 296.
			const panelRect = { left: 56, right: 296, top: 4, bottom: 804, width: 240, height: 800 };
			const nearEdge = { clientX: panelRect.right + PEEK_EDGE_BUFFER - 2, clientY: 100 };
			const farAway = { clientX: panelRect.right + PEEK_EDGE_BUFFER + 200, clientY: 100 };

			async function openPanel() {
				vi.useFakeTimers();
				const rendered = setup({ collapsed: true });
				await fireEvent.mouseEnter(rendered.getByTestId('app-nav-project'));
				vi.advanceTimersByTime(PEEK_OPEN_DELAY);
				await waitFor(() => expect(rendered.queryByTestId('app-nav-floating')).toBeInTheDocument());
				const floating = rendered.getByTestId('app-nav-floating');
				vi.spyOn(floating, 'getBoundingClientRect').mockReturnValue(panelRect as DOMRect);
				return { ...rendered, floating };
			}

			it('keeps the panel open while the pointer crosses the gap from the rail into it', async () => {
				const { getByTestId, floating } = await openPanel();

				await fireEvent.mouseLeave(getByTestId('app-nav-rail'), { clientX: 54, clientY: 100 });
				vi.advanceTimersByTime(PEEK_CLOSE_DELAY / 2);
				await fireEvent.mouseEnter(floating);
				vi.advanceTimersByTime(PEEK_EDGE_LINGER * 2);
				await Promise.resolve();

				expect(panelTitle(getByTestId('app-nav-floating'))).toBe('Marketing');
			});

			it('closes at once when the pointer leaves for the page', async () => {
				const { queryByTestId, floating } = await openPanel();

				await fireEvent.mouseLeave(floating, farAway);

				await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
			});

			it('stays a while when the pointer rests just past its edge', async () => {
				const { queryByTestId, floating } = await openPanel();

				await fireEvent.mouseLeave(floating, nearEdge);
				vi.advanceTimersByTime(PEEK_EDGE_LINGER - 1);
				await Promise.resolve();
				expect(queryByTestId('app-nav-floating')).toBeInTheDocument();

				vi.advanceTimersByTime(1);
				await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
			});

			it('stays when the pointer comes back from just past its edge', async () => {
				const { getByTestId, floating } = await openPanel();

				await fireEvent.mouseLeave(floating, nearEdge);
				vi.advanceTimersByTime(PEEK_EDGE_LINGER / 2);
				await fireEvent.mouseEnter(floating);
				vi.advanceTimersByTime(PEEK_EDGE_LINGER * 2);
				await Promise.resolve();

				expect(panelTitle(getByTestId('app-nav-floating'))).toBe('Marketing');
			});

			it('closes at once when the pointer moves on from just past its edge', async () => {
				const { queryByTestId, floating } = await openPanel();

				await fireEvent.mouseLeave(floating, nearEdge);
				document.dispatchEvent(new MouseEvent('pointermove', { ...nearEdge, bubbles: true }));
				await Promise.resolve();
				expect(queryByTestId('app-nav-floating')).toBeInTheDocument();

				document.dispatchEvent(new MouseEvent('pointermove', { ...farAway, bubbles: true }));
				await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
			});
		});

		it('closes a panel that keyboard focus opened when focus leaves the navigation', async () => {
			vi.useFakeTimers();
			const { getByTestId, queryByTestId } = setup({ collapsed: true });
			const item = getByTestId('app-nav-project');

			await fireEvent.focus(item);
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());

			await fireEvent.focusOut(item, { relatedTarget: document.body });
			await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
		});

		it('closes a floating panel on a click outside the navigation, but not on a click in it', async () => {
			vi.useFakeTimers();
			const { getByTestId, queryByTestId } = setup({ collapsed: true });
			await fireEvent.focus(getByTestId('app-nav-project'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());

			await fireEvent.pointerDown(getByTestId('app-nav-floating'));
			expect(queryByTestId('app-nav-floating')).toBeInTheDocument();

			// During a layout change, the next navigation mounts beside this one.
			const nextNavigation = document.createElement('nav');
			nextNavigation.setAttribute('data-app-navigation', '');
			document.body.appendChild(nextNavigation);
			await fireEvent.pointerDown(nextNavigation);
			expect(queryByTestId('app-nav-floating')).toBeInTheDocument();
			nextNavigation.remove();

			// The page takes no focus, so only the click tells the panel to close.
			await fireEvent.pointerDown(document.body);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
		});

		it('keeps the panel while focus stays in the navigation or goes nowhere, and closes it on Escape', async () => {
			vi.useFakeTimers();
			const { getByTestId, queryByTestId } = setup({ collapsed: true });
			const item = getByTestId('app-nav-project');
			await fireEvent.focus(item);
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());

			await fireEvent.focusOut(item, { relatedTarget: getByTestId('app-nav-toggle') });
			expect(queryByTestId('app-nav-floating')).toBeInTheDocument();
			// A click on the panel title moves focus to no element.
			await fireEvent.focusOut(item, { relatedTarget: null });
			expect(queryByTestId('app-nav-floating')).toBeInTheDocument();

			await fireEvent.keyDown(getByTestId('app-nav-toggle'), { key: 'Escape' });
			await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
		});

		it('pins the floating panel open with its toggle', async () => {
			vi.useFakeTimers();
			const { getByTestId, uiStore } = setup({ collapsed: true });
			await fireEvent.mouseEnter(getByTestId('app-nav-project'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);
			await waitFor(() => expect(getByTestId('app-nav-floating')).toBeInTheDocument());

			const toggle = getByTestId('app-nav-floating').querySelector(
				'[data-test-id="app-nav-toggle"]',
			);
			await fireEvent.click(toggle!);

			expect(uiStore.toggleSidebarMenuCollapse).toHaveBeenCalledTimes(1);
			expect(uiStore.sidebarMenuCollapsed).toBe(false);
			// The pinned panel keeps the hovered item, not the active one.
			await waitFor(() => expect(panelTitle(getByTestId('app-nav-docked'))).toBe('Marketing'));
		});

		it('shows the panel of the open page when the pinned item leaves the rail', async () => {
			vi.useFakeTimers();
			const { getByTestId } = setup({ collapsed: true });
			await fireEvent.mouseEnter(getByTestId('app-nav-project'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);
			await waitFor(() => expect(getByTestId('app-nav-floating')).toBeInTheDocument());
			const toggle = getByTestId('app-nav-floating').querySelector(
				'[data-test-id="app-nav-toggle"]',
			);
			await fireEvent.click(toggle!);
			await waitFor(() => expect(panelTitle(getByTestId('app-nav-docked'))).toBe('Marketing'));

			// Unstarring the project takes it off the rail without a navigation.
			const [marketing] = railItems.splice(1, 1);
			try {
				await waitFor(() => expect(panelTitle(getByTestId('app-nav-docked'))).toBe('Overview'));
			} finally {
				railItems.splice(1, 0, marketing);
			}
		});

		it('keeps the floating panel open after a rail click, until the pointer leaves', async () => {
			vi.useFakeTimers();
			const { getByTestId, queryByTestId, router } = setup({ collapsed: true });
			await fireEvent.mouseEnter(getByTestId('app-nav-project'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());

			await fireEvent.click(getByTestId('app-nav-project'));
			await router.push('/projects/p1');
			vi.advanceTimersByTime(PEEK_CLOSE_DELAY);

			expect(queryByTestId('app-nav-floating')).toBeInTheDocument();

			await fireEvent.mouseLeave(getByTestId('app-nav-rail'), { clientX: 800, clientY: 100 });

			await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
		});
	});

	describe('collapsed panel strip', () => {
		const projectsItem: AppNavRailItem = {
			id: 'projects',
			label: 'Favorites and projects',
			icon: { type: 'icon', value: 'box' },
			group: 'project',
			testId: 'app-nav-projects',
		};

		beforeEach(() => {
			projectsNavVariant.value = 'rail';
			isPanelStripEnabled.value = true;
			collapsedRailVariant.value = 'grouped';
			isRailExpanded.value = false;
			railItems.push(projectsItem);
			activeItemId.value = 'projects';
			const operations = navProject('ops', 'Operations', false);
			operations.isCurrent = true;
			operations.links = [
				{ ...operations.links[0], active: true },
				{
					id: VIEWS.PROJECT_SETTINGS,
					label: 'Project settings',
					icon: 'settings',
					to: '/projects/p1',
					active: false,
				},
			];
			navProjects.value = [navProject('personal', 'Personal', true), operations];
		});

		afterEach(() => {
			railItems.splice(railItems.indexOf(projectsItem), 1);
			collapsedRailVariant.value = 'icons';
			isRailExpanded.value = true;
			navProjects.value = [];
		});

		it("leaves the open project's pages as icons when the panel is unpinned", () => {
			const { getByTestId, getAllByTestId } = setup({ collapsed: true });

			expect(getByTestId('app-nav-strip')).toHaveAttribute('aria-label', 'Operations pages');
			const links = getAllByTestId('app-nav-strip-link');
			expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
				'Operations workflows',
				'Project settings',
			]);
			expect(links[0]).toHaveAttribute('aria-current', 'page');
		});

		it('shows no strip while the panel is pinned, or outside a project', async () => {
			const pinned = setup({ collapsed: false });
			expect(pinned.queryByTestId('app-nav-strip')).not.toBeInTheDocument();
			pinned.unmount();

			const { queryByTestId } = setup({ collapsed: true });
			activeItemId.value = 'overview';
			await waitFor(() => expect(queryByTestId('app-nav-strip')).not.toBeInTheDocument());
		});

		it('opens the projects panel over the strip on hover, and pins it back', async () => {
			vi.useFakeTimers();
			const { getByTestId, queryByTestId, uiStore } = setup({ collapsed: true });
			await fireEvent.mouseEnter(getByTestId('app-nav-strip'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());
			expect(panelTitle(getByTestId('app-nav-floating'))).toBe('Projects');

			const toggle = getByTestId('app-nav-floating').querySelector(
				'[data-test-id="app-nav-toggle"]',
			);
			await fireEvent.click(toggle!);

			expect(uiStore.sidebarMenuCollapsed).toBe(false);
			await waitFor(() => expect(queryByTestId('app-nav-strip')).not.toBeInTheDocument());
			expect(getByTestId('app-nav-docked')).toBeInTheDocument();
		});

		it("opens the project's own panel from the strip when the project has a rail item", async () => {
			vi.useFakeTimers();
			collapsedRailVariant.value = 'icons';
			activeItemId.value = 'project:ops';
			railItems.push({ ...railItems[1], id: 'project:ops', label: 'Operations' });
			try {
				const { getByTestId, queryByTestId } = setup({ collapsed: true });
				expect(getByTestId('app-nav-strip')).toHaveAttribute('aria-label', 'Operations pages');

				await fireEvent.mouseEnter(getByTestId('app-nav-strip'));
				vi.advanceTimersByTime(PEEK_OPEN_DELAY);
				await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());
				expect(getByTestId('app-nav-floating')).toHaveTextContent('project:ops workflows');
			} finally {
				railItems.pop();
			}
		});

		it('shows no strip when the prototype turns it off', () => {
			isPanelStripEnabled.value = false;
			const { queryByTestId } = setup({ collapsed: true });

			expect(queryByTestId('app-nav-strip')).not.toBeInTheDocument();
		});
	});
});
