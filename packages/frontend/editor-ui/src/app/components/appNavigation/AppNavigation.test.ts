import { computed, defineComponent, reactive, ref } from 'vue';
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
import { isRailExpanded } from './railExpanded';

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
const navProject = (id: string, label: string): AppNavProject => {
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
		isCurrent: false,
		to: `/projects/${id}/workflows`,
		links,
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
		activeItemId.value = 'overview';
		isFullViewPage.value = false;
		// Most tests look at the rail without names, which leaves the most room to the page.
		isRailExpanded.value = false;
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

	describe('projects in the rail', () => {
		beforeEach(() => {
			navProjects.value = [
				navProject('personal', 'Personal'),
				navProject('p1', 'Marketing'),
				navProject('p2', 'Sales'),
			];
			navFavorites.value = [];
		});

		function setupProjects(before?: () => void, { collapsed = false } = {}) {
			return setup({
				collapsed,
				before: () => {
					const projectsStore = mockedStore(useProjectsStore);
					projectsStore.isTeamProjectFeatureEnabled = true;
					projectsStore.hasTeamProjectQuota = true;
					projectsStore.hasPermissionToCreateProjects = true;
					before?.();
				},
			});
		}

		it('shows the names of the rail items after its toggle, and hides them again', async () => {
			const result = setupProjects();
			const toggle = result.getByTestId('app-nav-rail-toggle');
			expect(toggle).toHaveAttribute('aria-expanded', 'false');
			expect(result.queryByTestId('app-nav-rail-heading-project')).not.toBeInTheDocument();

			await fireEvent.click(toggle);

			expect(toggle).toHaveAttribute('aria-expanded', 'true');
			expect(isRailExpanded.value).toBe(true);
			expect(result.getByTestId('app-nav-rail-heading-project')).toHaveTextContent('Projects');

			await fireEvent.click(toggle);
			expect(isRailExpanded.value).toBe(false);
		});

		it("switches projects from the panel's title while the rail shows no names", async () => {
			activeItemId.value = 'project:p1';
			const result = setupProjects();

			expect(
				within(result.getByTestId('app-nav-docked')).getByTestId('app-nav-project-switcher'),
			).toHaveTextContent('Marketing');
		});

		it('shows the plain project name as the panel title while the rail shows names', async () => {
			activeItemId.value = 'project:p1';
			isRailExpanded.value = true;
			const result = setupProjects();

			const docked = result.getByTestId('app-nav-docked');
			expect(within(docked).queryByTestId('app-nav-project-switcher')).not.toBeInTheDocument();
			expect(panelTitle(docked)).toBe('Marketing');
		});

		it('docks no panel when a workflow, Agent or data table opens in full view', async () => {
			activeItemId.value = 'project:p1';
			const result = setupProjects();
			expect(result.getByTestId('app-nav-docked')).toBeInTheDocument();

			// An Agent page is inside its project, but it opens in full view.
			activeItemId.value = null;
			isFullViewPage.value = true;
			await result.router.push('/projects/p1/agents/a1');

			await waitFor(() => expect(result.queryByTestId('app-nav-docked')).not.toBeInTheDocument());
			const rail = result.getByTestId('app-nav-rail');
			expect(rail.querySelector('[aria-current="page"]')).toBeNull();
		});

		it('creates a project from the rail', async () => {
			const result = setupProjects();

			await fireEvent.click(result.getByTestId('app-nav-create-project'));

			expect(createProject).toHaveBeenCalledWith('navigation_rail');
		});

		it('opens the upgrade page when the instance is at its project limit', async () => {
			const result = setupProjects(() => {
				mockedStore(useProjectsStore).hasTeamProjectQuota = false;
			});

			await fireEvent.click(result.getByTestId('app-nav-create-project'));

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

			const create = result.getByTestId('app-nav-create-project');
			expect(create).toHaveAttribute('aria-disabled', 'true');
			await fireEvent.click(create);

			expect(createProject).not.toHaveBeenCalled();
			expect(goToUpgrade).not.toHaveBeenCalled();
		});

		it('hides the create button without team projects', () => {
			const result = setupProjects(() => {
				mockedStore(useProjectsStore).isTeamProjectFeatureEnabled = false;
			});

			expect(result.queryByTestId('app-nav-create-project')).not.toBeInTheDocument();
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
});
