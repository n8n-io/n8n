import { useUserEventTimers } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import type { IWorkflowDb } from '@/Interface';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, useTemplateRef } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { sleep } from '@n8n/utils/sleep';

import AssistantAtMentionPicker from './AssistantAtMentionPicker.vue';
import type {
	AssistantMentionPickerOpenMetrics,
	AssistantMentionSelection,
} from './assistantAtMentions.types';
import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';

const getWorkflow = vi.hoisted(() => vi.fn());

vi.mock('@/app/api/workflows', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/app/api/workflows')>()),
	getWorkflow,
}));

const renderComponent = createComponentRenderer(AssistantAtMentionPicker);

// Use the same template ref as the host for keyboard navigation and dismissal metrics.
let readOpenMetrics: (() => AssistantMentionPickerOpenMetrics | undefined) | undefined;
let pressKey: (key: string) => boolean | undefined;
const PickerHarness = defineComponent({
	name: 'PickerHarness',
	props: {
		modelValue: { type: Boolean, required: true },
		query: { type: String, required: true },
		projectId: { type: String, default: undefined },
		artifacts: { type: Array, default: () => [] },
	},
	emits: ['select'],
	setup(props, { emit }) {
		const picker = useTemplateRef<InstanceType<typeof AssistantAtMentionPicker>>('picker');
		readOpenMetrics = () => picker.value?.getOpenMetrics();
		pressKey = (key) => picker.value?.handleExternalKeydown(new KeyboardEvent('keydown', { key }));
		return () =>
			h(AssistantAtMentionPicker, {
				ref: 'picker',
				onSelect: (selection: AssistantMentionSelection) => emit('select', selection),
				modelValue: props.modelValue,
				query: props.query,
				projectId: props.projectId,
				artifacts: props.artifacts as Array<{ id: string; name: string }>,
			});
	},
});
const renderHarness = createComponentRenderer(PickerHarness);

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolver) => {
		resolve = resolver;
	});
	return { promise, resolve };
}

