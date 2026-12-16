import { computed, defineComponent, reactive, ref } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useUIStore } from '@/app/stores/ui.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useInboxStore } from '@n8n/frontend-module-inbox';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import AppNavigation from './AppNavigation.vue';
import type {
	AppNavProject,
	AppNavRailItem,
	AppNavSection,
	AppNavSettingsPanel,
} from './useAppNavigation';
import { APP_NAV_OVERLAY_CLOSE_DELAY } from './appNavigation.constants';

const activeItemId = ref<string | null>('overview');
const isSolo = ref(false);

// Reactive, so a test can add an item.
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
		id: 'projects',
		label: 'Projects',
		icon: { type: 'icon', value: 'layers' },
		group: 'main',
		testId: 'app-nav-projects',
	},
]);

const favorites = ref<AppNavSection>({ id: 'overview-favorites', title: 'Starred', links: [] });
const sectionsFor = (itemId: string | null | undefined): AppNavSection[] =>
	itemId === 'overview' ? [favorites.value] : [];

const navProjects = ref<AppNavProject[]>([]);
const navProject = (id: string, label: string, isPinned = false): AppNavProject => ({
	id,
	label,
	icon: { type: 'icon', value: 'layers' },
	isPersonal: id === 'personal',
	isPinned,
	isCurrent: false,
	to: `/projects/${id}/workflows`,
	links: [],
});

const settingsPanel = ref<AppNavSettingsPanel | null>(null);
const selectSettingsLink = vi.fn();

vi.mock('./useAppNavigation', async (importOriginal) => ({
	...(await importOriginal<typeof import('./useAppNavigation')>()),
	useAppNavigation: () => ({
		railItems: computed(() => [...railItems]),
		activeItemId: computed(() => activeItemId.value),
		isSolo: computed(() => isSolo.value),
		isFullViewPage: computed(() => false),
		sectionsFor,
		railItemById: (id: string | null | undefined) => railItems.find((item) => item.id === id),
		projects: computed(() => navProjects.value),
		panelOverride: computed(() => null),
		settingsPanel: computed(() => settingsPanel.value),
		selectSettingsLink,
	}),
}));

const createProject = vi.hoisted(() => vi.fn());
const goToUpgrade = vi.hoisted(() => vi.fn());
vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({ goToUpgrade }),
}));
vi.mock('@/app/composables/useGlobalEntityCreation', () => ({
	useGlobalEntityCreation: () => ({ createProject }),
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiAvailable: () => ref(false),
}));

const Empty = defineComponent({ template: '<div />' });

const renderComponent = createComponentRenderer(AppNavigation, {
	global: {
		stubs: {
			// A menu trigger, like the real account menu, so a test can open and close its menu.
			MainSidebarAccountMenu: {
				template:
					'<button data-test-id="account-menu" aria-haspopup="menu" aria-expanded="false" />',
			},
			MainSidebarSourceControl: { template: '<div data-test-id="source-control" />' },
			SourceControlRailButton: { template: '<div data-test-id="source-control-rail" />' },
			McpDiscoveryEntry: { template: '<div data-test-id="mcp-discovery" />' },
		},
	},
});

function setup({ collapsed, before }: { collapsed: boolean; before?: () => void }) {
	// The floating sidebar is shared by every navigation for a short time after one unmounts.
	// A clock far ahead makes sure that this test starts with it closed.
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.setSystemTime(Date.now() + 60_000);
	createTestingPinia();
	const projectsStore = mockedStore(useProjectsStore);
	projectsStore.isTeamProjectFeatureEnabled = false;
	projectsStore.hasPermissionToCreateProjects = false;
	projectsStore.hasTeamProjectQuota = true;
	before?.();
	const uiStore = mockedStore(useUIStore);
	uiStore.sidebarMenuCollapsed = collapsed;
	uiStore.toggleSidebarMenuCollapse = vi.fn(() => {
		uiStore.sidebarMenuCollapsed = !uiStore.sidebarMenuCollapsed;
	});

	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			...['/', '/overview', '/projects/:projectId/workflows', '/settings/personal'].map((path) => ({
				path,
				component: Empty,
			})),
			{ path: '/home', name: VIEWS.HOMEPAGE, component: Empty },
			{ path: '/insights', name: VIEWS.INSIGHTS, component: Empty },
		],
	});

	const result = renderComponent({ global: { plugins: [router] } });
	return { ...result, uiStore, projectsStore, router };
}

