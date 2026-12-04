import { computed, defineComponent, ref } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import { fireEvent, waitFor } from '@testing-library/vue';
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
import type { AppNavRailItem, AppNavSection } from './useAppNavigation';
import { PEEK_CLOSE_DELAY, PEEK_OPEN_DELAY } from './useNavigationPeek';

const activeItemId = ref<string | null>('overview');
const topUp = vi.fn();

const railItems: AppNavRailItem[] = [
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
];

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
		railItems: computed(() => railItems),
		activeItemId: computed(() => activeItemId.value),
		sectionsFor,
		railItemById: (id: string | null | undefined) => railItems.find((item) => item.id === id),
	}),
}));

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
			...['/', '/overview', '/projects/p1', '/workflows'].map((path) => ({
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
	});

	afterEach(() => {
		vi.useRealTimers();
		createProject.mockClear();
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

	describe('create project', () => {
		function setupCreate(options: {
			quota?: boolean;
			permission?: boolean;
			readOnly?: boolean;
		}) {
			return setup({
				collapsed: true,
				before: () => {
					const projectsStore = mockedStore(useProjectsStore);
					projectsStore.isTeamProjectFeatureEnabled = true;
					projectsStore.hasTeamProjectQuota = options.quota ?? true;
					projectsStore.hasPermissionToCreateProjects = options.permission ?? true;
					mockedStore(useSourceControlStore).preferences = {
						...mockedStore(useSourceControlStore).preferences,
						branchReadOnly: options.readOnly ?? false,
					};
				},
			});
		}

		it('creates a project from the end of the project list', async () => {
			const { getByTestId } = setupCreate({});

			await fireEvent.click(getByTestId('app-nav-create-project'));

			expect(createProject).toHaveBeenCalledWith('navigation_rail');
		});

		it('opens the upgrade page when the instance is at its project limit', async () => {
			const { getByTestId } = setupCreate({ quota: false });

			const button = getByTestId('app-nav-create-project');
			expect(button).not.toHaveAttribute('aria-disabled', 'true');
			await fireEvent.click(button);
			expect(createProject).not.toHaveBeenCalled();
			expect(goToUpgrade).toHaveBeenCalledWith('rbac', 'upgrade-rbac');
		});

		it.each([
			['the user may not create projects', { permission: false }],
			['the instance is protected', { readOnly: true }],
		])('disables the button, and says why, when %s', async (_, options) => {
			const { getByTestId } = setupCreate(options);

			const button = getByTestId('app-nav-create-project');
			// The button keeps focus, so keyboard and screen reader users learn the reason.
			expect(button).toHaveAttribute('aria-disabled', 'true');
			expect(button).not.toHaveAttribute('disabled');
			const reasonId = button.getAttribute('aria-describedby');
			expect(reasonId && document.getElementById(reasonId)?.textContent?.trim()).toBeTruthy();

			await fireEvent.click(button);
			expect(createProject).not.toHaveBeenCalled();
			expect(goToUpgrade).not.toHaveBeenCalled();
		});

		it('hides the button without team projects', () => {
			const { queryByTestId } = setup({
				collapsed: true,
				before: () => {
					mockedStore(useProjectsStore).isTeamProjectFeatureEnabled = false;
				},
			});

			expect(queryByTestId('app-nav-create-project')).not.toBeInTheDocument();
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

		it('keeps the panel open while the pointer moves into it, and closes it after leaving', async () => {
			vi.useFakeTimers();
			const { getByTestId, queryByTestId } = setup({ collapsed: true });
			await fireEvent.mouseEnter(getByTestId('app-nav-project'));
			vi.advanceTimersByTime(PEEK_OPEN_DELAY);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).toBeInTheDocument());
			const floating = getByTestId('app-nav-floating');

			await fireEvent.mouseLeave(getByTestId('app-nav-rail'));
			vi.advanceTimersByTime(PEEK_CLOSE_DELAY / 2);
			await fireEvent.mouseEnter(floating);
			vi.advanceTimersByTime(PEEK_CLOSE_DELAY * 2);
			await Promise.resolve();
			expect(panelTitle(getByTestId('app-nav-floating'))).toBe('Marketing');

			await fireEvent.mouseLeave(floating);
			vi.advanceTimersByTime(PEEK_CLOSE_DELAY);
			await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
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

			await fireEvent.mouseLeave(getByTestId('app-nav-rail'));
			vi.advanceTimersByTime(PEEK_CLOSE_DELAY);

			await waitFor(() => expect(queryByTestId('app-nav-floating')).not.toBeInTheDocument());
		});
	});
});
