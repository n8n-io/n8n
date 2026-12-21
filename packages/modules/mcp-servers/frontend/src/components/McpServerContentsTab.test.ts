import type {
	McpServerAgentToolCandidate,
	McpServerDetailResponse,
	McpServerSkillCandidate,
	McpServerToolCandidate,
	McpServerToolDetailResponse,
	McpServerToolResponse,
} from '@n8n/api-types';
import { AGENT_BUILDER_VIEW, PROJECT_AGENTS } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SkillPicker,
	type SkillViewer,
	type SlotToolConnectionItem,
	type TypeDescriptions,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { computed, defineComponent, nextTick, ref, watch } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';

import McpServerContentsTab from './McpServerContentsTab.vue';

const api = vi.hoisted(() => ({
	getMcpServer: vi.fn(),
	getToolDetail: vi.fn(),
	updateMcpServer: vi.fn(),
	listToolCandidates: vi.fn(),
	addWorkflowTools: vi.fn(),
	listSkillCandidates: vi.fn(),
	addSkills: vi.fn(),
	updateTool: vi.fn(),
	removeTool: vi.fn(),
	draftTool: vi.fn(),
	draftWorkflowTool: vi.fn(),
	listAgentToolCandidates: vi.fn(),
	addAgentTool: vi.fn(),
	draftAgentTool: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const permissions = vi.hoisted(() => ({
	canUpdate: true,
	canCreateWorkflow: true,
	canCreateAgent: true,
	canAddAgents: true,
}));
vi.mock('../mcp-servers.permissions', () => ({
	getMcpServerPermissions: () => ({ canList: true, canRead: true, ...permissions }),
}));

const settings = vi.hoisted(() => ({
	isAgentsEnabled: true,
	isSkillsEnabled: true,
	moduleSettings: {},
}));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => settings }));

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const track = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const createSampleSubworkflow = vi.fn();
const skillPicker = { open: vi.fn<SkillPicker['open']>() };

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
			<button
				type="button"
				aria-label="Close"
				data-test-id="agent-modal-close"
				@click="!busy && $emit('update:open', false)"
			>Close</button>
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
	emits: ['connect', 'open-detail', 'create', 'update:searchQuery'],
	setup(props, { emit }) {
		const query = ref('');
		// The real picker emits the search text after a debounce. The stub emits it at once.
		watch(query, (value) => emit('update:searchQuery', value));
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
						<span v-if="item.kind === 'agent' && item.description" data-test-id="tools-connection-row-description">
							{{ item.description }}
						</span>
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
		unpublishedChange: null,
		createdAt: '2026-11-24T10:00:00.000Z',
		updatedAt: '2026-11-24T10:00:00.000Z',
		...overrides,
	};
}

function toolDetail(
	overrides: Partial<McpServerToolDetailResponse> = {},
): McpServerToolDetailResponse {
	return {
		...tool(overrides),
		sourceName: 'Get campaign numbers',
		inputs: [
			{
				name: 'campaign_id',
				type: 'string',
				mode: 'ai',
				description: 'The ID of the campaign.',
				required: true,
			},
			{ name: 'days', type: 'number', mode: 'ai', description: '', required: false },
		],
		outputs: [
			{ name: 'clicks', type: 'number' },
			{ name: 'active', type: 'boolean' },
		],
		...overrides,
	};
}

/** Opens the "Advanced" tab of the tool modal: inputs and output. */
async function openAdvancedTab() {
	const tabs = await screen.findByTestId('mcp-tool-dialog-tabs');
	await userEvent.click(within(tabs).getByText('Advanced'));
}

/** Edit the inline modal title via N8nInlineTextEdit. */
async function editModalTitle(nextValue: string) {
	const titleArea = await screen.findByTestId('inline-editable-area');
	await userEvent.click(titleArea);
	const input = screen.getByTestId('inline-edit-input');
	await userEvent.clear(input);
	await userEvent.type(input, `${nextValue}{Enter}`);
}

type ServerState = Pick<
	McpServerDetailResponse['publishState'],
	'status' | 'hasPendingChanges' | 'publishedVersionNumber'
> &
	Pick<McpServerDetailResponse, 'publishedSlug'>;

const PUBLISHED_STATE: ServerState = {
	status: 'published',
	hasPendingChanges: false,
	publishedVersionNumber: 1,
	publishedSlug: 'marketing-tools',
};

function server(
	tools: McpServerToolResponse[],
	toolDraftsAvailable = true,
	description = '',
	{ publishedSlug, ...publishState }: ServerState = PUBLISHED_STATE,
): McpServerDetailResponse {
	return {
		id: SERVER_ID,
		projectId: PROJECT_ID,
		project: { name: 'Marketing', type: 'team' },
		name: 'Marketing tools',
		slug: 'marketing-tools',
		publishedSlug,
		description,
		draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
		publishState: { ...publishState, draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af' },
		createdAt: '2026-11-24T10:00:00.000Z',
		updatedAt: '2026-11-24T10:00:00.000Z',
		tools,
		toolDraftsAvailable,
	};
}

/** Lets settled promises run their handlers and Vue render the result. */
async function flushPromisesAndTicks() {
	await new Promise((resolve) => setTimeout(resolve, 0));
	await nextTick();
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
			{
				path: '/settings/skills',
				name: VIEWS.SETTINGS_CONTEXT_SKILLS,
				component: { render: () => null },
			},
			{
				path: '/projects/:projectId/agents',
				name: PROJECT_AGENTS,
				component: { render: () => null },
			},
			{
				path: '/projects/:projectId/agents/:agentId',
				name: AGENT_BUILDER_VIEW,
				component: { render: () => null },
			},
		],
	});
	await router.push(initialPath);
	await router.isReady();
	return router;
}

const renderComponent = createComponentRenderer(McpServerContentsTab, {
	props: { projectId: PROJECT_ID, serverId: SERVER_ID, canUseTestUrl: true },
});

async function render(options?: { props?: Record<string, unknown>; path?: string }) {
	const router = await createTestRouter(options?.path ?? '/');
	const result = renderComponent({
		props: { projectId: PROJECT_ID, serverId: SERVER_ID, canUseTestUrl: true, ...options?.props },
		global: { plugins: [router] },
	});
	return Object.assign(result, { router });
}