describe('AppNavigation', () => {
	beforeEach(() => {
		activeItemId.value = 'overview';
		isSolo.value = false;
		settingsPanel.value = null;
		navProjects.value = [];
		favorites.value = { id: 'overview-favorites', title: 'Starred', links: [] };
	});

	afterEach(() => {
		vi.useRealTimers();
		createProject.mockClear();
		goToUpgrade.mockClear();
		selectSettingsLink.mockClear();
	});

	describe('expanded', () => {
		it('shows the sidebar with the top items and the footer, and no rail', () => {
			const { getByTestId, queryByTestId } = setup({ collapsed: false });

			expect(queryByTestId('app-nav-rail')).not.toBeInTheDocument();
			const sidebar = getByTestId('app-nav-sidebar');
			expect(within(sidebar).getByTestId('app-nav-overview')).toHaveAttribute(
				'data-active',
				'true',
			);
			// The projects show under their own heading, so Projects is no top item.
			expect(within(sidebar).queryByTestId('app-nav-projects')).not.toBeInTheDocument();
			expect(within(sidebar).getByTestId('account-menu')).toBeInTheDocument();
			expect(within(sidebar).getByTestId('source-control')).toBeInTheDocument();
			expect(within(sidebar).getByTestId('mcp-discovery')).toBeInTheDocument();
		});

		it('shows the starred items', () => {
			favorites.value.links = [
				{ id: 'fav-1', label: 'Starred workflow', icon: 'workflow', to: '/', active: false },
			];
			const { getByTestId } = setup({ collapsed: false });

			expect(getByTestId('app-nav-section-favorites')).toHaveTextContent('Starred workflow');
		});

		it('shows the read-only lock only on a protected instance', () => {
			const editable = setup({ collapsed: false });
			expect(editable.queryByTestId('read-only-env-icon')).not.toBeInTheDocument();
			editable.unmount();

			const { getByTestId } = setup({
				collapsed: false,
				before: () => {
					const sourceControlStore = mockedStore(useSourceControlStore);
					sourceControlStore.preferences = {
						...sourceControlStore.preferences,
						branchReadOnly: true,
					};
				},
			});
			expect(getByTestId('read-only-env-icon')).toBeInTheDocument();
		});

		it('shows Insights only when the user can open it', () => {
			const hidden = setup({ collapsed: false });
			expect(hidden.queryByTestId('app-nav-insights')).not.toBeInTheDocument();
			hidden.unmount();

			const { getByTestId } = setup({
				collapsed: false,
				before: () => {
					mockedStore(useSettingsStore).isModuleActive = vi.fn(() => true);
					mockedStore(useRBACStore).hasScope = vi.fn(() => true);
				},
			});
			expect(getByTestId('app-nav-insights')).toBeInTheDocument();
		});

		it('collapses to the rail with its toggle', async () => {
			const { getByTestId, uiStore } = setup({ collapsed: false });

			await fireEvent.click(getByTestId('app-nav-toggle'));

			expect(uiStore.toggleSidebarMenuCollapse).toHaveBeenCalled();
			await waitFor(() => expect(getByTestId('app-nav-rail')).toBeInTheDocument());
		});
	});

	describe('projects', () => {
		it('lists Personal first, then the pinned projects, then the others', () => {
			navProjects.value = [
				navProject('p1', 'Marketing'),
				navProject('p2', 'Sales', true),
				navProject('personal', 'Personal'),
			];
			const { getAllByTestId } = setup({
				collapsed: false,
				before: () => {
					mockedStore(useProjectsStore).isTeamProjectFeatureEnabled = true;
				},
			});

			expect(
				getAllByTestId('app-nav-projects-project').map((row) => row.textContent?.trim()),
			).toEqual(['Personal', 'Sales', 'Marketing']);
		});

		it('shows the Projects heading and the create button only with team projects', () => {
			navProjects.value = [navProject('personal', 'Personal')];
			const withoutTeams = setup({ collapsed: false });
			// Personal still shows, for example to hold folders.
			expect(withoutTeams.getAllByTestId('app-nav-projects-project')).toHaveLength(1);
			expect(withoutTeams.queryByText('Projects')).not.toBeInTheDocument();
			expect(withoutTeams.queryByTestId('app-nav-projects-create')).not.toBeInTheDocument();
			withoutTeams.unmount();

			const { getByTestId } = setup({
				collapsed: false,
				before: () => {
					mockedStore(useProjectsStore).isTeamProjectFeatureEnabled = true;
				},
			});
			expect(getByTestId('app-nav-section-projects')).toHaveTextContent('Projects');
			expect(getByTestId('app-nav-projects-create')).toBeInTheDocument();
		});

		it('lists no projects for a solo user, and keeps Home selected on the personal project', () => {
			isSolo.value = true;
			navProjects.value = [navProject('personal', 'Personal')];
			activeItemId.value = 'project:personal-1';
			const { getByTestId, queryByTestId } = setup({
				collapsed: false,
				before: () => {
					mockedStore(useProjectsStore).personalProject = {
						id: 'personal-1',
					} as ReturnType<typeof useProjectsStore>['personalProject'];
				},
			});

			expect(queryByTestId('app-nav-section-projects')).not.toBeInTheDocument();
			expect(getByTestId('app-nav-overview')).toHaveAttribute('data-active', 'true');
		});

		it('creates a project from the heading', async () => {
			const { getByTestId } = setup({
				collapsed: false,
				before: () => {
					const projectsStore = mockedStore(useProjectsStore);
					projectsStore.isTeamProjectFeatureEnabled = true;
					projectsStore.hasPermissionToCreateProjects = true;
				},
			});

			await fireEvent.click(getByTestId('app-nav-projects-create'));

			expect(createProject).toHaveBeenCalledWith('navigation_rail');
			expect(goToUpgrade).not.toHaveBeenCalled();
		});

		it('opens the upgrade page when the instance is at its project limit', async () => {
			const { getByTestId } = setup({
				collapsed: false,
				before: () => {
					const projectsStore = mockedStore(useProjectsStore);
					projectsStore.isTeamProjectFeatureEnabled = true;
					projectsStore.hasPermissionToCreateProjects = true;
					projectsStore.hasTeamProjectQuota = false;
				},
			});

			await fireEvent.click(getByTestId('app-nav-projects-create'));

			expect(goToUpgrade).toHaveBeenCalledWith('rbac', 'upgrade-rbac');
			expect(createProject).not.toHaveBeenCalled();
		});

		it('disables the create button without permission', () => {
			const { getByTestId } = setup({
				collapsed: false,
				before: () => {
					mockedStore(useProjectsStore).isTeamProjectFeatureEnabled = true;
				},
			});

			expect(getByTestId('app-nav-projects-create')).toBeDisabled();
		});
	});

	describe('settings pages', () => {
		beforeEach(() => {
			settingsPanel.value = {
				title: 'Settings',
				sections: [
					{
						id: 'settings-main',
						links: [
							{
								id: 'settings-personal',
								label: 'Personal',
								icon: 'user',
								to: '/settings/personal',
								active: false,
							},
						],
					},
				],
			};
		});

		it('shows the settings pages also when the navigation is collapsed', () => {
			const { getByTestId, queryByTestId } = setup({ collapsed: true });

			expect(queryByTestId('app-nav-rail')).not.toBeInTheDocument();
			expect(getByTestId('app-nav-panel')).toHaveTextContent('Personal');
			expect(getByTestId('app-nav-back')).toBeInTheDocument();
			// The settings pages fill the sidebar alone.
			expect(queryByTestId('account-menu')).not.toBeInTheDocument();
		});

		it('selects the clicked settings page', async () => {
			const { getByTestId } = setup({ collapsed: false });

			await fireEvent.click(within(getByTestId('app-nav-panel')).getByTestId('app-nav-link'));

			expect(selectSettingsLink).toHaveBeenCalledWith('settings-personal');
		});
	});

	describe('collapsed', () => {
		const openOverlay = async (result: ReturnType<typeof setup>) => {
			await fireEvent.mouseEnter(result.getByTestId('app-nav-expand'));
			await waitFor(() => expect(result.getByTestId('app-nav-overlay')).toBeInTheDocument());
			return result.getByTestId('app-nav-overlay');
		};
		const closesOverlay = async (result: ReturnType<typeof setup>) => {
			await vi.advanceTimersByTimeAsync(APP_NAV_OVERLAY_CLOSE_DELAY);
			await waitFor(() => expect(result.queryByTestId('app-nav-overlay')).not.toBeInTheDocument());
		};

		it('shows the rail of icons, without Projects', () => {
			const { getByTestId, queryByTestId } = setup({ collapsed: true });

			const rail = getByTestId('app-nav-rail');
			expect(within(rail).getByTestId('app-nav-overview')).toHaveAttribute('aria-current', 'page');
			expect(within(rail).queryByTestId('app-nav-projects')).not.toBeInTheDocument();
			expect(queryByTestId('app-nav-sidebar')).not.toBeInTheDocument();
		});

		it('marks the Inbox in the rail while it has open items', async () => {
			railItems.push({
				id: 'inbox',
				label: 'Inbox',
				icon: { type: 'icon', value: 'inbox' },
				to: '/overview',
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

		it('floats the sidebar over the page while the pointer is on the logo or the sidebar', async () => {
			const result = setup({ collapsed: true });
			const overlay = await openOverlay(result);
			expect(within(overlay).getByTestId('app-nav-sidebar')).toBeInTheDocument();

			// A short gap between the logo and the sidebar does not close it.
			await fireEvent.mouseLeave(result.getByTestId('app-nav-expand'));
			await fireEvent.mouseEnter(overlay);
			await vi.advanceTimersByTimeAsync(APP_NAV_OVERLAY_CLOSE_DELAY * 2);
			expect(result.getByTestId('app-nav-overlay')).toBeInTheDocument();

			await fireEvent.mouseLeave(overlay);
			await closesOverlay(result);
		});

		it('opens nothing when a drag crosses the logo', async () => {
			const { getByTestId, queryByTestId } = setup({ collapsed: true });

			await fireEvent.mouseEnter(getByTestId('app-nav-expand'), { buttons: 1 });

			expect(queryByTestId('app-nav-overlay')).not.toBeInTheDocument();
		});

		it('docks the sidebar on a click on the logo, or on the toggle in the floating sidebar', async () => {
			const result = setup({ collapsed: true });
			const overlay = await openOverlay(result);

			await fireEvent.click(within(overlay).getByTestId('app-nav-toggle'));

			expect(result.uiStore.toggleSidebarMenuCollapse).toHaveBeenCalled();
			await waitFor(() => expect(result.getByTestId('app-nav-docked')).toBeInTheDocument());
			expect(result.queryByTestId('app-nav-overlay')).not.toBeInTheDocument();
		});

		it('closes the floating sidebar on a click outside the navigation, but not on a click in it', async () => {
			const result = setup({ collapsed: true });
			const overlay = await openOverlay(result);

			await fireEvent.pointerDown(overlay);
			expect(result.getByTestId('app-nav-overlay')).toBeInTheDocument();

			await fireEvent.pointerDown(document.body);
			await waitFor(() => expect(result.queryByTestId('app-nav-overlay')).not.toBeInTheDocument());
		});

		it('keeps the floating sidebar while a menu from it is open, and closes it after the menu closes', async () => {
			const matches = Element.prototype.matches;
			// The pointer left the navigation for the menu.
			const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
				this: Element,
				selector: string,
			) {
				return selector === ':hover' ? false : matches.call(this, selector);
			});
			try {
				const result = setup({ collapsed: true });
				const overlay = await openOverlay(result);
				const menuTrigger = within(overlay).getByTestId('account-menu');

				menuTrigger.setAttribute('aria-expanded', 'true');
				await fireEvent.mouseLeave(overlay);
				await vi.advanceTimersByTimeAsync(APP_NAV_OVERLAY_CLOSE_DELAY * 2);
				expect(result.getByTestId('app-nav-overlay')).toBeInTheDocument();

				// No leave event comes when the menu closes.
				menuTrigger.setAttribute('aria-expanded', 'false');
				await closesOverlay(result);
			} finally {
				spy.mockRestore();
			}
		});

		it('closes the floating sidebar on Escape, but first closes a menu from it', async () => {
			const result = setup({ collapsed: true });
			const overlay = await openOverlay(result);
			const menuTrigger = within(overlay).getByTestId('account-menu');

			menuTrigger.setAttribute('aria-expanded', 'true');
			await fireEvent.keyDown(document, { key: 'Escape' });
			expect(result.getByTestId('app-nav-overlay')).toBeInTheDocument();

			menuTrigger.setAttribute('aria-expanded', 'false');
			await fireEvent.keyDown(document, { key: 'Escape' });
			await waitFor(() => expect(result.queryByTestId('app-nav-overlay')).not.toBeInTheDocument());
		});

		it('opens the sidebar again on the first hover of the logo after Escape, once the pointer left the logo', async () => {
			const matches = Element.prototype.matches;
			// The pointer is on the floating sidebar when Escape closes it.
			const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
				this: Element,
				selector: string,
			) {
				if (selector === ':hover') return this.getAttribute('data-test-id') === 'app-nav-overlay';
				return matches.call(this, selector);
			});
			try {
				const result = setup({ collapsed: true });
				const toggle = result.getByTestId('app-nav-expand');
				toggle.getBoundingClientRect = () =>
					({ left: 0, right: 40, top: 0, bottom: 40 }) as DOMRect;
				await openOverlay(result);

				await fireEvent.keyDown(document, { key: 'Escape' });
				await waitFor(() =>
					expect(result.queryByTestId('app-nav-overlay')).not.toBeInTheDocument(),
				);

				// The overlay covered the logo, so the pointer is on the logo now. It opens nothing
				// until the pointer moves off it.
				await fireEvent.pointerMove(document, { clientX: 20, clientY: 20 });
				await fireEvent.mouseEnter(toggle);
				expect(result.queryByTestId('app-nav-overlay')).not.toBeInTheDocument();

				await fireEvent.pointerMove(document, { clientX: 200, clientY: 300 });
				await fireEvent.mouseEnter(toggle);
				await waitFor(() => expect(result.getByTestId('app-nav-overlay')).toBeInTheDocument());
			} finally {
				spy.mockRestore();
			}
		});
	});
});
