import type { McpServerDetailResponse } from '@n8n/api-types';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import type { Scope } from '@n8n/permissions';
import { ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import { computed, defineComponent } from 'vue';

import {
	MCP_SERVER_CONNECTIONS_VIEW,
	MCP_SERVER_LOGS_VIEW,
	MCP_SERVER_VIEW,
	MCP_SERVERS_LIST_VIEW,
} from '../mcp-servers.constants';
import McpServerView from './McpServerView.vue';

const api = vi.hoisted(() => ({
	getMcpServer: vi.fn(),
	updateMcpServer: vi.fn(),
	deleteMcpServer: vi.fn(),
	listMcpServerConnections: vi.fn(),
	listMcpServerToolCalls: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showMessage: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const copy = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useClipboard', () => ({ useClipboard: () => ({ copy }) }));

const track = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const route = vi.hoisted(() => ({
	name: 'McpServerView',
	params: { projectId: 'project-1', serverId: '0190a8d6-4a2e-7000-8000-000000000001' },
}));
/** The same route, reactive, so a test can move it to another server. */
const liveRoute = vi.hoisted(() => ({ current: undefined as typeof route | undefined }));
const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', async (importOriginal) => {
	const { reactive } = await import('vue');
	liveRoute.current = reactive(route);
	return {
		...(await importOriginal()),
		useRoute: () => liveRoute.current,
		useRouter: () => ({ push, resolve: () => ({ href: '/home/mcp-servers' }) }),
	};
});

const server: McpServerDetailResponse = {
	id: '0190a8d6-4a2e-7000-8000-000000000001',
	projectId: 'project-1',
	project: { name: 'Marketing', type: 'team' },
	name: 'Sales tools',
	slug: 'sales-tools',
	description: 'Pipeline numbers',
	createdAt: '2026-11-24T10:00:00.000Z',
	updatedAt: '2026-11-24T10:00:00.000Z',
	tools: [
		{
			id: '0190a8d6-4a2e-7000-8000-0000000000a1',
			serverId: '0190a8d6-4a2e-7000-8000-000000000001',
			kind: 'workflow',
			targetId: 'wf-1',
			toolName: 'get_pipeline',
			description: 'Returns the pipeline numbers',
			draftSource: 'ai',
			position: 0,
			brokenReason: null,
			createdAt: '2026-11-24T10:00:00.000Z',
			updatedAt: '2026-11-24T10:00:00.000Z',
		},
	],
	toolDraftsAvailable: true,
};

const BUILDER: Scope[] = [
	'mcpServer:read',
	'mcpServer:list',
	'mcpServer:update',
	'mcpServer:delete',
];
const VIEWER: Scope[] = ['mcpServer:read', 'mcpServer:list'];

// The Contents tab loads the tools. Its own test covers it.
const McpServerContentsTabStub = defineComponent({
	props: ['assistantAvailable', 'refreshKey'],
	emits: ['build-with-assistant', 'tools-changed'],
	template: `<div data-test-id="mcp-server-contents" :data-refresh-key="refreshKey">
		<button data-test-id="stub-add-tool" type="button" @click="$emit('tools-changed', 1)" />
		<button
			v-if="assistantAvailable"
			data-test-id="stub-build"
			type="button"
			@click="$emit('build-with-assistant')"
		/>
	</div>`,
});

const renderComponent = createComponentRenderer(McpServerView, {
	global: {
		stubs: {
			McpServerContentsTab: McpServerContentsTabStub,
		},
	},
});

const openServer = vi.fn();

/** The Assistant hand-off capability of the shell. */
function provideAssistant({ available = true } = {}) {
	capabilityRegistry.provide(capabilities.createMcpServerAssistantHandoff, () => ({
		available: computed(() => available),
		openServer,
	}));
}

async function renderPage(
	scopes: Scope[] = BUILDER,
	readOnly = false,
	props: Record<string, unknown> = {},
) {
	capabilityRegistry.provide(capabilities.projectPermissions, {
		scopesFor: () => scopes,
		isReadOnly: () => readOnly,
	});
	const result = renderComponent({ props });
	await screen.findByTestId('mcp-server-name');
	return result;
}

async function openMenuItem(label: string) {
	await userEvent.click(screen.getByTestId('mcp-server-menu').querySelector('button')!);
	await userEvent.click(await screen.findByText(label));
}

describe('McpServerView', () => {
	beforeEach(() => {
		route.name = MCP_SERVER_VIEW;
		route.params.serverId = server.id;
		api.getMcpServer.mockResolvedValue(server);
		api.updateMcpServer.mockImplementation(async (_ctx, _projectId, _serverId, body) => ({
			...server,
			...body,
		}));
		api.deleteMcpServer.mockResolvedValue(undefined);
		api.listMcpServerConnections.mockResolvedValue({ connections: [], blocks: [] });
		api.listMcpServerToolCalls.mockResolvedValue({
			items: [],
			total: 0,
			filters: { tools: [], callers: [] },
		});
	});

	afterEach(() => {
		capabilityRegistry.clear();
		vi.clearAllMocks();
	});

	describe('Assistant', () => {
		it('shows no "Assistant" or "Build with Assistant" when the instance has no Assistant', async () => {
			provideAssistant({ available: false });
			await renderPage();

			expect(screen.queryByTestId('mcp-server-assistant-button')).not.toBeInTheDocument();
			expect(screen.queryByTestId('stub-build')).not.toBeInTheDocument();
		});

		it('shows no "Assistant" or "Build with Assistant" to a project viewer', async () => {
			provideAssistant();
			await renderPage(VIEWER);

			expect(screen.queryByTestId('mcp-server-assistant-button')).not.toBeInTheDocument();
			expect(screen.queryByTestId('stub-build')).not.toBeInTheDocument();
		});

		it('opens the Assistant view with the server when clicking "Assistant"', async () => {
			provideAssistant();
			await renderPage();

			await userEvent.click(screen.getByTestId('mcp-server-assistant-button'));

			expect(openServer).toHaveBeenCalledWith({
				serverId: server.id,
				projectId: 'project-1',
				serverName: 'Sales tools',
			});
		});

		it('opens the Assistant view with a prompt from "Build with Assistant"', async () => {
			provideAssistant();
			await renderPage();

			await userEvent.click(screen.getByTestId('stub-build'));

			expect(openServer).toHaveBeenCalledWith({
				serverId: server.id,
				projectId: 'project-1',
				serverName: 'Sales tools',
				prefill: {
					text: 'Build out the MCP server "Sales tools". It is for [team] to [what they need to do].\n\nAdd the workflows that fit, and give each tool a clear name and description.',
					prefillType: 'mcp_server_build_prompt',
				},
			});
		});
	});

	describe('artifact mode', () => {
		// Another project than the route ever had: the thread route has no project or server.
		const ARTIFACT_PROJECT = 'project-artifact';
		const artifactProps = {
			artifactMode: true,
			artifactProjectId: ARTIFACT_PROJECT,
			artifactServerId: server.id,
		};
		const routeParams = { ...route.params };

		beforeEach(() => {
			route.name = 'InstanceAiThread';
			liveRoute.current!.params = { threadId: 'thread-1' } as unknown as typeof route.params;
			api.getMcpServer.mockResolvedValue({ ...server, projectId: ARTIFACT_PROJECT });
		});

		afterEach(() => {
			liveRoute.current!.params = { ...routeParams };
		});

		/** The scopes apply in the artifact project only. */
		function provideArtifactScopes(scopes: Scope[]) {
			capabilityRegistry.provide(capabilities.projectPermissions, {
				scopesFor: (projectId: string) => (projectId === ARTIFACT_PROJECT ? scopes : []),
				isReadOnly: () => false,
			});
		}

		async function renderArtifact(scopes: Scope[] = BUILDER) {
			provideArtifactScopes(scopes);
			const result = renderComponent({ props: artifactProps });
			await screen.findByTestId('mcp-server-name');
			return result;
		}

		it('loads the server and its connections from the artifact props, not from the route', async () => {
			provideAssistant();
			await renderArtifact();

			expect(api.getMcpServer).toHaveBeenCalledWith(expect.anything(), ARTIFACT_PROJECT, server.id);
			await waitFor(() =>
				expect(api.listMcpServerConnections).toHaveBeenCalledWith(
					expect.anything(),
					ARTIFACT_PROJECT,
					server.id,
				),
			);
		});

		it('offers Delete only with mcpServer:delete in the artifact project', async () => {
			provideAssistant();
			await renderArtifact(['mcpServer:read', 'mcpServer:list', 'mcpServer:update']);

			await userEvent.click(screen.getByTestId('mcp-server-menu').querySelector('button')!);

			expect(await screen.findByText('Rename')).toBeInTheDocument();
			expect(screen.queryByText('Delete')).not.toBeInTheDocument();
		});

		it.each([
			['offers', BUILDER, true],
			['does not offer', VIEWER, false],
		])(
			'%s Block on the Access tab by the scopes in the artifact project',
			async (_, scopes, shown) => {
				const usedAt = '2026-11-24T10:00:00.000Z';
				api.listMcpServerConnections.mockResolvedValue({
					connections: [
						{
							userId: 'user-1',
							firstName: 'Tom',
							lastName: 'Becker',
							email: 'tom@acme.com',
							oauthClientId: 'cursor',
							clientName: 'Cursor',
							firstUsedAt: usedAt,
							lastUsedAt: usedAt,
						},
					],
					blocks: [],
				});
				provideAssistant();
				await renderArtifact(scopes);

				await userEvent.click(await screen.findByText('Access 1'));

				expect(screen.getByTestId('mcp-server-connection-person')).toBeInTheDocument();
				expect(screen.queryByTestId('mcp-server-connection-block') !== null).toBe(shown);
			},
		);

		it('hides breadcrumbs and Assistant hand-off controls', async () => {
			provideAssistant();
			await renderArtifact();

			expect(screen.queryByTestId('mcp-server-breadcrumbs')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-assistant-button')).not.toBeInTheDocument();
			expect(screen.queryByTestId('stub-build')).not.toBeInTheDocument();
		});

		it('switches between Build, Access, and Logs locally without changing the route', async () => {
			provideAssistant();
			await renderArtifact();

			expect(screen.getByTestId('mcp-server-contents')).toBeInTheDocument();
			await userEvent.click(await screen.findByText('Access 0'));

			expect(screen.getByTestId('mcp-server-connections')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-contents')).not.toBeInTheDocument();
			expect(push).not.toHaveBeenCalled();

			await userEvent.click(screen.getByText('Logs'));
			expect(screen.getByTestId('mcp-server-logs')).toBeInTheDocument();
			expect(push).not.toHaveBeenCalled();

			await userEvent.click(screen.getByText('Build'));
			expect(screen.getByTestId('mcp-server-contents')).toBeInTheDocument();
		});

		it('refreshes the server and tools in place when refresh() is called, and emits deleted on 404', async () => {
			provideAssistant();
			provideArtifactScopes(BUILDER);
			const onDeleted = vi.fn();
			const Host = defineComponent({
				components: { McpServerView },
				setup() {
					return { onDeleted };
				},
				template: `<div>
					<McpServerView
						ref="view"
						artifact-mode
						artifact-project-id="${ARTIFACT_PROJECT}"
						artifact-server-id="${server.id}"
						@deleted="onDeleted"
					/>
					<button data-test-id="trigger-refresh" type="button" @click="$refs.view.refresh()" />
				</div>`,
			});
			const renderHost = createComponentRenderer(Host, {
				global: { stubs: { McpServerContentsTab: McpServerContentsTabStub } },
			});
			renderHost();
			await screen.findByTestId('mcp-server-name');
			const initialRefreshKey = screen.getByTestId('mcp-server-contents').dataset.refreshKey;

			api.getMcpServer.mockResolvedValueOnce({ ...server, name: 'Revenue tools' });
			await userEvent.click(screen.getByTestId('trigger-refresh'));

			await waitFor(() =>
				expect(screen.getByTestId('mcp-server-name')).toHaveTextContent('Revenue tools'),
			);
			expect(screen.getByTestId('mcp-server-contents').dataset.refreshKey).not.toBe(
				initialRefreshKey,
			);

			// Failed reload keeps the page in place
			api.getMcpServer.mockRejectedValueOnce(
				new ResponseError('Server error', { httpStatusCode: 500 }),
			);
			await userEvent.click(screen.getByTestId('trigger-refresh'));
			await waitFor(() => expect(api.getMcpServer).toHaveBeenCalledTimes(3));
			expect(screen.getByTestId('mcp-server-name')).toHaveTextContent('Revenue tools');

			// 404 emits deleted instead of routing
			api.getMcpServer.mockRejectedValueOnce(
				new ResponseError('Not found', { httpStatusCode: 404 }),
			);
			await userEvent.click(screen.getByTestId('trigger-refresh'));
			await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(server.id));
			expect(push).not.toHaveBeenCalled();
		});

		it('emits deleted instead of routing when deleting a server', async () => {
			provideAssistant();
			const { emitted } = await renderArtifact();

			await openMenuItem('Delete');
			const dialog = await screen.findByRole('dialog');
			await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

			await waitFor(() => expect(emitted('deleted')).toEqual([[server.id]]));
			expect(push).not.toHaveBeenCalled();
		});

		it('emits the server name after the load and after a rename', async () => {
			provideAssistant();
			const { emitted } = await renderArtifact();
			await waitFor(() => expect(emitted('nameChange')).toEqual([[server.name]]));

			await openMenuItem('Rename');
			const input = await screen.findByTestId('rename-mcp-server-name');
			await userEvent.clear(input);
			await userEvent.type(input, 'Revenue tools');
			await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));

			await waitFor(() =>
				expect(emitted('nameChange')).toEqual([[server.name], ['Revenue tools']]),
			);
		});
	});

	describe('tabs', () => {
		it('shows the tabs "Build", "Access", and "Logs", with "Build" open', async () => {
			await renderPage();

			expect(screen.getByText('Build')).toBeInTheDocument();
			expect(await screen.findByText('Access 0')).toBeInTheDocument();
			expect(screen.getByText('Logs')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-server-contents')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-connections')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-logs')).not.toBeInTheDocument();
		});

		it('opens the logs on their own route', async () => {
			route.name = MCP_SERVER_LOGS_VIEW;
			await renderPage();

			expect(screen.getByTestId('mcp-server-logs')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-contents')).not.toBeInTheDocument();
		});

		it('opens the Connect modal from the empty Access tab', async () => {
			route.name = MCP_SERVER_CONNECTIONS_VIEW;
			await renderPage();

			await userEvent.click(await screen.findByTestId('mcp-server-connections-connect'));

			expect(await screen.findByTestId('mcp-server-connect-modal')).toBeInTheDocument();
		});

		it('counts a row for each person and client, and for a blocked person with no client', async () => {
			const person = { firstName: 'Tom', lastName: 'Becker', email: 'tom@acme.com' };
			const usedAt = '2026-11-24T10:00:00.000Z';
			const connection = {
				...person,
				clientName: 'Cursor',
				firstUsedAt: usedAt,
				lastUsedAt: usedAt,
			};
			api.listMcpServerConnections.mockResolvedValue({
				connections: [
					{ ...connection, userId: 'user-1', oauthClientId: 'cursor' },
					{ ...connection, userId: 'user-1', oauthClientId: 'claude-code' },
				],
				blocks: [
					{ ...person, userId: 'user-1', blockedById: null, blockedAt: usedAt },
					{ ...person, userId: 'user-2', blockedById: null, blockedAt: usedAt },
				],
			});

			await renderPage();

			expect(await screen.findByText('Access 3')).toBeInTheDocument();
		});

		it('opens the connections on their own route', async () => {
			route.name = MCP_SERVER_CONNECTIONS_VIEW;
			await renderPage();

			expect(screen.getByTestId('mcp-server-connections')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-contents')).not.toBeInTheDocument();
		});

		it('changes the route when a tab is selected', async () => {
			await renderPage();

			await userEvent.click(await screen.findByText('Access 0'));

			expect(api.listMcpServerConnections).toHaveBeenCalledTimes(2);
			expect(push).toHaveBeenCalledWith({
				name: MCP_SERVER_CONNECTIONS_VIEW,
				params: route.params,
			});
		});
	});

	describe('header', () => {
		it('shows the name, the URL with "Copy URL", "Share", and the menu, without the description or project label', async () => {
			await renderPage();

			expect(api.getMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', server.id);
			expect(screen.getByTestId('mcp-server-name')).toHaveTextContent('Sales tools');
			expect(screen.getByTestId('mcp-server-url')).toHaveTextContent('/mcp-servers/sales-tools');
			expect(screen.getByTestId('mcp-server-copy-url')).toHaveTextContent('Copy URL');
			expect(screen.getByTestId('mcp-server-share-button')).toHaveTextContent('Share');
			expect(screen.getByTestId('mcp-server-connect-button')).toHaveTextContent('Connect');
			expect(screen.getByTestId('mcp-server-header')).not.toHaveTextContent('Pipeline numbers');
			expect(screen.getByTestId('mcp-server-header')).not.toHaveTextContent('Marketing');
		});

		it('copies the URL from the header "Copy URL" button', async () => {
			await renderPage();

			await userEvent.click(screen.getByTestId('mcp-server-copy-url'));

			expect(copy).toHaveBeenCalledWith('http://localhost:5678/mcp-servers/sales-tools');
		});

		it('copies the share link from the header "Share" button', async () => {
			await renderPage(VIEWER);

			await userEvent.click(screen.getByTestId('mcp-server-share-button'));

			expect(copy).toHaveBeenCalledWith('http://localhost:5678/mcp-share/sales-tools');
			expect(toast.showMessage).toHaveBeenCalledWith({
				type: 'success',
				title: 'Share link copied',
				message: 'Only members of the Marketing project can connect.',
			});
		});

		it('opens the Connect modal with the access note and the client setup', async () => {
			await renderPage();

			await userEvent.click(screen.getByTestId('mcp-server-connect-button'));

			const modal = await screen.findByTestId('mcp-server-connect-modal');
			expect(modal).toHaveTextContent('Connect Sales tools');
			expect(within(modal).getByTestId('mcp-server-connect-who')).toHaveTextContent(
				'Only members of the Marketing project can connect.',
			);
			expect(within(modal).getByTestId('mcp-client-setup')).toBeInTheDocument();
		});

		it('records a copy of the server URL from the Connect modal', async () => {
			const user = userEvent.setup();
			await renderPage();

			await user.click(screen.getByTestId('mcp-server-connect-button'));
			const steps = within(await screen.findByTestId('mcp-server-connect-modal')).getByTestId(
				'mcp-client-setup-steps',
			);
			await user.click(within(steps).getByTestId('mcp-server-copy-field-button'));

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE,
				{ server_id: server.id, client: 'claude-ai', method: 'copy_url', surface: 'connect_modal' },
			);
		});

		it('names no project in the Connect modal of a personal project', async () => {
			api.getMcpServer.mockResolvedValue({
				...server,
				project: { ...server.project, name: 'Maya Lind', type: 'personal' },
			});
			await renderPage();

			await userEvent.click(screen.getByTestId('mcp-server-connect-button'));

			expect(await screen.findByTestId('mcp-server-connect-who')).toHaveTextContent(
				'Only the owner of this personal project can connect.',
			);
		});

		it('turns off "Connect" until the server has a working tool', async () => {
			api.getMcpServer.mockResolvedValue({ ...server, tools: [] });
			await renderPage();

			const connect = screen.getByTestId('mcp-server-connect-button');
			expect(connect).toHaveAttribute('aria-disabled', 'true');
			expect(connect).toHaveAccessibleDescription('Add a tool first');
			await userEvent.click(connect);
			expect(screen.queryByTestId('mcp-server-connect-modal')).not.toBeInTheDocument();
		});

		it('turns off "Share" and "Copy share link" until the server has a working tool', async () => {
			api.getMcpServer.mockResolvedValue({ ...server, tools: [] });
			await renderPage();

			const share = screen.getByTestId('mcp-server-share-button');
			expect(share).toHaveAttribute('aria-disabled', 'true');
			expect(share).toHaveAccessibleDescription('Add a tool first');
			await userEvent.click(share);
			expect(copy).not.toHaveBeenCalled();

			await userEvent.click(screen.getByTestId('mcp-server-menu').querySelector('button')!);
			expect(
				(await screen.findByText('Copy share link')).closest('[data-disabled]'),
			).not.toBeNull();
			expect(copy).not.toHaveBeenCalled();

			await userEvent.keyboard('{Escape}');
			await userEvent.click(screen.getByTestId('stub-add-tool'));

			expect(share).not.toHaveAttribute('aria-disabled');
			expect(share).not.toHaveAttribute('aria-describedby');
		});

		it('keeps "Share" and "Copy share link" off when every tool is broken', async () => {
			api.getMcpServer.mockResolvedValue({
				...server,
				tools: [{ ...server.tools[0], brokenReason: 'moved' }],
			});
			await renderPage();

			const share = screen.getByTestId('mcp-server-share-button');
			expect(share).toHaveAttribute('aria-disabled', 'true');
			await userEvent.click(screen.getByTestId('mcp-server-menu').querySelector('button')!);
			expect(
				(await screen.findByText('Copy share link')).closest('[data-disabled]'),
			).not.toBeNull();
			expect(copy).not.toHaveBeenCalled();
		});

		it('renames the server from the dialog that a double-click on the title opens', async () => {
			await renderPage();

			await userEvent.dblClick(screen.getByTestId('mcp-server-name'));
			const input = await screen.findByTestId('rename-mcp-server-name');
			await waitFor(() => expect(input).toHaveFocus());
			await userEvent.clear(input);
			await userEvent.type(input, 'Revenue tools');
			await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));

			expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', server.id, {
				name: 'Revenue tools',
			});
			await waitFor(() =>
				expect(screen.getByTestId('mcp-server-name')).toHaveTextContent('Revenue tools'),
			);
		});

		it('renames the server from the server menu', async () => {
			await renderPage();

			await openMenuItem('Rename');

			expect(await screen.findByTestId('rename-mcp-server-dialog')).toBeInTheDocument();
		});

		it('deletes the server after the confirmation and goes back to the list', async () => {
			await renderPage();

			await openMenuItem('Delete');
			const dialog = await screen.findByRole('dialog');
			expect(dialog).toHaveTextContent('stays reserved');
			await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

			expect(api.deleteMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', server.id);
			await waitFor(() => expect(push).toHaveBeenCalledWith({ name: MCP_SERVERS_LIST_VIEW }));
			// The toast title starts with a capital letter, so it must not start with the name.
			expect(toast.showMessage).toHaveBeenCalledWith({
				type: 'success',
				title: 'MCP server "Sales tools" deleted',
			});
		});

		it.each([
			[{ name: 'Marketing', type: 'team' }, 'Only members of the Marketing project can connect.'],
			[
				{ name: 'Nathan Doe <nathan@example.com>', type: 'personal' },
				'Only the owner of this personal project can connect.',
			],
		] as const)('copies the URL and says who can connect, for %o', async (project, message) => {
			api.getMcpServer.mockResolvedValue({ ...server, project });
			await renderPage();

			await openMenuItem('Copy server URL');

			await waitFor(() =>
				expect(copy).toHaveBeenCalledWith(expect.stringMatching(/\/mcp-servers\/sales-tools$/)),
			);
			expect(toast.showMessage).toHaveBeenCalledWith({
				type: 'success',
				title: 'URL copied',
				message,
			});
		});

		it('copies the link of the share page from the menu', async () => {
			await renderPage(VIEWER);

			await openMenuItem('Copy share link');

			expect(copy).toHaveBeenCalledWith('http://localhost:5678/mcp-share/sales-tools');
		});

		it('copies the server URL from the menu', async () => {
			await renderPage(VIEWER);

			await openMenuItem('Copy server URL');

			expect(copy).toHaveBeenCalledWith('http://localhost:5678/mcp-servers/sales-tools');
		});

		it('gives a project viewer no rename and no delete', async () => {
			await renderPage(VIEWER);

			await fireEvent.dblClick(screen.getByTestId('mcp-server-name'));
			await userEvent.click(screen.getByTestId('mcp-server-menu').querySelector('button')!);

			expect(await screen.findByText('Copy share link')).toBeInTheDocument();
			expect(screen.getByText('Copy server URL')).toBeInTheDocument();
			expect(screen.queryByText('Rename')).not.toBeInTheDocument();
			expect(screen.queryByText('Delete')).not.toBeInTheDocument();
			expect(screen.queryByTestId('rename-mcp-server-dialog')).not.toBeInTheDocument();
		});

		it('gives no rename and no delete on a read-only branch', async () => {
			await renderPage(BUILDER, true);

			await userEvent.click(screen.getByTestId('mcp-server-menu').querySelector('button')!);

			expect(await screen.findByText('Copy server URL')).toBeInTheDocument();
			expect(screen.queryByText('Rename')).not.toBeInTheDocument();
			expect(screen.queryByText('Delete')).not.toBeInTheDocument();
		});

		it('closes the delete dialog when the route moves to another server', async () => {
			await renderPage();
			await openMenuItem('Delete');
			await screen.findByRole('dialog');

			api.getMcpServer.mockReturnValue(new Promise(() => {}));
			liveRoute.current!.params.serverId = '0190a8d6-4a2e-7000-8000-000000000002';

			await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
			expect(screen.queryByTestId('mcp-server-name')).not.toBeInTheDocument();
			expect(api.deleteMcpServer).not.toHaveBeenCalled();
		});

		it('keeps the Connect modal closed when the route moves to another server', async () => {
			await renderPage();
			await userEvent.click(screen.getByTestId('mcp-server-connect-button'));
			await screen.findByTestId('mcp-server-connect-modal');

			api.getMcpServer.mockResolvedValue({
				...server,
				id: '0190a8d6-4a2e-7000-8000-000000000002',
				name: 'Support tools',
			});
			liveRoute.current!.params.serverId = '0190a8d6-4a2e-7000-8000-000000000002';

			await waitFor(() =>
				expect(screen.getByTestId('mcp-server-name')).toHaveTextContent('Support tools'),
			);
			expect(screen.queryByTestId('mcp-server-connect-modal')).not.toBeInTheDocument();
		});

		it('shows "not found" for a server that does not exist', async () => {
			api.getMcpServer.mockRejectedValue(new ResponseError('Not found', { httpStatusCode: 404 }));
			capabilityRegistry.provide(capabilities.projectPermissions, {
				scopesFor: () => BUILDER,
				isReadOnly: () => false,
			});
			renderComponent();

			expect(await screen.findByTestId('mcp-server-not-found')).toHaveTextContent(
				'MCP server not found',
			);
		});

		it('does not load the connections of a server that does not exist', async () => {
			api.getMcpServer.mockRejectedValue(new ResponseError('Not found', { httpStatusCode: 404 }));
			api.listMcpServerConnections.mockRejectedValue(
				new ResponseError('Not found', { httpStatusCode: 404 }),
			);
			capabilityRegistry.provide(capabilities.projectPermissions, {
				scopesFor: () => BUILDER,
				isReadOnly: () => false,
			});
			renderComponent();

			await screen.findByTestId('mcp-server-not-found');
			// The connections call would answer 404 too and show a second error toast.
			expect(api.listMcpServerConnections).not.toHaveBeenCalled();
		});
	});
});