beforeEach(() => {
	vi.clearAllMocks();
	permissions.canUpdate = true;
	permissions.canCreateWorkflow = true;
	permissions.canCreateAgent = true;
	permissions.canAddAgents = true;
	settings.isAgentsEnabled = true;
	settings.isSkillsEnabled = true;
	componentRegistry.register('agent-modal-multi-step', AgentModalMultiStepStub);
	componentRegistry.register('tools-connection-modal', ToolsConnectionModalStub);
	capabilityRegistry.provide(capabilities.createSampleSubworkflow, createSampleSubworkflow);
	capabilityRegistry.provide(capabilities.skillPicker, skillPicker);
	api.listToolCandidates.mockResolvedValue(candidates);
	api.draftWorkflowTool.mockResolvedValue({ status: 'not_available' });
	api.getToolDetail.mockResolvedValue(toolDetail());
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
		it('renders Description and one Capabilities panel with Tools, Skills, Workflows, and n8n Agents in order', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()], true, 'Use for campaign metrics.'));
			const { findByTestId, queryByTestId } = await render();

			const descriptionPanel = await findByTestId('mcp-server-description-panel');
			expect(descriptionPanel).toHaveTextContent('Description');
			expect(descriptionPanel).toHaveTextContent(
				'AI clients get this text as the instructions of the server.',
			);

			expect(queryByTestId('mcp-server-skills-panel')).not.toBeInTheDocument();

			const capabilitiesPanel = await findByTestId('mcp-server-capabilities-panel');
			const group = capabilitiesPanel.querySelector('[data-divider="between"]');
			expect(group).not.toBeNull();
			const rows = Array.from(group!.children).filter((child) => child.hasAttribute('data-item'));
			expect(rows.map((row) => row.getAttribute('data-test-id'))).toEqual([
				'mcp-server-row-tools',
				'mcp-server-row-skills',
				'mcp-server-row-workflows',
				'mcp-server-row-agents',
			]);

			expect(rows[0]).toHaveTextContent('Tools');
			expect(rows[0]).toHaveTextContent('Nodes that AI clients can call as tools.');
			expect(within(rows[0] as HTMLElement).getByTestId('mcp-server-add-tool')).toHaveTextContent(
				/^Add$/,
			);

			expect(rows[1]).toHaveTextContent('Skills');
			expect(rows[1]).toHaveTextContent('AI clients read skills as resources.');
			expect(within(rows[1] as HTMLElement).getByTestId('mcp-server-add-skill')).toHaveTextContent(
				/^Add$/,
			);

			expect(rows[2]).toHaveTextContent('Workflows');
			expect(rows[2]).toHaveTextContent('Workflows that AI clients can run as tools.');
			expect(within(rows[2] as HTMLElement).getByTestId('mcp-tool-chip')).toHaveTextContent(
				'get_campaign_numbers',
			);

			expect(rows[3]).toHaveTextContent('n8n Agents');
			expect(rows[3]).toHaveTextContent('Agents that AI clients can call as tools.');
			expect(within(rows[3] as HTMLElement).getByTestId('mcp-server-add-agent')).toHaveTextContent(
				/^Add$/,
			);
		});
	});

	describe('apps', () => {
		const app = {
			id: 'campaign',
			name: 'Campaign dashboard',
			html: '<p>Campaign</p>',
			entryToolIds: [tool().id],
			appOnlyToolIds: ['edit', 'list'],
			sharedToolIds: [],
			samples: { get_campaign_numbers: { clicks: 5 } },
		};
		const other = {
			...app,
			id: 'analysis',
			name: 'Analysis',
			entryToolIds: ['report'],
			appOnlyToolIds: [],
			sharedToolIds: ['list'],
			samples: {},
		};
		const detail = {
			...server([
				tool(),
				tool({ id: 'edit', kind: 'node', toolName: 'edit', description: 'Update a row.' }),
				tool({ id: 'report', toolName: 'show_report' }),
				tool({ id: 'list', toolName: 'list_rows' }),
				tool({ id: 'sum', toolName: 'sum_rows' }),
			]),
			apps: [app, other],
		};

		beforeEach(() => {
			api.getMcpServer.mockResolvedValue(detail);
		});

		it('offers to build the first app with the Assistant when the server has tools', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { emitted } = await render({ props: { assistantAvailable: true } });
			await userEvent.click(
				await screen.findByRole('button', { name: 'Build app with Assistant' }),
			);
			expect(emitted('build-with-assistant')).toEqual([
				[
					'Build an MCP app for this server to [describe the task]. Use the existing tools and include sample data for the preview.',
				],
			]);
		});

		it('saves source against the open draft, keeps other apps, and updates the publish state', async () => {
			const next = {
				...detail,
				draftVersionId: 'next',
				publishState: { ...detail.publishState, draftVersionId: 'next', hasPendingChanges: true },
			};
			api.updateMcpServer.mockResolvedValueOnce(next);
			const { emitted } = await render();
			await userEvent.click(await screen.findByRole('button', { name: app.name }));
			const dialog = within(await screen.findByRole('dialog', { name: app.name }));
			await userEvent.click(dialog.getByRole('tab', { name: 'Source' }));
			const save = dialog.getByRole('button', { name: 'Save' });
			expect(save).toBeDisabled();
			const source = dialog.getByDisplayValue(app.html);
			await userEvent.clear(source);
			await userEvent.type(source, '<p>Totals</p>');
			expect(dialog.getByRole('tab', { name: 'Preview' })).toBeDisabled();
			await userEvent.type(dialog.getByDisplayValue(app.name), ' v2');
			await userEvent.click(save);
			expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				draftVersionId: detail.draftVersionId,
				apps: [{ ...app, name: 'Campaign dashboard v2', html: '<p>Totals</p>' }, other],
			});
			expect(emitted('server-updated')).toEqual([[next]]);
			expect(await screen.findByRole('button', { name: 'Campaign dashboard v2' })).toBeVisible();
		});

		it.each([
			{
				issue: 'blank',
				name: '  ',
				html: '  ',
				nameError: 'Enter an app name',
				htmlError: 'Enter the app HTML',
			},
			{
				issue: 'too long',
				name: 'a'.repeat(129),
				html: 'a'.repeat(100_001),
				nameError: 'Use 128 characters or fewer',
				htmlError: 'Use 100,000 characters or fewer',
			},
		])('shows errors on Save and focuses the first $issue field', async (values) => {
			const user = userEvent.setup();
			await render();
			await user.click(await screen.findByRole('button', { name: app.name }));
			await user.click(screen.getByRole('tab', { name: 'Source' }));
			const name = screen.getByRole('textbox', { name: 'Name' });
			const html = screen.getByRole('textbox', { name: 'App HTML' });
			const save = screen.getByRole('button', { name: 'Save' });
			await user.clear(name);
			await user.paste(values.name);
			await user.clear(html);
			await user.paste(values.html);
			expect(screen.queryByText(values.nameError)).not.toBeInTheDocument();
			expect(screen.queryByText(values.htmlError)).not.toBeInTheDocument();
			expect(save).toBeEnabled();
			await user.click(save);

			expect(name).toHaveFocus();
			expect(name).toHaveAttribute('aria-invalid', 'true');
			expect(name).toHaveAccessibleDescription(values.nameError);
			expect(html).toHaveAttribute('aria-invalid', 'true');
			expect(html).toHaveAccessibleDescription(values.htmlError);
			expect(screen.queryAllByRole('alert')).toHaveLength(0);
			await user.clear(name);
			await user.type(name, 'Totals');
			expect(name).not.toHaveAttribute('aria-invalid', 'true');
			expect(name).not.toHaveAttribute('aria-describedby');
			await user.click(save);
			expect(html).toHaveFocus();
			expect(api.updateMcpServer).not.toHaveBeenCalled();
		});

		it('refreshes clean source in place and saves against the new draft', async () => {
			const { rerender } = await render();
			await userEvent.click(await screen.findByRole('button', { name: app.name }));
			await userEvent.click(screen.getByRole('tab', { name: 'Source' }));
			api.getMcpServer.mockResolvedValueOnce({
				...detail,
				draftVersionId: 'next',
				apps: [{ ...app, html: 'Other edits' }],
			});
			await rerender({ refreshKey: 1 });
			await userEvent.type(await screen.findByDisplayValue('Other edits'), '!');
			await userEvent.click(screen.getByRole('button', { name: 'Save' }));
			expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				draftVersionId: 'next',
				apps: [{ ...app, html: 'Other edits!' }],
			});
		});

		it.each([true, false])('keeps edits for copying on refresh (app kept: %s)', async (kept) => {
			const { rerender } = await render();
			await userEvent.click(await screen.findByRole('button', { name: app.name }));
			await userEvent.click(screen.getByRole('tab', { name: 'Source' }));
			await userEvent.type(screen.getByDisplayValue(app.name), ' v2');
			await userEvent.type(screen.getByDisplayValue(app.html), 'new');
			api.getMcpServer.mockResolvedValueOnce({
				...detail,
				draftVersionId: 'next',
				apps: kept ? [{ ...app, html: 'Other edits' }] : [],
			});
			await rerender({ refreshKey: 1 });
			expect(await screen.findByRole('alert')).toHaveTextContent('Copy your edits');
			expect(screen.getByDisplayValue('Campaign dashboard v2')).toBeVisible();
			expect(screen.getByDisplayValue('<p>Campaign</p>new')).toBeVisible();
			expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
		});

		it('keeps unsaved source available after a draft conflict without retrying', async () => {
			api.updateMcpServer.mockRejectedValueOnce(
				new ResponseError('Conflict', { httpStatusCode: 409 }),
			);
			await render();
			await userEvent.click(await screen.findByRole('button', { name: app.name }));
			const dialog = within(await screen.findByRole('dialog', { name: app.name }));
			await userEvent.click(dialog.getByRole('tab', { name: 'Source' }));
			await userEvent.type(dialog.getByDisplayValue(app.html), 'new');
			await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
			expect(dialog.getByDisplayValue('<p>Campaign</p>new')).toBeVisible();
			expect(api.updateMcpServer).toHaveBeenCalledTimes(1);
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'The draft changed. Copy any edits and reload the page before you try again.',
			);
		});

		it('removes only the selected app after confirmation and keeps its tools', async () => {
			api.updateMcpServer.mockResolvedValueOnce({ ...detail, apps: [other] });
			await render();
			await userEvent.click(await screen.findByRole('button', { name: app.name }));
			await userEvent.click(screen.getByRole('button', { name: 'Remove app' }));
			const confirm = await screen.findByRole('dialog', { name: 'Remove Campaign dashboard?' });
			expect(confirm).toHaveTextContent('The model gains access to: edit');
			expect(confirm).not.toHaveTextContent('list_rows');
			expect(api.updateMcpServer).not.toHaveBeenCalled();
			await userEvent.click(within(confirm).getByRole('button', { name: 'Remove app' }));
			expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				draftVersionId: detail.draftVersionId,
				apps: [other],
			});
			expect(await screen.findByRole('button', { name: other.name })).toBeVisible();
			expect(screen.queryByRole('button', { name: app.name })).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'edit' })).toBeVisible();
		});

		it('shows a viewer the tools for this app and the server, and opens the workflow', async () => {
			permissions.canUpdate = false;
			await render();
			await userEvent.click(await screen.findByRole('button', { name: app.name }));
			const dialog = await screen.findByRole('dialog', { name: app.name });
			expect(dialog).toHaveTextContent('External network access is off');
			expect(dialog).toHaveTextContent('Update a row.');
			expect(within(dialog).queryByRole('button', { name: 'Remove app' })).not.toBeInTheDocument();
			const rows = within(dialog).getAllByRole('listitem');
			for (const [name, role] of [
				['get_campaign_numbers', 'Opens app (model and apps)'],
				['edit', 'Apps only'],
				['show_report', 'Model and apps'],
				['list_rows', 'Model and apps'],
				['sum_rows', 'Model only'],
			]) {
				expect(rows.find((row) => within(row).queryByText(name))).toHaveTextContent(role);
			}
			expect(within(dialog).getByRole('tab', { name: 'Preview' })).toBeEnabled();
			await userEvent.click(within(dialog).getByRole('tab', { name: 'Source' }));
			expect(within(dialog).getByDisplayValue(app.html)).toHaveAttribute('readonly');
			expect(within(dialog).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
			await userEvent.click(within(dialog).getByRole('tab', { name: 'Tools' }));
			await userEvent.click(within(dialog).getByRole('button', { name: 'get_campaign_numbers' }));
			expect(await screen.findByTestId('mcp-tool-dialog-source-link')).toHaveAttribute(
				'href',
				'/workflow/wf-5',
			);
		});
	});

	describe('server URL panel', () => {
		const urlValue = async (findByTestId: (id: string) => Promise<HTMLElement>) =>
			within(await findByTestId('mcp-server-url-value')).getByRole('textbox');

		it('shows the test URL of a server that was never published, with Production URL off', async () => {
			api.getMcpServer.mockResolvedValue(
				server([], true, '', {
					status: 'unpublished',
					hasPendingChanges: true,
					publishedVersionNumber: null,
					publishedSlug: null,
				}),
			);
			const { findByTestId } = await render();

			expect(await findByTestId('mcp-server-url-panel')).toHaveTextContent('Server URL');
			expect(await urlValue(findByTestId)).toHaveValue(
				'http://localhost:5678/mcp-servers/marketing-tools/preview',
			);
			expect(screen.getByRole('radio', { name: 'Production URL' })).toBeDisabled();
			expect(await findByTestId('mcp-server-url-production-off')).toBeInTheDocument();
		});

		it('shows the test URL by default while the draft has changes', async () => {
			api.getMcpServer.mockResolvedValue(
				server([], true, '', { ...PUBLISHED_STATE, hasPendingChanges: true }),
			);
			const { findByTestId } = await render();

			expect(await urlValue(findByTestId)).toHaveValue(
				'http://localhost:5678/mcp-servers/marketing-tools/preview',
			);
			expect(screen.getByRole('radio', { name: 'Test URL' })).toBeChecked();
		});

		it('shows the production URL with the published slug when the draft has no changes, and switches to the test URL', async () => {
			api.getMcpServer.mockResolvedValue(
				server([], true, '', { ...PUBLISHED_STATE, publishedSlug: 'old-tools' }),
			);
			const { findByTestId } = await render();

			expect(await urlValue(findByTestId)).toHaveValue(
				'http://localhost:5678/mcp-servers/old-tools',
			);

			await userEvent.click(screen.getByRole('radio', { name: 'Test URL' }));

			expect(await urlValue(findByTestId)).toHaveValue(
				'http://localhost:5678/mcp-servers/marketing-tools/preview',
			);
		});
		it('switches to the test URL after a description save gives the draft changes', async () => {
			api.getMcpServer.mockResolvedValue(server([], true, 'Pipeline numbers', PUBLISHED_STATE));
			api.updateMcpServer.mockImplementation(async (_ctx, _projectId, _serverId, body) => ({
				...server([], true, '', { ...PUBLISHED_STATE, hasPendingChanges: true }),
				...body,
			}));
			const { findByTestId } = await render();
			expect(await urlValue(findByTestId)).toHaveValue(
				'http://localhost:5678/mcp-servers/marketing-tools',
			);
			expect(screen.getByRole('radio', { name: 'Production URL' })).toBeChecked();

			const input = await findByTestId('mcp-server-description-input');
			await userEvent.type(input, ' for sales');
			await fireEvent.blur(input);

			await waitFor(() => expect(screen.getByRole('radio', { name: 'Test URL' })).toBeChecked());
			expect(await urlValue(findByTestId)).toHaveValue(
				'http://localhost:5678/mcp-servers/marketing-tools/preview',
			);
		});

		it('shows only the production URL to a viewer without test access', async () => {
			permissions.canUpdate = false;
			api.getMcpServer.mockResolvedValue(
				server([], true, '', { ...PUBLISHED_STATE, hasPendingChanges: true }),
			);
			const { findByTestId, rerender } = await render({ props: { canUseTestUrl: false } });

			expect(await urlValue(findByTestId)).toHaveValue(
				'http://localhost:5678/mcp-servers/marketing-tools',
			);
			expect(screen.queryByTestId('mcp-server-url-target')).not.toBeInTheDocument();

			await rerender({ canUseTestUrl: true });
			expect(await urlValue(findByTestId)).toHaveValue(
				'http://localhost:5678/mcp-servers/marketing-tools/preview',
			);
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
				'Needs a supported trigger',
			);
			expect(within(manualRow).getByTestId('tools-connection-row-disabled')).toHaveAttribute(
				'aria-label',
				'Workflow tools must start with one of these triggers: When Executed by Another Workflow, Webhook, Form Trigger, Chat Trigger, or Schedule Trigger.',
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
			// Focus stays inside the dialog, so Escape still closes it while the draft runs
			await waitFor(() => expect(screen.getByTestId('mcp-add-modal-configure')).toHaveFocus());
			expect(api.draftWorkflowTool).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				workflowId: 'wf-6',
			});
			expect(track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER,
				{ server_id: SERVER_ID, tool_kind: 'workflow', method: 'setup' },
			);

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
			await waitFor(() => expect(screen.getByTestId('tools-connection-search')).toHaveFocus());

			// Set up again and click Add: the drafted input descriptions go with the new tool
			api.draftWorkflowTool.mockResolvedValueOnce({
				status: 'drafted',
				toolName: 'escalate_issue',
				description: 'Escalates an issue to the on-call engineer.',
				inputDescriptions: { issueId: 'The ID of the issue to escalate.' },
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
						inputDescriptions: { issueId: 'The ID of the issue to escalate.' },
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
				expect(createSampleSubworkflow).toHaveBeenCalledWith({ projectId: PROJECT_ID }),
			);
			expect(openSpy).toHaveBeenCalledWith(
				'/workflow/wf-created/trigger-node-1',
				'_blank',
				'noopener,noreferrer',
			);
			expect(await findByTestId('mcp-workflow-add-step')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-workflow-add-unpublished-callout')).toBeInTheDocument();
			expect(await findByTestId('mcp-workflow-add-name-input')).toHaveValue('my_workflow_1');
			// Create workflow also opens step 2, and it counts as one start
			expect(track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER,
				{ server_id: SERVER_ID, tool_kind: 'workflow', method: 'create_workflow' },
			);

			openSpy.mockRestore();
		});

		it('keeps the text of the second workflow when the draft of the first one answers late', async () => {
			const lateDraft = deferred<{ status: 'drafted'; toolName: string; description: string }>();
			api.draftWorkflowTool.mockReturnValueOnce(lateDraft.promise).mockResolvedValueOnce({
				status: 'drafted',
				toolName: 'get_numbers',
				description: 'Returns the campaign numbers.',
			});
			const { findAllByTestId, findByTestId } = await openPicker();
			const rows = await findAllByTestId('tools-connection-row');
			const rowFor = (name: string) => rows.find((row) => row.textContent?.includes(name))!;

			await userEvent.click(
				within(rowFor('Escalate to on-call')).getByTestId('tools-connection-row-connect'),
			);
			await findByTestId('mcp-workflow-add-drafting');
			await userEvent.click(screen.getByTestId('agent-modal-back'));
			await userEvent.click(
				within(rowFor('Get campaign numbers')).getByTestId('tools-connection-row-connect'),
			);
			const nameInput = await findByTestId('mcp-workflow-add-name-input');
			expect(nameInput).toHaveValue('get_numbers');

			lateDraft.resolve({
				status: 'drafted',
				toolName: 'escalate_issue',
				description: 'Escalates an issue.',
			});
			await flushPromisesAndTicks();

			expect(screen.getByTestId('mcp-workflow-add-name-input')).toHaveValue('get_numbers');
			expect(screen.getByTestId('mcp-workflow-add-description-input')).toHaveValue(
				'Returns the campaign numbers.',
			);
		});

		it('drops a late "Generate" answer after Back and Set up on another workflow', async () => {
			const lateGenerate = deferred<{ status: 'drafted'; toolName: string }>();
			api.draftWorkflowTool
				.mockResolvedValueOnce({
					status: 'drafted',
					toolName: 'escalate_issue',
					description: 'Escalates an issue.',
				})
				.mockReturnValueOnce(lateGenerate.promise)
				.mockResolvedValueOnce({
					status: 'drafted',
					toolName: 'get_numbers',
					description: 'Returns the campaign numbers.',
				});
			const { findAllByTestId, findByTestId } = await openPicker();
			const rows = await findAllByTestId('tools-connection-row');
			const rowFor = (name: string) => rows.find((row) => row.textContent?.includes(name))!;

			await userEvent.click(
				within(rowFor('Escalate to on-call')).getByTestId('tools-connection-row-connect'),
			);
			await userEvent.click(await findByTestId('mcp-workflow-add-generate-name'));
			await userEvent.click(screen.getByTestId('agent-modal-back'));
			await userEvent.click(
				within(rowFor('Get campaign numbers')).getByTestId('tools-connection-row-connect'),
			);
			await waitFor(() =>
				expect(screen.getByTestId('mcp-workflow-add-name-input')).toHaveValue('get_numbers'),
			);

			lateGenerate.resolve({ status: 'drafted', toolName: 'stale_name' });
			await flushPromisesAndTicks();

			expect(screen.getByTestId('mcp-workflow-add-name-input')).toHaveValue('get_numbers');
			expect(screen.queryByTestId('mcp-workflow-add-generating-name')).not.toBeInTheDocument();
		});

		it('shows one error and stays on step 1 when "Create workflow" fails', async () => {
			const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
			createSampleSubworkflow.mockRejectedValue(new Error('Server error'));
			const { getByTestId, queryByTestId } = await openPicker({
				serverTools: [],
				pickerCandidates: [],
			});

			await userEvent.click(getByTestId('mcp-workflow-picker-create'));

			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
			expect(queryByTestId('mcp-workflow-add-step')).not.toBeInTheDocument();
			expect(openSpy).not.toHaveBeenCalled();
			expect(getByTestId('mcp-workflow-picker-create')).toBeEnabled();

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

		it('accepts a tool name that is the name of a skill on the server', async () => {
			const skill = tool({
				id: '0190a8d6-4a2e-7000-8000-0000000000c1',
				kind: 'skill',
				targetId: 'skill-1',
				toolName: 'escalate_to_on_call',
			});
			const { findAllByTestId, findByTestId } = await openPicker({
				serverTools: [tool(), skill],
				toolDraftsAvailable: false,
			});

			const rows = await findAllByTestId('tools-connection-row');
			const escalateRow = rows.find((row) => row.textContent?.includes('Escalate to on-call'))!;
			await userEvent.click(within(escalateRow).getByTestId('tools-connection-row-connect'));
			const nameInput = await findByTestId('mcp-workflow-add-name-input');
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, 'escalate_to_on_call');

			expect(nameInput).not.toHaveAttribute('aria-invalid');
			expect(screen.queryByTestId('mcp-workflow-add-name-error')).not.toBeInTheDocument();
		});

		it('validates invalid and duplicate tool names on Add and focuses the name input', async () => {
			const { findAllByTestId, findByTestId } = await openPicker({ toolDraftsAvailable: false });

			const rows = await findAllByTestId('tools-connection-row');
			const escalateRow = rows.find((row) => row.textContent?.includes('Escalate to on-call'))!;
			await userEvent.click(within(escalateRow).getByTestId('tools-connection-row-connect'));

			const nameInput = await findByTestId('mcp-workflow-add-name-input');
			const addButton = screen.getByTestId('mcp-workflow-add-confirm');
			// Without a draft, step 2 opens with focus on the tool name
			await waitFor(() => expect(nameInput).toHaveFocus());

			// Invalid tool name keeps Add enabled, shows inline error, and focuses the input on submit.
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, 'Bad-Name');
			expect(addButton).toBeEnabled();
			expect(nameInput).toHaveAttribute('aria-invalid', 'true');
			expect(screen.getByTestId('mcp-workflow-add-name-error')).toBeInTheDocument();

			await userEvent.click(addButton);
			expect(api.addWorkflowTools).not.toHaveBeenCalled();
			expect(nameInput).toHaveFocus();

			// A name of the skill tools gets its own error and blocks submit.
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, 'list_skills');
			expect(screen.getByTestId('mcp-workflow-add-name-error')).toHaveTextContent(
				'The server uses this name to give its skills or files to AI clients. Use another name.',
			);
			await userEvent.click(addButton);
			expect(api.addWorkflowTools).not.toHaveBeenCalled();

			// Duplicate tool name also keeps Add enabled, blocks submit, and focuses the input.
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, 'get_campaign_numbers');
			expect(addButton).toBeEnabled();
			expect(nameInput).toHaveAttribute('aria-invalid', 'true');
			expect(screen.getByTestId('mcp-workflow-add-name-error')).toBeInTheDocument();

			await userEvent.click(addButton);
			expect(api.addWorkflowTools).not.toHaveBeenCalled();
			expect(nameInput).toHaveFocus();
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
			api.getToolDetail.mockResolvedValue(toolDetail({ brokenReason: 'not_published' }));
			const { findByTestId } = await render();

			const chip = await findByTestId('mcp-tool-chip');
			expect(chip).toHaveAttribute('data-warning', 'true');
			expect(within(chip).getByTestId('mcp-tool-chip-warning')).toBeInTheDocument();

			await userEvent.hover(chip);
			expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(
				'The workflow is not published. It works on the test URL. Publish it before you publish the server.',
			);

			await userEvent.click(chip);
			expect(await screen.findByTestId('mcp-tool-dialog-broken-callout')).toHaveTextContent(
				'The workflow is not published',
			);
		});

		it('shows a tool with a stale fixed value as broken', async () => {
			api.getMcpServer.mockResolvedValue(server([tool({ brokenReason: 'invalid_fixed_value' })]));
			api.getToolDetail.mockResolvedValue(toolDetail({ brokenReason: 'invalid_fixed_value' }));
			const { findByTestId } = await render();

			const chip = await findByTestId('mcp-tool-chip');
			expect(chip).toHaveAttribute('data-warning', 'true');

			await userEvent.hover(chip);
			expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(
				'A fixed input value no longer matches the type of the workflow trigger input.',
			);

			await userEvent.click(chip);
			expect(await screen.findByTestId('mcp-tool-dialog-broken-callout')).toHaveTextContent(
				'Calls return an error until you update the value in Advanced.',
			);
		});

		it('opens the tool modal from an old ?expand=<tool> deep link and closes on Cancel', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			await render({ path: '/?expand=get_campaign_numbers' });

			expect(await screen.findByTestId('mcp-tool-dialog')).toBeInTheDocument();
			expect(screen.getByTestId('inline-edit-preview')).toHaveTextContent('get_campaign_numbers');

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-cancel'));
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

		it('applies name and description edits only when clicking Save', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.updateTool.mockImplementation(async (_c, _p, _s, _t, changes) =>
				tool({ ...changes, draftSource: 'edited' }),
			);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await editModalTitle('campaign_numbers');
			const description = await screen.findByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'Use it for campaign questions.');
			await fireEvent.blur(description);

			expect(api.updateTool).not.toHaveBeenCalled();

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));

			await waitFor(() =>
				expect(api.updateTool).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					{ toolName: 'campaign_numbers', description: 'Use it for campaign questions.' },
				),
			);
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
		});

		it('closes on Cancel and Escape with no change and discards unsaved edits', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			// Edit and cancel via Cancel button
			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await editModalTitle('temporary_name');
			const description = await screen.findByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'Discarded on cancel.');
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-cancel'));

			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
			expect(api.updateTool).not.toHaveBeenCalled();

			// Re-open, confirm original values, edit and close via Escape
			await userEvent.click(await findByTestId('mcp-tool-chip'));
			expect(await screen.findByTestId('inline-edit-preview')).toHaveTextContent(
				'get_campaign_numbers',
			);
			const reopenedDescription = await screen.findByTestId('mcp-tool-dialog-description-input');
			expect(reopenedDescription).toHaveValue('Numbers of a campaign.');
			await userEvent.clear(reopenedDescription);
			await userEvent.type(reopenedDescription, 'Discarded on escape.');
			await userEvent.keyboard('{Escape}');

			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
			expect(api.updateTool).not.toHaveBeenCalled();
		});

		it('closes without sending PATCH when Save is clicked with no changes', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-save'));

			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
			expect(api.updateTool).not.toHaveBeenCalled();
		});

		it('keeps the modal open with the edited values when Save fails', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.updateTool.mockRejectedValue(new Error('The name is taken.'));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await editModalTitle('get_numbers');
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));

			await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
			expect(screen.getByTestId('mcp-tool-dialog')).toBeInTheDocument();
			expect(screen.getByTestId('inline-edit-preview')).toHaveTextContent('get_numbers');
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
			await editModalTitle('Get-Numbers');

			expect(screen.getByTestId('mcp-tool-dialog-name-error')).toBeInTheDocument();
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));
			expect(api.updateTool).not.toHaveBeenCalled();
			expect(screen.getByTestId('mcp-tool-dialog')).toBeInTheDocument();
		});

		it('shows the source line with workflow name and "Open workflow" link in a new tab', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			const source = await screen.findByTestId('mcp-tool-dialog-source');
			await waitFor(() => expect(source).toHaveTextContent('From workflow Get campaign numbers'));
			const link = within(source).getByTestId('mcp-tool-dialog-source-link');
			expect(link).toHaveTextContent('Open workflow');
			expect(link.closest('a') ?? link).toHaveAttribute('href', '/workflow/wf-5');
			expect(link.closest('a') ?? link).toHaveAttribute('target', '_blank');
		});

		it('shows the Form label next to an input name that differs from it', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.getToolDetail.mockResolvedValue(
				toolDetail({
					inputs: [
						{
							name: 'field_7ec26292',
							label: '名前',
							type: 'string',
							mode: 'ai',
							description: '',
							required: false,
						},
						{ name: 'days', type: 'number', mode: 'ai', description: '', required: false },
					],
				}),
			);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();

			const inputRows = await screen.findAllByTestId('mcp-tool-dialog-input-row');
			expect(within(inputRows[0]).getByTestId('mcp-tool-dialog-input-name')).toHaveTextContent(
				'field_7ec26292',
			);
			expect(within(inputRows[0]).getByTestId('mcp-tool-dialog-input-label')).toHaveTextContent(
				'名前',
			);
			expect(
				within(inputRows[1]).queryByTestId('mcp-tool-dialog-input-label'),
			).not.toBeInTheDocument();
		});

		it('lists trigger inputs and last-execution output fields in open sections', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			expect(api.getToolDetail).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				tool().id,
			);

			// The modal opens on "General". Inputs and output are on "Advanced".
			expect(screen.queryByTestId('mcp-tool-dialog-inputs-section')).not.toBeInTheDocument();
			await openAdvancedTab();
			expect(screen.queryByTestId('mcp-tool-dialog-description-input')).not.toBeInTheDocument();

			const inputRows = await screen.findAllByTestId('mcp-tool-dialog-input-row');
			expect(inputRows).toHaveLength(2);
			expect(within(inputRows[0]).getByTestId('mcp-tool-dialog-input-description')).toHaveValue(
				'The ID of the campaign.',
			);
			expect(within(inputRows[0]).getByRole('switch')).toHaveAttribute('aria-checked', 'true');
			expect(within(inputRows[1]).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
			expect(screen.getByTestId('mcp-tool-dialog-outputs-format')).toHaveTextContent(
				'AI clients get the result as JSON text.',
			);
			expect(within(inputRows[0]).getByTestId('mcp-tool-dialog-input-name')).toHaveTextContent(
				'campaign_id',
			);
			expect(within(inputRows[0]).getByTestId('mcp-tool-dialog-input-type')).toHaveTextContent(
				'string',
			);
			expect(within(inputRows[1]).getByTestId('mcp-tool-dialog-input-name')).toHaveTextContent(
				'days',
			);
			expect(within(inputRows[1]).getByTestId('mcp-tool-dialog-input-type')).toHaveTextContent(
				'number',
			);

			const outputRows = await screen.findAllByTestId('mcp-tool-dialog-output-row');
			expect(outputRows).toHaveLength(2);
			expect(within(outputRows[0]).getByTestId('mcp-tool-dialog-output-name')).toHaveTextContent(
				'clicks',
			);
			expect(within(outputRows[0]).getByTestId('mcp-tool-dialog-output-type')).toHaveTextContent(
				'number',
			);
			expect(within(outputRows[1]).getByTestId('mcp-tool-dialog-output-name')).toHaveTextContent(
				'active',
			);
			expect(within(outputRows[1]).getByTestId('mcp-tool-dialog-output-type')).toHaveTextContent(
				'boolean',
			);
		});

		it('shows the empty states when the workflow has no inputs or no successful execution', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.getToolDetail.mockResolvedValue(toolDetail({ inputs: [], outputs: null }));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();

			expect(await screen.findByTestId('mcp-tool-dialog-inputs-empty')).toHaveTextContent(
				'This workflow does not declare any inputs.',
			);
			expect(await screen.findByTestId('mcp-tool-dialog-outputs-no-execution')).toHaveTextContent(
				'Run the workflow once to see its output fields.',
			);
		});

		it('shows a retry button when loading tool inputs and output fails', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.getToolDetail
				.mockRejectedValueOnce(new Error('Network error'))
				.mockResolvedValueOnce(toolDetail());
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const retry = await screen.findByTestId('mcp-tool-dialog-detail-retry');
			await userEvent.click(retry);

			expect(await screen.findAllByTestId('mcp-tool-dialog-input-row')).toHaveLength(2);
			expect(await screen.findAllByTestId('mcp-tool-dialog-output-row')).toHaveLength(2);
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

	describe('unpublished changes', () => {
		it('tells the page that the draft changed after a remove and after a save', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.removeTool.mockResolvedValue(undefined);
			// A save answers with no pencil. Only the list compares with the published version.
			api.updateTool.mockImplementation(async (_ctx, _projectId, _serverId, _toolId, body) =>
				tool({ ...body, unpublishedChange: null }),
			);
			const { findByTestId, emitted } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await editModalTitle('get_numbers');
			api.getMcpServer.mockResolvedValue(server([tool({ unpublishedChange: 'changed' })]));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-save'));
			await waitFor(() => expect(emitted('draft-changed')).toHaveLength(1));
			expect(await screen.findByTestId('mcp-tool-chip-unpublished')).toBeInTheDocument();

			await userEvent.click(screen.getByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-remove'));
			await waitFor(() => expect(emitted('draft-changed')).toHaveLength(2));
		});

		it('ignores a late pencil update from a save before a revert', async () => {
			const lateChanges = deferred<McpServerDetailResponse>();
			api.getMcpServer
				.mockResolvedValueOnce(server([tool()]))
				.mockReturnValueOnce(lateChanges.promise);
			api.updateTool.mockResolvedValueOnce(tool({ toolName: 'get_numbers' }));
			const { rerender } = await render();
			await userEvent.click(await screen.findByTestId('mcp-tool-chip'));
			await editModalTitle('get_numbers');
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-save'));
			await screen.findByText('get_numbers');

			api.getMcpServer.mockResolvedValueOnce(server([tool()]));
			await rerender({ refreshKey: 1 });
			await screen.findByText('get_campaign_numbers');
			lateChanges.resolve(server([tool({ unpublishedChange: 'changed' })]));
			await flushPromisesAndTicks();

			expect(screen.queryByTestId('mcp-tool-chip-unpublished')).not.toBeInTheDocument();
		});

		it('drops the pencil of a chip after a reload when the tool is published', async () => {
			api.getMcpServer.mockResolvedValueOnce(server([tool({ unpublishedChange: 'added' })]));
			const { findByTestId, rerender } = await render();
			await findByTestId('mcp-tool-chip-unpublished');

			api.getMcpServer.mockResolvedValueOnce(server([tool()]));
			await rerender({ refreshKey: 1 });

			await waitFor(() =>
				expect(screen.queryByTestId('mcp-tool-chip-unpublished')).not.toBeInTheDocument(),
			);
		});

		it('shows only "Not published yet" on a chip of a server that was never published', async () => {
			api.getMcpServer.mockResolvedValue({
				...server([tool({ unpublishedChange: 'added' })]),
				publishState: {
					status: 'unpublished',
					hasPendingChanges: true,
					publishedVersionNumber: null,
					draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
				},
			});
			const { findByTestId } = await render();

			await userEvent.hover(await findByTestId('mcp-tool-chip'));
			expect((await screen.findAllByText('Not published yet')).length).toBeGreaterThan(0);
			expect(screen.queryByText('Added since the last publish')).not.toBeInTheDocument();
		});
	});

	describe('a failed request', () => {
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
			'"Generate" below the %s writes only that field in the modal and applies it on Save',
			async (field, testId) => {
				api.getMcpServer.mockResolvedValue(server([tool()]));
				api.updateTool.mockImplementation(async (_c, _p, _s, _t, changes) =>
					tool({ ...changes, draftSource: 'edited' }),
				);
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
					{ persist: false },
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
				if (field === 'toolName') {
					expect(screen.getByTestId('inline-edit-preview')).toHaveTextContent(text);
					// Chip on the page stays unchanged until Save.
					expect(await findByTestId('mcp-tool-chip')).toHaveTextContent('get_campaign_numbers');
				} else {
					expect(screen.getByTestId('mcp-tool-dialog-description-input')).toHaveValue(text);
				}

				await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));
				await waitFor(() =>
					expect(api.updateTool).toHaveBeenCalledExactlyOnceWith(
						expect.anything(),
						PROJECT_ID,
						SERVER_ID,
						tool().id,
						{ [field]: text },
					),
				);
			},
		);

		it('discards a generated field when Cancel is clicked without saving it', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.draftTool.mockResolvedValue({
				status: 'drafted',
				tool: tool({ toolName: 'get_campaign_kpis', draftSource: 'ai' }),
			});
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-generate-name'));
			await waitFor(() =>
				expect(screen.getByTestId('inline-edit-preview')).toHaveTextContent('get_campaign_kpis'),
			);

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-cancel'));
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
			expect(api.updateTool).not.toHaveBeenCalled();
			expect(await findByTestId('mcp-tool-chip')).toHaveTextContent('get_campaign_numbers');
		});

		it('clears the generating state when reopening a tool after canceling an in-flight Generate', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const firstCall = deferred<unknown>();
			const secondCall = deferred<unknown>();
			api.draftTool.mockReturnValueOnce(firstCall.promise).mockReturnValueOnce(secondCall.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-generate-name'));
			expect(screen.getByTestId('mcp-tool-dialog-generating-name')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-tool-dialog-save')).toBeDisabled();

			// Cancel while the first Generate is still in flight, then reopen the same tool.
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-cancel'));
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await screen.findByTestId('mcp-tool-dialog');
			expect(screen.queryByTestId('mcp-tool-dialog-generating-name')).not.toBeInTheDocument();
			expect(screen.getByTestId('mcp-tool-dialog-save')).toBeEnabled();
			expect(screen.getByTestId('mcp-tool-dialog-generate-name')).toBeEnabled();

			// Start a fresh Generate in the reopened session; the stale first response must not
			// overwrite the field or clear the new session's spinner.
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-generate-name'));
			expect(screen.getByTestId('mcp-tool-dialog-generating-name')).toBeInTheDocument();

			firstCall.resolve({
				status: 'drafted',
				tool: tool({ toolName: 'stale_name', draftSource: 'ai' }),
			});
			await Promise.resolve();
			expect(screen.getByTestId('mcp-tool-dialog-generating-name')).toBeInTheDocument();

			secondCall.resolve({
				status: 'drafted',
				tool: tool({ toolName: 'fresh_name', draftSource: 'ai' }),
			});
			await waitFor(() =>
				expect(screen.queryByTestId('mcp-tool-dialog-generating-name')).not.toBeInTheDocument(),
			);
			expect(screen.getByTestId('inline-edit-preview')).toHaveTextContent('fresh_name');
		});

		it('disables the description input and Generate button while Save is in flight', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const save = deferred<McpServerToolResponse>();
			api.updateTool.mockReturnValueOnce(save.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const description = await screen.findByTestId('mcp-tool-dialog-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'Updated description.');
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));

			expect(description).toBeDisabled();
			expect(screen.getByTestId('mcp-tool-dialog-generate-description')).toBeDisabled();
			expect(screen.getByTestId('mcp-tool-dialog-generate-name')).toBeDisabled();

			save.resolve(tool({ description: 'Updated description.', draftSource: 'edited' }));
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
		});

		it('keeps the name that the builder edits while "Generate" writes the description', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const call = deferred<unknown>();
			api.draftTool.mockReturnValue(call.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await userEvent.click(await screen.findByTestId('mcp-tool-dialog-generate-description'));
			await editModalTitle('get_kpis');
			call.resolve({
				status: 'drafted',
				tool: tool({ description: 'Returns the KPIs.', draftSource: 'ai' }),
			});

			await waitFor(() =>
				expect(screen.getByTestId('mcp-tool-dialog-description-input')).toHaveValue(
					'Returns the KPIs.',
				),
			);
			expect(screen.getByTestId('inline-edit-preview')).toHaveTextContent('get_kpis');
		});

		it('hides the "Generate" buttons without the Assistant', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()], false));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('inline-edit-preview')).toHaveTextContent(
				'get_campaign_numbers',
			);
			expect(screen.queryByTestId('mcp-tool-dialog-generate-name')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-description')).not.toBeInTheDocument();
		});

		it('hides the "Generate" buttons on a broken tool', async () => {
			api.getMcpServer.mockResolvedValue(server([tool({ brokenReason: 'not_published' })]));
			api.getToolDetail.mockResolvedValue(toolDetail({ brokenReason: 'not_published' }));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('mcp-tool-dialog-broken-callout')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-name')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-description')).not.toBeInTheDocument();
		});

		it('shows a dot on "Advanced" while an input has no description', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const tabs = await screen.findByTestId('mcp-tool-dialog-tabs');
			await waitFor(() =>
				expect(within(tabs).getByTestId('tab-advanced')).toContainElement(
					within(tabs).getByTestId('tab-notification'),
				),
			);

			await openAdvancedTab();
			const [, days] = await screen.findAllByTestId('mcp-tool-dialog-input-description');
			await userEvent.type(days, 'The number of days.');

			expect(within(tabs).queryByTestId('tab-notification')).not.toBeInTheDocument();
		});

		it('saves only the changed input settings', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.updateTool.mockResolvedValue(tool());
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const rows = await screen.findAllByTestId('mcp-tool-dialog-input-row');
			await userEvent.click(within(rows[1]).getByRole('switch'));
			await userEvent.type(
				within(rows[1]).getByTestId('mcp-tool-dialog-input-description'),
				'  The number of days. ',
			);
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));

			await waitFor(() =>
				expect(api.updateTool).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					{ inputs: { days: { mode: 'ai', description: 'The number of days.', required: true } } },
				),
			);
		});

		it('"Generate" below an input writes only that input description, and Save sends it', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.updateTool.mockResolvedValue(tool());
			const call = deferred<unknown>();
			api.draftTool.mockReturnValue(call.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const rows = await screen.findAllByTestId('mcp-tool-dialog-input-row');
			await userEvent.click(within(rows[1]).getByTestId('mcp-tool-dialog-input-generate'));

			expect(api.draftTool).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				tool().id,
				'inputDescription',
				{ persist: false, inputName: 'days' },
			);
			expect(within(rows[1]).getByTestId('mcp-tool-dialog-input-generating')).toBeInTheDocument();
			expect(within(rows[1]).getByTestId('mcp-tool-dialog-input-description')).toBeDisabled();
			expect(within(rows[0]).getByTestId('mcp-tool-dialog-input-description')).toBeEnabled();
			expect(screen.getByTestId('mcp-tool-dialog-save')).toBeDisabled();

			call.resolve({
				status: 'drafted',
				tool: tool({ draftSource: 'ai' }),
				inputDescriptions: { days: 'The number of days, from 1 to 90.' },
			});

			await waitFor(() =>
				expect(within(rows[1]).getByTestId('mcp-tool-dialog-input-description')).toHaveValue(
					'The number of days, from 1 to 90.',
				),
			);
			expect(within(rows[0]).getByTestId('mcp-tool-dialog-input-description')).toHaveValue(
				'The ID of the campaign.',
			);
			expect(api.updateTool).not.toHaveBeenCalled();

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));
			await waitFor(() =>
				expect(api.updateTool).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					{
						inputs: {
							days: {
								mode: 'ai',
								description: 'The number of days, from 1 to 90.',
								required: false,
							},
						},
					},
				),
			);
		});

		it('drops a late input draft after Cancel and reopen', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const call = deferred<unknown>();
			api.draftTool.mockReturnValue(call.promise);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const [, days] = await screen.findAllByTestId('mcp-tool-dialog-input-row');
			await userEvent.click(within(days).getByTestId('mcp-tool-dialog-input-generate'));
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-cancel'));
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			// The modal opens on "General" again.
			expect(await screen.findByTestId('mcp-tool-dialog-description-input')).toBeInTheDocument();
			await openAdvancedTab();
			const reopened = (await screen.findAllByTestId('mcp-tool-dialog-input-row'))[1];
			expect(
				within(reopened).queryByTestId('mcp-tool-dialog-input-generating'),
			).not.toBeInTheDocument();

			call.resolve({
				status: 'drafted',
				tool: tool(),
				inputDescriptions: { days: 'A late draft.' },
			});
			await call.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(within(reopened).getByTestId('mcp-tool-dialog-input-description')).toHaveValue('');
			expect(toast.showError).not.toHaveBeenCalled();
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));
			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());
			expect(api.updateTool).not.toHaveBeenCalled();
		});

		it('hides the "Generate" buttons of the inputs without the Assistant', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()], false));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			await screen.findAllByTestId('mcp-tool-dialog-input-row');

			expect(screen.queryByTestId('mcp-tool-dialog-input-generate')).not.toBeInTheDocument();
		});
	});

	describe('tool input editor (AI and Fixed modes)', () => {
		it('offers AI and Fixed modes only (no Expression mode) and saves fixed values of every type', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.getToolDetail.mockResolvedValue(
				toolDetail({
					inputs: [
						{ name: 'region', type: 'string', mode: 'ai', description: '', required: false },
						{ name: 'days', type: 'number', mode: 'ai', description: '', required: false },
						{ name: 'active', type: 'boolean', mode: 'ai', description: '', required: false },
						{ name: 'tags', type: 'array', mode: 'ai', description: '', required: false },
						{ name: 'filters', type: 'object', mode: 'ai', description: '', required: false },
						{ name: 'extra', type: 'any', mode: 'ai', description: '', required: false },
					],
				}),
			);
			api.updateTool.mockResolvedValue(tool());
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const rows = await screen.findAllByTestId('mcp-tool-dialog-input-row');
			expect(rows).toHaveLength(6);

			// Only AI and Fixed modes exist (no Expression mode); AI shows "Description for the model".
			const modeGroup = within(rows[0]).getByTestId('mcp-tool-dialog-input-mode');
			expect(within(modeGroup).getAllByRole('radio')).toHaveLength(2);
			expect(within(modeGroup).getByTestId('radio-button-ai')).toHaveTextContent('AI');
			expect(within(modeGroup).getByTestId('radio-button-fixed')).toHaveTextContent('Fixed');
			expect(within(rows[0]).getByText('Description for the model')).toBeInTheDocument();

			// Switch each input to Fixed and enter a valid value for its type.
			await userEvent.click(within(rows[0]).getByTestId('radio-button-fixed'));
			expect(
				within(rows[0]).queryByTestId('mcp-tool-dialog-input-description'),
			).not.toBeInTheDocument();
			expect(
				within(rows[0]).queryByTestId('mcp-tool-dialog-input-required'),
			).not.toBeInTheDocument();
			expect(
				within(rows[0]).queryByTestId('mcp-tool-dialog-input-generate'),
			).not.toBeInTheDocument();
			await userEvent.type(within(rows[0]).getByTestId('mcp-tool-dialog-input-fixed-value'), 'eu');

			await userEvent.click(within(rows[1]).getByTestId('radio-button-fixed'));
			await userEvent.type(within(rows[1]).getByTestId('mcp-tool-dialog-input-fixed-value'), '30');

			await userEvent.click(within(rows[2]).getByTestId('radio-button-fixed'));
			expect(
				within(rows[2]).getByTestId('mcp-tool-dialog-input-fixed-boolean-value'),
			).toHaveTextContent('false');
			await userEvent.click(within(rows[2]).getByTestId('mcp-tool-dialog-input-fixed-boolean'));
			expect(
				within(rows[2]).getByTestId('mcp-tool-dialog-input-fixed-boolean-value'),
			).toHaveTextContent('true');

			await userEvent.click(within(rows[3]).getByTestId('radio-button-fixed'));
			await fireEvent.update(
				within(rows[3]).getByTestId('mcp-tool-dialog-input-fixed-value'),
				'["q4", "brand"]',
			);

			await userEvent.click(within(rows[4]).getByTestId('radio-button-fixed'));
			await fireEvent.update(
				within(rows[4]).getByTestId('mcp-tool-dialog-input-fixed-value'),
				'{"tier": 1}',
			);

			await userEvent.click(within(rows[5]).getByTestId('radio-button-fixed'));
			await fireEvent.update(
				within(rows[5]).getByTestId('mcp-tool-dialog-input-fixed-value'),
				'"literal"',
			);

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));

			await waitFor(() =>
				expect(api.updateTool).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					{
						inputs: {
							region: { mode: 'fixed', value: 'eu' },
							days: { mode: 'fixed', value: 30 },
							active: { mode: 'fixed', value: true },
							tags: { mode: 'fixed', value: ['q4', 'brand'] },
							filters: { mode: 'fixed', value: { tier: 1 } },
							extra: { mode: 'fixed', value: 'literal' },
						},
					},
				),
			);
		});

		it('clears the Advanced notification dot when an undescribed input is switched to Fixed and gets a value', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			const tabs = await screen.findByTestId('mcp-tool-dialog-tabs');
			await waitFor(() =>
				expect(within(tabs).getByTestId('tab-advanced')).toContainElement(
					within(tabs).getByTestId('tab-notification'),
				),
			);

			await openAdvancedTab();
			const [, days] = await screen.findAllByTestId('mcp-tool-dialog-input-row');
			await userEvent.click(within(days).getByTestId('radio-button-fixed'));

			// An empty fixed value is an error, so the dot stays until the builder enters a value.
			expect(within(days).getByTestId('mcp-tool-dialog-input-fixed-error')).toHaveTextContent(
				'Enter a value, or switch to AI.',
			);
			expect(within(tabs).getByTestId('tab-notification')).toBeInTheDocument();

			await userEvent.type(within(days).getByTestId('mcp-tool-dialog-input-fixed-value'), '30');

			expect(within(tabs).queryByTestId('tab-notification')).not.toBeInTheDocument();
		});

		it('preserves unsaved AI settings when toggling AI -> Fixed -> AI in the same session', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const [campaignRow] = await screen.findAllByTestId('mcp-tool-dialog-input-row');

			await userEvent.click(within(campaignRow).getByTestId('radio-button-fixed'));
			await userEvent.type(
				within(campaignRow).getByTestId('mcp-tool-dialog-input-fixed-value'),
				'camp_9',
			);
			await userEvent.click(within(campaignRow).getByTestId('radio-button-ai'));

			expect(within(campaignRow).getByTestId('mcp-tool-dialog-input-description')).toHaveValue(
				'The ID of the campaign.',
			);
			expect(within(campaignRow).getByRole('switch')).toHaveAttribute('aria-checked', 'true');

			// Switching back to Fixed restores the in-session fixed value too.
			await userEvent.click(within(campaignRow).getByTestId('radio-button-fixed'));
			expect(within(campaignRow).getByTestId('mcp-tool-dialog-input-fixed-value')).toHaveValue(
				'camp_9',
			);
		});

		it('blocks Save with an inline error on invalid fixed values and switches back to Advanced from General', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const [, daysRow] = await screen.findAllByTestId('mcp-tool-dialog-input-row');

			await userEvent.click(within(daysRow).getByTestId('radio-button-fixed'));
			const numberInput = within(daysRow).getByTestId('mcp-tool-dialog-input-fixed-value');
			await userEvent.type(numberInput, 'abc');

			expect(numberInput).toHaveAttribute('aria-invalid', 'true');
			expect(within(daysRow).getByTestId('mcp-tool-dialog-input-fixed-error')).toHaveTextContent(
				'Enter a valid number.',
			);

			// Switch to General and click Save: it blocks saving, switches to Advanced, and focuses the invalid field.
			await userEvent.click(
				within(screen.getByTestId('mcp-tool-dialog-tabs')).getByText('General'),
			);
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));

			expect(api.updateTool).not.toHaveBeenCalled();
			expect(await screen.findByTestId('mcp-tool-dialog-input-fixed-error')).toHaveTextContent(
				'Enter a valid number.',
			);
			expect(screen.getByTestId('mcp-tool-dialog-input-fixed-value')).toHaveFocus();
		});

		it('flags stale non-boolean and non-string fixed values loaded from the server until updated', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.getToolDetail.mockResolvedValue(
				toolDetail({
					inputs: [
						{ name: 'active', type: 'boolean', mode: 'fixed', value: 'yes' },
						{ name: 'region', type: 'string', mode: 'fixed', value: 42 },
					],
				}),
			);
			api.updateTool.mockResolvedValue(tool());
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const [activeRow, regionRow] = await screen.findAllByTestId('mcp-tool-dialog-input-row');

			const activeSwitch = within(activeRow).getByTestId('mcp-tool-dialog-input-fixed-boolean');
			expect(
				within(activeRow).getByTestId('mcp-tool-dialog-input-fixed-boolean-value'),
			).toHaveTextContent('"yes"');
			expect(activeSwitch).toHaveAttribute('aria-invalid', 'true');
			expect(within(activeRow).getByTestId('mcp-tool-dialog-input-fixed-error')).toHaveTextContent(
				'Choose true or false.',
			);

			const regionInput = within(regionRow).getByTestId('mcp-tool-dialog-input-fixed-value');
			expect(regionInput).toHaveAttribute('aria-invalid', 'true');
			expect(within(regionRow).getByTestId('mcp-tool-dialog-input-fixed-error')).toHaveTextContent(
				'Enter a text value.',
			);

			// Clicking Save blocks submission and focuses the first invalid control.
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));
			expect(api.updateTool).not.toHaveBeenCalled();
			expect(activeSwitch).toHaveFocus();

			// Fixing both values clears their errors and saves the valid values.
			await userEvent.click(activeSwitch);
			expect(
				within(activeRow).getByTestId('mcp-tool-dialog-input-fixed-boolean-value'),
			).toHaveTextContent('true');
			expect(
				within(activeRow).queryByTestId('mcp-tool-dialog-input-fixed-error'),
			).not.toBeInTheDocument();

			await userEvent.clear(regionInput);
			await userEvent.type(regionInput, 'eu');
			expect(
				within(regionRow).queryByTestId('mcp-tool-dialog-input-fixed-error'),
			).not.toBeInTheDocument();

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));
			await waitFor(() =>
				expect(api.updateTool).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					{
						inputs: {
							active: { mode: 'fixed', value: true },
							region: { mode: 'fixed', value: 'eu' },
						},
					},
				),
			);
		});

		it('allows saving a tool that already has a null fixed boolean value and labels it as null', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.getToolDetail.mockResolvedValue(
				toolDetail({
					inputs: [
						{ name: 'active', type: 'boolean', mode: 'fixed', value: null },
						{ name: 'region', type: 'string', mode: 'fixed', value: 'eu' },
					],
				}),
			);
			api.updateTool.mockResolvedValue(tool());
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const [activeRow, regionRow] = await screen.findAllByTestId('mcp-tool-dialog-input-row');

			const activeSwitch = within(activeRow).getByTestId('mcp-tool-dialog-input-fixed-boolean');
			expect(
				within(activeRow).getByTestId('mcp-tool-dialog-input-fixed-boolean-value'),
			).toHaveTextContent('null');
			expect(activeSwitch).not.toHaveAttribute('aria-invalid');
			expect(
				within(activeRow).queryByTestId('mcp-tool-dialog-input-fixed-error'),
			).not.toBeInTheDocument();

			const regionInput = within(regionRow).getByTestId('mcp-tool-dialog-input-fixed-value');
			await userEvent.clear(regionInput);
			await userEvent.type(regionInput, 'us');

			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));
			await waitFor(() =>
				expect(api.updateTool).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					tool().id,
					{
						inputs: {
							region: { mode: 'fixed', value: 'us' },
						},
					},
				),
			);
		});

		it('shows fixed inputs as read-only for a project viewer', async () => {
			permissions.canUpdate = false;
			api.getMcpServer.mockResolvedValue(server([tool()]));
			api.getToolDetail.mockResolvedValue(
				toolDetail({
					inputs: [
						{
							name: 'campaign_id',
							type: 'string',
							mode: 'ai',
							description: 'The ID of the campaign.',
							required: true,
						},
						{ name: 'days', type: 'number', mode: 'fixed', value: 30 },
						{ name: 'region', type: 'string', mode: 'fixed', value: '' },
					],
				}),
			);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await openAdvancedTab();
			const rows = await screen.findAllByTestId('mcp-tool-dialog-input-row');

			expect(within(rows[1]).getByTestId('mcp-tool-dialog-input-mode-readonly')).toHaveTextContent(
				'Fixed',
			);
			expect(within(rows[1]).getByTestId('mcp-tool-dialog-input-fixed-readonly')).toHaveTextContent(
				'30',
			);
			expect(within(rows[2]).getByTestId('mcp-tool-dialog-input-fixed-readonly')).toHaveTextContent(
				'Empty',
			);
			expect(screen.queryByTestId('mcp-tool-dialog-input-mode')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-input-fixed-value')).not.toBeInTheDocument();
		});
	});

	describe('a project viewer', () => {
		it('sees the read-only description, inputs, and outputs, without add, edit, or remove controls', async () => {
			permissions.canUpdate = false;
			api.getMcpServer.mockResolvedValue(server([tool()], true, 'Pipeline numbers'));
			const { findByTestId, getByTestId, queryByTestId } = await render();

			expect(await findByTestId('mcp-server-description-readonly')).toHaveTextContent(
				'Pipeline numbers',
			);
			expect(queryByTestId('mcp-server-description-input')).not.toBeInTheDocument();
			expect(queryByTestId('mcp-server-add-workflow')).not.toBeInTheDocument();

			await userEvent.click(getByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('mcp-tool-dialog-title-readonly')).toHaveTextContent(
				'get_campaign_numbers',
			);
			await openAdvancedTab();
			const inputRows = await screen.findAllByTestId('mcp-tool-dialog-input-row');
			expect(inputRows).toHaveLength(2);
			expect(
				within(inputRows[0]).getByTestId('mcp-tool-dialog-input-description-readonly'),
			).toHaveTextContent('The ID of the campaign.');
			expect(
				within(inputRows[0]).getByTestId('mcp-tool-dialog-input-required-readonly'),
			).toHaveTextContent('Required');
			expect(
				within(inputRows[1]).getByTestId('mcp-tool-dialog-input-required-readonly'),
			).toHaveTextContent('Optional');
			expect(screen.queryByTestId('mcp-tool-dialog-input-description')).not.toBeInTheDocument();
			expect(screen.queryByRole('switch')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-input-generate')).not.toBeInTheDocument();
			expect(await screen.findAllByTestId('mcp-tool-dialog-output-row')).toHaveLength(2);
			expect(screen.getByTestId('mcp-tool-dialog-close')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-remove')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-save')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-cancel')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-title-edit')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-name')).not.toBeInTheDocument();
			await userEvent.click(
				within(screen.getByTestId('mcp-tool-dialog-tabs')).getByText('General'),
			);
			expect(screen.queryByTestId('mcp-tool-dialog-description-input')).not.toBeInTheDocument();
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

			// The modal title is the tool name: an inline edit for a builder, plain text for a viewer.
			const input = screen.queryByTestId('mcp-tool-dialog-title-edit')?.querySelector('input');
			if (input) return input.value;
			return screen.queryByTestId('mcp-tool-dialog-title-readonly')?.textContent?.trim() ?? null;
		}

		it.each([
			['?expand=beta_tool', 'beta_tool'],
			['?tool=alpha_tool', 'alpha_tool'],
			['?tool=alpha_tool&expand=beta_tool', 'alpha_tool'],
			['?skill=alpha_tool', null],
			['?tool=&expand=beta_tool', 'beta_tool'],
			['?tool=unknown_tool', null],
			['', null],
		])('%j opens %j', async (query, expected) => {
			expect(await openedAt(`/${query}`)).toBe(expected);
		});
	});

	describe('skills', () => {
		const brandVoice = tool({
			id: '0190a8d6-4a2e-7000-8000-0000000000b1',
			kind: 'skill',
			targetId: 'skill-1',
			toolName: 'Brand voice',
			description: 'Write in our voice',
			position: 1,
		});
		const gone = tool({
			id: '0190a8d6-4a2e-7000-8000-0000000000b2',
			kind: 'skill',
			targetId: 'skill-2',
			toolName: 'Old rules',
			description: '',
			position: 2,
			brokenReason: 'deleted',
		});

		function skillDetail(): McpServerToolDetailResponse {
			return {
				...brandVoice,
				sourceName: 'Brand voice',
				inputs: [],
				outputs: null,
				skill: {
					skillId: 'skill-1',
					name: 'Brand voice',
					description: 'Write in our voice',
					instructions: 'Use short sentences.',
					scope: 'project',
					files: ['references/tone.md'],
				},
			};
		}

		const skillCandidates: McpServerSkillCandidate[] = [
			{
				skillId: 'skill-3',
				name: 'Accessibility check',
				description: 'Check a page',
				scope: 'instance',
				reason: null,
			},
			{
				skillId: 'skill-1',
				name: 'Brand voice',
				description: 'Write in our voice',
				scope: 'project',
				reason: 'already_added',
			},
		];

		it('shows the skills of the server as chips, apart from the workflow tools', async () => {
			api.getMcpServer.mockResolvedValue(server([tool(), brandVoice, gone]));
			const { findByTestId } = await render();

			const skillsRow = await findByTestId('mcp-server-row-skills');
			expect(skillsRow).toHaveTextContent('Brand voice');
			expect(skillsRow).toHaveTextContent('Old rules');
			expect(skillsRow).not.toHaveTextContent('get_campaign_numbers');
			const workflowsRow = await findByTestId('mcp-server-row-workflows');
			expect(workflowsRow).toHaveTextContent('get_campaign_numbers');
			expect(workflowsRow).not.toHaveTextContent('Brand voice');
		});

		describe('with the skill editor of the shell', () => {
			const skillViewer = { open: vi.fn<SkillViewer['open']>() };

			beforeEach(() => {
				skillViewer.open.mockReset();
				capabilityRegistry.provide(capabilities.skillViewer, skillViewer);
			});

			it('opens a skill in the shared skill editor and not in the dialog', async () => {
				skillViewer.open.mockResolvedValue(true);
				api.getMcpServer.mockResolvedValue(server([brandVoice]));
				const { findByTestId, queryByTestId } = await render();

				const row = await findByTestId('mcp-server-row-skills');
				await userEvent.click(within(row).getByText('Brand voice'));

				await waitFor(() => expect(skillViewer.open).toHaveBeenCalledTimes(1));
				const [options] = skillViewer.open.mock.calls[0];
				expect(options.skillId).toBe('skill-1');
				expect(options.removeLabel).toBe('Remove');
				expect(queryByTestId('mcp-skill-dialog')).not.toBeInTheDocument();
				expect(api.getToolDetail).not.toHaveBeenCalled();
			});

			it('removes the skill from the server when the editor asks for it', async () => {
				skillViewer.open.mockResolvedValue(true);
				api.getMcpServer.mockResolvedValue(server([brandVoice]));
				const { findByTestId } = await render();

				const row = await findByTestId('mcp-server-row-skills');
				await userEvent.click(within(row).getByText('Brand voice'));
				await waitFor(() => expect(skillViewer.open).toHaveBeenCalledTimes(1));
				await skillViewer.open.mock.calls[0][0].onRemove?.();

				expect(api.removeTool).toHaveBeenCalledWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					brandVoice.id,
				);
			});

			it('gives no remove action to a user who cannot change the server', async () => {
				permissions.canUpdate = false;
				skillViewer.open.mockResolvedValue(true);
				api.getMcpServer.mockResolvedValue(server([brandVoice]));
				const { findByTestId } = await render();

				const row = await findByTestId('mcp-server-row-skills');
				await userEvent.click(within(row).getByText('Brand voice'));

				await waitFor(() => expect(skillViewer.open).toHaveBeenCalledTimes(1));
				expect(skillViewer.open.mock.calls[0][0].onRemove).toBeUndefined();
			});

			it('cancels the open when the user leaves the tab before the skill loads', async () => {
				skillViewer.open.mockResolvedValue(true);
				api.getMcpServer.mockResolvedValue(server([brandVoice]));
				const { findByTestId, unmount } = await render();

				const row = await findByTestId('mcp-server-row-skills');
				await userEvent.click(within(row).getByText('Brand voice'));
				await waitFor(() => expect(skillViewer.open).toHaveBeenCalledTimes(1));
				const { signal } = skillViewer.open.mock.calls[0][0];
				expect(signal?.aborted).toBe(false);

				unmount();

				expect(signal?.aborted).toBe(true);
			});

			it('opens the dialog when the editor cannot load the skill', async () => {
				skillViewer.open.mockResolvedValue(false);
				api.getMcpServer.mockResolvedValue(server([brandVoice]));
				api.getToolDetail.mockResolvedValue(skillDetail());
				const { findByTestId } = await render();

				const row = await findByTestId('mcp-server-row-skills');
				await userEvent.click(within(row).getByText('Brand voice'));

				expect(await findByTestId('mcp-skill-dialog')).toBeInTheDocument();
			});

			it('opens a broken skill in the dialog, so the user can remove it', async () => {
				api.getMcpServer.mockResolvedValue(server([gone]));
				const { findByTestId } = await render();

				const row = await findByTestId('mcp-server-row-skills');
				await userEvent.click(within(row).getByText('Old rules'));

				expect(await findByTestId('mcp-skill-dialog')).toBeInTheDocument();
				expect(skillViewer.open).not.toHaveBeenCalled();
			});
		});

		it('opens the read-only dialog of a skill with its text, files, and a link to the skill', async () => {
			api.getMcpServer.mockResolvedValue(server([brandVoice]));
			api.getToolDetail.mockResolvedValue(skillDetail());
			const { findByTestId } = await render();

			const row = await findByTestId('mcp-server-row-skills');
			await userEvent.click(within(row).getByText('Brand voice'));

			const dialog = await findByTestId('mcp-skill-dialog');
			expect(await within(dialog).findByTestId('mcp-skill-dialog-description')).toHaveTextContent(
				'Write in our voice',
			);
			expect(within(dialog).getByTestId('mcp-skill-dialog-instructions')).toHaveTextContent(
				'Use short sentences.',
			);
			expect(within(dialog).getByTestId('mcp-skill-dialog-files')).toHaveTextContent(
				'references/tone.md',
			);
			expect(api.getToolDetail).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				brandVoice.id,
			);

			const link = within(dialog).getByTestId('mcp-skill-dialog-open');
			expect(link.tagName).toBe('A');
			expect(link).toHaveAttribute('href', '/settings/skills?skillId=skill-1');
			expect(link).toHaveAttribute('target', '_blank');
		});

		it('hides the Skills group while skills are off', async () => {
			settings.isSkillsEnabled = false;
			api.getMcpServer.mockResolvedValue(server([tool(), brandVoice]));
			const { findByTestId, queryByTestId } = await render();

			await findByTestId('mcp-server-capabilities-panel');
			expect(queryByTestId('mcp-server-row-skills')).not.toBeInTheDocument();
		});

		it('shows the new name and description of a skill after a reload', async () => {
			const renamed = { ...brandVoice, toolName: 'Brand tone', description: 'Write in our tone' };
			api.getMcpServer
				.mockResolvedValueOnce(server([brandVoice]))
				.mockResolvedValue(server([renamed]));
			const { findByTestId, rerender } = await render({ props: { refreshKey: 0 } });
			const row = await findByTestId('mcp-server-row-skills');
			expect(row).toHaveTextContent('Brand voice');

			// A skill edit does not change `updatedAt` of the server row.
			await rerender({ refreshKey: 1 });

			await waitFor(() => expect(row).toHaveTextContent('Brand tone'));
		});

		it('turns off Close in the skill dialog while the skill is removed', async () => {
			api.getMcpServer.mockResolvedValue(server([brandVoice]));
			api.getToolDetail.mockResolvedValue(skillDetail());
			api.removeTool.mockReturnValue(new Promise(() => {}));
			const { findByTestId } = await render();

			const row = await findByTestId('mcp-server-row-skills');
			await userEvent.click(within(row).getByText('Brand voice'));
			const dialog = await findByTestId('mcp-skill-dialog');
			await userEvent.click(within(dialog).getByTestId('mcp-skill-dialog-remove'));

			await waitFor(() =>
				expect(within(dialog).getByTestId('mcp-skill-dialog-close')).toBeDisabled(),
			);
		});

		it('shows the reason for a deleted skill and no link to it', async () => {
			api.getMcpServer.mockResolvedValue(server([gone]));
			const { findByTestId } = await render();

			const row = await findByTestId('mcp-server-row-skills');
			await userEvent.click(within(row).getByText('Old rules'));

			const dialog = await findByTestId('mcp-skill-dialog');
			expect(within(dialog).getByTestId('mcp-skill-dialog-broken')).toHaveTextContent(
				'This skill was deleted.',
			);
			expect(within(dialog).queryByTestId('mcp-skill-dialog-open')).not.toBeInTheDocument();
		});

		it('shows the reason when the skill was deleted after the list loaded', async () => {
			api.getMcpServer.mockResolvedValue(server([brandVoice]));
			api.getToolDetail.mockResolvedValue({
				...brandVoice,
				brokenReason: 'deleted',
				sourceName: null,
				inputs: [],
				outputs: null,
			});
			const { findByTestId } = await render();

			const row = await findByTestId('mcp-server-row-skills');
			await userEvent.click(within(row).getByText('Brand voice'));

			const dialog = await findByTestId('mcp-skill-dialog');
			expect(await within(dialog).findByTestId('mcp-skill-dialog-broken')).toHaveTextContent(
				'This skill was deleted.',
			);
			expect(within(dialog).queryByTestId('mcp-skill-dialog-open')).not.toBeInTheDocument();
		});

		it('removes a skill from the dialog', async () => {
			api.getMcpServer.mockResolvedValueOnce(server([brandVoice])).mockResolvedValue(server([]));
			api.getToolDetail.mockResolvedValue(skillDetail());
			api.removeTool.mockResolvedValue(undefined);
			const { findByTestId } = await render();

			const row = await findByTestId('mcp-server-row-skills');
			await userEvent.click(within(row).getByText('Brand voice'));
			const dialog = await findByTestId('mcp-skill-dialog');
			await userEvent.click(within(dialog).getByTestId('mcp-skill-dialog-remove'));

			await waitFor(() =>
				expect(api.removeTool).toHaveBeenCalledWith(
					expect.anything(),
					PROJECT_ID,
					SERVER_ID,
					brandVoice.id,
				),
			);
			await waitFor(() =>
				expect(toast.showMessage).toHaveBeenCalledWith(
					expect.objectContaining({ title: 'Skill removed' }),
				),
			);
		});

		it('opens the skill modal of the shell for the project, with the skills of the server', async () => {
			api.getMcpServer.mockResolvedValue(server([brandVoice]));
			api.listSkillCandidates.mockResolvedValue({ candidates: skillCandidates, more: false });
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-server-add-skill'));

			expect(skillPicker.open).toHaveBeenCalledTimes(1);
			const [options] = skillPicker.open.mock.calls[0];
			expect(options).toMatchObject({ target: 'mcp_server', projectId: PROJECT_ID });
			expect(options.getAttachedSkills()).toEqual([{ id: 'skill-1', name: 'Brand voice' }]);
			expect(await options.listSkills()).toEqual([
				{
					id: 'skill-3',
					name: skillCandidates[0].name,
					description: skillCandidates[0].description,
					scope: skillCandidates[0].scope,
				},
				{
					id: 'skill-1',
					name: skillCandidates[1].name,
					description: skillCandidates[1].description,
					scope: skillCandidates[1].scope,
				},
			]);
			expect(api.listSkillCandidates).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
			);
		});

		it('adds a skill that the modal picks or creates, and shows it without a reload', async () => {
			api.getMcpServer.mockResolvedValue(server([brandVoice]));
			api.addSkills.mockResolvedValue([
				tool({
					id: '0190a8d6-4a2e-7000-8000-0000000000b3',
					kind: 'skill',
					targetId: 'skill-3',
					toolName: 'Accessibility check',
				}),
			]);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-server-add-skill'));
			const [options] = skillPicker.open.mock.calls[0];
			await options.onAttach('skill-3');

			expect(api.addSkills).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, [
				'skill-3',
			]);
			const row = await findByTestId('mcp-server-row-skills');
			await waitFor(() => expect(row).toHaveTextContent('Accessibility check'));
			expect(options.getAttachedSkills()).toEqual([
				{ id: 'skill-1', name: 'Brand voice' },
				{ id: 'skill-3', name: 'Accessibility check' },
			]);
			// The first load, and the read of the pencils after the save. The chip comes from the add.
			await waitFor(() => expect(api.getMcpServer).toHaveBeenCalledTimes(2));
		});

		it('shows an error and keeps the skills when the server refuses a skill', async () => {
			api.getMcpServer.mockResolvedValue(server([brandVoice]));
			const refused = new Error('The skill belongs to another project.');
			api.addSkills.mockRejectedValue(refused);
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-server-add-skill'));
			const [options] = skillPicker.open.mock.calls[0];
			await expect(options.onAttach('skill-3')).resolves.toBeUndefined();

			expect(toast.showError).toHaveBeenCalledWith(refused, 'Could not add the skill');
			expect(options.getAttachedSkills()).toEqual([{ id: 'skill-1', name: 'Brand voice' }]);
		});

		it('hides "Add skill" for a project viewer', async () => {
			permissions.canUpdate = false;
			api.getMcpServer.mockResolvedValue(server([brandVoice]));
			const { findByTestId, queryByTestId } = await render();

			await findByTestId('mcp-server-row-skills');
			expect(queryByTestId('mcp-server-add-skill')).not.toBeInTheDocument();
		});

		it.each([
			['?skill=Brand%20voice', 'Brand voice'],
			['?skill=Unknown', null],
			['?tool=Brand%20voice', null],
		])('the deep link %j opens the skill dialog of %j', async (query, expected) => {
			api.getMcpServer.mockResolvedValue(server([tool(), brandVoice]));
			api.getToolDetail.mockResolvedValue(skillDetail());
			const { findByTestId } = await render({ path: `/${query}` });
			await findByTestId('mcp-server-row-skills');
			await flushPromisesAndTicks();

			const dialog = screen.queryByTestId('mcp-skill-dialog');
			const title = dialog?.querySelector('h2')?.textContent?.trim() ?? null;
			expect(title).toBe(expected);
		});
	});

	describe('node tools', () => {
		type INodeTypeDescription = ReturnType<TypeDescriptions['nodeTypes']>[number];
		const nodeTool = tool({
			id: '0190a8d6-4a2e-7000-8000-0000000000b1',
			kind: 'node',
			targetId: null,
			toolName: 'send_a_message',
			nodeName: 'Send a message',
		});
		const node = {
			name: 'Send a message',
			nodeType: 'n8n-nodes-base.slackTool',
			nodeTypeVersion: 2.3,
			nodeParameters: {},
		};

		it('shows the icon of the node type on the chip of a node tool', async () => {
			componentRegistry.register(
				'node-type-icon',
				defineComponent({
					props: ['nodeType'],
					template: '<span data-test-id="node-type-icon-stub">{{ nodeType.name }}</span>',
				}),
			);
			capabilityRegistry.provide(capabilities.typeDescriptions, {
				load: vi.fn(async () => {}),
				nodeTypes: () => [{ name: 'n8n-nodes-base.slackTool' } as INodeTypeDescription],
				toolNodeTypes: async () => [],
				credentialTypeDisplayName: () => undefined,
			});
			api.getMcpServer.mockResolvedValue(
				server([{ ...nodeTool, nodeType: 'n8n-nodes-base.slackTool' }]),
			);
			const { findByTestId } = await render();

			const row = await findByTestId('mcp-server-row-tools');

			expect(within(row).getByTestId('node-type-icon-stub')).toHaveTextContent(
				'n8n-nodes-base.slackTool',
			);
		});

		it('shows the chip of a node tool when the node types fail to load', async () => {
			let loads = 0;
			const load = async () => {
				loads += 1;
				throw new Error('offline');
			};
			capabilityRegistry.provide(capabilities.typeDescriptions, {
				load,
				nodeTypes: () => [],
				toolNodeTypes: async () => [],
				credentialTypeDisplayName: () => undefined,
			});
			api.getMcpServer.mockResolvedValue(
				server([{ ...nodeTool, nodeType: 'n8n-nodes-base.slackTool' }]),
			);
			const { findByTestId } = await render();

			const row = await findByTestId('mcp-server-row-tools');
			await waitFor(() => expect(loads).toBe(1));

			expect(within(row).getByTestId('mcp-tool-chip')).toHaveTextContent('send_a_message');
		});

		it.each([
			['a click on its chip', '/'],
			['a deep link', '/?tool=send_a_message'],
		])('opens the agent node modal after %s', async (_case, path) => {
			api.getMcpServer.mockResolvedValue(server([tool(), nodeTool]));
			api.getToolDetail.mockResolvedValue({
				...nodeTool,
				sourceName: null,
				inputs: [],
				outputs: null,
				node,
			});
			const { findByTestId } = await render({ path });

			const row = await findByTestId('mcp-server-row-tools');
			if (path === '/') await fireEvent.click(within(row).getByTestId('mcp-tool-chip'));

			await waitFor(() =>
				expect(screen.getByTestId('agent-modal-title')).toHaveTextContent('Send a message'),
			);
			expect(api.getToolDetail).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				nodeTool.id,
			);
			expect(screen.queryByTestId('mcp-tool-dialog-title-edit')).not.toBeInTheDocument();
		});
	});

	it('shows the "+ Add" action for Workflows in Capabilities for an empty server', async () => {
		api.getMcpServer.mockResolvedValue(server([]));
		const { findByTestId } = await render();

		const capabilities = await findByTestId('mcp-server-capabilities-panel');
		const addButton = within(capabilities).getByTestId('mcp-server-add-workflow');
		expect(addButton).toHaveTextContent(/^Add$/);
		expect(addButton).toHaveAttribute('aria-label', 'Add workflow');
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
			).toHaveTextContent(/^Add$/);

			await userEvent.click(getByTestId('mcp-server-build-with-assistant-button'));

			expect(emitted('build-with-assistant')).toHaveLength(1);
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

		it('invalidates a pending tool detail request on refresh and refetches fresh detail', async () => {
			const staleDetail = deferred<McpServerToolDetailResponse>();
			const freshDetail = deferred<McpServerToolDetailResponse>();
			api.getMcpServer.mockResolvedValueOnce(server([tool({ brokenReason: 'not_published' })]));
			api.getToolDetail
				.mockReturnValueOnce(staleDetail.promise)
				.mockReturnValueOnce(freshDetail.promise);

			const { findByTestId, rerender } = await render({ props: { refreshKey: 0 } });
			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await screen.findByTestId('mcp-tool-dialog');

			api.getMcpServer.mockResolvedValueOnce(server([tool({ brokenReason: null })]));
			await rerender({ refreshKey: 1 });

			await waitFor(() => expect(api.getToolDetail).toHaveBeenCalledTimes(2));

			// A late pre-refresh response must not populate stale fields or restore brokenReason.
			staleDetail.resolve(
				toolDetail({
					brokenReason: 'not_published',
					inputs: [
						{ name: 'stale_input', type: 'string', mode: 'ai', description: '', required: false },
					],
					outputs: [{ name: 'stale_output', type: 'string' }],
				}),
			);
			await staleDetail.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(screen.queryByTestId('mcp-tool-dialog-broken-callout')).not.toBeInTheDocument();
			await openAdvancedTab();
			expect(screen.queryByText('stale_input')).not.toBeInTheDocument();

			freshDetail.resolve(
				toolDetail({
					brokenReason: null,
					inputs: [
						{ name: 'fresh_input', type: 'number', mode: 'ai', description: '', required: false },
					],
					outputs: [{ name: 'fresh_output', type: 'boolean' }],
				}),
			);

			expect(await screen.findByText('fresh_input')).toBeInTheDocument();
			expect(await screen.findByText('fresh_output')).toBeInTheDocument();
		});

		it('closes the open tool modal and ignores a late detail response when refresh removes the tool', async () => {
			const staleDetail = deferred<McpServerToolDetailResponse>();
			api.getMcpServer.mockResolvedValueOnce(server([tool()]));
			api.getToolDetail.mockReturnValueOnce(staleDetail.promise);

			const { findByTestId, rerender } = await render({ props: { refreshKey: 0 } });
			await userEvent.click(await findByTestId('mcp-tool-chip'));
			await screen.findByTestId('mcp-tool-dialog');

			api.getMcpServer.mockResolvedValueOnce(server([]));
			await rerender({ refreshKey: 1 });

			await waitFor(() => expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument());

			staleDetail.resolve(
				toolDetail({
					inputs: [
						{ name: 'stale_input', type: 'string', mode: 'ai', description: '', required: false },
					],
				}),
			);
			await staleDetail.promise;
			await new Promise((resolve) => setTimeout(resolve));

			expect(screen.queryByTestId('mcp-tool-dialog')).not.toBeInTheDocument();
			expect(api.getToolDetail).toHaveBeenCalledTimes(1);
		});
	});

	describe('agents', () => {
		const agentTool = tool({
			id: '0190a8d6-4a2e-7000-8000-0000000000b1',
			kind: 'agent',
			targetId: 'agent-1',
			toolName: 'write_post',
			description: 'Writes a post.',
		});
		const agentCandidates: McpServerAgentToolCandidate[] = [
			{
				agentId: 'agent-2',
				name: 'Copywriter',
				description: 'Writes posts.',
				personalisation: null,
				reason: null,
			},
			{
				agentId: 'agent-3',
				name: 'Draft agent',
				description: null,
				personalisation: null,
				reason: 'not_published',
			},
			{
				agentId: 'agent-4',
				name: 'Approver',
				description: null,
				personalisation: null,
				reason: 'needs_approval',
			},
			{
				agentId: 'agent-1',
				name: 'Writer',
				description: null,
				personalisation: null,
				reason: 'already_added',
			},
		];

		async function openAgentPicker(serverTools: McpServerToolResponse[] = []) {
			api.getMcpServer.mockResolvedValue(server(serverTools));
			api.listAgentToolCandidates.mockResolvedValue(agentCandidates);
			const result = await render();
			await userEvent.click(await result.findByTestId('mcp-server-add-agent'));
			await result.findByTestId('tools-connection-modal');
			return result;
		}

		it('shows the agent tools in the n8n Agents row, and hides "Add agent" without the agent permissions', async () => {
			permissions.canAddAgents = false;
			api.getMcpServer.mockResolvedValue(server([tool(), agentTool]));
			const { findByTestId, queryByTestId } = await render();

			const row = await findByTestId('mcp-server-row-agents');
			expect(row).toHaveTextContent('n8n Agents');
			expect(within(row).getByTestId('mcp-tool-chip')).toHaveTextContent('write_post');
			expect(queryByTestId('mcp-server-add-agent')).not.toBeInTheDocument();
		});

		it('hides "Add agent" when agents are turned off on the instance', async () => {
			settings.isAgentsEnabled = false;
			api.getMcpServer.mockResolvedValue(server([]));
			const { findByTestId, queryByTestId } = await render();

			expect(await findByTestId('mcp-server-empty-agents')).toHaveTextContent('No agents yet.');
			expect(queryByTestId('mcp-server-add-agent')).not.toBeInTheDocument();
		});

		it('lists the agents with Set up, the hints of agents that are not ready, and an added agent', async () => {
			const { findAllByTestId } = await openAgentPicker();

			const rows = await findAllByTestId('tools-connection-row');
			const rowFor = (name: string) => rows.find((row) => row.textContent?.includes(name))!;

			expect(
				within(rowFor('Copywriter')).getByTestId('tools-connection-row-connect'),
			).toHaveTextContent('Set up');
			const draftRow = rowFor('Draft agent');
			expect(within(draftRow).getByTestId('tools-connection-row-description')).toHaveTextContent(
				'Not published',
			);
			expect(within(draftRow).getByTestId('tools-connection-row-connect')).toBeInTheDocument();
			const approverRow = rowFor('Approver');
			expect(within(approverRow).getByTestId('tools-connection-row-description')).toHaveTextContent(
				'Uses a tool that requires approval',
			);
			expect(within(approverRow).getByTestId('tools-connection-row-connect')).toHaveTextContent(
				'Set up',
			);
			expect(
				within(rowFor('Writer')).getByTestId('tools-connection-row-connected'),
			).toHaveTextContent('Already added');
		});

		it('names the reserved skill tool names with their own error', async () => {
			api.draftAgentTool.mockResolvedValue({
				status: 'drafted',
				toolName: 'draft_post',
				description: 'Drafts a post.',
			});
			const { findAllByTestId, findByTestId } = await openAgentPicker();

			const rows = await findAllByTestId('tools-connection-row');
			const draftRow = rows.find((row) => row.textContent?.includes('Draft agent'))!;
			await userEvent.click(within(draftRow).getByTestId('tools-connection-row-connect'));
			const nameInput = await findByTestId('mcp-agent-add-name-input');
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, 'list_skills');

			expect(screen.getByTestId('mcp-agent-add-name-error')).toHaveTextContent(
				'The server uses this name to give its skills or files to AI clients. Use another name.',
			);
		});

		it('sets up an unpublished agent with the warning, drafts the text, and adds the tool', async () => {
			api.draftAgentTool.mockResolvedValue({
				status: 'drafted',
				toolName: 'draft_post',
				description: 'Drafts a post.',
			});
			api.addAgentTool.mockResolvedValue(
				tool({
					id: '0190a8d6-4a2e-7000-8000-0000000000b2',
					kind: 'agent',
					targetId: 'agent-3',
					toolName: 'draft_post',
					brokenReason: 'not_published',
				}),
			);
			const { findAllByTestId, findByTestId, getByTestId } = await openAgentPicker();

			const rows = await findAllByTestId('tools-connection-row');
			const draftRow = rows.find((row) => row.textContent?.includes('Draft agent'))!;
			await userEvent.click(within(draftRow).getByTestId('tools-connection-row-connect'));

			expect(await findByTestId('mcp-agent-add-warning-callout')).toHaveTextContent(
				'The agent is not published.',
			);
			expect(api.draftAgentTool).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				agentId: 'agent-3',
			});
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER,
				{ server_id: SERVER_ID, tool_kind: 'agent', method: 'setup' },
			);
			expect(await findByTestId('mcp-agent-add-name-input')).toHaveValue('draft_post');

			await userEvent.click(getByTestId('mcp-agent-add-confirm'));

			expect(api.addAgentTool).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				agentId: 'agent-3',
				toolName: 'draft_post',
				description: 'Drafts a post.',
				draftSource: 'ai',
			});
			const row = await findByTestId('mcp-server-row-agents');
			await waitFor(() =>
				expect(within(row).getByTestId('mcp-tool-chip')).toHaveTextContent('draft_post'),
			);
		});

		it('sets up an agent that needs an approval with the warning', async () => {
			const { findAllByTestId, findByTestId } = await openAgentPicker();

			const rows = await findAllByTestId('tools-connection-row');
			const approverRow = rows.find((row) => row.textContent?.includes('Approver'))!;
			await userEvent.click(within(approverRow).getByTestId('tools-connection-row-connect'));

			expect(await findByTestId('mcp-agent-add-warning-callout')).toHaveTextContent(
				'A tool of the agent requires approval',
			);
			expect(await findByTestId('mcp-agent-add-confirm')).toBeEnabled();
		});

		it('opens a new agent in the builder', async () => {
			const { findByTestId, router } = await openAgentPicker();
			const push = vi.spyOn(router, 'push');

			await userEvent.click(await findByTestId('mcp-agent-picker-create'));

			await waitFor(() =>
				expect(screen.queryByTestId('tools-connection-modal')).not.toBeInTheDocument(),
			);
			const agentId = router.currentRoute.value.params.agentId;
			expect(router.currentRoute.value.name).toBe(AGENT_BUILDER_VIEW);
			expect(router.currentRoute.value.params.projectId).toBe(PROJECT_ID);
			expect(agentId).toHaveLength(16);
			expect(push).toHaveBeenCalledWith(
				expect.objectContaining({ state: { instanceAiPendingAgentId: agentId } }),
			);
		});

		it('lists a new agent when the tab is visible again', async () => {
			const { findAllByTestId } = await openAgentPicker();

			api.listAgentToolCandidates.mockResolvedValue([
				...agentCandidates,
				{
					agentId: 'agent-5',
					name: 'New agent',
					description: null,
					personalisation: null,
					reason: 'not_published',
				},
			]);
			await fireEvent(document, new Event('visibilitychange'));

			await waitFor(async () =>
				expect(
					(await findAllByTestId('tools-connection-row')).some((row) =>
						row.textContent?.includes('New agent'),
					),
				).toBe(true),
			);
		});

		it('shows the agent link in the header and "When to use this agent", without tabs', async () => {
			api.getMcpServer.mockResolvedValue(server([agentTool]));
			const { findByTestId } = await render({ path: '/?tool=write_post' });
			await findByTestId('mcp-server-row-agents');

			expect(await screen.findByTestId('mcp-tool-dialog-open-agent')).toHaveAttribute(
				'href',
				'/projects/project-1/agents/agent-1',
			);
			expect(screen.getByTestId('mcp-tool-dialog-body')).toHaveTextContent(
				'When to use this agent',
			);
			expect(screen.getByTestId('mcp-tool-dialog-body')).not.toHaveTextContent(
				'AI clients read this to decide when to call the tool.',
			);
			expect(screen.queryByTestId('mcp-tool-dialog-tabs')).not.toBeInTheDocument();
		});

		it('opens the tool of an added workflow from the add list', async () => {
			api.getMcpServer.mockResolvedValue(server([tool()]));
			const { findByTestId, findAllByTestId } = await render();
			await userEvent.click(await findByTestId('mcp-server-add-workflow'));

			const rows = await findAllByTestId('tools-connection-row');
			const addedRow = rows.find((row) => row.textContent?.includes('Old one'))!;
			await userEvent.click(within(addedRow).getByTestId('tools-connection-row-main'));

			expect(await screen.findByTestId('mcp-tool-dialog-title-edit')).toBeInTheDocument();
			expect(screen.queryByTestId('tools-connection-modal')).not.toBeInTheDocument();
		});

		it('opens the tool of an added agent from the add list', async () => {
			const { findAllByTestId } = await openAgentPicker([agentTool]);

			const rows = await findAllByTestId('tools-connection-row');
			const addedRow = rows.find((row) => row.textContent?.includes('Writer'))!;
			await userEvent.click(within(addedRow).getByTestId('tools-connection-row-main'));

			expect(await screen.findByTestId('mcp-tool-dialog-open-agent')).toBeInTheDocument();
			expect(screen.queryByTestId('tools-connection-modal')).not.toBeInTheDocument();

			expect(screen.getByTestId('mcp-tool-dialog-cancel')).toHaveTextContent('Cancel');
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-back'));

			expect(await screen.findByTestId('tools-connection-modal')).toBeInTheDocument();
			await waitFor(() =>
				expect(screen.queryByTestId('mcp-tool-dialog-open-agent')).not.toBeInTheDocument(),
			);
		});

		it('shows no Back when the tool opens from its chip', async () => {
			api.getMcpServer.mockResolvedValue(server([agentTool]));
			const { findByTestId } = await render();

			const row = await findByTestId('mcp-server-row-agents');
			await userEvent.click(within(row).getByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('mcp-tool-dialog-cancel')).toHaveTextContent('Cancel');
			expect(screen.queryByTestId('mcp-tool-dialog-back')).not.toBeInTheDocument();
		});

		it('hides Generate on an agent tool without the agent permissions', async () => {
			permissions.canAddAgents = false;
			api.getMcpServer.mockResolvedValue(server([agentTool]));
			const { findByTestId } = await render({ path: '/?tool=write_post' });
			await findByTestId('mcp-server-row-agents');

			expect(await screen.findByTestId('mcp-tool-dialog-description-input')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-description')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-tool-dialog-generate-name')).not.toBeInTheDocument();
		});

		it('shows the agent copy of a broken reason on the chip and in the modal', async () => {
			const broken = { ...agentTool, brokenReason: 'not_published' as const };
			api.getMcpServer.mockResolvedValue(server([broken]));
			api.getToolDetail.mockResolvedValue({
				...broken,
				sourceName: 'Writer',
				inputs: [],
				outputs: null,
			});
			const { findByTestId } = await render();

			await userEvent.click(await findByTestId('mcp-tool-chip'));

			expect(await screen.findByTestId('mcp-tool-dialog-broken-callout')).toHaveTextContent(
				'The agent is not published. It works on the test URL. Publish it before you publish the server.',
			);
		});
	});
});
