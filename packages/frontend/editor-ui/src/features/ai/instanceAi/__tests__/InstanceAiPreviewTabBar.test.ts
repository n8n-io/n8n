import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { defineComponent, h, reactive } from 'vue';
import { fireEvent, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { N8nTabsRoot } from '@n8n/design-system';
import { readFileSync } from 'node:fs';
import { mock } from 'vitest-mock-extended';
import { createComponentRenderer } from '@/__tests__/render';
import InstanceAiPreviewTabBar from '../components/InstanceAiPreviewTabBar.vue';
import {
	useCanvasPreview,
	type ArtifactTab,
	type BrowserTab,
	type PreviewTab,
} from '../useCanvasPreview';
import type { ArtifactThread } from '../artifactThread';
import { HOVER_DELAY } from '@/app/constants/durations';
import { useSkillsStore } from '@/features/settings/context/skills.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { agentsEventBus } from '@/features/agents/agents.eventBus';
import { createArtifactTestRouter } from './artifactTestRouter';

const mockCopy = vi.fn();
const mockShowMessage = vi.fn();
const mockShowToast = vi.fn(() => ({ close: vi.fn() }));
const mockShowError = vi.fn();
const mockSearchWorkflows = vi.hoisted(() => vi.fn());
const mockGetWorkflowById = vi.hoisted(() => vi.fn());
const mockFetchWorkflow = vi.hoisted(() => vi.fn());
const mockDeleteWorkflow = vi.hoisted(() => vi.fn());
const mockFetchDataTablesApi = vi.hoisted(() => vi.fn());
const mockListAgentsPage = vi.hoisted(() => vi.fn());
const mockGetAgent = vi.hoisted(() => vi.fn());
const mockDeleteAgent = vi.hoisted(() => vi.fn());

vi.mock('@/features/agents/composables/useAgentApi', () => ({
	listAgentsPage: mockListAgentsPage,
	getAgent: mockGetAgent,
	getAgentConfig: vi.fn(),
	updateAgentConfig: vi.fn(),
	deleteAgent: mockDeleteAgent,
	archiveAgent: vi.fn(),
	unarchiveAgent: vi.fn(),
}));

vi.mock('@/features/core/dataTable/dataTable.api', () => ({
	fetchDataTablesApi: mockFetchDataTablesApi,
}));

vi.mock('@/app/stores/workflowsList.store', () => ({
	useWorkflowsListStore: () => ({
		searchWorkflows: mockSearchWorkflows,
		getWorkflowById: mockGetWorkflowById,
		fetchWorkflow: mockFetchWorkflow,
		deleteWorkflow: mockDeleteWorkflow,
	}),
}));

vi.mock('@n8n/composables/useClipboard', () => ({
	useClipboard: () => ({ copy: mockCopy }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: mockShowMessage,
		showToast: mockShowToast,
		showError: mockShowError,
	}),
}));

const workflowTab: ArtifactTab = {
	id: 'wf-1',
	type: 'workflow',
	name: 'My Workflow',
	icon: 'workflow',
};

const dataTableTab: ArtifactTab = {
	id: 'dt-1',
	type: 'data-table',
	name: 'My Table',
	icon: 'table',
	projectId: 'proj-1',
};

const agentTab: ArtifactTab = {
	id: 'agent-1',
	type: 'agent',
	name: 'SEO Auditor',
	icon: 'robot',
	projectId: 'proj-1',
};

const browserTab: BrowserTab = {
	id: 'browser:task-1',
	type: 'browser',
	name: 'Find the price',
	icon: 'globe',
	taskId: 'task-1',
};

const agentTabWithoutProject: ArtifactTab = {
	id: 'agent-2',
	type: 'agent',
	name: 'Standalone Agent',
	icon: 'robot',
};

const skillTab: ArtifactTab = {
	id: 'skill-1',
	type: 'skill',
	name: 'Brand voice',
	icon: 'book-open',
};

// TabsList/Trigger rely on the tabs context, so the harness wraps the bar in
// N8nTabsRoot. We also forward `activeTabId` through to the component so the
// scroll-into-view watcher is actually exercised.
const Wrapper = defineComponent({
	props: {
		tabs: { type: Array as () => PreviewTab[], required: true },
		activeTabId: { type: String, default: undefined },
		isExpanded: { type: Boolean, default: false },
		isExpandDisabled: { type: Boolean, default: false },
		previewToggleLabel: { type: String, default: undefined },
		projectId: { type: String, default: undefined },
	},
	emits: ['togglePreview', 'toggleExpanded', 'closeTab', 'openTab', 'reorderTab'],
	setup(props, { emit }) {
		return () =>
			h(N8nTabsRoot, { modelValue: props.activeTabId }, () =>
				h(InstanceAiPreviewTabBar, {
					tabs: props.tabs,
					activeTabId: props.activeTabId,
					isExpanded: props.isExpanded,
					isExpandDisabled: props.isExpandDisabled,
					previewToggleLabel: props.previewToggleLabel,
					projectId: props.projectId,
					onTogglePreview: () => emit('togglePreview'),
					onCloseTab: (tabId: string) => emit('closeTab', tabId),
					onOpenTab: (tab: ArtifactTab) => emit('openTab', tab),
					onToggleExpanded: () => emit('toggleExpanded'),
					onReorderTab: (tabId: string, toIndex: number) => emit('reorderTab', tabId, toIndex),
				}),
			);
	},
});

