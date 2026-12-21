import type {
	McpServerChangeset,
	McpServerPublishBlocker,
	McpServerResponse,
} from '@n8n/api-types';
import { AGENT_BUILDER_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { ResponseError } from '@n8n/rest-api-client';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { createMemoryHistory, createRouter } from 'vue-router';

import McpServerPublishDialog from './McpServerPublishDialog.vue';

const api = vi.hoisted(() => ({
	getMcpServer: vi.fn(),
	getMcpServerChangeset: vi.fn(),
	publishMcpServer: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const DRAFT_VERSION_ID = '0198a7a4-0000-7000-8000-00000000d1af';
const NEW_DRAFT_VERSION_ID = '0198a7a4-0000-7000-8000-00000000d2b0';

function changeset(overrides: Partial<McpServerChangeset> = {}): McpServerChangeset {
	return {
		draftVersionId: DRAFT_VERSION_ID,
		publishedVersionNumber: 2,
		name: { published: 'Marketing tools', draft: 'Marketing tools' },
		slug: { published: 'marketing-tools', draft: 'marketing-tools' },
		description: { published: '', draft: '' },
		capabilities: [
			{
				key: '0190a8d6-4a2e-7000-8000-0000000000a1',
				kind: 'workflow',
				name: 'post_to_slack',
				previousName: null,
				change: 'added',
			},
			{
				key: '0190a8d6-4a2e-7000-8000-0000000000a2',
				kind: 'agent',
				name: 'brand_voice',
				previousName: null,
				change: 'added',
			},
		],
		blockers: [],
		...overrides,
	};
}

const workflowBlocker: McpServerPublishBlocker = {
	toolKey: '0190a8d6-4a2e-7000-8000-0000000000a1',
	toolName: 'post_to_slack',
	kind: 'workflow',
	targetId: 'wf-1',
	targetName: 'Post to Slack',
	reason: 'not_published',
	brokenReason: 'not_published',
};
const agentBlocker: McpServerPublishBlocker = {
	toolKey: '0190a8d6-4a2e-7000-8000-0000000000a2',
	toolName: 'brand_voice',
	kind: 'agent',
	targetId: 'agent-1',
	targetName: 'Brand voice',
	reason: 'cannot_be_called',
	brokenReason: 'needs_approval',
};

const published: McpServerResponse = {
	id: SERVER_ID,
	projectId: PROJECT_ID,
	project: { name: 'Marketing', type: 'team' },
	name: 'Marketing tools',
	slug: 'marketing-tools',
	publishedSlug: 'marketing-tools',
	description: '',
	draftVersionId: DRAFT_VERSION_ID,
	publishState: {
		status: 'published',
		hasPendingChanges: false,
		publishedVersionNumber: 3,
		draftVersionId: DRAFT_VERSION_ID,
	},
	createdAt: '2026-11-24T10:00:00.000Z',
	updatedAt: '2026-11-24T10:00:00.000Z',
};

const blank = { render: () => null };

const renderComponent = createComponentRenderer(McpServerPublishDialog);

async function render() {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', component: blank },
			{ path: '/workflow/:workflowId', name: VIEWS.WORKFLOW, component: blank },
			{
				path: '/projects/:projectId/agents/:agentId',
				name: AGENT_BUILDER_VIEW,
				component: blank,
			},
		],
	});
	await router.push('/');
	await router.isReady();
	const result = renderComponent({
		props: { open: true, projectId: PROJECT_ID, serverId: SERVER_ID },
		global: { plugins: [router] },
	});
	await screen.findByTestId('mcp-server-publish-dialog');
	return result;
}

const nameInput = () => screen.getByTestId('mcp-server-publish-version-name');
const descriptionInput = () => screen.getByTestId('mcp-server-publish-description');
const submitButton = () => screen.getByTestId('mcp-server-publish-submit');

async function waitForFields(name: string) {
	await waitFor(() => expect(nameInput()).toHaveValue(name));
}

describe('McpServerPublishDialog', () => {
	beforeEach(() => {
		api.getMcpServer.mockResolvedValue({ ...published, tools: [] });
		api.getMcpServerChangeset.mockResolvedValue(changeset());
		api.publishMcpServer.mockResolvedValue(published);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('loads the changes on open and fills in both fields from them', async () => {
		await render();

		await waitForFields('Add post_to_slack and brand_voice');
		expect(api.getMcpServerChangeset).toHaveBeenCalledWith(
			expect.anything(),
			PROJECT_ID,
			SERVER_ID,
		);
		expect(descriptionInput()).toHaveValue('Added: post_to_slack, brand_voice');
	});

	it.each([
		['sourceChanged', 'Source changed', 'Sample data changed'],
		['samplesChanged', 'Sample data changed', 'Source changed'],
	])('identifies %s in the app review', async (flag, expected, absent) => {
		api.getMcpServerChangeset.mockResolvedValue(
			changeset({
				capabilities: [],
				appChanges: [{ id: 'leads', name: 'Lead board', change: 'changed', [flag]: true }],
			}),
		);
		await render();
		expect(await screen.findByText(expected)).toBeVisible();
		expect(screen.queryByText(absent)).not.toBeInTheDocument();
	});

	it('does not publish when tool visibility cannot be verified for the reviewed draft', async () => {
		api.getMcpServerChangeset.mockResolvedValue(
			changeset({ appChanges: [{ id: 'leads', name: 'Leads', change: 'removed' }] }),
		);
		api.getMcpServer.mockResolvedValue({ ...published, draftVersionId: NEW_DRAFT_VERSION_ID });
		await render();
		await waitFor(() => expect(toast.showError).toHaveBeenCalled());
		expect(submitButton()).toBeDisabled();
	});

	it('summarizes and publishes a draft with only app changes', async () => {
		api.getMcpServerChangeset.mockResolvedValue(
			changeset({
				capabilities: [],
				appChanges: [{ id: 'leads', name: 'Lead board', change: 'changed' }],
			}),
		);
		const { emitted } = await render();

		await waitForFields('Change Lead board (app)');
		expect(descriptionInput()).toHaveValue('Changed: Lead board (app)');
		await userEvent.click(submitButton());
		expect(emitted('published')).toEqual([[published]]);
	});

	it('keeps app and tool access changes visible when the version description is cleared', async () => {
		api.getMcpServerChangeset.mockResolvedValue(
			changeset({
				appChanges: [
					{
						id: 'leads',
						name: 'Lead board',
						change: 'changed',
						before: { entry: ['show_leads'], appOnly: ['edit_lead'], shared: [] },
						after: { entry: ['show_leads'], appOnly: [], shared: ['edit_lead'] },
					},
					{
						id: 'sales',
						name: 'Sales',
						change: 'removed',
						before: { entry: ['show_sales'], appOnly: [], shared: [] },
					},
				],
			}),
		);
		await render();
		await waitForFields('Add post_to_slack and brand_voice');
		await userEvent.clear(descriptionInput());
		const dialog = screen.getByRole('dialog');
		expect(dialog).toHaveTextContent('Changed: Lead board');
		expect(dialog).toHaveTextContent('show_leads: Opens app (model and apps)');
		expect(dialog).toHaveTextContent('edit_lead: Apps only → Model and apps');
		expect(dialog).toHaveTextContent('Removed: Sales');
		expect(dialog).toHaveTextContent('show_sales: Opens app (model and apps) → Not linked');
	});

	it('shows who can still call each tool when another app keeps a link', async () => {
		api.getMcpServerChangeset.mockResolvedValue(
			changeset({
				capabilities: [
					{
						key: 'edit',
						kind: 'workflow',
						name: 'edit_lead',
						previousName: 'edit_lead',
						change: 'changed',
					},
					{
						key: 'sales',
						kind: 'workflow',
						name: 'report',
						previousName: 'show_sales',
						change: 'changed',
					},
				],
				appChanges: [
					{
						id: 'sales',
						name: 'Sales',
						change: 'removed',
						before: { entry: ['show_sales'], appOnly: ['edit_lead', 'lookup'], shared: [] },
					},
				],
			}),
		);
		api.getMcpServer.mockResolvedValueOnce({
			draftVersionId: DRAFT_VERSION_ID,
			tools: [
				{ id: 'lookup-id', toolName: 'lookup' },
				{ id: 'edit', toolName: 'edit_lead' },
				{ id: 'sales', toolName: 'report' },
			],
			apps: [{ id: 'leads', entryToolIds: [], sharedToolIds: ['lookup-id'], appOnlyToolIds: [] }],
		});
		await render();
		await waitForFields('Change edit_lead and report');
		const dialog = screen.getByRole('dialog');
		expect(dialog).toHaveTextContent('show_sales: Opens app (model and apps) → Not linked');
		expect(dialog).toHaveTextContent('edit_lead: Apps only → Model only');
		expect(dialog).toHaveTextContent('lookup: Model and apps → Not linked (model and apps)');
	});

	it('moves the focus to the version name when the changes load', async () => {
		let resolveChangeset: (value: McpServerChangeset) => void = () => {};
		api.getMcpServerChangeset.mockReturnValue(
			new Promise<McpServerChangeset>((resolve) => (resolveChangeset = resolve)),
		);
		await render();
		await waitFor(() => expect(screen.getByTestId('mcp-server-publish-dialog')).toBeVisible());
		resolveChangeset(changeset());

		await waitForFields('Add post_to_slack and brand_voice');
		await waitFor(() => expect(nameInput()).toHaveFocus());
	});

	it('fills in both fields again from the changes after an edit', async () => {
		await render();
		await waitForFields('Add post_to_slack and brand_voice');

		await userEvent.clear(nameInput());
		await userEvent.type(nameInput(), 'My name');
		await userEvent.clear(descriptionInput());
		await userEvent.click(screen.getByTestId('mcp-server-publish-fill-in'));

		expect(nameInput()).toHaveValue('Add post_to_slack and brand_voice');
		expect(descriptionInput()).toHaveValue('Added: post_to_slack, brand_voice');
	});

	it('publishes the draft that the dialog showed and closes', async () => {
		const { emitted } = await render();
		await waitForFields('Add post_to_slack and brand_voice');

		await userEvent.clear(nameInput());
		await userEvent.type(nameInput(), 'Slack launch');
		await userEvent.click(submitButton());

		await waitFor(() => expect(emitted('published')).toEqual([[published]]));
		expect(api.publishMcpServer).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
			draftVersionId: DRAFT_VERSION_ID,
			versionName: 'Slack launch',
			description: 'Added: post_to_slack, brand_voice',
		});
		expect(emitted('update:open')).toEqual([[false]]);
	});

	it('sends no description when the field is empty', async () => {
		await render();
		await waitForFields('Add post_to_slack and brand_voice');

		await userEvent.clear(descriptionInput());
		await userEvent.click(submitButton());

		await waitFor(() => expect(api.publishMcpServer).toHaveBeenCalled());
		expect(api.publishMcpServer.mock.calls[0][3]).toEqual({
			draftVersionId: DRAFT_VERSION_ID,
			versionName: 'Add post_to_slack and brand_voice',
		});
	});

	it('keeps Publish disabled while the version name is empty', async () => {
		await render();
		await waitForFields('Add post_to_slack and brand_voice');

		await userEvent.clear(nameInput());

		expect(submitButton()).toBeDisabled();
	});

	it('lists each blocker with a link to its workflow or agent and keeps Publish disabled', async () => {
		api.getMcpServerChangeset.mockResolvedValue(
			changeset({ blockers: [workflowBlocker, agentBlocker] }),
		);
		await render();

		const list = await screen.findByTestId('mcp-server-publish-blockers');
		const rows = within(list).getAllByTestId('mcp-server-publish-blocker');
		expect(rows).toHaveLength(2);
		expect(rows[0]).toHaveTextContent('post_to_slack: Post to Slack is not published');
		expect(within(rows[0]).getByRole('link')).toHaveAttribute('href', '/workflow/wf-1');
		expect(rows[1]).toHaveTextContent('brand_voice: Brand voice cannot be called');
		expect(within(rows[1]).getByRole('link')).toHaveAttribute(
			'href',
			`/projects/${PROJECT_ID}/agents/agent-1`,
		);
		expect(submitButton()).toBeDisabled();
	});

	it('fills in the fields again and says so when the draft moved (409)', async () => {
		const moved = changeset({
			draftVersionId: NEW_DRAFT_VERSION_ID,
			capabilities: [
				{
					key: '0190a8d6-4a2e-7000-8000-0000000000a3',
					kind: 'workflow',
					name: 'get_leads',
					previousName: 'get_leads',
					change: 'removed',
				},
			],
		});
		api.publishMcpServer.mockRejectedValueOnce(
			new ResponseError('Conflict', { httpStatusCode: 409, meta: { changeset: moved } }),
		);
		const { emitted } = await render();
		await waitForFields('Add post_to_slack and brand_voice');

		await userEvent.click(submitButton());

		expect(await screen.findByTestId('mcp-server-publish-draft-moved')).toBeInTheDocument();
		expect(nameInput()).toHaveValue('Remove get_leads');
		expect(descriptionInput()).toHaveValue('Removed: get_leads');
		expect(emitted('published')).toBeUndefined();
		expect(toast.showError).not.toHaveBeenCalled();

		await userEvent.click(submitButton());

		await waitFor(() => expect(emitted('published')).toHaveLength(1));
		expect(api.publishMcpServer.mock.calls[1][3]).toMatchObject({
			draftVersionId: NEW_DRAFT_VERSION_ID,
		});
	});

	it('shows the blockers of a refused publish (422)', async () => {
		api.publishMcpServer.mockRejectedValueOnce(
			new ResponseError('Blocked', {
				httpStatusCode: 422,
				meta: { blockers: [workflowBlocker] },
			}),
		);
		await render();
		await waitForFields('Add post_to_slack and brand_voice');

		await userEvent.click(submitButton());

		const list = await screen.findByTestId('mcp-server-publish-blockers');
		expect(within(list).getAllByTestId('mcp-server-publish-blocker')).toHaveLength(1);
		expect(submitButton()).toBeDisabled();
		expect(toast.showError).not.toHaveBeenCalled();
	});

	it('shows an error toast for another failure and stays open', async () => {
		api.publishMcpServer.mockRejectedValueOnce(new Error('Network error'));
		const { emitted } = await render();
		await waitForFields('Add post_to_slack and brand_voice');

		await userEvent.click(submitButton());

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Could not publish the server',
			),
		);
		expect(emitted('update:open')).toBeUndefined();
	});

	it('shows an error and keeps Publish disabled when the changes do not load', async () => {
		api.getMcpServerChangeset.mockRejectedValue(new Error('Network error'));
		await render();

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(expect.any(Error), 'Could not load the changes'),
		);
		expect(submitButton()).toBeDisabled();
	});
});
