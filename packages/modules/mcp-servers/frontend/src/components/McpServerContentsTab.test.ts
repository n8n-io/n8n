import type {
	McpServerDetailResponse,
	McpServerToolCandidate,
	McpServerToolResponse,
} from '@n8n/api-types';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SlotToolConnectionItem,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { computed, defineComponent, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';

import McpServerContentsTab from './McpServerContentsTab.vue';

const api = vi.hoisted(() => ({
	getMcpServer: vi.fn(),
	updateMcpServer: vi.fn(),
	listToolCandidates: vi.fn(),
	addWorkflowTools: vi.fn(),
	updateTool: vi.fn(),
	removeTool: vi.fn(),
	draftTool: vi.fn(),
	draftWorkflowTool: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const permissions = vi.hoisted(() => ({ canUpdate: true, canCreateWorkflow: true }));
vi.mock('../mcp-servers.permissions', () => ({
	getMcpServerPermissions: () => ({ canList: true, canRead: true, ...permissions }),
}));

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const createSampleSubworkflow = vi.fn();

const AgentModalMultiStepStub = defineComponent({
	name: 'AgentModalMultiStepStub',
	props: {
		open: { type: Boolean, default: false },
		step: { type: String, default: 'select' },
		title: { type: String, default: '' },
		showBack: { type: Boolean, default: false },
		showFooter: { type: Boolean, default: false },
		busy: { type: Boolean, default: false },
	},
	emits: ['update:open', 'back'],
	template: `<div v-if="open" role="dialog" :data-step="step">
		<header>
			<button
				v-if="showBack"
				type="button"
				aria-label="Back"
				data-test-id="agent-modal-back"
				@click="!busy && $emit('back')"
			>Back</button>
			<h2 data-test-id="agent-modal-title">{{ title }}</h2>
			<slot name="headerActions" />
		</header>
		<div><slot /></div>
		<footer v-if="showFooter">
			<slot name="footerLeft" />
			<button
				type="button"
				data-test-id="agent-modal-cancel"
				:disabled="busy"
				@click="!busy && $emit('update:open', false)"
			>Cancel</button>
			<slot name="footerActions" />
		</footer>
	</div>`,
});

const ToolsConnectionModalStub = defineComponent({
	name: 'ToolsConnectionModalStub',
	props: {
		items: { type: Array as () => SlotToolConnectionItem[], default: () => [] },
		categories: { type: Array as () => string[], default: () => [] },
		searchPlaceholder: { type: String, default: '' },
		emptyMessage: { type: String, default: '' },
		noResultsMessage: { type: String, default: '' },
		createAction: { type: Object as () => { label: string; testId?: string }, default: undefined },
		createActionLoading: { type: Boolean, default: false },
		loading: { type: Boolean, default: false },
		connectLabel: {
			type: Function as unknown as () => (item: SlotToolConnectionItem) => string,
			default: undefined,
		},
		connectedLabel: {
			type: Function as unknown as () => (item: SlotToolConnectionItem) => string,
			default: undefined,
		},
	},
	emits: ['connect', 'open-detail', 'create'],
	setup(props) {
		const query = ref('');
		const filtered = computed(() => {
			const needle = query.value.trim().toLowerCase();
			if (!needle) return props.items;
			return props.items.filter(
				(item) =>
					item.title.toLowerCase().includes(needle) ||
					(item.description ?? '').toLowerCase().includes(needle),
			);
		});
		return { query, filtered };
	},
	template: `<div data-test-id="tools-connection-modal">
		<div v-if="loading" data-test-id="tools-connection-loading">Loading</div>
		<template v-else>
			<input
				v-model="query"
				:placeholder="searchPlaceholder"
				data-test-id="tools-connection-search"
			/>
			<button
				v-if="createAction"
				type="button"
				:disabled="createActionLoading"
				:data-test-id="createAction.testId ?? 'tools-connection-create'"
				@click="$emit('create', categories[0])"
			>{{ createAction.label }}</button>
			<div v-if="filtered.length === 0" data-test-id="tools-connection-empty">
				{{ query.trim() ? noResultsMessage : emptyMessage }}
			</div>
			<div v-else>
				<div
					v-for="item in filtered"
					:key="item.id"
					data-test-id="tools-connection-row"
					:data-disabled="item.disabled ? 'true' : undefined"
				>
					<button
						type="button"
						:disabled="item.disabled"
						data-test-id="tools-connection-row-main"
						@click="!item.disabled && $emit('open-detail', item)"
					>
						<span>{{ item.title }}</span>
						<span v-if="item.kind === 'workflow' && item.warning" data-test-id="tools-connection-row-warning">
							{{ item.warning }}
						</span>
					</button>
					<slot name="row-footer" :item="item" />
					<span
						v-if="item.disabled"
						:aria-label="item.disabledReason"
						data-test-id="tools-connection-row-disabled"
					>{{ item.disabledReason }}</span>
					<span v-else-if="item.status === 'connected'" data-test-id="tools-connection-row-connected">
						{{ connectedLabel ? connectedLabel(item) : 'Connected' }}
					</span>
					<button
						v-else
						type="button"
						data-test-id="tools-connection-row-connect"
						@click="$emit('connect', item)"
					>{{ connectLabel ? connectLabel(item) : 'Connect' }}</button>
				</div>
			</div>
		</template>
	</div>`,
});

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';

function tool(overrides: Partial<McpServerToolResponse> = {}): McpServerToolResponse {
	return {
		id: '0190a8d6-4a2e-7000-8000-0000000000a1',
		serverId: SERVER_ID,
		kind: 'workflow',
		targetId: 'wf-5',
		toolName: 'get_campaign_numbers',
		description: 'Numbers of a campaign.',
		draftSource: 'defaults',
		position: 0,
		brokenReason: null,
		createdAt: '2026-11-24T10:00:00.000Z',
		updatedAt: '2026-11-24T10:00:00.000Z',
		...overrides,
	};
}

function server(
	tools: McpServerToolResponse[],
	toolDraftsAvailable = true,
	description = '',
): McpServerDetailResponse {
	return {
		id: SERVER_ID,
		projectId: PROJECT_ID,
		project: { name: 'Marketing', type: 'team' },
		name: 'Marketing tools',
		slug: 'marketing-tools',
		description,
		createdAt: '2026-11-24T10:00:00.000Z',
		updatedAt: '2026-11-24T10:00:00.000Z',
		tools,
		toolDraftsAvailable,
	};
}

/** A promise that the test settles, to see the state while a call runs. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const candidates: McpServerToolCandidate[] = [
	{ workflowId: 'wf-1', name: 'Get campaign numbers', description: 'Numbers', reason: null },
	{ workflowId: 'wf-2', name: 'Draft only', description: null, reason: 'not_published' },
	{ workflowId: 'wf-3', name: 'Manual start', description: null, reason: 'missing_trigger' },
	{ workflowId: 'wf-4', name: 'Closed', description: null, reason: 'caller_policy' },
	{ workflowId: 'wf-7', name: 'Has a form', description: null, reason: 'incompatible_nodes' },
	{ workflowId: 'wf-5', name: 'Old one', description: null, reason: 'already_added' },
	{ workflowId: 'wf-6', name: 'Escalate to on-call', description: null, reason: null },
];

async function createTestRouter(initialPath = '/') {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', component: { render: () => null } },
			{
				path: '/workflow/:workflowId/:nodeId?',
				name: VIEWS.WORKFLOW,
				component: { render: () => null },
			},
		],
	});
	await router.push(initialPath);
	await router.isReady();
	return router;
}

const renderComponent = createComponentRenderer(McpServerContentsTab, {
	props: { projectId: PROJECT_ID, serverId: SERVER_ID },
});

async function render(options?: { props?: Record<string, unknown>; path?: string }) {
	const router = await createTestRouter(options?.path ?? '/');
	return renderComponent({
		props: { projectId: PROJECT_ID, serverId: SERVER_ID, ...options?.props },
		global: { plugins: [router] },
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	permissions.canUpdate = true;
	permissions.canCreateWorkflow = true;
	componentRegistry.register('agent-modal-multi-step', AgentModalMultiStepStub);
	componentRegistry.register('tools-connection-modal', ToolsConnectionModalStub);
	capabilityRegistry.provide(capabilities.createSampleSubworkflow, createSampleSubworkflow);
	api.listToolCandidates.mockResolvedValue(candidates);
	api.draftWorkflowTool.mockResolvedValue({ status: 'not_available' });
	api.updateMcpServer.mockImplementation(async (_ctx, _projectId, _serverId, body) => ({
		...server([]),
		...body,
	}));
});

afterEach(() => {
	componentRegistry.clear();
	capabilityRegistry.clear();
});

describe('McpServerContentsTab', () => {
	describe('panels layout', () => {
		it('renders Description and Capabilities panels and hides P1 rows and Skills', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()], true, 'Use for campaign metrics.'));
			const { findByTestId, queryByText } = await render();

			const descriptionPanel = await findByTestId('mcp-server-description-panel');
			expect(descriptionPanel).toHaveTextContent('Description');
			expect(descriptionPanel).toHaveTextContent(
				'AI clients get this text as the instructions of the server.',
			);

			const capabilitiesPanel = await findByTestId('mcp-server-capabilities-panel');
			expect(capabilitiesPanel).toHaveTextContent('Capabilities');
			expect(capabilitiesPanel).toHaveTextContent('Each item is a tool that AI clients can call.');
			expect(capabilitiesPanel).toHaveTextContent('Workflows');

			expect(queryByText('Tools')).not.toBeInTheDocument();
			expect(queryByText('Agents')).not.toBeInTheDocument();
			expect(queryByText('Skills')).not.toBeInTheDocument();
		});
	});

	describe('description panel', () => {
		it('limits the description to 2,000 characters and saves line breaks on blur', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Pipeline numbers'));
			const { findByTestId, emitted } = await render();

			const input = await findByTestId('mcp-server-description-input');
			expect(input).toHaveAttribute('maxlength', '2000');
			expect(input).toHaveValue('Pipeline numbers');

			await userEvent.clear(input);
			await userEvent.type(input, 'For the revenue team{Enter}Ask before you send mail');
			await fireEvent.blur(input);

			await waitFor(() =>
				expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
					description: 'For the revenue team\nAsk before you send mail',
				}),
			);
			expect(emitted('server-updated')).toHaveLength(1);
		});

		it('saves an empty description', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Pipeline numbers'));
			const { findByTestId } = await render();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.clear(input);
			await fireEvent.blur(input);

			await waitFor(() =>
				expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
					description: '',
				}),
			);
		});

		it('reverts the description when the builder presses Escape', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Pipeline numbers'));
			const { findByTestId } = await render();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.type(input, ' and more{Escape}');

			expect(input).toHaveValue('Pipeline numbers');
			expect(api.updateMcpServer).not.toHaveBeenCalled();
		});

		it('restores the saved description when saving fails', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Pipeline numbers'));
			api.updateMcpServer.mockRejectedValue(new Error('Server error'));
			const { findByTestId } = await render();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.clear(input);
			await userEvent.type(input, 'New instructions');
			await fireEvent.blur(input);

			await waitFor(() => expect(input).toHaveValue('Pipeline numbers'));
			expect(toast.showError).toHaveBeenCalledTimes(1);
		});

		it('keeps an in-progress description edit when an earlier save resolves or fails', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Initial'));
			const firstSave = deferred<McpServerDetailResponse>();
			const secondSave = deferred<McpServerDetailResponse>();
			api.updateMcpServer
				.mockReturnValueOnce(firstSave.promise)
				.mockReturnValueOnce(secondSave.promise);
			const { findByTestId } = await render();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.clear(input);
			await userEvent.type(input, 'First draft');
			await fireEvent.blur(input);

			await userEvent.click(input);
			await userEvent.type(input, ' and more');

			firstSave.resolve(server([], true, 'First draft'));
			await firstSave.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(input).toHaveValue('First draft and more');

			await fireEvent.blur(input);
			await userEvent.click(input);
			await userEvent.type(input, ' still typing');

			secondSave.reject(new Error('Server error'));
			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));

			expect(input).toHaveValue('First draft and more still typing');
		});

		it('ignores stale responses and failures from superseded description saves', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Initial'));
			const firstSave = deferred<McpServerDetailResponse>();
			const secondSave = deferred<McpServerDetailResponse>();
			const thirdSave = deferred<McpServerDetailResponse>();
			api.updateMcpServer
				.mockReturnValueOnce(firstSave.promise)
				.mockReturnValueOnce(secondSave.promise)
				.mockReturnValueOnce(thirdSave.promise);
			const { findByTestId, emitted } = await render();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.clear(input);
			await userEvent.type(input, 'First');
			await fireEvent.blur(input);

			await userEvent.clear(input);
			await userEvent.type(input, 'Second');
			await fireEvent.blur(input);

			secondSave.resolve(server([], true, 'Second'));
			await waitFor(() => expect(emitted('server-updated')).toHaveLength(1));

			firstSave.resolve(server([], true, 'First'));
			await firstSave.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(input).toHaveValue('Second');
			expect(emitted('server-updated')).toHaveLength(1);
			expect(emitted('server-updated')?.[0]).toEqual([
				expect.objectContaining({ description: 'Second' }),
			]);

			// A late failure from an older save must not revert a newer save or show an error toast.
			const fourthSave = deferred<McpServerDetailResponse>();
			api.updateMcpServer.mockReturnValueOnce(fourthSave.promise);
			await userEvent.clear(input);
			await userEvent.type(input, 'Third');
			await fireEvent.blur(input);
			await userEvent.clear(input);
			await userEvent.type(input, 'Fourth');
			await fireEvent.blur(input);

			fourthSave.resolve(server([], true, 'Fourth'));
			await waitFor(() => expect(emitted('server-updated')).toHaveLength(2));

			thirdSave.reject(new Error('Stale error'));
			await new Promise((resolve) => setTimeout(resolve));

			expect(input).toHaveValue('Fourth');
			expect(toast.showError).not.toHaveBeenCalled();
		});

		it('still saves when reverting back to the initial description while an earlier save runs', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Initial'));
			const firstSave = deferred<McpServerDetailResponse>();
			const revertSave = deferred<McpServerDetailResponse>();
			api.updateMcpServer
				.mockReturnValueOnce(firstSave.promise)
				.mockReturnValueOnce(revertSave.promise);
			const { findByTestId } = await render();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.clear(input);
			await userEvent.type(input, 'Temporary');
			await fireEvent.blur(input);

			await userEvent.clear(input);
			await userEvent.type(input, 'Initial');
			await fireEvent.blur(input);

			expect(api.updateMcpServer).toHaveBeenCalledTimes(2);
			expect(api.updateMcpServer).toHaveBeenLastCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				{ description: 'Initial' },
			);

			revertSave.resolve(server([], true, 'Initial'));
			firstSave.resolve(server([], true, 'Temporary'));
			await firstSave.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(input).toHaveValue('Initial');
		});

		it('does not send a duplicate PATCH when blurring after Ctrl+Enter while saving', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Initial'));
			const save = deferred<McpServerDetailResponse>();
			api.updateMcpServer.mockReturnValueOnce(save.promise);
			const { findByTestId } = await render();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.clear(input);
			await userEvent.type(input, 'Saved with shortcut');
			await fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
			await fireEvent.blur(input);

			expect(api.updateMcpServer).toHaveBeenCalledTimes(1);

			save.resolve(server([], true, 'Saved with shortcut'));
			await save.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(input).toHaveValue('Saved with shortcut');
		});

		it('syncs external description updates when the field is focused without edits', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Initial'));
			const { findByTestId, rerender } = await render({ props: { refreshKey: 0 } });

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.click(input);

			api.getMcpServer.mockResolvedValueOnce(server([], true, 'Updated by Assistant'));
			await rerender({ refreshKey: 1 });

			await waitFor(() => expect(input).toHaveValue('Updated by Assistant'));

			await fireEvent.blur(input);
			expect(api.updateMcpServer).not.toHaveBeenCalled();
			expect(input).toHaveValue('Updated by Assistant');
		});

		it('syncs a deferred external description update on blur if the edit returns to the starting text', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Initial'));
			const { findByTestId, rerender } = await render({ props: { refreshKey: 0 } });

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.click(input);
			await userEvent.type(input, '!');

			api.getMcpServer.mockResolvedValueOnce(server([], true, 'Updated by Assistant'));
			await rerender({ refreshKey: 1 });
			await new Promise((resolve) => setTimeout(resolve));
			expect(input).toHaveValue('Initial!');

			await userEvent.type(input, '{Backspace}');
			await fireEvent.blur(input);

			expect(api.updateMcpServer).not.toHaveBeenCalled();
			expect(input).toHaveValue('Updated by Assistant');
		});

		it('reverts a failed second description save to the earlier successful save', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Initial'));
			const firstSave = deferred<McpServerDetailResponse>();
			const secondSave = deferred<McpServerDetailResponse>();
			api.updateMcpServer
				.mockReturnValueOnce(firstSave.promise)
				.mockReturnValueOnce(secondSave.promise);
			const { findByTestId, emitted } = await render();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.clear(input);
			await userEvent.type(input, 'First saved');
			await fireEvent.blur(input);

			await userEvent.clear(input);
			await userEvent.type(input, 'Second fails');
			await fireEvent.blur(input);

			firstSave.resolve(server([], true, 'First saved'));
			await waitFor(() => expect(emitted('server-updated')).toHaveLength(1));
			expect(emitted('server-updated')?.[0]).toEqual([
				expect.objectContaining({ description: 'First saved' }),
			]);
			// Keeps the in-flight second draft visible until the second save settles.
			expect(input).toHaveValue('Second fails');

			secondSave.reject(new Error('Validation error'));
			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
			expect(input).toHaveValue('First saved');
		});
	});

	describe('workflow picker', () => {
		async function openPicker(options?: {
			serverTools?: McpServerToolResponse[];
			toolDraftsAvailable?: boolean;
			pickerCandidates?: McpServerToolCandidate[];
		}) {
			api.getMcpServer.mockResolvedValue(
				server(options?.serverTools ?? [tool()], options?.toolDraftsAvailable ?? true),
			);
			if (options?.pickerCandidates !== undefined) {
				api.listToolCandidates.mockResolvedValue(options.pickerCandidates);
			}
			const result = await render();
			await userEvent.click(await result.findByTestId('mcp-server-add-workflow'));
			await result.findByTestId('tools-connection-modal');
			return result;
		}

		it('lists usable workflows with Set up, unpublished workflows with a Not published warning and Set up, and blocked workflows with their reason and no Set up', async () => {
			const { findAllByTestId } = await openPicker();

			const rows = await findAllByTestId('tools-connection-row');
			const rowFor = (name: string) => rows.find((row) => row.textContent?.includes(name))!;

			// Usable published workflow
			expect(
				within(rowFor('Get campaign numbers')).getByTestId('tools-connection-row-connect'),
			).toHaveTextContent('Set up');

			// Unpublished workflow can be set up and shows the Not published warning
			const draftRow = rowFor('Draft only');
			expect(within(draftRow).getByTestId('tools-connection-row-warning')).toHaveTextContent(
				'Not published',
			);
			expect(within(draftRow).getByTestId('tools-connection-row-connect')).toHaveTextContent(
				'Set up',
			);

			// Already added workflow shows Already added and no Set up
			const addedRow = rowFor('Old one');
			expect(within(addedRow).getByTestId('tools-connection-row-connected')).toHaveTextContent(
				'Already added',
			);
			expect(
				within(addedRow).queryByTestId('tools-connection-row-connect'),
			).not.toBeInTheDocument();

			// Blocked workflows stay in the list with their reason, an open link, and no Set up
			const manualRow = rowFor('Manual start');
			expect(within(manualRow).getByTestId('mcp-workflow-picker-reason')).toHaveTextContent(
				"Needs the trigger 'When Executed by Another Workflow'",
			);
			expect(within(manualRow).getByTestId('tools-connection-row-disabled')).toHaveAttribute(
				'aria-label',
				'An MCP server runs each tool as a sub-workflow. This trigger receives the inputs from the AI client and starts the workflow.',
			);
			expect(within(manualRow).getByTestId('mcp-workflow-picker-open')).toHaveAttribute(
				'href',
				'/workflow/wf-3',
			);
			expect(
				within(manualRow).queryByTestId('tools-connection-row-connect'),
			).not.toBeInTheDocument();

			expect(within(rowFor('Closed')).getByTestId('mcp-workflow-picker-reason')).toHaveTextContent(
				'Its settings do not allow calls from other workflows',
			);
			expect(
				within(rowFor('Has a form')).getByTestId('mcp-workflow-picker-reason'),
			).toHaveTextContent('Uses a node that cannot run as a tool');
		});

		it('shows "No workflows available" under "Create workflow" when the project has no workflows', async () => {
			const { getByTestId } = await openPicker({ serverTools: [], pickerCandidates: [] });

			expect(getByTestId('mcp-workflow-picker-create')).toHaveTextContent('Create workflow');
			expect(getByTestId('tools-connection-empty')).toHaveTextContent('No workflows available');
		});

		it('hides "Create workflow" when the user cannot create workflows', async () => {
			permissions.canCreateWorkflow = false;
			const { queryByTestId, getByTestId } = await openPicker({
				serverTools: [],
				pickerCandidates: [],
			});

			expect(queryByTestId('mcp-workflow-picker-create')).not.toBeInTheDocument();
			expect(getByTestId('tools-connection-empty')).toHaveTextContent('No workflows available');
		});

		it('opens step 2 on Set up, drafts with AI, supports Back without adding, and adds one tool on Add', async () => {
			const draftCall = deferred<{ status: 'drafted'; toolName: string; description: string }>();
			api.draftWorkflowTool.mockReturnValueOnce(draftCall.promise);
			api.addWorkflowTools.mockResolvedValue([
				tool({
					id: '0190a8d6-4a2e-7000-8000-0000000000a2',
					targetId: 'wf-6',
					toolName: 'escalate_issue',
					description: 'Escalates an issue to the on-call engineer.',
					draftSource: 'ai',
					position: 1,
				}),
			]);
			const { findAllByTestId, findByTestId, findByText, queryByTestId } = await openPicker();

			const rows = await findAllByTestId('tools-connection-row');
			const escalateRow = rows.find((row) => row.textContent?.includes('Escalate to on-call'))!;
			await userEvent.click(within(escalateRow).getByTestId('tools-connection-row-connect'));

			expect(await findByTestId('mcp-workflow-add-step')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-workflow-add-drafting')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-workflow-add-confirm')).toBeDisabled();
			expect(api.draftWorkflowTool).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				workflowId: 'wf-6',
			});

			draftCall.resolve({
				status: 'drafted',
				toolName: 'escalate_issue',
				description: 'Escalates an issue to the on-call engineer.',
			});

			const nameInput = await findByTestId('mcp-workflow-add-name-input');
			expect(nameInput).toHaveValue('escalate_issue');
			expect(screen.getByTestId('mcp-workflow-add-description-input')).toHaveValue(
				'Escalates an issue to the on-call engineer.',
			);
			expect(screen.getByTestId('mcp-workflow-add-open-workflow')).toHaveAttribute(
				'href',
				'/workflow/wf-6',
			);

			// Back arrow returns to step 1 without calling addWorkflowTools
			await userEvent.click(screen.getByTestId('agent-modal-back'));
			expect(queryByTestId('mcp-workflow-add-step')).not.toBeInTheDocument();
			expect(api.addWorkflowTools).not.toHaveBeenCalled();

			// Set up again and click Add
			api.draftWorkflowTool.mockResolvedValueOnce({
				status: 'drafted',
				toolName: 'escalate_issue',
				description: 'Escalates an issue to the on-call engineer.',
			});
			await userEvent.click(within(escalateRow).getByTestId('tools-connection-row-connect'));
			await waitFor(() =>
				expect(screen.getByTestId('mcp-workflow-add-confirm')).not.toBeDisabled(),
			);
			await userEvent.click(screen.getByTestId('mcp-workflow-add-confirm'));

			await waitFor(() =>
				expect(api.addWorkflowTools).toHaveBeenCalledWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					['wf-6'],
					{
						toolName: 'escalate_issue',
						description: 'Escalates an issue to the on-call engineer.',
						draftSource: 'ai',
					},
				),
			);
			expect(await findByText('escalate_issue')).toBeInTheDocument();
			expect(await findAllByTestId('mcp-tool-chip')).toHaveLength(2);
		});

		it('sets up an unpublished workflow with the warning callout and adds a chip with the not published warning', async () => {
			api.addWorkflowTools.mockResolvedValue([
				tool({
					id: '0190a8d6-4a2e-7000-8000-0000000000a3',
					targetId: 'wf-2',
					toolName: 'draft_only',
					description: 'Draft tool.',
					brokenReason: 'not_published',
					position: 1,
				}),
			]);
			const { findAllByTestId, findByTestId } = await openPicker({ toolDraftsAvailable: false });

			const rows = await findAllByTestId('tools-connection-row');
			const draftRow = rows.find((row) => row.textContent?.includes('Draft only'))!;
			await userEvent.click(within(draftRow).getByTestId('tools-connection-row-connect'));

			expect(await findByTestId('mcp-workflow-add-unpublished-callout')).toHaveTextContent(
				'The workflow is not published',
			);
			expect(screen.getByTestId('mcp-workflow-add-name-input')).toHaveValue('draft_only');

			await userEvent.type(screen.getByTestId('mcp-workflow-add-description-input'), 'Draft tool.');
			await userEvent.click(screen.getByTestId('mcp-workflow-add-confirm'));

			await waitFor(() =>
				expect(api.addWorkflowTools).toHaveBeenCalledWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					['wf-2'],
					{
						toolName: 'draft_only',
						description: 'Draft tool.',
						draftSource: 'edited',
					},
				),
			);
			expect(await findAllByTestId('mcp-tool-chip-warning')).toHaveLength(1);
		});

		it('creates a sample sub-workflow, opens it in a new tab on its trigger node, and opens step 2 for it', async () => {
			const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
			createSampleSubworkflow.mockResolvedValue({
				id: 'wf-created',
				name: 'My workflow 1',
				triggerNodeId: 'trigger-node-1',
			});
			api.draftWorkflowTool.mockResolvedValueOnce({ status: 'not_available' });
			const { getByTestId, findByTestId } = await openPicker({
				serverTools: [],
				pickerCandidates: [],
			});

			await userEvent.click(getByTestId('mcp-workflow-picker-create'));

			await waitFor(() =>
				expect(createSampleSubworkflow).toHaveBeenCalledWith({
					projectId: PROJECT_ID,
					existingNames: [],
				}),
			);
			expect(openSpy).toHaveBeenCalledWith(
				'/workflow/wf-created/trigger-node-1',
				'_blank',
				'noopener,noreferrer',
			);
			expect(await findByTestId('mcp-workflow-add-step')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-workflow-add-unpublished-callout')).toBeInTheDocument();
			expect(await findByTestId('mcp-workflow-add-name-input')).toHaveValue('my_workflow_1');

			openSpy.mockRestore();
		});

		it('keeps the tool count when adding fails in step 2', async () => {
			api.addWorkflowTools.mockRejectedValue(new Error('Server error'));
			const { findAllByTestId, findByTestId } = await openPicker({ toolDraftsAvailable: false });

			const rows = await findAllByTestId('tools-connection-row');
			const escalateRow = rows.find((row) => row.textContent?.includes('Escalate to on-call'))!;
			await userEvent.click(within(escalateRow).getByTestId('tools-connection-row-connect'));
			await findByTestId('mcp-workflow-add-step');
			await userEvent.click(screen.getByTestId('mcp-workflow-add-confirm'));

			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
			expect(await findAllByTestId('mcp-tool-chip')).toHaveLength(1);
		});
	});

	describe('tool chips and modal', () => {
		it('warns on a chip with an empty description and shows the reason in a tooltip', async () => {
			api.getMcpServer.mockResolvedValue(server([tool({ description: '' })]));
			const { findByTestId } = await render();

			const chip = await findByTestId('mcp-tool-chip');
			expect(chip).toHaveAttribute('data-warning', 'true');
			expect(within(chip).getByTestId('mcp-tool-chip-warning')).toBeInTheDocument();

			await userEvent.hover(chip);
			expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(
				'Add a description. AI clients use it to pick the right tool.',
			);
		});

		it('keeps a broken tool chip in the row with warning tooltip and callout in the modal', async () => {
			api.getMcpServer.mockResolvedValue(server([tool({ brokenReason: 'not_published' })]));
			const { findByTestId } = await render();

			const chip = await findByTestId('mcp-tool-chip');
			expect(chip).toHaveAttribute('data-warning', 'true');
			expect(within(chip).getByTestId('mcp-tool-chip-warning')).toBeInTheDocument();

			await userEvent.hover(chip);
			expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(
				'The workflow is not published. Calls return an error until you publish it.',
			);

			await userEvent.click(chip);
			expect(await screen.findByTestId('mcp-tool-dialog-broken-callout')).toHaveTextContent(
				'The workflow is not published',
			);
		});

		it('opens the tool modal from an old ?expand=<tool> deep link', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			await render({ path: '/?expand=get_campaign_numbers' });

			expect(await screen.findByTestId('mcp-tool-dialog')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-tool-dialog-name-input')).toHaveValue('get_campaign_numbers');

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-close'));
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
		});

		it('does not open a hidden capability tool from ?expand=<tool>', async () => {
			api.getMcpServer.mockResolvedValue(
				server([
					tool({ kind: 'node', toolName: 'hidden_node_tool' }),
					tool({
						id: '0190a8d6-4a2e-7000-8000-0000000000a2',
						kind: 'agent',
						toolName: 'hidden_agent_tool',
					}),
					tool({
						id: '0190a8d6-4a2e-7000-8000-0000000000a3',
						kind: 'skill',
						toolName: 'hidden_skill_tool',
					}),
				]),
			);
			const { findByTestId } = await render({ path: '/?expand=hidden_node_tool' });
			await findByTestId('mcp-server-capabilities-panel');

			expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument();
		});

		it('saves an edit of the description when the field loses focus', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.updateTool.mockImplementation(async (_c, _p, _s, _t, changes) =>
				tool({ ...changes, draftSource: 'edited' }),
			);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const description = await screen.findByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'Use it for campaign questions.');
			await fireEvent.blur(description);

			await waitFor(() =>
				expect(api.updateTool).toHaveBeenCalledWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					{ description: 'Use it for campaign questions.' },
				),
			);
		});

		it('resets the field to the saved text when the save fails', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.updateTool.mockRejectedValue(new Error('The name is taken.'));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const name = await screen.findByTestId('mcp-tool-dialog-name-input');
			await userEvent.clear(name);
			await userEvent.type(name, 'get_numbers');
			await fireEvent.blur(name);

			await waitFor(() => expect(name).toHaveValue('get_campaign_numbers'));
			expect(toast.showError).toHaveBeenCalledTimes(1);
		});

		it('limits the tool description to the length that the server accepts', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('mcp-tool-dialog-description-input')).toHaveAttribute(
				'maxlength',
				'2000',
			);
		});

		it('does not save a tool name that breaks the rules', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const name = await screen.findByTestId('mcp-tool-dialog-name-input');
			await userEvent.clear(name);
			await userEvent.type(name, 'Get-Numbers');
			await fireEvent.blur(name);

			expect(screen.getByTestId('mcp-tool-dialog-name-error')).toBeInTheDocument();
			expect(api.updateTool).not.toHaveBeenCalled();
		});

		it('links "From workflow" to the workflow in a new tab', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			const link = await screen.findByTestId('mcp-tool-dialog-source-link');
			expect(link).toHaveTextContent('From workflow');
			expect(link.closest('a') ?? link).toHaveAttribute('href', '/workflow/wf-5');
		});

		it('saves unsaved tool edits when the modal closes via Escape without blurring first', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.updateTool.mockImplementation(async (_c, _p, _s, _t, changes) =>
				tool({ ...changes, draftSource: 'edited' }),
			);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const description = await screen.findByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'Saved on escape.');
			await userEvent.keyboard('{Escape}');

			await waitFor(() =>
				expect(api.updateTool).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					{ description: 'Saved on escape.' },
				),
			);
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
		});

		it('does not send a duplicate update when clicking Close right after editing', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const save = deferred<McpServerToolResponse>();
			api.updateTool.mockReturnValueOnce(save.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const description = await screen.findByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'Saved on close.');
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-close'));

			expect(api.updateTool).toHaveBeenCalledTimes(1);
			save.resolve(tool({ description: 'Saved on close.', draftSource: 'edited' }));
			await save.promise;
		});

		it('disables Remove while deleting so double clicks do not send a second delete', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const remove = deferred<undefined>();
			api.removeTool.mockReturnValueOnce(remove.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const removeButton = await screen.findByTestId('mcp-tool-dialog-remove');
			await userEvent.click(removeButton);
			expect(removeButton).toBeDisabled();
			await userEvent.click(removeButton);

			expect(api.removeTool).toHaveBeenCalledTimes(1);

			remove.resolve(undefined);
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
		});

		it('tells the page the number of shareable tools after the load and after a remove', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.removeTool.mockResolvedValue(undefined);
			const { findByTestId, emitted } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-remove'));

			await waitFor(() => expect(emitted('tools-changed')).toEqual([[1], [0]]));
		});

		it('does not count broken tools as shareable', async () => {
			api.getMcpServer.mockResolvedValue(server([tool({ brokenReason: 'moved' })]));
			const { findByTestId, emitted } = await render();

			await findByTestId('mcp-tool-chip');

			await waitFor(() => expect(emitted('tools-changed')).toEqual([[0]]));
		});

		it('removes a tool from the modal and closes it', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.removeTool.mockResolvedValue(undefined);
			const { findByTestId, queryByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-remove'));

			await waitFor(() => expect(queryByTestId('mcp-tool-chip')).not.toBeInTheDocument());
			expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument();
			expect(api.removeTool).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				tool().id,
			);
			// The title capitalizes its first letter, so the exact name is in the message.
			expect(toast.showMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'success',
					title: 'Tool removed',
					message: expect.objectContaining({ children: 'get_campaign_numbers' }),
				}),
			);
		});
	});

	describe('two fields that save at the same time', () => {
		it('keeps the text of the other field when a save of one field ends', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const nameSave = deferred<McpServerToolResponse>();
			api.updateTool.mockReturnValueOnce(nameSave.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const name = await screen.findByTestId('mcp-tool-dialog-name-input');
			await userEvent.clear(name);
			await userEvent.type(name, 'campaign_numbers');
			await fireEvent.blur(name);
			const description = screen.getByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'Still typing');

			nameSave.resolve(tool({ toolName: 'campaign_numbers', draftSource: 'edited' }));
			await nameSave.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(screen.getByTestId('mcp-tool-dialog-name-input')).toHaveValue('campaign_numbers');
			expect(screen.getByTestId('mcp-tool-dialog-description-input')).toHaveValue('Still typing');
		});

		it('keeps a saved name when a later save of the description fails', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const nameSave = deferred<McpServerToolResponse>();
			const descriptionSave = deferred<McpServerToolResponse>();
			api.updateTool
				.mockReturnValueOnce(nameSave.promise)
				.mockReturnValueOnce(descriptionSave.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const name = await screen.findByTestId('mcp-tool-dialog-name-input');
			await userEvent.clear(name);
			await userEvent.type(name, 'campaign_numbers');
			await fireEvent.blur(name);
			const description = screen.getByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'New text.');
			await fireEvent.blur(description);

			nameSave.resolve(tool({ toolName: 'campaign_numbers', draftSource: 'edited' }));
			await waitFor(() =>
				expect(screen.getByTestId('mcp-tool-dialog-name-input')).toHaveValue('campaign_numbers'),
			);
			descriptionSave.reject(new Error('Server error'));

			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
			expect(screen.getByTestId('mcp-tool-dialog-name-input')).toHaveValue('campaign_numbers');
			expect(screen.getByTestId('mcp-tool-dialog-description-input')).toHaveValue(
				'Numbers of a campaign.',
			);
		});

		it('still sends a reverted description when an unrelated tool update lands while the earlier save is in flight', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const slowDescriptionSave = deferred<McpServerToolResponse>();
			const revertSave = deferred<McpServerToolResponse>();
			api.updateTool
				.mockReturnValueOnce(slowDescriptionSave.promise)
				.mockReturnValueOnce(revertSave.promise);
			const nameDraft = deferred<{ status: 'drafted'; tool: McpServerToolResponse }>();
			api.draftTool.mockReturnValueOnce(nameDraft.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const description = await screen.findByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'Temporary text.');
			await fireEvent.blur(description);

			// Trigger an unrelated tool update (Generate name) while the description save is still running.
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-generate-name'));
			await fireEvent.focus(description);
			await userEvent.clear(description);
			await userEvent.type(description, 'Numbers of a campaign.');

			// Unrelated update arrives carrying the old server description ("Numbers of a campaign.").
			nameDraft.resolve({
				status: 'drafted',
				tool: tool({ toolName: 'campaign_metrics', draftSource: 'ai' }),
			});
			await waitFor(() =>
				expect(screen.getByTestId('mcp-tool-dialog-name-input')).toHaveValue('campaign_metrics'),
			);

			// Blur must still send the revert so the slow save does not leave the server on "Temporary text.".
			await fireEvent.blur(description);
			await waitFor(() => expect(api.updateTool).toHaveBeenCalledTimes(2));
			expect(api.updateTool).toHaveBeenLastCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				tool().id,
				{ description: 'Numbers of a campaign.' },
			);

			slowDescriptionSave.resolve(tool({ description: 'Temporary text.', draftSource: 'edited' }));
			revertSave.resolve(tool({ description: 'Numbers of a campaign.', draftSource: 'edited' }));
			await Promise.all([slowDescriptionSave.promise, revertSave.promise]);
		});

		it('still sends a reverted tool name when an unrelated tool update lands while the earlier save is in flight', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const slowNameSave = deferred<McpServerToolResponse>();
			const revertSave = deferred<McpServerToolResponse>();
			api.updateTool
				.mockReturnValueOnce(slowNameSave.promise)
				.mockReturnValueOnce(revertSave.promise);
			const descriptionDraft = deferred<{ status: 'drafted'; tool: McpServerToolResponse }>();
			api.draftTool.mockReturnValueOnce(descriptionDraft.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const name = await screen.findByTestId('mcp-tool-dialog-name-input');
			await userEvent.clear(name);
			await userEvent.type(name, 'temp_name');
			await fireEvent.blur(name);

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-generate-description'));
			await fireEvent.focus(name);
			await userEvent.clear(name);
			await userEvent.type(name, 'get_campaign_numbers');

			descriptionDraft.resolve({
				status: 'drafted',
				tool: tool({ description: 'Generated description.', draftSource: 'ai' }),
			});
			await waitFor(() =>
				expect(screen.getByTestId('mcp-tool-dialog-description-input')).toHaveValue(
					'Generated description.',
				),
			);

			await fireEvent.blur(name);
			await waitFor(() => expect(api.updateTool).toHaveBeenCalledTimes(2));
			expect(api.updateTool).toHaveBeenLastCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				tool().id,
				{ toolName: 'get_campaign_numbers' },
			);

			slowNameSave.resolve(tool({ toolName: 'temp_name', draftSource: 'edited' }));
			revertSave.resolve(tool({ toolName: 'get_campaign_numbers', draftSource: 'edited' }));
			await Promise.all([slowNameSave.promise, revertSave.promise]);
		});
	});

	describe('a failed request', () => {
		it.each([
			['tool name', 'mcp-tool-dialog-name-input', 'campaign_numbers', 'get_campaign_numbers'],
			['description', 'mcp-tool-dialog-description-input', 'New text.', 'Numbers of a campaign.'],
		])('shows the saved %s again when the save fails', async (_field, testId, typed, saved) => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.updateTool.mockRejectedValue(new Error('Conflict'));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const input = await screen.findByTestId(testId);
			await userEvent.clear(input);
			await userEvent.type(input, typed);
			await fireEvent.blur(input);

			await waitFor(() => expect(screen.getByTestId(testId)).toHaveValue(saved));
			expect(toast.showError).toHaveBeenCalledTimes(1);
		});

		it.each([
			[
				'tool name',
				'mcp-tool-dialog-name-input',
				'campaign_numbers',
				{ toolName: 'campaign_numbers' },
			],
			[
				'description',
				'mcp-tool-dialog-description-input',
				'New text.',
				{ description: 'New text.' },
			],
		])(
			'resends a failed %s save on the next blur when the field is focused again before the failure lands',
			async (_field, testId, typed, expectedChanges) => {
				api.getMcpServer.mockResolvedValue(server([tool()]));
				const failedSave = deferred<McpServerToolResponse>();
				api.updateTool
					.mockReturnValueOnce(failedSave.promise)
					.mockResolvedValueOnce(tool({ ...expectedChanges, draftSource: 'edited' }));
				const { findByTestId } = await render();

				await userEvent.click(await findByTestId('mcp-tool-chip'));
				const input = await screen.findByTestId(testId);
				await userEvent.clear(input);
				await userEvent.type(input, typed);
				await fireEvent.blur(input);

				// Focus the field again before the first save rejects.
				await fireEvent.focus(input);
				failedSave.reject(new Error('Temporary failure'));
				await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
				expect(input).toHaveValue(typed);

				await fireEvent.blur(input);
				await waitFor(() => expect(api.updateTool).toHaveBeenCalledTimes(2));
				expect(api.updateTool).toHaveBeenLastCalledWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					expectedChanges,
				);
			},
		);

		it('resends a failed description save on Escape when focused again before the failure lands', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const failedSave = deferred<McpServerToolResponse>();
			api.updateTool
				.mockReturnValueOnce(failedSave.promise)
				.mockResolvedValueOnce(tool({ description: 'Retry on close.', draftSource: 'edited' }));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const input = await screen.findByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(input);
			await userEvent.type(input, 'Retry on close.');
			await fireEvent.blur(input);

			await fireEvent.focus(input);
			failedSave.reject(new Error('Temporary failure'));
			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
			expect(input).toHaveValue('Retry on close.');

			await userEvent.keyboard('{Escape}');
			await waitFor(() => expect(api.updateTool).toHaveBeenCalledTimes(2));
			expect(api.updateTool).toHaveBeenLastCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				tool().id,
				{ description: 'Retry on close.' },
			);
		});

		it('keeps the chip when the remove fails', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.removeTool.mockRejectedValue(new Error('Server error'));
			const { findByTestId, getByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-remove'));

			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
			expect(getByTestId('mcp-tool-chip')).toBeInTheDocument();
			expect(toast.showMessage).not.toHaveBeenCalled();
		});
	});

	describe('AI drafts', () => {
		it('keeps default text and shows a toast when drafting fails in step 2', async () => {
			api.getMcpServer.mockResolvedValue(server([]));
			api.draftWorkflowTool.mockRejectedValueOnce(new Error('The draft breaks the rules.'));
			const { findByTestId, findAllByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-server-add-workflow'));
			const rows = await findAllByTestId('tools-connection-row');
			const escalateRow = rows.find((row) => row.textContent?.includes('Escalate to on-call'))!;
			await userEvent.click(within(escalateRow).getByTestId('tools-connection-row-connect'));

			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
			expect(screen.getByTestId('mcp-workflow-add-name-input')).toHaveValue('escalate_to_on_call');
		});

		it('asks for no draft in step 2 without the Assistant', async () => {
			api.getMcpServer.mockResolvedValue(server([], false));
			const { findByTestId, findAllByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-server-add-workflow'));
			const rows = await findAllByTestId('tools-connection-row');
			const escalateRow = rows.find((row) => row.textContent?.includes('Escalate to on-call'))!;
			await userEvent.click(within(escalateRow).getByTestId('tools-connection-row-connect'));

			expect(await findByTestId('mcp-workflow-add-name-input')).toHaveValue('escalate_to_on_call');
			expect(api.draftWorkflowTool).not.toHaveBeenCalled();
			expect(screen.queryByTestId('mcp-workflow-add-generate-name')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-workflow-add-generate-description')).not.toBeInTheDocument();
		});

		it('generates a single field in step 2 without overwriting the other field', async () => {
			api.getMcpServer.mockResolvedValue(server([], true));
			api.draftWorkflowTool
				.mockResolvedValueOnce({
					status: 'drafted',
					toolName: 'get_campaign_kpis',
					description: 'Returns campaign KPIs.',
				})
				.mockResolvedValueOnce({
					status: 'drafted',
					description: 'Fetches daily campaign numbers.',
				});
			const { findByTestId, findAllByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-server-add-workflow'));
			const rows = await findAllByTestId('tools-connection-row');
			const campaignRow = rows.find((row) => row.textContent?.includes('Get campaign numbers'))!;
			await userEvent.click(within(campaignRow).getByTestId('tools-connection-row-connect'));

			const nameInput = await findByTestId('mcp-workflow-add-name-input');
			expect(nameInput).toHaveValue('get_campaign_kpis');
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, 'my_kpis');

			await userEvent.click(screen.getByTestId('mcp-workflow-add-generate-description'));

			await waitFor(() =>
				expect(screen.getByTestId('mcp-workflow-add-description-input')).toHaveValue(
					'Fetches daily campaign numbers.',
				),
			);
			expect(nameInput).toHaveValue('my_kpis');
			expect(api.draftWorkflowTool).toHaveBeenLastCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				{
					workflowId: 'wf-1',
					field: 'description',
					current: { toolName: 'my_kpis', description: 'Returns campaign KPIs.' },
				},
			);
		});

		it.each([
			['toolName', 'name'],
			['description', 'description'],
		] as const)(
			'"Generate" below the %s writes that field, with a loading state meanwhile',
			async (field, testId) => {
				api.getMcpServer.mockResolvedValue(server([tool()]));
				const call = deferred<unknown>();
				api.draftTool.mockReturnValue(call.promise);
				const { findByTestId } = await render();

				await userEvent.click(await findByTestId('mcp-tool-chip'));
				await userEvent.click(await screen.findByTestId(`mcp-tool-dialog-generate-${testId}`));

				expect(api.draftTool).toHaveBeenCalledWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					field,
				);
				expect(screen.getByTestId(`mcp-tool-dialog-generating-${testId}`)).toBeInTheDocument();
				expect(screen.getByTestId(`mcp-tool-dialog-generate-${testId}`)).toBeDisabled();

				const text = field === 'toolName' ? 'get_campaign_kpis' : 'Returns the KPIs.';
				call.resolve({ status: 'drafted', tool: tool({ [field]: text, draftSource: 'ai' }) });

				await waitFor(() =>
					expect(
						screen.queryByTestId(`mcp-tool-dialog-generating-${testId}`),
					).not.toBeInTheDocument(),
				);
				expect(screen.getByTestId(`mcp-tool-dialog-${testId}-input`)).toHaveValue(text);
			},
		);

		it('keeps the name that the builder types while "Generate" writes the description', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const call = deferred<unknown>();
			api.draftTool.mockReturnValue(call.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-generate-description'));
			const name = screen.getByTestId('mcp-tool-dialog-name-input');
			await userEvent.clear(name);
			await userEvent.type(name, 'get_kpis');
			call.resolve({
				status: 'drafted',
				tool: tool({ description: 'Returns the KPIs.', draftSource: 'ai' }),
			});

			await waitFor(() =>
				expect(screen.getByTestId('mcp-tool-dialog-description-input')).toHaveValue(
					'Returns the KPIs.',
				),
			);
			expect(name).toHaveValue('get_kpis');
		});

		it('hides the "Generate" buttons without the Assistant', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()], false));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('mcp-tool-dialog-name-input')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-name')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-description')).not.toBeInTheDocument();
		});

		it('hides the "Generate" buttons on a broken tool', async () => {
			api.getMcpServer.mockResolvedValue(server([tool({ brokenReason: 'not_published' })]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('mcp-tool-dialog-name-input')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-name')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-description')).not.toBeInTheDocument();
		});
	});

	describe('a project viewer', () => {
		it('sees the read-only description and chips, without add, edit, or remove controls', async () => {
			permissions.canUpdate = false;
			api.getMcpServer.mockResolvedValue(server([tool()], true, 'Pipeline numbers'));
			const { findByTestId, getByTestId, queryByTestId } = await render();

			expect(await findByTestId('mcp-server-description-readonly')).toHaveTextContent(
				'Pipeline numbers',
			);
			expect(queryByTestId('mcp-server-description-input')).not.toBeInTheDocument();
			expect(queryByTestId('mcp-server-add-workflow')).not.toBeInTheDocument();

			await userEvent.click(getByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('mcp-tool-dialog')).toHaveTextContent(
				'get_campaign_numbers',
			);
			expect(screen.queryByTestId('mcp-tool-dialog-remove')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-name-input')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-description-input')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-name')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-description')).not.toBeInTheDocument();
		});
	});

	describe('a deep link', () => {
		const alpha = tool({ toolName: 'alpha_tool' });
		const beta = tool({
			id: '0190a8d6-4a2e-7000-8000-0000000000a2',
			targetId: 'wf-6',
			toolName: 'beta_tool',
			position: 1,
		});

		/** The name of the tool in the open modal after the tab opens at `path`, or `null`. */
		async function openedAt(path: string) {
			api.getMcpServer.mockResolvedValue(server([alpha, beta]));
			const { findByTestId } = await render({ path });
			await findByTestId('mcp-server-capabilities-panel');

			const name = screen.queryByTestId('mcp-tool-dialog-name-input');
			return name ? (name as HTMLInputElement).value : null;
		}

		it.each([
			['?expand=beta_tool', 'beta_tool'],
			['?tool=alpha_tool', 'alpha_tool'],
			['?skill=beta_tool', 'beta_tool'],
			['?tool=alpha_tool&expand=beta_tool', 'alpha_tool'],
			['?skill=alpha_tool&expand=beta_tool', 'alpha_tool'],
			['?tool=&expand=beta_tool', 'beta_tool'],
			['?tool=unknown_tool', null],
			['', null],
		])('%j opens %j', async (query, expected) => {
			expect(await openedAt(`/${query}`)).toBe(expected);
		});
	});

	it('shows the "+ Add workflow" action in Capabilities for an empty server', async () => {
		api.getMcpServer.mockResolvedValue(server([]));
		const { findByTestId } = await render();

		const capabilities = await findByTestId('mcp-server-capabilities-panel');
		const addButton = within(capabilities).getByTestId('mcp-server-add-workflow');
		expect(addButton).toHaveTextContent('Add workflow');
	});

	describe('the Assistant', () => {
		it('offers "Build with Assistant" as the first panel of an empty server', async () => {
			api.getMcpServer.mockResolvedValue(server([]));
			const { findByTestId, getByTestId, emitted } = await render({
				props: { assistantAvailable: true },
			});

			const card = await findByTestId('mcp-server-build-with-assistant');
			expect(card).toHaveTextContent('Build with the Assistant');
			expect(getByTestId('mcp-server-contents').firstElementChild).toBe(card);
			expect(
				within(getByTestId('mcp-server-capabilities-panel')).queryByTestId(
					'mcp-server-build-with-assistant',
				),
			).not.toBeInTheDocument();
			expect(
				within(getByTestId('mcp-server-capabilities-panel')).getByTestId('mcp-server-add-workflow'),
			).toHaveTextContent('Add workflow');

			await userEvent.click(getByTestId('mcp-server-build-with-assistant-button'));

			expect(emitted('build-with-assistant')).toHaveLength(1);
		});

		it('disables "Build with Assistant" while the panel is open', async () => {
			api.getMcpServer.mockResolvedValue(server([]));
			const { findByTestId } = await render({
				props: { assistantAvailable: true, assistantOpen: true },
			});

			expect(await findByTestId('mcp-server-build-with-assistant-button')).toBeDisabled();
		});

		it('does not offer the Assistant without it, or to a project viewer', async () => {
			api.getMcpServer.mockResolvedValue(server([]));
			const first = await render({ props: { assistantAvailable: false } });
			await first.findByTestId('mcp-server-capabilities-panel');
			expect(first.queryByTestId('mcp-server-build-with-assistant')).not.toBeInTheDocument();
			first.unmount();

			permissions.canUpdate = false;
			const second = await render({ props: { assistantAvailable: true } });
			await second.findByTestId('mcp-server-capabilities-panel');
			expect(second.queryByTestId('mcp-server-build-with-assistant')).not.toBeInTheDocument();
			expect(second.getByTestId('mcp-server-empty-workflows')).toBeInTheDocument();
		});

		it('loads the tools again on a change and highlights the new chips', async () => {
			const first = tool();
			const added = tool({
				id: '0190a8d6-4a2e-7000-8000-0000000000a2',
				targetId: 'wf-6',
				toolName: 'escalate_to_on_call',
			});
			api.getMcpServer.mockResolvedValue(server([first]));
			const { findAllByTestId, rerender } = await render({ props: { refreshKey: 0 } });
			await findAllByTestId('mcp-tool-chip');
			api.getMcpServer.mockResolvedValue(server([first, added]));

			await rerender({ refreshKey: 1 });

			await waitFor(async () => expect(await findAllByTestId('mcp-tool-chip')).toHaveLength(2));
			const chips = await findAllByTestId('mcp-tool-chip');
			const byName = (name: string) => chips.find((chip) => chip.dataset.toolName === name);
			expect(byName('escalate_to_on_call')).toHaveAttribute('data-highlighted', 'true');
			expect(byName('get_campaign_numbers')).toHaveAttribute('data-highlighted', 'false');
		});

		it('keeps the newest tools when an older reload answers last', async () => {
			const first = tool();
			const added = tool({
				id: '0190a8d6-4a2e-7000-8000-0000000000a2',
				targetId: 'wf-6',
				toolName: 'escalate_to_on_call',
			});
			api.getMcpServer.mockResolvedValue(server([first]));
			const { findAllByTestId, rerender } = await render({ props: { refreshKey: 0 } });
			await findAllByTestId('mcp-tool-chip');
			const slow = deferred<McpServerDetailResponse>();
			api.getMcpServer.mockReturnValueOnce(slow.promise);
			await rerender({ refreshKey: 1 });
			api.getMcpServer.mockResolvedValueOnce(server([first, added]));
			await rerender({ refreshKey: 2 });
			await waitFor(async () => expect(await findAllByTestId('mcp-tool-chip')).toHaveLength(2));

			slow.resolve(server([first]));
			await slow.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(await findAllByTestId('mcp-tool-chip')).toHaveLength(2);
		});

		it('highlights no chip when a reload replaces the first load', async () => {
			const firstLoad = deferred<McpServerDetailResponse>();
			api.getMcpServer.mockReturnValueOnce(firstLoad.promise);
			const { findAllByTestId, rerender } = await render({ props: { refreshKey: 0 } });
			api.getMcpServer.mockResolvedValueOnce(server([tool()]));

			await rerender({ refreshKey: 1 });
			firstLoad.resolve(server([]));

			const chips = await findAllByTestId('mcp-tool-chip');
			expect(chips).toHaveLength(1);
			expect(chips[0]).toHaveAttribute('data-highlighted', 'false');
		});
	});
});