describe('AssistantAtMentionPicker', () => {
	beforeEach(() => {
		getWorkflow.mockReset();
		setActivePinia(createTestingPinia({ stubActions: false }));
		vi.mocked(useNodeTypesStore().loadNodeTypesIfNotLoaded).mockResolvedValue();
	});

	it('renders artifact browse roots and emits a workflow selection', async () => {
		const input = document.createElement('textarea');
		const reference = document.createElement('div');
		document.body.append(input, reference);
		const { findByText, emitted } = renderComponent({
			props: {
				modelValue: true,
				query: '',
				projectId: undefined,
				artifacts: [{ id: 'w1', name: 'Orders' }],
				inputElement: input,
				reference,
			},
		});
		const workflowItem = await findByText('Orders');
		expect(document.querySelector('[data-icon="workflow"]')).toBeVisible();
		await userEvent.click(workflowItem);

		const selection = (emitted().select as unknown[][] | undefined)?.[0]?.[0] as
			| AssistantMentionSelection
			| undefined;
		expect(selection).toMatchObject({
			item: { kind: 'workflow', workflowId: 'w1', label: 'Orders' },
			attachment: { type: 'workflow', id: 'w1', name: 'Orders' },
			telemetry: { mode: 'browse', resultPosition: 1, queryLength: 0 },
		});
	});

	it('reports privacy-safe search interaction metadata', async () => {
		const input = document.createElement('textarea');
		const reference = document.createElement('div');
		document.body.append(input, reference);
		const pinia = createTestingPinia({ stubActions: true });
		setActivePinia(pinia);
		const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
		vi.mocked(useWorkflowsListStore().searchWorkflows).mockResolvedValue([
			{ id: 'w1', name: 'Orders' },
		] as never);
		const { findByText, emitted } = renderComponent({
			props: {
				modelValue: true,
				query: 'ord',
				projectId: 'project-1',
				inputElement: input,
				reference,
			},
		});

		await userEvent.click(await findByText('Orders'));

		const selection = (emitted().select as unknown[][] | undefined)?.[0]?.[0] as
			| AssistantMentionSelection
			| undefined;
		expect(selection?.telemetry).toEqual({
			mode: 'search',
			resultPosition: 1,
			queryLength: 3,
		});
		expect(selection?.item).not.toHaveProperty('query');
	});

	it('emits open state from the mention button', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { modelValue: false, query: '' },
		});

		await userEvent.click(getByTestId('instance-ai-mention-button'));
		expect(emitted()['update:modelValue']?.[0]).toEqual([true]);
	});

	it('disables the real mention button when the picker is disabled', () => {
		const { getByTestId } = renderComponent({
			props: { modelValue: false, query: '', disabled: true },
		});

		expect(getByTestId('instance-ai-mention-button')).not.toBeDisabled();
		expect(getByTestId('instance-ai-mention-button')).toHaveAttribute('aria-disabled', 'true');
	});

	it('shows the empty state without section headers when nothing is mentionable', async () => {
		const { findByText, queryByText } = renderComponent({
			props: { modelValue: true, query: '', projectId: undefined },
		});

		expect(await findByText('No recent workflows')).toBeVisible();
		expect(queryByText('Workflows')).toBeNull();
		expect(queryByText('Artifacts')).toBeNull();
	});

	it('shows open workflows without a section header', async () => {
		const { findByText, queryByText } = renderComponent({
			props: {
				modelValue: true,
				query: '',
				projectId: undefined,
				artifacts: [{ id: 'w1', name: 'Orders' }],
			},
		});

		expect(await findByText('Orders')).toBeVisible();
		expect(queryByText('Artifacts')).toBeNull();
		expect(queryByText('Workflows')).toBeNull();
		expect(queryByText('No recent workflows')).toBeNull();
	});

	it('keeps browse results until a search returns no matches', async ({ onTestFinished }) => {
		const { findByText, rerender, queryByText } = renderComponent({
			props: {
				modelValue: true,
				query: '',
				artifacts: [{ id: 'w1', name: 'Orders' }],
			},
		});
		await findByText('Orders');

		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		await rerender({ query: 'zzz' });
		expect(queryByText('Orders')).toBeVisible();
		expect(document.querySelector('.n8n-spinner')).not.toBeInTheDocument();

		await vi.advanceTimersByTimeAsync(500);
		expect(queryByText('No results')).toBeVisible();
		expect(queryByText('Orders')).not.toBeInTheDocument();
	});

	it('requires a new highlight before Enter selects a retained row', async ({ onTestFinished }) => {
		const { getByRole, rerender, emitted } = renderHarness({
			props: { modelValue: true, query: '', artifacts: [{ id: 'w1', name: 'Orders' }] },
		});
		await waitFor(() => expect(getByRole('menuitem')).toHaveAttribute('data-virtual-highlighted'));

		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		await rerender({ query: 'zzz' });
		pressKey('Enter');
		expect(emitted().select).toBeUndefined();
		expect(getByRole('menuitem')).not.toHaveAttribute('data-virtual-highlighted');

		pressKey('ArrowDown');
		pressKey('Enter');
		expect(emitted().select).toMatchObject([
			[
				{
					item: { workflowId: 'w1' },
					telemetry: { mode: 'browse', resultPosition: 1, queryLength: 0 },
				},
			],
		]);
	});

	it('shows a spinner while workflows load', async () => {
		setActivePinia(createTestingPinia());
		const { useRecentWorkflowsStore } = await import('@/app/stores/recentWorkflows.store');
		const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
		const response = deferred<IWorkflowDb[]>();
		vi.mocked(useRecentWorkflowsStore().resolveRecentWorkflows).mockReturnValue(response.promise);
		vi.mocked(useWorkflowsListStore().searchWorkflows).mockResolvedValue([]);
		renderComponent({
			props: { modelValue: true, query: '', projectId: 'project-1' },
		});

		await waitFor(() => expect(document.querySelector('.n8n-spinner')).toBeVisible());
		expect(document.querySelectorAll('.n8n-loading')).toHaveLength(0);
		expect(document.body).not.toHaveTextContent('Loading workflows');
		response.resolve([]);
	});

	it('renders group and resolved node icons in artifact search results', async () => {
		const input = document.createElement('textarea');
		const reference = document.createElement('div');
		document.body.append(input, reference);
		const nodeTypesStore = mockedStore(useNodeTypesStore);
		const getNodeType = vi.fn().mockReturnValue({
			displayName: 'If',
			name: 'n8n-nodes-base.if',
			icon: 'fa:map-signs',
		} as never);
		nodeTypesStore.getNodeType = getNodeType;
		getWorkflow.mockResolvedValue({
			id: 'w1',
			name: 'Orders',
			versionId: 'version-1',
			nodes: [
				{
					id: 'if-node',
					name: 'If',
					type: 'n8n-nodes-base.if',
					typeVersion: 2.2,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
			nodeGroups: [{ id: 'group-1', name: 'If checks', nodeIds: ['if-node'] }],
		} as never);

		const { findByRole } = renderComponent({
			props: {
				modelValue: true,
				query: 'if',
				artifacts: [{ id: 'w1', name: 'Orders' }],
				inputElement: input,
				reference,
			},
		});

		const groupResult = await findByRole('menuitem', { name: 'Orders > If checks' });
		const nodeResult = await findByRole('menuitem', { name: 'Orders > If checks > If' });
		expect(groupResult.querySelector('[data-icon="group"]')).toBeVisible();
		expect(nodeResult.querySelector('.n8n-node-icon')).toBeVisible();
		expect(
			[...nodeResult.querySelectorAll('[class*="breadcrumbAncestor"]')].map(
				(element) => element.getAttribute('aria-label')?.trim() || element.textContent?.trim(),
			),
		).toEqual(['Orders', '>', 'If checks', '>']);
		expect(getNodeType).toHaveBeenCalledWith('n8n-nodes-base.if', 2.2);
		expect(nodeTypesStore.loadNodeTypesIfNotLoaded).toHaveBeenCalled();
	});

	it('shows a retry menu item when one search provider fails with partial results', async () => {
		getWorkflow.mockResolvedValue({
			id: 'w1',
			name: 'Orders',
			versionId: 'version-1',
			nodes: [],
			connections: {},
		} as never);
		const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
		vi.mocked(useWorkflowsListStore().searchWorkflows).mockRejectedValue(
			new Error('Workflow search unavailable'),
		);

		const { findByText, findByRole } = renderComponent({
			props: {
				modelValue: true,
				query: 'ord',
				projectId: 'project-1',
				artifacts: [{ id: 'w1', name: 'Orders' }],
			},
		});

		expect(await findByText('Orders')).toBeVisible();
		expect(await findByText("Workflows couldn't load. Try again.")).toBeVisible();
		expect(await findByRole('menuitem', { name: 'Retry' })).toBeVisible();
	});

	it('shows node counts next to expandable workflow and group chevrons', async () => {
		const input = document.createElement('textarea');
		const reference = document.createElement('div');
		document.body.append(input, reference);
		getWorkflow.mockResolvedValue({
			id: 'w1',
			name: 'Orders',
			versionId: 'version-1',
			nodes: [
				{
					id: 'node-1',
					name: 'First',
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				{
					id: 'node-2',
					name: 'Second',
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				{
					id: 'node-3',
					name: 'Third',
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
			nodeGroups: [{ id: 'group-1', name: 'Review group', nodeIds: ['node-1', 'node-2'] }],
		} as never);

		const { findByText } = renderComponent({
			props: {
				modelValue: true,
				query: '',
				artifacts: [{ id: 'w1', name: 'Orders' }],
				inputElement: input,
				reference,
			},
		});
		const workflowRow = (await findByText('Orders')).closest('[role="menuitem"]');
		const workflowOpenAction = workflowRow?.querySelector('[data-sub-menu-action="open"]');
		expect(workflowOpenAction).not.toBeNull();
		await userEvent.click(workflowOpenAction as HTMLElement);

		const groupRow = (await findByText('Review group')).closest('[role="menuitem"]');
		expect(workflowOpenAction).toHaveTextContent('3');
		expect(groupRow?.querySelector('[data-sub-menu-action="open"]')).toHaveTextContent('2');
	});

	it('shows node counts for every artifact without opening a sub-menu', async () => {
		const input = document.createElement('textarea');
		const reference = document.createElement('div');
		document.body.append(input, reference);
		const artifacts = [
			{ id: 'w1', name: 'Odd numbers', nodeCount: 1 },
			{ id: 'w2', name: 'Even numbers', nodeCount: 2 },
		];
		getWorkflow.mockImplementation(async (_context: unknown, workflowId: string) => {
			const artifact = artifacts.find(({ id }) => id === workflowId);
			return {
				id: workflowId,
				name: artifact?.name,
				versionId: `${workflowId}-version`,
				nodes: Array.from({ length: artifact?.nodeCount ?? 0 }, (_, index) => ({
					id: `${workflowId}-node-${index + 1}`,
					name: `Node ${index + 1}`,
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				})),
				connections: {},
			};
		});

		const { getByText } = renderComponent({
			props: {
				modelValue: true,
				query: '',
				artifacts: artifacts.map(({ id, name }) => ({ id, name })),
				inputElement: input,
				reference,
			},
		});
		const openActionFor = (label: string) =>
			getByText(label).closest('[role="menuitem"]')?.querySelector('[data-sub-menu-action="open"]');

		await waitFor(() => {
			expect(openActionFor('Odd numbers')).toHaveTextContent('1');
			expect(openActionFor('Even numbers')).toHaveTextContent('2');
		});
		expect(getWorkflow).toHaveBeenCalledTimes(2);
	});

	it('counts duplicate rows only while the results are visible', async ({ onTestFinished }) => {
		setActivePinia(createTestingPinia({ stubActions: true }));
		const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
		vi.mocked(useWorkflowsListStore().searchWorkflows).mockResolvedValue([
			{ id: 'w1', name: 'Orders' },
			{ id: 'w2', name: 'Orders' },
			{ id: 'w3', name: 'Order archive' },
		] as never);

		const { getAllByRole, rerender } = renderHarness({
			props: { modelValue: true, query: 'ord', projectId: 'project-1' },
		});
		await waitFor(() => expect(getAllByRole('menuitem')).toHaveLength(3));

		expect(readOpenMetrics?.()).toEqual({
			mode: 'search',
			queryLength: 3,
			resultCount: 3,
			ambiguousResultCount: 2,
			submenuOpenCount: 0,
		});

		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const response = deferred<IWorkflowDb[]>();
		vi.mocked(useWorkflowsListStore().searchWorkflows).mockReturnValueOnce(response.promise);
		await rerender({ query: 'other' });
		expect(readOpenMetrics?.()).toMatchObject({ resultCount: 3, ambiguousResultCount: 2 });

		await vi.advanceTimersByTimeAsync(1_000);
		expect(document.querySelector('.n8n-spinner')).toBeVisible();
		expect(readOpenMetrics?.()).toMatchObject({ resultCount: 0, ambiguousResultCount: 0 });

		response.resolve([{ id: 'w4', name: 'Other' } as IWorkflowDb]);
		await vi.advanceTimersByTimeAsync(0);
		expect(getAllByRole('menuitem')[0]).toHaveAttribute('data-virtual-highlighted');
		expect(readOpenMetrics?.()).toMatchObject({ resultCount: 1, ambiguousResultCount: 0 });
	});

	it('counts sub-menu opens per picker open', async () => {
		getWorkflow.mockResolvedValue({
			id: 'w1',
			name: 'Orders',
			versionId: 'version-1',
			nodes: [
				{
					id: 'node-1',
					name: 'First',
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
		} as never);

		const { findByText, rerender } = renderHarness({
			props: { modelValue: true, query: '', artifacts: [{ id: 'w1', name: 'Orders' }] },
		});
		const workflowRow = (await findByText('Orders')).closest('[role="menuitem"]');
		await userEvent.click(
			workflowRow?.querySelector('[data-sub-menu-action="open"]') as HTMLElement,
		);
		await findByText('First');

		expect(readOpenMetrics?.()).toEqual({
			mode: 'browse',
			queryLength: 0,
			resultCount: 1,
			ambiguousResultCount: 0,
			submenuOpenCount: 1,
		});

		await rerender({ modelValue: false });
		await rerender({ modelValue: true });
		expect(readOpenMetrics?.()).toMatchObject({ submenuOpenCount: 0 });
	});

	it('shows a retry action when workflow browse fails', async () => {
		setActivePinia(createTestingPinia());
		const { useRecentWorkflowsStore } = await import('@/app/stores/recentWorkflows.store');
		const recentWorkflowsStore = useRecentWorkflowsStore();
		vi.mocked(recentWorkflowsStore.resolveRecentWorkflows).mockRejectedValue(
			new Error('Request failed'),
		);
		const { findByText, getByRole, queryByText } = renderComponent({
			props: {
				modelValue: true,
				query: '',
				projectId: 'project-1',
				artifacts: [{ id: 'w1', name: 'Orders' }],
			},
		});

		expect(await findByText('Orders')).toBeVisible();
		expect(await findByText("Workflows couldn't load. Try again.")).toBeVisible();
		expect(queryByText('Workflows')).toBeNull();
		expect(queryByText('Artifacts')).toBeNull();
		await userEvent.click(getByRole('menuitem', { name: 'Retry' }));
		expect(recentWorkflowsStore.resolveRecentWorkflows).toHaveBeenCalledTimes(2);
	});

	describe('empty search reporting', () => {
		// Shrinks the search debounce and the settle delay to a few milliseconds so a
		// test observes the settled state without waiting out a real second.
		const DEBOUNCE_MULTIPLIER = 0.02;
		const settle = async () => await sleep(DEBOUNCE_MULTIPLIER * 1000 * 3);

		async function renderEmptySearch(query: string) {
			sessionStorage.setItem('N8N_DEBOUNCE_MULTIPLIER', String(DEBOUNCE_MULTIPLIER));
			setActivePinia(createTestingPinia());
			const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
			vi.mocked(useWorkflowsListStore().searchWorkflows).mockResolvedValue([]);
			return renderComponent({ props: { modelValue: true, query, projectId: 'project-1' } });
		}

		afterEach(() => sessionStorage.removeItem('N8N_DEBOUNCE_MULTIPLIER'));

		it('reports a query once its empty state settles, and each distinct query once per open', async () => {
			const { emitted, rerender } = await renderEmptySearch('zzz');

			await waitFor(() => expect(emitted()['empty-search']).toEqual([['zzz']]));

			await rerender({ query: 'zz' });
			await waitFor(() => expect(emitted()['empty-search']).toEqual([['zzz'], ['zz']]));

			await rerender({ query: 'zzz' });
			await settle();
			expect(emitted()['empty-search']).toEqual([['zzz'], ['zz']]);
		});

		it('skips a prefix the user typed straight through', async () => {
			const { emitted, rerender } = await renderEmptySearch('z');

			await rerender({ query: 'zz' });
			await waitFor(() => expect(emitted()['empty-search']).toEqual([['zz']]));
			await settle();

			expect(emitted()['empty-search']).toEqual([['zz']]);
		});

		it('reports an empty state the picker closes on before it settles', async () => {
			const { emitted, rerender, findByText } = await renderEmptySearch('zzz');
			await findByText('No results');

			await rerender({ modelValue: false });

			expect(emitted()['empty-search']).toEqual([['zzz']]);
		});
	});

	describe('menu placement', () => {
		// Keeps the anchor that the picker gives the menu, and renders the @ button.
		let menuReference: { getBoundingClientRect: () => DOMRect } | undefined;
		const DropdownMenuStub = defineComponent({
			name: 'N8nDropdownMenu',
			props: { reference: { type: Object, default: undefined } },
			setup(props, { slots }) {
				return () => {
					menuReference = props.reference as typeof menuReference;
					return h('div', slots.trigger?.());
				};
			},
		});
		const renderPlaced = createComponentRenderer(AssistantAtMentionPicker, {
			// The design-system component has no explicit name, so Vue knows it by its file name.
			global: { stubs: { DropdownMenu: DropdownMenuStub } },
		});

		beforeEach(() => {
			menuReference = undefined;
		});

		it('opens at the @ button without a reference', () => {
			const { getByTestId } = renderPlaced({
				props: { modelValue: false, query: '', projectId: undefined, artifacts: [] },
			});
			const buttonRect = new DOMRect(700, 600, 32, 32);
			vi.spyOn(getByTestId('instance-ai-mention-button'), 'getBoundingClientRect').mockReturnValue(
				buttonRect,
			);

			expect(menuReference?.getBoundingClientRect()).toBe(buttonRect);
		});

		it('follows a reference that arrives after the first render', async () => {
			const { rerender } = renderPlaced({
				props: { modelValue: false, query: '', projectId: undefined, artifacts: [] },
			});
			const firstAnchor = menuReference;
			const typedAt = new DOMRect(220, 680, 0, 20);

			await rerender({ modelValue: true, reference: { getBoundingClientRect: () => typedAt } });

			// The menu keeps one anchor object, which reka-ui forwards from the first render.
			expect(menuReference).toBe(firstAnchor);
			expect(menuReference?.getBoundingClientRect()).toBe(typedAt);
		});
	});

	describe('Gateway credits', () => {
		const searchTheWeb: GatewayActionChip = {
			slug: 'n8n-connect-search-the-web',
			nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
			title: 'Search the web',
			tags: ['news'],
		};
		const readWebPage: GatewayActionChip = {
			slug: 'n8n-connect-read-web-page',
			nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
			title: 'Read web page',
			description: 'Read one web page as clean markdown',
			tags: ['web-page', 'url'],
		};

		function renderWithActions(query: string, gatewayActions = [searchTheWeb, readWebPage]) {
			return renderComponent({
				props: {
					modelValue: true,
					query,
					artifacts: [{ id: 'w1', name: 'Orders' }],
					gatewayActions,
				},
			});
		}

		it('lists the actions in a Gateway credits actions section after the mentions, with the wallet icon', async () => {
			const { findByText, getAllByRole } = renderWithActions('');

			const section = (await findByText('Gateway credits actions')).closest('[role="menuitem"]');
			await findByText('Orders');

			expect(getAllByRole('menuitem').at(-1)).toBe(section);
			expect(section?.querySelector('[data-icon="wallet"]')).not.toBeNull();
		});

		it('asks to add the action that the user picks in the section', async () => {
			const { findByText, emitted } = renderWithActions('');

			await userEvent.click(await findByText('Gateway credits actions'));
			await userEvent.click(await findByText('Read web page'));

			expect(emitted()['select-gateway-action']).toEqual([
				[readWebPage, { mode: 'browse', resultPosition: 2, queryLength: 0 }],
			]);
			expect(emitted().select).toBeUndefined();
		});

		it('finds an action by its title or a tag when the user searches', async () => {
			const { findByText, queryByText, emitted } = renderWithActions('url');

			await userEvent.click(await findByText('Read web page'));

			expect(queryByText('Search the web')).toBeNull();
			expect(emitted()['select-gateway-action']).toEqual([
				[readWebPage, { mode: 'search', resultPosition: 1, queryLength: 3 }],
			]);
		});

		it('keeps the search context of a Gateway action while browse results load', async () => {
			setActivePinia(createTestingPinia());
			const { useRecentWorkflowsStore } = await import('@/app/stores/recentWorkflows.store');
			const response = deferred<IWorkflowDb[]>();
			vi.mocked(useRecentWorkflowsStore().resolveRecentWorkflows).mockReturnValue(response.promise);
			const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
			vi.mocked(useWorkflowsListStore().searchWorkflows).mockResolvedValue([]);
			const { findByText, getByText, rerender, emitted } = renderComponent({
				props: {
					modelValue: true,
					query: 'url',
					projectId: 'project-1',
					gatewayActions: [readWebPage],
				},
			});
			await findByText('Read web page');

			const user = userEvent.setup(useUserEventTimers());
			await rerender({ query: '' });
			expect(getByText('Gateway credits actions')).toBeVisible();
			await user.click(getByText('Read web page'));

			expect(emitted()['select-gateway-action']).toEqual([
				[readWebPage, { mode: 'search', resultPosition: 1, queryLength: 3 }],
			]);
		});

		// The section name is shared by all actions, so a match on it would list every action.
		it('does not match an action on the section name', async () => {
			const { findByText, queryByText } = renderWithActions('credits');

			await findByText('No results');

			expect(queryByText('Search the web')).toBeNull();
			expect(queryByText('Read web page')).toBeNull();
		});

		it('highlights a matching workflow before a Gateway action after search loads', async () => {
			const input = document.createElement('textarea');
			document.body.append(input);
			const response = deferred<IWorkflowDb[]>();
			setActivePinia(createTestingPinia({ stubActions: true }));
			const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
			vi.mocked(useWorkflowsListStore().searchWorkflows).mockReturnValue(response.promise);
			const { findByText, emitted } = renderComponent({
				props: {
					modelValue: true,
					query: 'ord',
					projectId: 'project-1',
					inputElement: input,
					gatewayActions: [{ ...readWebPage, tags: ['orders'] }],
				},
			});
			await waitFor(() => expect(document.querySelector('.n8n-spinner')).toBeVisible());
			response.resolve([{ id: 'w1', name: 'Orders' } as IWorkflowDb]);
			await findByText(/Read web page/);
			const row = (await findByText('Orders')).closest('[role="menuitem"]');
			await waitFor(() => expect(input.getAttribute('aria-activedescendant')).toBe(row?.id));
			await userEvent.click(await findByText('Orders'));
			input.remove();
			const selection = (emitted().select as unknown[][] | undefined)?.[0]?.[0];
			expect(selection).toMatchObject({ telemetry: { resultPosition: 1 } });
		});

		// The section is the first row while the workflows load, so Enter would open it.
		it('shows the section only when the other rows are loaded, and highlights a workflow', async () => {
			const input = document.createElement('textarea');
			document.body.append(input);
			setActivePinia(createTestingPinia());
			const { useRecentWorkflowsStore } = await import('@/app/stores/recentWorkflows.store');
			const response = deferred<IWorkflowDb[]>();
			vi.mocked(useRecentWorkflowsStore().resolveRecentWorkflows).mockReturnValue(response.promise);
			const { findByText, queryByText } = renderComponent({
				props: {
					modelValue: true,
					query: '',
					projectId: 'project-1',
					inputElement: input,
					gatewayActions: [readWebPage],
				},
			});

			await waitFor(() => expect(document.querySelector('.n8n-spinner')).toBeVisible());
			expect(queryByText('Gateway credits actions')).toBeNull();

			response.resolve([{ id: 'w1', name: 'Orders' } as IWorkflowDb]);
			expect(await findByText('Gateway credits actions')).toBeVisible();
			const row = (await findByText('Orders')).closest('[role="menuitem"]');
			await waitFor(() => expect(input.getAttribute('aria-activedescendant')).toBe(row?.id));
			input.remove();
		});

		it('shows the empty text above the section when there are no other rows', async () => {
			const { findByText } = renderComponent({
				props: { modelValue: true, query: '', gatewayActions: [readWebPage] },
			});

			expect(await findByText('Gateway credits actions')).toBeVisible();
			expect(await findByText('No recent workflows')).toBeVisible();
		});

		it('shows no section without actions', async () => {
			const { findByText, queryByText } = renderWithActions('', []);

			await findByText('Orders');

			expect(queryByText('Gateway credits actions')).toBeNull();
		});

		// The load error shows only in an empty menu, and the section keeps it from being empty.
		it('still shows the load error and Retry when the other rows fail to load', async () => {
			setActivePinia(createTestingPinia());
			const { useRecentWorkflowsStore } = await import('@/app/stores/recentWorkflows.store');
			const recentWorkflowsStore = useRecentWorkflowsStore();
			vi.mocked(recentWorkflowsStore.resolveRecentWorkflows).mockRejectedValue(
				new Error('Request failed'),
			);
			const { findByText, getByRole } = renderComponent({
				props: {
					modelValue: true,
					query: '',
					projectId: 'project-1',
					gatewayActions: [readWebPage],
				},
			});

			expect(await findByText('Gateway credits actions')).toBeVisible();
			expect(await findByText("Workflows couldn't load. Try again.")).toBeVisible();
			await userEvent.click(getByRole('menuitem', { name: 'Retry' }));
			expect(recentWorkflowsStore.resolveRecentWorkflows).toHaveBeenCalledTimes(2);
		});

		it('shows the search error and Retry next to the matching actions', async () => {
			setActivePinia(createTestingPinia());
			const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
			const workflowsListStore = useWorkflowsListStore();
			vi.mocked(workflowsListStore.searchWorkflows).mockRejectedValue(
				new Error('Workflow search unavailable'),
			);
			const { findByText, findByRole } = renderComponent({
				props: {
					modelValue: true,
					query: 'web',
					projectId: 'project-1',
					gatewayActions: [readWebPage],
				},
			});

			expect(await findByText('Read web page')).toBeVisible();
			expect(await findByText("Workflows couldn't load. Try again.")).toBeVisible();
			await userEvent.click(await findByRole('menuitem', { name: 'Retry' }));
			expect(workflowsListStore.searchWorkflows).toHaveBeenCalledTimes(2);
		});

		it('shows the action description on hover', async () => {
			const { findByText } = renderWithActions('url');

			await userEvent.hover(await findByText('Read web page'));

			expect(await findByText('Read one web page as clean markdown')).toBeInTheDocument();
		});
	});
});