// Experiment cleanup: remove with openWorkflowInAssistant.
const renderComponent = createComponentRenderer(Wrapper, {
	pinia: createTestingPinia(),
	global: { plugins: [createArtifactTestRouter()] },
});

async function openAgentTabContextMenu(container: Element, tabId = 'agent-1') {
	const agentTabTrigger = container.querySelector<HTMLElement>(`[data-tab-id="${tabId}"]`);
	expect(agentTabTrigger).not.toBeNull();
	await fireEvent.contextMenu(agentTabTrigger!);
}

async function selectContextMenuItem(label: string) {
	let menuItem: HTMLElement | null = null;
	await waitFor(() => {
		menuItem =
			[...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
				item.textContent?.includes(label),
			) ?? null;
		expect(menuItem).not.toBeNull();
	});
	await fireEvent.click(menuItem!);
}

describe('InstanceAiPreviewTabBar', () => {
	beforeEach(() => {
		mockCopy.mockReset();
		mockShowMessage.mockReset();
		mockShowToast.mockReset().mockReturnValue({ close: vi.fn() });
		mockShowError.mockReset();
		mockCopy.mockResolvedValue(undefined);
		mockSearchWorkflows.mockReset();
		mockSearchWorkflows.mockResolvedValue([]);
		mockGetWorkflowById.mockReset();
		mockGetWorkflowById.mockReturnValue(undefined);
		mockFetchWorkflow.mockReset();
		mockFetchWorkflow.mockResolvedValue(undefined);
		mockDeleteWorkflow.mockReset();
		mockDeleteWorkflow.mockResolvedValue(undefined);
		mockFetchDataTablesApi.mockReset();
		mockFetchDataTablesApi.mockResolvedValue({ count: 0, data: [] });
		mockListAgentsPage.mockReset();
		mockListAgentsPage.mockResolvedValue({ count: 0, data: [] });
		mockGetAgent.mockReset();
		mockGetAgent.mockResolvedValue(null);
		mockDeleteAgent.mockReset();
		mockDeleteAgent.mockResolvedValue(undefined);
		vi.spyOn(window, 'open').mockImplementation(() => null);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('renders a trigger with data-tab-id for each tab', () => {
		const { container } = renderComponent({
			props: { tabs: [workflowTab, dataTableTab, agentTab], activeTabId: 'wf-1' },
		});

		expect(container.querySelector('[data-tab-id="wf-1"]')).not.toBeNull();
		expect(container.querySelector('[data-tab-id="dt-1"]')).not.toBeNull();
		expect(container.querySelector('[data-tab-id="agent-1"]')).not.toBeNull();
	});

	it('renders tab labels from props', () => {
		const { getByText } = renderComponent({
			props: { tabs: [workflowTab, dataTableTab], activeTabId: 'wf-1' },
		});

		expect(getByText('My Workflow')).toBeInTheDocument();
		expect(getByText('My Table')).toBeInTheDocument();
	});

	it('shows a spinner instead of the artifact icon while the AI is building the artifact', () => {
		const { container } = renderComponent({
			props: {
				tabs: [{ ...agentTab, building: true }, workflowTab],
				activeTabId: 'agent-1',
			},
		});

		const buildingTab = container.querySelector('[data-tab-id="agent-1"]');
		const idleTab = container.querySelector('[data-tab-id="wf-1"]');

		expect(
			buildingTab?.querySelector('[data-test-id="instance-ai-tab-building-spinner"]'),
		).not.toBeNull();
		expect(idleTab?.querySelector('[data-test-id="instance-ai-tab-building-spinner"]')).toBeNull();
	});

	it('shows a red dot instead of the spinner while the run waits on the user', () => {
		const { container } = renderComponent({
			props: {
				tabs: [{ ...workflowTab, building: true, waiting: true }],
				activeTabId: 'wf-1',
			},
		});

		const tab = container.querySelector('[data-tab-id="wf-1"]');
		expect(tab?.querySelector('[data-test-id="instance-ai-tab-waiting-dot"]')).not.toBeNull();
		expect(tab?.querySelector('[data-test-id="instance-ai-tab-building-spinner"]')).toBeNull();
	});

	it('marks the active tab with data-state=active', () => {
		const { container } = renderComponent({
			props: { tabs: [workflowTab, dataTableTab], activeTabId: 'wf-1' },
		});

		const active = container.querySelector('[data-tab-id="wf-1"]');
		const inactive = container.querySelector('[data-tab-id="dt-1"]');

		expect(active?.getAttribute('data-state')).toBe('active');
		expect(inactive?.getAttribute('data-state')).toBe('inactive');
	});

	it('emits toggleExpanded when the expand button is clicked', async () => {
		const { container, emitted } = renderComponent({
			props: { tabs: [workflowTab], activeTabId: 'wf-1' },
		});

		const expandButton = container.querySelector<HTMLButtonElement>(
			'[data-test-id="instance-ai-preview-expand-toggle"]',
		);
		expect(expandButton).not.toBeNull();
		expect(expandButton).toHaveAttribute('aria-label', 'Expand panel');
		await fireEvent.click(expandButton!);

		expect(emitted().toggleExpanded).toBeTruthy();
	});

	describe('closing tabs', () => {
		it('emits closeTab when the close button of a tab is clicked', async () => {
			const { container, emitted } = renderComponent({
				props: { tabs: [workflowTab, dataTableTab], activeTabId: 'wf-1' },
			});

			const item = container.querySelector('[data-tab-item-id="dt-1"]');
			const closeButton = item?.querySelector<HTMLElement>(
				'[data-test-id="instance-ai-tab-close"]',
			);
			expect(closeButton).toHaveAttribute('aria-label', 'Close My Table');
			await fireEvent.click(closeButton!);

			expect(emitted().closeTab).toEqual([['dt-1']]);
		});

		it('emits closeTab when a tab is clicked with the middle mouse button', async () => {
			const { container, emitted } = renderComponent({
				props: { tabs: [workflowTab, dataTableTab], activeTabId: 'wf-1' },
			});

			const item = container.querySelector<HTMLElement>('[data-tab-item-id="wf-1"]');
			await fireEvent(item!, new MouseEvent('auxclick', { bubbles: true, button: 1 }));

			expect(emitted().closeTab).toEqual([['wf-1']]);
		});

		it('emits closeTab when Delete is pressed on a focused tab', async () => {
			const { container, emitted } = renderComponent({
				props: { tabs: [workflowTab, dataTableTab], activeTabId: 'wf-1' },
			});

			const trigger = container.querySelector<HTMLElement>('[data-tab-id="wf-1"]');
			await fireEvent.keyDown(trigger!, { key: 'Delete' });

			expect(emitted().closeTab).toEqual([['wf-1']]);
		});
	});

	describe('new tab picker', () => {
		it('hides the new tab button when the thread has no project', () => {
			const { queryByTestId } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			expect(queryByTestId('instance-ai-new-tab-button')).toBeNull();
		});

		it('lists the resources of the project that are not open, and opens the picked one', async () => {
			mockSearchWorkflows.mockResolvedValue([
				{ id: 'wf-1', name: 'My Workflow', updatedAt: '2026-09-24T10:00:00.000Z' },
				{ id: 'wf-2', name: 'Other Workflow', updatedAt: '2026-09-23T10:00:00.000Z' },
			]);
			mockListAgentsPage.mockResolvedValue({
				count: 1,
				data: [{ id: 'agent-9', name: 'Picked Agent', updatedAt: '2026-09-22T10:00:00.000Z' }],
			});
			const { getByTestId, emitted } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1', projectId: 'proj-1' },
			});

			await userEvent.click(getByTestId('instance-ai-new-tab-button'));

			let items: HTMLElement[] = [];
			await waitFor(() => {
				items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
				expect(items.map((item) => item.textContent?.trim())).toEqual([
					'Other Workflow',
					'Picked Agent',
				]);
			});
			expect(mockSearchWorkflows).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'proj-1' }),
			);

			await userEvent.click(items[1]);

			expect(emitted().openTab).toEqual([
				[
					{
						type: 'agent',
						id: 'agent-9',
						name: 'Picked Agent',
						icon: 'robot',
						projectId: 'proj-1',
					},
				],
			]);
		});
	});

	it('emits togglePreview when the preview toggle is clicked', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: {
				tabs: [workflowTab],
				activeTabId: 'wf-1',
				previewToggleLabel: 'Hide artifacts preview',
			},
		});

		const toggleButton = getByTestId('instance-ai-artifacts-preview-toggle');
		expect(toggleButton).toHaveAttribute('aria-label', 'Hide artifacts preview');
		expect(toggleButton).toHaveAttribute('aria-pressed', 'true');

		await fireEvent.click(toggleButton);

		expect(emitted().togglePreview).toBeTruthy();
	});

	it('labels the size toggle as collapse when the panel is expanded', () => {
		const { container } = renderComponent({
			props: { tabs: [workflowTab], activeTabId: 'wf-1', isExpanded: true },
		});

		const collapseButton = container.querySelector<HTMLButtonElement>(
			'[data-test-id="instance-ai-preview-expand-toggle"]',
		);

		expect(collapseButton).not.toBeNull();
		expect(collapseButton).toHaveAttribute('aria-label', 'Collapse panel');
	});

	it('disables the size toggle when the host layout controls panel width', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { tabs: [workflowTab], activeTabId: 'wf-1', isExpandDisabled: true },
		});
		const expandToggle = getByTestId('instance-ai-preview-expand-toggle');

		expect(expandToggle).toBeDisabled();
		expect(expandToggle).not.toHaveAttribute('title');
		await fireEvent.click(expandToggle);
		expect(emitted().toggleExpanded).toBeUndefined();
	});

	it('does not fade the left edge of artifact tabs', () => {
		const source = readFileSync(
			'src/features/ai/instanceAi/components/InstanceAiPreviewTabBar.vue',
			'utf8',
		);

		expect(source).not.toContain('--left--fade');
	});

	describe('skill artifacts', () => {
		it('opens the skill hub from the context menu', async () => {
			const { container } = renderComponent({
				props: { tabs: [skillTab], activeTabId: skillTab.id },
			});

			await openAgentTabContextMenu(container, skillTab.id);
			await selectContextMenuItem('Open in skill hub');

			expect(window.open).toHaveBeenCalledWith(
				'/settings/context/skills?skillsFrom=assistant_artifact&skillId=skill-1',
				'_blank',
				'noopener',
			);
		});

		it('updates the tab name when the saved skill name changes', async () => {
			const { getByRole } = renderComponent({
				props: { tabs: [skillTab], activeTabId: skillTab.id },
			});
			expect(getByRole('tab', { name: 'Brand voice' })).toBeInTheDocument();

			useSkillsStore().skillNames.set(skillTab.id, 'New brand voice');

			await waitFor(() =>
				expect(getByRole('tab', { name: 'New brand voice' })).toBeInTheDocument(),
			);
			expect(getByRole('button', { name: 'Close New brand voice' })).toBeInTheDocument();
		});
	});

	describe('agent artifact context menu', () => {
		it('opens the agent in the editor from the context menu', async () => {
			const { container } = renderComponent({
				props: { tabs: [agentTab], activeTabId: 'agent-1' },
			});

			await openAgentTabContextMenu(container);
			await selectContextMenuItem('Open in editor');

			expect(window.open).toHaveBeenCalledWith(
				'/projects/proj-1/agents/agent-1',
				'_blank',
				'noopener',
			);
		});

		it('copies the agent link from the context menu', async () => {
			const { container } = renderComponent({
				props: { tabs: [agentTab], activeTabId: 'agent-1' },
			});

			await openAgentTabContextMenu(container);
			await selectContextMenuItem('Copy link');

			await waitFor(() => {
				expect(mockCopy).toHaveBeenCalledWith(
					`${window.location.origin}/projects/proj-1/agents/agent-1`,
				);
			});
			expect(mockShowMessage).toHaveBeenCalledWith({
				title: 'Copied to clipboard',
				type: 'success',
			});
		});

		it('falls back to the agents home route when the agent has no project', async () => {
			const { container } = renderComponent({
				props: { tabs: [agentTabWithoutProject], activeTabId: 'agent-2' },
			});

			await openAgentTabContextMenu(container, 'agent-2');
			await selectContextMenuItem('Open in editor');

			expect(window.open).toHaveBeenCalledWith('/home/agents', '_blank', 'noopener');
		});

		it('shows agent actions below Open in editor and Copy link, separated by a divider, and executes them', async () => {
			const pinia = createTestingPinia();
			const settingsStore = useSettingsStore(pinia);
			vi.spyOn(settingsStore, 'isFoldersFeatureEnabled', 'get').mockReturnValue(true);
			const projectsStore = useProjectsStore(pinia);
			projectsStore.myProjects = [
				{
					id: 'proj-1',
					name: 'Team',
					scopes: ['agent:read', 'agent:update', 'agent:delete'],
				} as (typeof projectsStore.myProjects)[number],
			];
			const favoritesStore = useFavoritesStore(pinia);
			const openVersionHistorySpy = vi.fn();
			agentsEventBus.on('openVersionHistory', openVersionHistorySpy);

			try {
				const { container } = renderComponent({
					pinia,
					props: { tabs: [agentTab], activeTabId: 'agent-1' },
				});

				await openAgentTabContextMenu(container, 'agent-1');
				let menuItems: HTMLElement[] = [];
				await waitFor(() => {
					menuItems = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
					expect(menuItems.map((item) => item.textContent?.trim())).toEqual([
						'Open in editor',
						'Copy link',
						'Move to folder',
						'Edit description',
						'Favorite',
						'Export JSON',
						'Import JSON',
						'Version history',
						'Archive',
					]);
				});

				// The first agent action sits inside a separated group below the static tab actions.
				const moveGroup = menuItems[2].parentElement?.parentElement;
				const staticGroup = menuItems[0].parentElement?.parentElement;
				expect(moveGroup).not.toBe(staticGroup);
				expect(moveGroup?.className).toMatch(/separated/);

				await fireEvent.click(menuItems[4]);
				expect(favoritesStore.toggleFavorite).toHaveBeenCalledWith('agent-1', 'agent');

				await openAgentTabContextMenu(container, 'agent-1');
				await selectContextMenuItem('Version history');
				expect(openVersionHistorySpy).toHaveBeenCalledWith({ agentId: 'agent-1' });
			} finally {
				agentsEventBus.off('openVersionHistory', openVersionHistorySpy);
			}
		});
	});

	describe('workflow artifact context menu', () => {
		it('shows workflow actions below Open in editor and Copy link with destructive archive at the bottom', async () => {
			mockGetWorkflowById.mockReturnValue({
				id: 'wf-1',
				name: 'My Workflow',
				isArchived: false,
				scopes: ['workflow:read', 'workflow:update', 'workflow:delete'],
			});
			const pinia = createTestingPinia();
			const favoritesStore = useFavoritesStore(pinia);

			const { container } = renderComponent({
				pinia,
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await openAgentTabContextMenu(container, 'wf-1');
			let menuItems: HTMLElement[] = [];
			await waitFor(() => {
				menuItems = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
				expect(menuItems.map((item) => item.textContent?.trim())).toEqual([
					'Open in editor',
					'Copy link',
					'Rename',
					'Edit description and tags',
					'Favorite',
					'Duplicate',
					'Export JSON',
					'Import JSON',
					'Version history',
					'Settings',
					'Archive',
				]);
			});

			const renameGroup = menuItems[2].parentElement?.parentElement;
			const staticGroup = menuItems[0].parentElement?.parentElement;
			expect(renameGroup).not.toBe(staticGroup);
			expect(renameGroup?.className).toMatch(/separated/);
			expect(menuItems.at(-1)?.className).toMatch(/destructive/);

			await fireEvent.click(menuItems[4]);
			expect(favoritesStore.toggleFavorite).toHaveBeenCalledWith('wf-1', 'workflow');
		});

		it.each([
			['data-table', dataTableTab],
			['draft workflow', { ...workflowTab, id: 'draft:flow', draft: true }],
		])('keeps only the two static tab actions for %s tabs', async (_label, tab) => {
			const { container } = renderComponent({
				props: { tabs: [tab], activeTabId: tab.id },
			});

			await openAgentTabContextMenu(container, tab.id);
			await waitFor(() => {
				const labels = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
					(item) => item.textContent?.trim(),
				);
				expect(labels).toEqual(['Open in editor', 'Copy link']);
			});
		});
	});

	it('opens and copies tab links with the router base', async () => {
		const href = '/n8n/projects/proj-1/datatables/dt-1';
		const { container } = renderComponent({
			props: { tabs: [dataTableTab], activeTabId: 'dt-1' },
			global: { plugins: [createArtifactTestRouter('/n8n/')] },
		});

		await openAgentTabContextMenu(container, 'dt-1');
		await selectContextMenuItem('Open in editor');
		expect(window.open).toHaveBeenCalledWith(href, '_blank', 'noopener');

		await openAgentTabContextMenu(container, 'dt-1');
		await selectContextMenuItem('Copy link');
		await waitFor(() => {
			expect(mockCopy).toHaveBeenCalledWith(`${window.location.origin}${href}`);
		});
	});

	describe('dragging with browser tabs', () => {
		/** jsdom has no layout, so each tab gets a 100px box, one after the other. */
		function layOutTabs(container: Element) {
			container.querySelectorAll<HTMLElement>('[data-tab-item-id]').forEach((element, index) => {
				const left = index * 104;
				element.getBoundingClientRect = () => ({ left, width: 100, right: left + 100 }) as DOMRect;
			});
		}

		async function drag(container: Element, tabId: string, fromX: number, toX: number) {
			const pointer = { pointerId: 1, pointerType: 'mouse', button: 0 };
			const tab = container.querySelector(`[data-tab-item-id="${tabId}"]`)!;
			await fireEvent.pointerDown(tab, { clientX: fromX, ...pointer });
			await fireEvent.pointerMove(window, { clientX: toX, ...pointer });
			await fireEvent.pointerUp(window, { clientX: toX, ...pointer });
		}

		// The drag draws once per animation frame. Here each frame runs at once.
		let animationFrame: MockInstance<typeof window.requestAnimationFrame>;
		beforeEach(() => {
			animationFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((drawFrame) => {
				drawFrame(0);
				return 0;
			});
		});

		afterEach(() => animationFrame.mockRestore());

		it('drops an artifact tab after a browser tab when it is dragged past it', async () => {
			const { container, emitted } = renderComponent({
				props: { tabs: [workflowTab, dataTableTab, browserTab], activeTabId: 'wf-1' },
			});
			layOutTabs(container);

			await drag(container, 'wf-1', 50, 400);

			expect(emitted().reorderTab).toEqual([['wf-1', 2]]);
		});

		it('drags a browser tab', async () => {
			const { container, emitted } = renderComponent({
				props: { tabs: [workflowTab, dataTableTab, browserTab], activeTabId: 'wf-1' },
			});
			layOutTabs(container);

			await drag(container, 'browser:task-1', 250, 0);

			expect(emitted().reorderTab).toEqual([['browser:task-1', 0]]);
		});
	});

	describe('browser tabs', () => {
		it('shows the name of the browser tab', () => {
			const { container } = renderComponent({
				props: { tabs: [workflowTab, browserTab], activeTabId: 'browser:task-1' },
			});

			expect(container.querySelector('[data-tab-id="browser:task-1"]')).toHaveTextContent(
				'Find the price',
			);
		});

		it('shows a waiting dot while the task waits for the user', () => {
			const { getByRole } = renderComponent({
				props: {
					tabs: [{ ...browserTab, userAction: { reason: 'Log in, please' } }],
					activeTabId: 'browser:task-1',
				},
			});

			// Screen readers announce the dot, not only its label attribute.
			expect(getByRole('img', { name: 'Needs you' })).toHaveAttribute(
				'data-test-id',
				'instance-ai-tab-waiting',
			);
		});

		it('shows no waiting dot while the task works', () => {
			const { queryByTestId } = renderComponent({
				props: { tabs: [browserTab], activeTabId: 'browser:task-1' },
			});

			expect(queryByTestId('instance-ai-tab-waiting')).not.toBeInTheDocument();
		});

		it.each(['Open in editor', 'Copy link'])('disables "%s" in the context menu', async (label) => {
			const { container } = renderComponent({
				props: { tabs: [browserTab], activeTabId: 'browser:task-1' },
			});

			await openAgentTabContextMenu(container, 'browser:task-1');
			let menuItem: HTMLElement | undefined;
			await waitFor(() => {
				menuItem = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
					(item) => item.textContent?.includes(label),
				);
				expect(menuItem).toBeDefined();
			});
			expect(menuItem).toHaveAttribute('data-disabled');
			await fireEvent.click(menuItem!);

			expect(window.open).not.toHaveBeenCalled();
			expect(mockCopy).not.toHaveBeenCalled();
		});

		it('does not load a summary for a browser tab', async () => {
			vi.useFakeTimers();
			try {
				const { container } = renderComponent({
					props: { tabs: [browserTab], activeTabId: 'browser:task-1' },
				});

				await fireEvent.mouseEnter(
					container.querySelector<HTMLElement>('[data-tab-item-id="browser:task-1"]')!,
				);
				await vi.advanceTimersByTimeAsync(HOVER_DELAY.SHOW);

				expect(
					document.body.querySelector('[data-test-id="instance-ai-tab-hover-card"]'),
				).toHaveTextContent('Find the price');
				expect(
					document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-placeholder"]'),
				).toBeNull();
				expect(
					document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-status"]'),
				).toBeNull();
				expect(mockSearchWorkflows).not.toHaveBeenCalled();
				expect(mockFetchDataTablesApi).not.toHaveBeenCalled();
				expect(mockListAgentsPage).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('tab hover card', () => {
		const workflowTab2: ArtifactTab = { ...workflowTab, id: 'wf-2', name: 'Second Workflow' };

		function getHoverCard() {
			return document.body.querySelector<HTMLElement>(
				'[data-test-id="instance-ai-tab-hover-card"]',
			);
		}

		// The hover handlers sit on the tab item that wraps the trigger and the close button.
		function getTabItem(container: Element, tabId: string) {
			const item = container.querySelector<HTMLElement>(`[data-tab-item-id="${tabId}"]`);
			expect(item).not.toBeNull();
			return item!;
		}

		async function hoverTab(container: Element, tabId: string) {
			await fireEvent.mouseEnter(getTabItem(container, tabId));
			await vi.advanceTimersByTimeAsync(HOVER_DELAY.SHOW);
		}

		beforeEach(() => {
			// Advance time explicitly so wall time cannot cross the hover deadline.
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('opens only after the hover delay', async () => {
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await fireEvent.mouseEnter(getTabItem(container, 'wf-1'));
			await vi.advanceTimersByTimeAsync(HOVER_DELAY.SHOW - 1);
			expect(getHoverCard()).toBeNull();

			await vi.advanceTimersByTimeAsync(1);
			expect(getHoverCard()).toHaveTextContent('My Workflow');
		});

		it('does not open when the pointer leaves before the delay ends', async () => {
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			const trigger = getTabItem(container, 'wf-1');
			await fireEvent.mouseEnter(trigger);
			await fireEvent.mouseLeave(trigger);
			await vi.advanceTimersByTimeAsync(HOVER_DELAY.SHOW);

			expect(getHoverCard()).toBeNull();
		});

		it('shows a new tab name at once when the tab is renamed during the session', async () => {
			mockSearchWorkflows.mockResolvedValue([
				{
					id: 'wf-1',
					name: 'My Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: null,
				},
			]);
			const { container, rerender } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});
			await flushPromises();

			await rerender({ tabs: [{ ...workflowTab, name: 'Renamed Workflow' }], activeTabId: 'wf-1' });
			// The refresh after the rename still returns the old name from the server.
			await flushPromises();

			expect(mockSearchWorkflows).toHaveBeenCalledTimes(2);
			expect(container.querySelector('[data-tab-id="wf-1"]')).toHaveTextContent('Renamed Workflow');
		});

		it('shows an Assistant skill rename while another artifact stays pinned', async () => {
			const pinia = createTestingPinia({ stubActions: false });
			const skillsStore = useSkillsStore();
			skillsStore.skillNames.set(skillTab.id, skillTab.name);
			const thread = reactive<ArtifactThread>({
				...mock<ArtifactThread>(),
				id: 'thread-1',
				artifactTurns: [],
				producedArtifacts: new Map([
					[skillTab.id, skillTab],
					[workflowTab.id, workflowTab],
				]),
				resourceNameIndex: new Map(),
				isStreaming: true,
				isHydratingThread: false,
			});
			const preview = useCanvasPreview({ thread, threadId: () => thread.id });
			preview.selectTab(skillTab.id);
			preview.selectTab(workflowTab.id);
			const { container, rerender, getByRole } = renderComponent({
				pinia,
				props: { tabs: preview.openTabs.value, activeTabId: preview.activeTabId.value },
			});
			await hoverTab(container, skillTab.id);
			expect(getHoverCard()).toHaveTextContent(skillTab.name);

			thread.producedArtifacts = new Map(thread.producedArtifacts).set(skillTab.id, {
				...skillTab,
				name: 'Updated brand voice',
			});
			thread.artifactTurns = [
				{
					id: 'assistant-rename',
					role: 'assistant',
					isLive: false,
					toolCalls: [
						{
							toolCallId: 'skill-rename',
							toolName: 'skills',
							args: { action: 'update', skillId: skillTab.id },
							isLoading: false,
							result: {
								success: true,
								saved: { id: skillTab.id, name: 'Updated brand voice', created: true },
							},
						},
					],
				},
			];
			await rerender({ tabs: preview.openTabs.value, activeTabId: preview.activeTabId.value });

			expect(preview.activeTabId.value).toBe(workflowTab.id);
			expect(getByRole('tab', { name: 'Updated brand voice' })).toHaveAttribute(
				'data-state',
				'inactive',
			);
			expect(getByRole('button', { name: 'Close Updated brand voice' })).toBeInTheDocument();
			expect(getHoverCard()).toHaveTextContent('Updated brand voice');
		});

		it('shows the current name from the tab details instead of a stale tab name', async () => {
			mockSearchWorkflows.mockResolvedValue([
				{
					id: 'wf-1',
					name: 'Renamed Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: null,
				},
			]);
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await flushPromises();
			expect(container.querySelector('[data-tab-id="wf-1"]')).toHaveTextContent('Renamed Workflow');
			await hoverTab(container, 'wf-1');
			expect(getHoverCard()).toHaveTextContent('Renamed Workflow');
		});

		it('shows the edited time and published status of a workflow', async () => {
			mockSearchWorkflows.mockResolvedValue([
				{
					id: 'wf-1',
					name: 'My Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: 'v1',
				},
			]);
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');

			expect(getHoverCard()).toHaveTextContent('Edited');
			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-status"]'),
			).toHaveTextContent('Published');
		});

		it('shows the draft status of an unpublished workflow', async () => {
			mockSearchWorkflows.mockResolvedValue([
				{
					id: 'wf-1',
					name: 'My Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: null,
					isArchived: false,
				},
			]);
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');

			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-status"]'),
			).toHaveTextContent('Draft');
		});

		it('shows the archived status of an archived workflow instead of draft', async () => {
			mockSearchWorkflows.mockResolvedValue([
				{
					id: 'wf-1',
					name: 'My Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: null,
					isArchived: true,
				},
			]);
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');

			const statusTag = document.body.querySelector(
				'[data-test-id="instance-ai-tab-hover-card-status"]',
			);
			expect(statusTag).toHaveTextContent('Archived');
			expect(statusTag?.className).not.toMatch(/statusTagPublished/);
		});

		it('shows the archived status even when an archived workflow still has an active version', async () => {
			mockSearchWorkflows.mockResolvedValue([
				{
					id: 'wf-1',
					name: 'My Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: 'v1',
					isArchived: true,
				},
			]);
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');

			const statusTag = document.body.querySelector(
				'[data-test-id="instance-ai-tab-hover-card-status"]',
			);
			expect(statusTag).toHaveTextContent('Archived');
			expect(statusTag?.className).not.toMatch(/statusTagPublished/);
		});

		it('updates a previously published workflow hover status to archived after it is archived', async () => {
			mockSearchWorkflows.mockResolvedValueOnce([
				{
					id: 'wf-1',
					name: 'My Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: 'v1',
					isArchived: false,
				},
			]);
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});
			await flushPromises();

			mockSearchWorkflows.mockResolvedValueOnce([
				{
					id: 'wf-1',
					name: 'My Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: null,
					isArchived: true,
				},
			]);

			await hoverTab(container, 'wf-1');

			const statusTag = document.body.querySelector(
				'[data-test-id="instance-ai-tab-hover-card-status"]',
			);
			expect(statusTag).toHaveTextContent('Archived');
			expect(statusTag?.className).not.toMatch(/statusTagPublished/);
		});

		it('shows placeholders until the workflow details load', async () => {
			mockSearchWorkflows.mockReturnValue(new Promise(() => {}));
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');

			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-placeholder"]'),
			).not.toBeNull();
			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-status"]'),
			).toBeNull();
		});

		it('replaces the placeholders when the details load while the card is open', async () => {
			let resolveWorkflows: (rows: unknown[]) => void = () => {};
			mockSearchWorkflows.mockReturnValue(
				new Promise((resolve) => {
					resolveWorkflows = resolve;
				}),
			);
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');
			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-placeholder"]'),
			).not.toBeNull();

			resolveWorkflows([
				{
					id: 'wf-1',
					name: 'My Workflow',
					updatedAt: new Date().toISOString(),
					activeVersionId: 'v1',
				},
			]);
			await flushPromises();
			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-status"]'),
			).toHaveTextContent('Published');
			expect(getHoverCard()).toHaveTextContent('Edited');
			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-placeholder"]'),
			).toBeNull();
		});

		it('shows the edited time and column count of a data table', async () => {
			mockFetchDataTablesApi.mockResolvedValue({
				count: 1,
				data: [
					{
						id: 'dt-1',
						name: 'My Table',
						updatedAt: new Date().toISOString(),
						columns: [{ id: 'col-1' }, { id: 'col-2' }],
					},
				],
			});
			const { container } = renderComponent({
				props: { tabs: [dataTableTab], activeTabId: 'dt-1' },
			});

			await hoverTab(container, 'dt-1');

			expect(getHoverCard()).toHaveTextContent('Edited');
			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-status"]'),
			).toHaveTextContent('3 columns');
			expect(mockSearchWorkflows).not.toHaveBeenCalled();
		});

		it('shows only the name for an agent tab', async () => {
			const { container } = renderComponent({
				props: { tabs: [agentTab], activeTabId: 'agent-1' },
			});

			await hoverTab(container, 'agent-1');

			expect(getHoverCard()).toHaveTextContent('SEO Auditor');
			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-placeholder"]'),
			).toBeNull();
			expect(
				document.body.querySelector('[data-test-id="instance-ai-tab-hover-card-status"]'),
			).toBeNull();
		});

		it('moves an open card to the next hovered tab without the delay', async () => {
			const { container } = renderComponent({
				props: { tabs: [workflowTab, workflowTab2], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');
			await fireEvent.mouseLeave(getTabItem(container, 'wf-1'));
			await fireEvent.mouseEnter(getTabItem(container, 'wf-2'));

			expect(getHoverCard()).toHaveTextContent('Second Workflow');
		});

		it('shows the new name when the hovered tab is renamed', async () => {
			const { container, rerender } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');
			await rerender({ tabs: [{ ...workflowTab, name: 'Renamed Workflow' }], activeTabId: 'wf-1' });

			expect(getHoverCard()).toHaveTextContent('Renamed Workflow');
		});

		it('closes when the hovered tab is removed', async () => {
			const { container, rerender } = renderComponent({
				props: { tabs: [workflowTab, workflowTab2], activeTabId: 'wf-2' },
			});

			await hoverTab(container, 'wf-1');
			await rerender({ tabs: [workflowTab2], activeTabId: 'wf-2' });

			expect(getHoverCard()).toBeNull();
		});

		it('does not open when the tab is removed during the hover delay', async () => {
			const { container, rerender } = renderComponent({
				props: { tabs: [workflowTab, workflowTab2], activeTabId: 'wf-2' },
			});

			await fireEvent.mouseEnter(getTabItem(container, 'wf-1'));
			await rerender({ tabs: [workflowTab2], activeTabId: 'wf-2' });
			await vi.advanceTimersByTimeAsync(HOVER_DELAY.SHOW);

			expect(getHoverCard()).toBeNull();
		});

		it('closes after the pointer leaves the tabs', async () => {
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');
			await fireEvent.mouseLeave(getTabItem(container, 'wf-1'));
			await vi.advanceTimersByTimeAsync(HOVER_DELAY.LEAVE);

			expect(getHoverCard()).toBeNull();
		});

		it('closes after the pointer leaves the tab, even when it moves onto the card', async () => {
			const { container } = renderComponent({
				props: { tabs: [workflowTab], activeTabId: 'wf-1' },
			});

			await hoverTab(container, 'wf-1');
			const cardContent = getHoverCard()!.parentElement!;
			await fireEvent.mouseLeave(getTabItem(container, 'wf-1'));
			await fireEvent.pointerEnter(cardContent, { pointerType: 'mouse' });
			await vi.advanceTimersByTimeAsync(HOVER_DELAY.LEAVE);

			expect(getHoverCard()).toBeNull();
		});
	});
});
