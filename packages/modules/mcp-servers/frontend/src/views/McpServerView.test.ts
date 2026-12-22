import type { McpServerDetailResponse, McpServerListItem } from '@n8n/api-types';
import { VIEWS } from '@n8n/frontend-constants/views';
import { capabilities, capabilityRegistry, type ProjectContext } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import type { Scope } from '@n8n/permissions';
import { ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import { computed, defineComponent } from 'vue';

import { useCreateMcpServerDialog } from '../composables/useCreateMcpServerDialog';
import {
	requestMcpServerAppFocus,
	takeMcpServerAppFocus,
} from '../composables/useMcpServerAppFocus';
import {
	MCP_SERVER_APP_VIEW,
	MCP_SERVER_CONNECTIONS_VIEW,
	MCP_SERVER_LOGS_VIEW,
	MCP_SERVER_VIEW,
	MCP_SERVERS_DOCS_URL,
	MCP_SERVERS_LIST_VIEW,
	PROJECT_MCP_SERVERS,
} from '../mcp-servers.constants';
import McpServerView from './McpServerView.vue';

const api = vi.hoisted(() => ({
	listMcpServers: vi.fn(),
	createMcpServer: vi.fn(),
	getMcpServer: vi.fn(),
	updateMcpServer: vi.fn(),
	deleteMcpServer: vi.fn(),
	revertMcpServer: vi.fn(),
	unpublishMcpServer: vi.fn(),
	listMcpServerConnections: vi.fn(),
	listMcpServerVersions: vi.fn(),
	listMcpServerPublishEvents: vi.fn(),
	nameMcpServerVersion: vi.fn(),
	restoreMcpServerVersion: vi.fn(),
	listMcpServerToolCalls: vi.fn(),
	checkMcpServerSlug: vi.fn(),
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

// The page of an app loads the server and runs the app. Its own test covers it.
/** What the stub of the app page sends when the user saves sample data. */
const savedApp = vi.hoisted(() => ({ server: {}, apps: [] as unknown[] }));
vi.mock('../components/McpServerAppPage.vue', async () => {
	const { defineComponent: define } = await import('vue');
	return {
		default: define({
			props: ['appId', 'assistantAvailable', 'artifactMode'],
			emits: ['back', 'edit-with-assistant', 'server-updated'],
			setup: () => ({ savedApp }),
			template: `<div data-test-id="mcp-server-app-page" :data-app-id="appId">
				<button data-test-id="stub-app-back" type="button" @click="$emit('back')" />
				<button
					data-test-id="stub-app-save"
					type="button"
					@click="$emit('server-updated', savedApp.server, savedApp.apps)"
				/>
				<button
					v-if="assistantAvailable"
					data-test-id="stub-app-assistant"
					type="button"
					@click="$emit('edit-with-assistant', { id: appId, name: 'Sales report' })"
				/>
			</div>`,
		}),
	};
});

const server: McpServerDetailResponse = {
	id: '0190a8d6-4a2e-7000-8000-000000000001',
	projectId: 'project-1',
	project: { name: 'Marketing', type: 'team' },
	name: 'Sales tools',
	slug: 'sales-tools',
	publishedSlug: 'sales-tools',
	description: 'Pipeline numbers',
	draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
	publishState: {
		status: 'published',
		hasPendingChanges: true,
		publishedVersionNumber: 2,
		draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
	},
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
			unpublishedChange: null,
			createdAt: '2026-11-24T10:00:00.000Z',
			updatedAt: '2026-11-24T10:00:00.000Z',
		},
	],
	toolDraftsAvailable: true,
};

const BUILDER: Scope[] = [
	'mcpServer:create',
	'mcpServer:read',
	'mcpServer:list',
	'mcpServer:update',
	'mcpServer:delete',
	'mcpServer:publish',
];
const VIEWER: Scope[] = ['mcpServer:read', 'mcpServer:list', 'mcpServer:connect'];
const RUNNER: Scope[] = [...VIEWER, 'workflow:execute'];

// The Contents tab loads the tools. Its own test covers it.
const McpServerContentsTabStub = defineComponent({
	props: ['assistantAvailable', 'refreshKey', 'appRoute'],
	emits: ['build-with-assistant', 'tools-changed', 'draft-changed', 'open-app'],
	template: `<div
		data-test-id="mcp-server-contents"
		:data-refresh-key="refreshKey"
		:data-app-route="appRoute && JSON.stringify(appRoute('report'))"
	>
		<button data-test-id="stub-open-app" type="button" @click="$emit('open-app', 'report')" />
		<button data-test-id="stub-add-tool" type="button" @click="$emit('tools-changed', 1)" />
		<button data-test-id="stub-draft-changed" type="button" @click="$emit('draft-changed')" />
		<button
			v-if="assistantAvailable"
			data-test-id="stub-build"
			type="button"
			@click="$emit('build-with-assistant')"
		/>
	</div>`,
});

const publishedServer: McpServerDetailResponse = {
	...server,
	publishState: { ...server.publishState, hasPendingChanges: false, publishedVersionNumber: 3 },
};

// The publish dialog loads the changes and publishes. Its own test covers it.
const McpServerPublishDialogStub = defineComponent({
	props: ['open', 'projectId', 'serverId'],
	emits: ['update:open', 'published'],
	setup: () => ({ publishedServer }),
	template: `<div v-if="open" data-test-id="stub-publish-dialog" :data-server-id="serverId">
		<button
			data-test-id="stub-publish-done"
			type="button"
			@click="$emit('published', publishedServer); $emit('update:open', false)"
		/>
	</div>`,
});

const renderComponent = createComponentRenderer(McpServerView, {
	global: {
		stubs: {
			McpServerContentsTab: McpServerContentsTabStub,
			McpServerPublishDialog: McpServerPublishDialogStub,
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
		api.listMcpServers.mockResolvedValue([
			{
				...server,
				toolCount: server.tools.length,
				fileCount: 0,
				connectionCount: 0,
			} satisfies McpServerListItem,
		]);
		api.getMcpServer.mockResolvedValue(server);
		api.updateMcpServer.mockImplementation(async (_ctx, _projectId, _serverId, body) => ({
			...server,
			...body,
		}));
		api.deleteMcpServer.mockResolvedValue(undefined);
		api.listMcpServerConnections.mockResolvedValue({
			previewAccess: 'editors',
			connections: [],
			blocks: [],
		});
		api.listMcpServerToolCalls.mockResolvedValue({
			items: [],
			total: 0,
			filters: { tools: [], callers: [] },
		});
		api.checkMcpServerSlug.mockResolvedValue({ available: true, reason: null });
	});

	afterEach(() => {
		useCreateMcpServerDialog().close();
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

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_OPENED_ASSISTANT_ON_CUSTOM_MCP_SERVER_PAGE,
				{ server_id: server.id },
			);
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
		it('shows the top bar with project/MCP breadcrumbs, switcher, menu, and help, and the identity row without a URL line', async () => {
			await renderPage();

			expect(api.getMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', server.id);

			const topBar = screen.getByTestId('mcp-server-header');
			const breadcrumbs = within(topBar).getByTestId('mcp-server-breadcrumbs');
			expect(breadcrumbs).toHaveTextContent('Marketing');
			expect(breadcrumbs).toHaveTextContent('MCP');
			const switcher = within(topBar).getByTestId('mcp-server-switcher-trigger');
			expect(switcher).toHaveTextContent('Sales tools');
			expect(switcher).toHaveAccessibleName('Sales tools, switch MCP server');
			expect(within(topBar).getByTestId('mcp-server-menu')).toBeInTheDocument();
			const helpLink = within(topBar).getByTestId('mcp-server-documentation-help');
			expect(helpLink).toHaveAttribute('href', MCP_SERVERS_DOCS_URL);
			expect(helpLink).toHaveAttribute('target', '_blank');
			expect(helpLink).toHaveAttribute('aria-label', 'MCP server documentation');
			expect(topBar).not.toHaveTextContent('Pipeline numbers');

			const identityRow = screen.getByTestId('mcp-server-identity-header');
			expect(within(identityRow).getByTestId('mcp-server-icon')).toBeInTheDocument();
			expect(within(identityRow).getByTestId('mcp-server-name')).toHaveTextContent('Sales tools');
			expect(within(identityRow).getByTestId('mcp-server-connect-button')).toHaveTextContent(
				'Connect',
			);
			expect(within(identityRow).getByTestId('mcp-server-share-button')).toHaveTextContent('Share');
			expect(screen.queryByTestId('mcp-server-url')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-copy-url')).not.toBeInTheDocument();
		});

		it('navigates when clicking the project and MCP breadcrumbs, and shows "Personal" only for the current user personal project', async () => {
			const first = await renderPage();

			const breadcrumbs = screen.getByTestId('mcp-server-breadcrumbs');
			await userEvent.click(within(breadcrumbs).getByText('Marketing'));
			expect(push).toHaveBeenCalledWith({
				name: VIEWS.PROJECTS_WORKFLOWS,
				params: { projectId: 'project-1' },
			});

			await userEvent.click(within(breadcrumbs).getByText('MCP'));
			expect(push).toHaveBeenCalledWith({
				name: PROJECT_MCP_SERVERS,
				params: { projectId: 'project-1' },
			});

			first.unmount();
			const baseProjectContext: ProjectContext = {
				currentProject: () => null,
				currentProjectId: () => undefined,
				setCurrentProject: vi.fn(),
				hasTeamProjectQuota: () => false,
				getMyProjects: vi.fn(),
				getProjectsCount: vi.fn(),
				getAllProjects: vi.fn(),
			};

			capabilityRegistry.provide(capabilities.projectContext, {
				...baseProjectContext,
				personalProject: () =>
					({ id: 'project-1' }) as ReturnType<ProjectContext['currentProject']>,
			});
			api.getMcpServer.mockResolvedValueOnce({
				...server,
				project: { name: 'Maya Lind <maya@example.com>', type: 'personal' },
			});
			const ownPersonal = await renderPage();
			const ownBreadcrumbs = ownPersonal.getByTestId('mcp-server-breadcrumbs');
			expect(within(ownBreadcrumbs).getByText('Personal')).toBeInTheDocument();
			expect(ownBreadcrumbs.querySelector('[data-icon="user"]')).toBeInTheDocument();

			ownPersonal.unmount();
			capabilityRegistry.unprovide(capabilities.projectContext);
			capabilityRegistry.provide(capabilities.projectContext, {
				...baseProjectContext,
				personalProject: () =>
					({ id: 'other-personal' }) as ReturnType<ProjectContext['currentProject']>,
			});
			api.getMcpServer.mockResolvedValueOnce({
				...server,
				project: { name: 'Maya Lind <maya@example.com>', type: 'personal' },
			});
			const otherPersonal = await renderPage();
			const otherBreadcrumbs = otherPersonal.getByTestId('mcp-server-breadcrumbs');
			expect(
				within(otherBreadcrumbs).getByText('Maya Lind <maya@example.com>'),
			).toBeInTheDocument();
			expect(within(otherBreadcrumbs).queryByText('Personal')).not.toBeInTheDocument();
			expect(otherBreadcrumbs.querySelector('[data-icon="user"]')).not.toBeInTheDocument();
		});

		it('switches to another server from the searchable switcher and opens the create dialog from "New MCP server"', async () => {
			const otherServer: McpServerListItem = {
				...server,
				id: '0190a8d6-4a2e-7000-8000-000000000002',
				name: 'Support desk',
				slug: 'support-desk',
				toolCount: 1,
				fileCount: 0,
				connectionCount: 0,
			};
			const thirdServer: McpServerListItem = {
				...server,
				id: '0190a8d6-4a2e-7000-8000-000000000003',
				name: 'Revenue ops',
				slug: 'revenue-ops',
				toolCount: 1,
				fileCount: 0,
				connectionCount: 0,
			};
			api.listMcpServers.mockResolvedValue([
				{ ...server, toolCount: 1, fileCount: 0, connectionCount: 0 },
				otherServer,
				thirdServer,
			]);

			await renderPage();
			await userEvent.click(screen.getByTestId('mcp-server-switcher-trigger'));

			expect(await screen.findByText('Support desk')).toBeInTheDocument();
			expect(screen.getByText('Revenue ops')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-server-header-new-server')).toHaveTextContent(
				'New MCP server',
			);

			const searchInput = screen.getByPlaceholderText('Search');
			await userEvent.type(searchInput, 'support');
			await waitFor(() => expect(screen.queryByText('Revenue ops')).not.toBeInTheDocument());
			expect(screen.getByText('Support desk')).toBeInTheDocument();

			await userEvent.click(screen.getByText('Support desk'));
			expect(push).toHaveBeenCalledWith({
				name: MCP_SERVER_VIEW,
				params: { projectId: 'project-1', serverId: otherServer.id },
			});

			await userEvent.click(screen.getByTestId('mcp-server-switcher-trigger'));
			await userEvent.click(await screen.findByTestId('mcp-server-header-new-server'));
			expect(await screen.findByTestId('create-mcp-server-dialog')).toBeInTheDocument();
		});

		it('shows "No other MCP servers" when alone in the project and hides "New MCP server" for viewers', async () => {
			await renderPage(VIEWER);

			await userEvent.click(screen.getByTestId('mcp-server-switcher-trigger'));

			expect(await screen.findByText('No other MCP servers')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-header-new-server')).not.toBeInTheDocument();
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

		it('connects to the production URL of a published server without changes, and switches to the test URL', async () => {
			api.getMcpServer.mockResolvedValue({
				...server,
				publishState: { ...server.publishState, hasPendingChanges: false },
			});
			const user = userEvent.setup();
			await renderPage();

			await user.click(screen.getByTestId('mcp-server-connect-button'));
			const modal = await screen.findByTestId('mcp-server-connect-modal');
			const setupUrl = () =>
				within(within(modal).getByTestId('mcp-client-setup-steps')).getAllByRole('textbox')[0];

			expect(setupUrl()).toHaveValue('http://localhost:5678/mcp-servers/sales-tools');

			await user.click(within(modal).getByRole('radio', { name: 'Test URL' }));

			expect(setupUrl()).toHaveValue('http://localhost:5678/mcp-servers/sales-tools/preview');
		});

		it('connects to the test URL of a server that was never published, with Production URL off', async () => {
			api.getMcpServer.mockResolvedValue({
				...server,
				publishedSlug: null,
				publishState: {
					...server.publishState,
					status: 'unpublished',
					hasPendingChanges: true,
					publishedVersionNumber: null,
				},
			});
			const user = userEvent.setup();
			await renderPage();

			await user.click(screen.getByTestId('mcp-server-connect-button'));
			const modal = await screen.findByTestId('mcp-server-connect-modal');

			expect(
				within(within(modal).getByTestId('mcp-client-setup-steps')).getAllByRole('textbox')[0],
			).toHaveValue('http://localhost:5678/mcp-servers/sales-tools/preview');
			expect(within(modal).getByRole('radio', { name: 'Production URL' })).toBeDisabled();
		});

		it('offers the test URL to a member who can run workflows when the server allows project members', async () => {
			api.listMcpServerConnections.mockResolvedValue({
				previewAccess: 'members',
				connections: [],
				blocks: [],
			});
			await renderPage(RUNNER);
			await userEvent.click(screen.getByTestId('mcp-server-connect-button'));
			const modal = await screen.findByTestId('mcp-server-connect-modal');
			expect(within(modal).getByRole('radio', { name: 'Test URL' })).toBeChecked();
		});

		it('shows no setup URL to a viewer by default when the server is unpublished', async () => {
			api.getMcpServer.mockResolvedValue({
				...server,
				publishedSlug: null,
				publishState: {
					...server.publishState,
					status: 'unpublished',
					publishedVersionNumber: null,
				},
			});
			await renderPage(VIEWER);

			await userEvent.click(screen.getByTestId('mcp-server-connect-button'));

			const modal = await screen.findByRole('dialog', { name: 'Connect Sales tools' });
			expect(modal).toHaveAccessibleDescription('This server is not published yet.');
			expect(within(modal).queryByTestId('mcp-client-setup')).not.toBeInTheDocument();
		});

		it.each([
			{ scenario: 'by default', previewAccess: 'editors', readOnly: false },
			{ scenario: 'on a read-only branch', previewAccess: 'members', readOnly: true },
			{ scenario: 'who cannot run workflows', previewAccess: 'members', readOnly: false },
		])(
			'shows only the production URL in the Connect modal to a viewer $scenario',
			async ({ previewAccess, readOnly }) => {
				api.listMcpServerConnections.mockResolvedValue({
					previewAccess,
					connections: [],
					blocks: [],
				});
				await renderPage(VIEWER, readOnly);

				await userEvent.click(screen.getByTestId('mcp-server-connect-button'));
				const modal = await screen.findByTestId('mcp-server-connect-modal');

				expect(within(modal).queryByRole('radio', { name: 'Test URL' })).not.toBeInTheDocument();
				expect(
					within(within(modal).getByTestId('mcp-client-setup-steps')).getAllByRole('textbox')[0],
				).toHaveValue('http://localhost:5678/mcp-servers/sales-tools');
			},
		);

		it('copies the production URL with the published slug while the draft has a new slug', async () => {
			api.getMcpServer.mockResolvedValue({ ...server, slug: 'revenue-tools' });
			await renderPage();

			await openMenuItem('Copy server URL');

			expect(copy).toHaveBeenLastCalledWith('http://localhost:5678/mcp-servers/sales-tools');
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
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CLICKED_CLIENT_IN_CUSTOM_MCP_SERVER_CONNECT_MODAL,
				{ server_id: server.id, client: 'n8n-werk', method: 'copy_url' },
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

		it('requires a publish for sharing but not for Connect', async () => {
			api.getMcpServer.mockResolvedValue({
				...server,
				publishedSlug: null,
				publishState: {
					...server.publishState,
					status: 'unpublished',
					publishedVersionNumber: null,
				},
			});
			route.name = MCP_SERVER_CONNECTIONS_VIEW;
			await renderPage();
			const share = await screen.findAllByRole('button', { name: 'Share' });
			expect(share).toHaveLength(2);
			await screen.findAllByText('Publish the server first');
			for (const button of share) {
				expect(button).toHaveAccessibleDescription('Publish the server first');
				expect(button).toHaveAttribute('aria-disabled', 'true');
				await userEvent.click(button);
			}
			expect(copy).not.toHaveBeenCalled();
			for (const button of screen.getAllByRole('button', { name: 'Connect' })) {
				expect(button).not.toHaveAttribute('aria-disabled');
			}
			await userEvent.click(screen.getByRole('button', { name: 'MCP server actions' }));
			expect(await screen.findByRole('menuitem', { name: 'Copy share link' })).toHaveAttribute(
				'data-disabled',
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

		it('changes the URL from the rename dialog, keeps the published URL to copy, and reloads connections', async () => {
			await renderPage();

			await openMenuItem('Rename');
			await screen.findByTestId('rename-mcp-server-dialog');
			expect(screen.queryByTestId('rename-mcp-server-slug')).not.toBeInTheDocument();

			await userEvent.click(screen.getByTestId('rename-mcp-server-change-url'));
			const slugInput = await screen.findByTestId('rename-mcp-server-slug');
			expect(slugInput).toHaveValue('sales-tools');
			expect(screen.queryByTestId('rename-mcp-server-connections-warning')).not.toBeInTheDocument();

			await userEvent.clear(slugInput);
			await userEvent.type(slugInput, 'Revenue Tools!');
			expect(slugInput).toHaveValue('revenue-tools-');
			expect(screen.getByTestId('rename-mcp-server-url')).toHaveTextContent(
				'/mcp-servers/revenue-tools',
			);
			await waitFor(() =>
				expect(api.checkMcpServerSlug).toHaveBeenLastCalledWith(
					expect.anything(),
					'project-1',
					'revenue-tools',
					server.id,
				),
			);
			await waitFor(() => expect(screen.getByTestId('rename-mcp-server-submit')).toBeEnabled());

			const refreshKeyBefore = screen.getByTestId('mcp-server-contents').dataset.refreshKey;
			await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));

			expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', server.id, {
				slug: 'revenue-tools',
				expectedSlug: 'sales-tools',
			});
			await waitFor(() =>
				expect(screen.queryByTestId('rename-mcp-server-dialog')).not.toBeInTheDocument(),
			);
			// The new URL waits for the publish, so the copied URL is still the one that works.
			await openMenuItem('Copy server URL');
			expect(copy).toHaveBeenLastCalledWith('http://localhost:5678/mcp-servers/sales-tools');
			// The Build tab loads the server again, so its "Server URL" panel shows the new slug.
			expect(screen.getByTestId('mcp-server-contents').dataset.refreshKey).not.toBe(
				refreshKeyBefore,
			);
			// Mount load + dialog open refresh + post-change reload.
			expect(api.listMcpServerConnections).toHaveBeenCalledTimes(3);
		});

		it('does not let an earlier slow refresh overwrite a newly saved URL', async () => {
			// A server that was never published shows the URL of its draft.
			const draftOnly = { ...server, publishedSlug: null };
			api.getMcpServer.mockResolvedValue(draftOnly);
			api.updateMcpServer.mockImplementation(async (_ctx, _projectId, _serverId, body) => ({
				...draftOnly,
				...body,
			}));
			provideAssistant();
			capabilityRegistry.provide(capabilities.projectPermissions, {
				scopesFor: () => BUILDER,
				isReadOnly: () => false,
			});
			const Host = defineComponent({
				components: { McpServerView },
				template: `<div>
					<McpServerView
						ref="view"
						artifact-mode
						artifact-project-id="project-1"
						artifact-server-id="${server.id}"
					/>
					<button data-test-id="trigger-refresh" type="button" @click="$refs.view.refresh()" />
				</div>`,
			});
			const renderHost = createComponentRenderer(Host, {
				global: { stubs: { McpServerContentsTab: McpServerContentsTabStub } },
			});
			renderHost();
			await screen.findByTestId('mcp-server-name');

			let resolveSlowLoad!: (value: McpServerDetailResponse) => void;
			api.getMcpServer.mockImplementationOnce(
				async () =>
					await new Promise<McpServerDetailResponse>((resolve) => {
						resolveSlowLoad = resolve;
					}),
			);
			await userEvent.click(screen.getByTestId('trigger-refresh'));

			await openMenuItem('Rename');
			await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
			const slugInput = await screen.findByTestId('rename-mcp-server-slug');
			await userEvent.clear(slugInput);
			await userEvent.type(slugInput, 'revenue-tools');
			await waitFor(() => expect(screen.getByTestId('rename-mcp-server-submit')).toBeEnabled());
			await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));

			await waitFor(() =>
				expect(screen.queryByTestId('rename-mcp-server-dialog')).not.toBeInTheDocument(),
			);

			// The GET started before the save resolves later with the old slug.
			resolveSlowLoad({ ...draftOnly, slug: 'sales-tools' });
			// Wait for refresh() to finish its post-load connections call and flush Vue updates.
			await waitFor(() => expect(api.listMcpServerConnections).toHaveBeenCalledTimes(4));
			await new Promise((resolve) => setTimeout(resolve, 0));

			await openMenuItem('Copy server URL');
			expect(copy).toHaveBeenLastCalledWith('http://localhost:5678/mcp-servers/revenue-tools');
		});

		it('keeps the dialog-open slug as a consistent baseline if the page reloads while open', async () => {
			// A server that was never published shows the URL of its draft.
			const draftOnly = { ...server, publishedSlug: null };
			api.getMcpServer.mockResolvedValue(draftOnly);
			provideAssistant();
			capabilityRegistry.provide(capabilities.projectPermissions, {
				scopesFor: () => BUILDER,
				isReadOnly: () => false,
			});
			const Host = defineComponent({
				components: { McpServerView },
				template: `<div>
					<McpServerView
						ref="view"
						artifact-mode
						artifact-project-id="project-1"
						artifact-server-id="${server.id}"
					/>
					<button data-test-id="trigger-refresh" type="button" @click="$refs.view.refresh()" />
				</div>`,
			});
			const renderHost = createComponentRenderer(Host, {
				global: { stubs: { McpServerContentsTab: McpServerContentsTabStub } },
			});
			renderHost();
			await screen.findByTestId('mcp-server-name');

			await openMenuItem('Rename');
			await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
			const nameInput = screen.getByTestId('rename-mcp-server-name');

			// The page reloads in the background with a newer slug while the dialog is open.
			api.getMcpServer.mockResolvedValueOnce({ ...draftOnly, slug: 'marketing-tools' });
			await fireEvent.click(screen.getByTestId('trigger-refresh'));
			await waitFor(() => expect(api.listMcpServerConnections).toHaveBeenCalledTimes(3));

			// Keeping the slug untouched and renaming only the name must not submit a URL change.
			const slugInput = screen.getByTestId('rename-mcp-server-slug');
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, 'Revenue tools');
			await userEvent.clear(slugInput);
			await userEvent.type(slugInput, 'sales-tools');
			await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));

			expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', server.id, {
				name: 'Revenue tools',
			});
		});

		it('validates a newly typed unavailable slug on immediate submit before debounce fires', async () => {
			api.checkMcpServerSlug.mockResolvedValue({ available: false, reason: 'taken' });
			await renderPage();

			await openMenuItem('Rename');
			await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
			const slugInput = await screen.findByTestId('rename-mcp-server-slug');
			await userEvent.clear(slugInput);
			await userEvent.type(slugInput, 'taken-slug');
			await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));

			expect(await screen.findByTestId('rename-mcp-server-slug-error')).toHaveTextContent(
				'This URL is already taken.',
			);
			expect(api.updateMcpServer).not.toHaveBeenCalled();
			expect(slugInput).toHaveFocus();
		});

		it('validates an empty name on submit and focuses the name field', async () => {
			await renderPage();

			await openMenuItem('Rename');
			const nameInput = await screen.findByTestId('rename-mcp-server-name');
			await userEvent.clear(nameInput);

			const submit = screen.getByTestId('rename-mcp-server-submit');
			expect(submit).toBeEnabled();
			await userEvent.click(submit);

			const errorText = await screen.findByTestId('rename-mcp-server-name-error');
			expect(errorText).toHaveTextContent('Enter a name for the MCP server.');
			expect(nameInput).toHaveAttribute('aria-invalid', 'true');
			expect(nameInput).toHaveAttribute('aria-describedby', errorText.id);
			expect(nameInput).toHaveFocus();
			expect(api.updateMcpServer).not.toHaveBeenCalled();
		});

		it.each([
			['taken', 'This URL is already taken.'],
			['reserved', 'A server used this URL before. It stays reserved, so pick another one.'],
		] as const)('blocks saving a URL that is %s in the rename dialog', async (reason, message) => {
			api.checkMcpServerSlug.mockResolvedValue({ available: false, reason });
			await renderPage();

			await openMenuItem('Rename');
			await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
			const slugInput = await screen.findByTestId('rename-mcp-server-slug');
			await userEvent.clear(slugInput);
			await userEvent.type(slugInput, 'old-tools');

			await waitFor(() =>
				expect(screen.getByTestId('rename-mcp-server-slug-error')).toHaveTextContent(message),
			);
			const errorText = screen.getByTestId('rename-mcp-server-slug-error');
			expect(slugInput).toHaveAttribute('aria-invalid', 'true');
			expect(slugInput).toHaveAttribute('aria-describedby', errorText.id);
			const submit = screen.getByTestId('rename-mcp-server-submit');
			expect(submit).toBeEnabled();

			await userEvent.click(submit);

			expect(api.updateMcpServer).not.toHaveBeenCalled();
			expect(slugInput).toHaveFocus();
		});

		it('shows the empty-URL error when the URL field has no Latin letter or digit', async () => {
			await renderPage();

			await openMenuItem('Rename');
			await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
			const slugInput = await screen.findByTestId('rename-mcp-server-slug');
			await userEvent.clear(slugInput);

			expect(screen.getByTestId('rename-mcp-server-slug-error')).toHaveTextContent(
				'The URL needs at least one Latin letter or digit.',
			);
			const submit = screen.getByTestId('rename-mcp-server-submit');
			expect(submit).toBeEnabled();

			await userEvent.click(submit);

			expect(api.updateMcpServer).not.toHaveBeenCalled();
			expect(slugInput).toHaveFocus();
		});

		it.each([
			[
				1,
				[
					{ userId: 'user-1', oauthClientId: 'cursor', clientName: 'Cursor' },
					{ userId: 'user-1', oauthClientId: 'claude-code', clientName: 'Claude Code' },
					{ userId: 'user-3', oauthClientId: 'cursor', clientName: 'Cursor' },
				],
				'1 person is connected. Their AI clients stop working. They must add the new URL and sign in again.',
			],
			[
				2,
				[
					{ userId: 'user-1', oauthClientId: 'cursor', clientName: 'Cursor' },
					{ userId: 'user-1', oauthClientId: 'claude-code', clientName: 'Claude Code' },
					{ userId: 'user-2', oauthClientId: 'cursor', clientName: 'Cursor' },
					{ userId: 'user-3', oauthClientId: 'cursor', clientName: 'Cursor' },
				],
				'2 people are connected. Their AI clients stop working. Each person must add the new URL and sign in again.',
			],
		] as const)(
			'shows the active-connections warning for %i unblocked person(s) only when the slug changes',
			async (_count, activeConnections, expectedWarning) => {
				const usedAt = '2026-11-24T10:00:00.000Z';
				const base = {
					firstName: 'Tom',
					lastName: 'Becker',
					email: 'tom@acme.com',
					firstUsedAt: usedAt,
					lastUsedAt: usedAt,
				};
				api.listMcpServerConnections.mockResolvedValue({
					connections: activeConnections.map((connection) => ({ ...base, ...connection })),
					// user-3 is blocked and excluded from the active count.
					blocks: [{ ...base, userId: 'user-3', blockedById: null, blockedAt: usedAt }],
				});
				await renderPage();

				await openMenuItem('Rename');
				await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
				const slugInput = await screen.findByTestId('rename-mcp-server-slug');

				// URL editing is enabled, but the slug still matches the current one: no warning.
				expect(
					screen.queryByTestId('rename-mcp-server-connections-warning'),
				).not.toBeInTheDocument();

				// Editing the slug away from the current one shows the warning.
				await userEvent.clear(slugInput);
				await userEvent.type(slugInput, 'revenue-tools');
				expect(
					await screen.findByTestId('rename-mcp-server-connections-warning'),
				).toHaveTextContent(expectedWarning);

				// Restoring the original slug hides the warning even when the name changed.
				await userEvent.clear(slugInput);
				await userEvent.type(slugInput, 'sales-tools');
				const nameInput = screen.getByTestId('rename-mcp-server-name');
				await userEvent.clear(nameInput);
				await userEvent.type(nameInput, 'Revenue tools');
				expect(
					screen.queryByTestId('rename-mcp-server-connections-warning'),
				).not.toBeInTheDocument();
				expect(screen.getByTestId('rename-mcp-server-submit')).toBeEnabled();
			},
		);

		it('waits for pending connection loads before allowing a URL change', async () => {
			let resolveConnections!: (value: { connections: []; blocks: [] }) => void;
			api.listMcpServerConnections.mockImplementation(
				async () =>
					await new Promise<{ connections: []; blocks: [] }>((resolve) => {
						resolveConnections = resolve;
					}),
			);
			await renderPage();

			await openMenuItem('Rename');
			await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
			const slugInput = await screen.findByTestId('rename-mcp-server-slug');
			await userEvent.clear(slugInput);
			await userEvent.type(slugInput, 'revenue-tools');
			await waitFor(() =>
				expect(api.checkMcpServerSlug).toHaveBeenLastCalledWith(
					expect.anything(),
					'project-1',
					'revenue-tools',
					server.id,
				),
			);

			expect(screen.getByTestId('rename-mcp-server-connections-loading')).toHaveTextContent(
				'Checking active connections...',
			);
			const submit = screen.getByTestId('rename-mcp-server-submit');
			expect(submit).toBeEnabled();

			await userEvent.click(submit);

			expect(api.updateMcpServer).not.toHaveBeenCalled();
			expect(screen.getByTestId('rename-mcp-server-connections-loading-error')).toHaveTextContent(
				'Active connections are still loading. Wait a moment and save again.',
			);
			expect(slugInput).toHaveFocus();

			resolveConnections({ connections: [], blocks: [] });
			await waitFor(() =>
				expect(
					screen.queryByTestId('rename-mcp-server-connections-loading-error'),
				).not.toBeInTheDocument(),
			);

			await userEvent.click(submit);
			expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', server.id, {
				slug: 'revenue-tools',
				expectedSlug: 'sales-tools',
			});
		});

		it('requires explicit confirmation for a URL change when connections fail to load', async () => {
			api.listMcpServerConnections.mockRejectedValue(
				new ResponseError('Server error', { httpStatusCode: 500 }),
			);
			await renderPage();

			await openMenuItem('Rename');
			await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
			const slugInput = await screen.findByTestId('rename-mcp-server-slug');
			await userEvent.clear(slugInput);
			await userEvent.type(slugInput, 'revenue-tools');
			await waitFor(() =>
				expect(api.checkMcpServerSlug).toHaveBeenLastCalledWith(
					expect.anything(),
					'project-1',
					'revenue-tools',
					server.id,
				),
			);

			expect(
				await screen.findByTestId('rename-mcp-server-connections-unknown-warning'),
			).toHaveTextContent(
				'Could not load active connections. Any connected AI clients stop working. Each person must add the new URL and sign in again.',
			);
			const submit = screen.getByTestId('rename-mcp-server-submit');
			expect(submit).toBeEnabled();

			await userEvent.click(submit);

			expect(api.updateMcpServer).not.toHaveBeenCalled();
			const confirmCheckbox = screen.getByTestId('rename-mcp-server-confirm-unknown-connections');
			const confirmError = await screen.findByTestId('rename-mcp-server-confirm-unknown-error');
			expect(confirmError).toHaveTextContent(
				'Confirm that you want to change the URL without checking active connections.',
			);
			expect(confirmCheckbox).toHaveAttribute('aria-invalid', 'true');
			expect(confirmCheckbox).toHaveAttribute('aria-describedby', confirmError.id);
			expect(confirmCheckbox).toHaveFocus();

			await userEvent.click(confirmCheckbox);
			expect(
				screen.queryByTestId('rename-mcp-server-confirm-unknown-error'),
			).not.toBeInTheDocument();

			await userEvent.click(submit);
			expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), 'project-1', server.id, {
				slug: 'revenue-tools',
				expectedSlug: 'sales-tools',
			});
		});

		it('keeps the rename dialog open, locks edits during the 409 check, and shows the conflict error', async () => {
			api.updateMcpServer.mockRejectedValue(new ResponseError('Conflict', { httpStatusCode: 409 }));
			await renderPage();

			await openMenuItem('Rename');
			await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
			const slugInput = await screen.findByTestId('rename-mcp-server-slug');
			await userEvent.clear(slugInput);
			await userEvent.type(slugInput, 'taken-now');
			await waitFor(() =>
				expect(api.checkMcpServerSlug).toHaveBeenLastCalledWith(
					expect.anything(),
					'project-1',
					'taken-now',
					server.id,
				),
			);

			let finishCheck!: (value: { available: false; reason: 'reserved' }) => void;
			api.checkMcpServerSlug.mockImplementationOnce(
				async () =>
					await new Promise<{ available: false; reason: 'reserved' }>((resolve) => {
						finishCheck = resolve;
					}),
			);
			await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));

			await waitFor(() => expect(slugInput).toBeDisabled());
			expect(screen.getByTestId('rename-mcp-server-name')).toBeDisabled();

			finishCheck({ available: false, reason: 'reserved' });

			await waitFor(() =>
				expect(screen.getByTestId('rename-mcp-server-slug-error')).toHaveTextContent(
					'A server used this URL before. It stays reserved, so pick another one.',
				),
			);
			expect(slugInput).toBeEnabled();
			expect(slugInput).toHaveFocus();
			expect(screen.getByTestId('rename-mcp-server-dialog')).toBeInTheDocument();

			await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));
			expect(api.updateMcpServer).toHaveBeenCalledTimes(1);
			expect(slugInput).toHaveFocus();
		});

		it.each([
			['the slug is still available', async () => ({ available: true, reason: null })],
			['the slug check fails', async () => await Promise.reject(new Error('network error'))],
		] as const)(
			'shows the save error toast instead of a slug conflict on 409 when %s',
			async (_label, checkResult) => {
				const conflictError = new ResponseError('The URL changed concurrently', {
					httpStatusCode: 409,
				});
				api.updateMcpServer.mockRejectedValue(conflictError);
				await renderPage();

				await openMenuItem('Rename');
				await userEvent.click(await screen.findByTestId('rename-mcp-server-change-url'));
				const slugInput = await screen.findByTestId('rename-mcp-server-slug');
				await userEvent.clear(slugInput);
				await userEvent.type(slugInput, 'revenue-tools');
				await waitFor(() => expect(screen.getByTestId('rename-mcp-server-submit')).toBeEnabled());

				api.checkMcpServerSlug.mockImplementationOnce(checkResult);
				await userEvent.click(screen.getByTestId('rename-mcp-server-submit'));

				await waitFor(() =>
					expect(toast.showError).toHaveBeenCalledWith(
						conflictError,
						'Could not rename the MCP server',
					),
				);
				expect(screen.queryByTestId('rename-mcp-server-slug-error')).not.toBeInTheDocument();
				expect(screen.getByTestId('rename-mcp-server-submit')).toBeEnabled();
			},
		);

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

	describe('version history', () => {
		const version = {
			id: 'abcdef01-1234',
			// eslint-disable-next-line id-denylist -- The API uses this field for the version number.
			number: 2,
			labelName: 'Sales release',
			labelDescription: 'Added pipeline numbers',
			author: 'Sam',
			createdAt: '2026-11-23T10:00:00.000Z',
			isDraft: false,
			isPublished: true,
		};
		const draft = {
			...version,
			id: server.draftVersionId,
			// eslint-disable-next-line id-denylist -- Drafts have no version number.
			number: null,
			labelName: null,
			labelDescription: null,
			author: 'Jo',
			isDraft: true,
			isPublished: false,
		};

		async function openHistory(label = 'Version history') {
			await userEvent.click(screen.getByRole('button', { name: 'Publish options' }));
			await userEvent.click(await screen.findByText(label));
		}

		beforeEach(() => {
			api.listMcpServerVersions.mockResolvedValue({
				items: [{ ...draft }, { ...version }],
				total: 2,
			});
		});

		it('opens the timeline for viewers and pages each tab separately', async () => {
			const event = {
				...version,
				versionId: version.id,
				event: 'published',
			};
			api.listMcpServerPublishEvents
				.mockResolvedValueOnce({
					items: [{ ...event, id: 2, event: 'unpublished', author: 'Jo' }],
					total: 2,
				})
				.mockResolvedValueOnce({ items: [{ ...event, id: 1 }], total: 2 });
			api.listMcpServerVersions
				.mockResolvedValueOnce({ items: [draft], total: 3 })
				.mockResolvedValueOnce({
					items: [
						{ ...version, labelName: null },
						{ ...draft, id: '12345678-90ab', isDraft: false },
					],
					total: 3,
				});
			await renderPage(VIEWER);
			await openHistory('View timeline');
			const panel = within(await screen.findByRole('complementary', { name: 'Version history' }));
			expect(await panel.findByRole('listitem')).toHaveTextContent(/Unpublished.*Jo/);
			await userEvent.click(panel.getByText('Load more'));
			expect(api.listMcpServerPublishEvents).toHaveBeenLastCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				1,
			);
			expect(panel.getAllByRole('listitem')[1]).toHaveTextContent(/Published v2.*Sam/);
			expect(panel.queryByText('Load more')).not.toBeInTheDocument();

			await userEvent.click(panel.getByRole('tab', { name: 'History' }));
			expect(api.listMcpServerVersions).toHaveBeenCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				0,
			);
			await userEvent.click(await panel.findByText('Load more'));
			expect(api.listMcpServerVersions).toHaveBeenLastCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				1,
			);
			expect(panel.getAllByRole('listitem')).toHaveLength(3);
			expect(panel.getByText('v2')).toBeVisible();
			expect(panel.getByText('Version 12345678')).toBeVisible();
			expect(panel.queryByText('Load more')).not.toBeInTheDocument();
		});

		it('shows the label when the current draft is also the published version', async () => {
			api.listMcpServerVersions.mockResolvedValueOnce({
				items: [{ ...version, isDraft: true }],
				total: 1,
			});
			await renderPage(VIEWER);
			await openHistory();
			const panel = within(await screen.findByRole('complementary', { name: 'Version history' }));
			const row = await panel.findByRole('listitem');
			expect(row).toHaveTextContent('Current draft');
			expect(row).toHaveTextContent('Currently published');
			expect(row).toHaveTextContent('Sales release');
		});

		it('lets an editor change a version name and description without publishing', async () => {
			await renderPage([...VIEWER, 'mcpServer:update']);
			await openHistory();
			await userEvent.click(await screen.findByRole('button', { name: 'Version actions' }));
			expect(screen.queryByText('Publish version')).not.toBeInTheDocument();
			await userEvent.click(await screen.findByText('Name version'));
			const dialog = within(await screen.findByRole('dialog', { name: 'Name version' }));
			const name = dialog.getByDisplayValue('Sales release');
			const description = dialog.getByDisplayValue('Added pipeline numbers');
			await userEvent.clear(name);
			await userEvent.type(name, '   ');
			await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
			expect(name).toHaveFocus();
			expect(name).toHaveAttribute('aria-invalid', 'true');
			expect(name).toHaveAccessibleDescription('Enter a version name');
			expect(api.nameMcpServerVersion).not.toHaveBeenCalled();
			await userEvent.type(name, '  Initial release ');
			expect(name).not.toHaveAttribute('aria-invalid');
			expect(dialog.queryByText('Enter a version name')).not.toBeInTheDocument();
			await userEvent.clear(description);
			await userEvent.type(description, ' Added tools ');
			await userEvent.click(dialog.getByRole('button', { name: 'Save' }));

			expect(api.nameMcpServerVersion).toHaveBeenCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				version.id,
				{ versionName: 'Initial release', description: 'Added tools' },
			);
			expect(await screen.findByText('Initial release')).toBeVisible();
			expect(screen.getByText('Added tools')).toBeVisible();
		});

		it('confirms the restore of an older version and refreshes the server and tools', async () => {
			const restored = {
				...server,
				name: 'Previous name',
				slug: 'previous',
				draftVersionId: 'new-draft',
			};
			api.listMcpServerConnections.mockResolvedValueOnce({
				previewAccess: 'editors',
				connections: [{ userId: 'editor', oauthClientId: 'cursor', target: 'preview' }],
				blocks: [],
			});
			api.restoreMcpServerVersion.mockResolvedValue(restored);
			await renderPage();
			expect(await screen.findByText('Access 1')).toBeInTheDocument();
			await openHistory();
			const panel = within(await screen.findByRole('complementary', { name: 'Version history' }));
			const [current, live] = await panel.findAllByRole('listitem');
			expect(within(current).queryByRole('button')).not.toBeInTheDocument();
			await userEvent.click(within(live).getByRole('button', { name: 'Version actions' }));
			await userEvent.click(await screen.findByText('Restore version'));
			expect(api.restoreMcpServerVersion).not.toHaveBeenCalled();
			const dialog = within(await screen.findByRole('dialog', { name: 'Restore Sales release?' }));
			await userEvent.click(dialog.getByRole('button', { name: 'Restore version' }));

			expect(api.restoreMcpServerVersion).toHaveBeenCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				version.id,
				{ draftVersionId: server.draftVersionId },
			);
			expect(await screen.findByRole('heading', { name: 'Previous name' })).toBeVisible();
			expect(await screen.findByText('Access 0')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-server-contents')).toHaveAttribute('data-refresh-key', '1');
			expect(screen.queryByText('Current draft')).not.toBeInTheDocument();
		});

		it('shows viewers the draft first and published details without version actions', async () => {
			await renderPage(VIEWER);
			await openHistory();

			const panel = within(await screen.findByRole('complementary', { name: 'Version history' }));
			const [current, live] = await panel.findAllByRole('listitem');
			expect(current).toHaveTextContent('Current draft');
			expect(current).toHaveTextContent('Version 0198a7a4');
			expect(current).toHaveTextContent('Jo');
			expect(live).toHaveTextContent('Sales release');
			expect(live).toHaveTextContent('v2');
			expect(live).toHaveTextContent('Currently published');
			expect(live).toHaveTextContent('Added pipeline numbers');
			expect(live).toHaveTextContent('Sam');
			expect(live.querySelector('time')).toHaveAttribute('datetime', version.createdAt);
			expect(panel.queryByRole('button', { name: 'Version actions' })).not.toBeInTheDocument();
			await userEvent.click(panel.getByRole('button', { name: 'Close' }));
			expect(screen.queryByText('Current draft')).not.toBeInTheDocument();
		});
	});

	describe('publish', () => {
		it('shows "Publish" with a dot when the draft has changes', async () => {
			await renderPage();

			expect(screen.getByTestId('mcp-server-publish-button')).toHaveTextContent(/^\s*Publish\s*$/);
			expect(screen.getByTestId('mcp-server-publish-indicator')).toHaveAttribute(
				'data-state',
				'changes',
			);
		});

		it('shows "Published" when the draft has no changes', async () => {
			api.getMcpServer.mockResolvedValue(publishedServer);
			await renderPage();

			expect(screen.getByTestId('mcp-server-publish-button')).toHaveTextContent('Published');
			expect(screen.getByTestId('mcp-server-publish-button')).toBeDisabled();
		});

		it('disables "Publish" for a user without the publish scope', async () => {
			await renderPage(VIEWER);

			expect(screen.getByTestId('mcp-server-publish-button')).toHaveAttribute(
				'aria-disabled',
				'true',
			);
		});

		it('opens the publish dialog, then shows the toast and refreshes the page after a publish', async () => {
			await renderPage();
			const contents = screen.getByTestId('mcp-server-contents');
			const refreshKey = contents.getAttribute('data-refresh-key');

			await userEvent.click(screen.getByTestId('mcp-server-publish-button'));
			expect(await screen.findByTestId('stub-publish-dialog')).toHaveAttribute(
				'data-server-id',
				server.id,
			);
			await userEvent.click(screen.getByTestId('stub-publish-done'));

			expect(toast.showMessage).toHaveBeenCalledWith({ type: 'success', title: 'Published v3' });
			await waitFor(() =>
				expect(screen.getByTestId('mcp-server-publish-button')).toHaveTextContent('Published'),
			);
			expect(screen.getByTestId('mcp-server-contents').getAttribute('data-refresh-key')).not.toBe(
				refreshKey,
			);
			expect(screen.queryByTestId('stub-publish-dialog')).not.toBeInTheDocument();
		});

		it('takes the server offline only after confirmation and keeps the draft available to publish', async () => {
			api.getMcpServer.mockResolvedValue(publishedServer);
			api.unpublishMcpServer.mockResolvedValue({
				...server,
				publishedSlug: null,
				publishState: {
					...server.publishState,
					status: 'unpublished',
					publishedVersionNumber: null,
				},
			});
			await renderPage();

			await userEvent.click(screen.getByRole('button', { name: 'Publish options' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: 'Unpublish' }));
			const dialog = await screen.findByRole('dialog', { name: 'Unpublish server?' });
			expect(api.unpublishMcpServer).not.toHaveBeenCalled();
			await userEvent.click(within(dialog).getByRole('button', { name: 'Unpublish' }));

			expect(api.unpublishMcpServer).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				server.id,
			);
			expect(screen.getByRole('button', { name: 'Publish' })).toBeEnabled();
			expect(screen.queryByTestId('mcp-server-publish-indicator')).not.toBeInTheDocument();
			expect(dialog).not.toBeInTheDocument();
			await userEvent.click(screen.getByTestId('mcp-server-connect-button'));
			const modal = await screen.findByRole('dialog', { name: 'Connect Sales tools' });
			expect(modal).toHaveAccessibleDescription('This server is not published yet.');
			expect(within(modal).getByRole('radio', { name: 'Production URL' })).toBeDisabled();
			expect(
				within(within(modal).getByTestId('mcp-client-setup-steps')).getAllByRole('textbox')[0],
			).toHaveValue('http://localhost:5678/mcp-servers/sales-tools/preview');
		});

		it('restores the published draft and refreshes the tools only after confirmation', async () => {
			api.revertMcpServer.mockResolvedValue({
				...server,
				name: 'Original name',
				publishState: { ...server.publishState, hasPendingChanges: false },
			});
			await renderPage();
			const contents = screen.getByTestId('mcp-server-contents');
			const refreshKey = contents.dataset.refreshKey;

			await userEvent.click(screen.getByRole('button', { name: 'Publish options' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: 'Revert changes' }));
			const dialog = await screen.findByRole('dialog', { name: 'Revert changes?' });
			expect(api.revertMcpServer).not.toHaveBeenCalled();
			await userEvent.click(within(dialog).getByRole('button', { name: 'Revert changes' }));

			expect(api.revertMcpServer).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				server.id,
				server.draftVersionId,
			);
			expect(screen.getByTestId('mcp-server-name')).toHaveTextContent('Original name');
			expect(screen.getByRole('button', { name: 'Published' })).toBeDisabled();
			expect(contents.dataset.refreshKey).not.toBe(refreshKey);
			expect(dialog).not.toBeInTheDocument();
		});

		it('enables Share on the Access tab when a revert restores a working tool', async () => {
			route.name = MCP_SERVER_CONNECTIONS_VIEW;
			api.getMcpServer.mockResolvedValueOnce({ ...server, tools: [] });
			api.getMcpServer.mockResolvedValue(publishedServer);
			api.revertMcpServer.mockResolvedValue({ ...publishedServer, tools: undefined });
			await renderPage();
			const share = screen.getByTestId('mcp-server-share-button');
			expect(share).toHaveAccessibleDescription('Add a tool first');

			await userEvent.click(screen.getByRole('button', { name: 'Publish options' }));
			await userEvent.click(await screen.findByRole('menuitem', { name: 'Revert changes' }));
			const dialog = await screen.findByRole('dialog', { name: 'Revert changes?' });
			await userEvent.click(within(dialog).getByRole('button', { name: 'Revert changes' }));

			await waitFor(() => expect(share).not.toHaveAttribute('aria-disabled'));
			await userEvent.click(share);
			expect(copy).toHaveBeenCalledWith('http://localhost:5678/mcp-share/sales-tools');
		});

		it('loads the publish state again when a tool change moves the draft', async () => {
			api.getMcpServer.mockResolvedValueOnce(publishedServer);
			await renderPage();
			expect(screen.getByTestId('mcp-server-publish-button')).toHaveTextContent('Published');

			api.getMcpServer.mockResolvedValueOnce(server);
			await userEvent.click(screen.getByTestId('stub-draft-changed'));

			await waitFor(() =>
				expect(screen.getByTestId('mcp-server-publish-button')).toHaveTextContent(
					/^\s*Publish\s*$/,
				),
			);
			expect(screen.getByTestId('mcp-server-publish-indicator')).toHaveAttribute(
				'data-state',
				'changes',
			);
		});
	});

	describe('apps', () => {
		const app = {
			id: 'report',
			name: 'Sales report',
			html: '<h1>Report</h1>',
			entryToolIds: [server.tools[0].id],
			appOnlyToolIds: [],
			sharedToolIds: [],
			samples: { get_pipeline: { data: [] } },
		};
		/** The params of the route now. Another test can replace the object. */
		const params = () => route.params as Record<string, string>;

		afterEach(() => {
			delete params().appId;
		});

		it('links an app to a page with its own URL', async () => {
			await renderPage();
			const { appRoute } = screen.getByTestId('mcp-server-contents').dataset;
			expect(JSON.parse(appRoute!)).toEqual({
				name: MCP_SERVER_APP_VIEW,
				params: { projectId: 'project-1', serverId: server.id, appId: 'report' },
			});
		});

		it('shows the page of the app in place of the server, and goes back to the server', async () => {
			route.name = MCP_SERVER_APP_VIEW;
			params().appId = 'report';
			capabilityRegistry.provide(capabilities.projectPermissions, {
				scopesFor: () => BUILDER,
				isReadOnly: () => false,
			});
			renderComponent();

			expect(await screen.findByTestId('mcp-server-app-page')).toHaveAttribute(
				'data-app-id',
				'report',
			);
			expect(screen.queryByTestId('mcp-server-tabs')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-contents')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-server-name')).not.toBeInTheDocument();

			await userEvent.click(screen.getByTestId('stub-app-back'));
			expect(push).toHaveBeenCalledWith({
				name: MCP_SERVER_VIEW,
				params: { projectId: 'project-1', serverId: server.id },
			});
		});

		it('shows the top of the page of an app that opens from a scrolled server page', async () => {
			await renderPage();
			const scroller = screen.getByTestId('mcp-server-scroll-area');
			scroller.scrollTop = 480;

			liveRoute.current!.name = MCP_SERVER_APP_VIEW;
			liveRoute.current!.params = { ...liveRoute.current!.params, appId: 'report' } as never;

			await screen.findByTestId('mcp-server-app-page');
			expect(scroller.scrollTop).toBe(0);
		});

		it('opens the Assistant with a request to change the app', async () => {
			provideAssistant();
			openServer.mockResolvedValue(true);
			route.name = MCP_SERVER_APP_VIEW;
			params().appId = 'report';
			capabilityRegistry.provide(capabilities.projectPermissions, {
				scopesFor: () => BUILDER,
				isReadOnly: () => false,
			});
			renderComponent();

			await userEvent.click(await screen.findByTestId('stub-app-assistant'));
			expect(openServer).toHaveBeenCalledWith({
				serverId: server.id,
				projectId: 'project-1',
				serverName: 'Sales tools',
				prefill: {
					text: 'Change the app "Sales report": ',
					prefillType: 'mcp_server_build_prompt',
				},
			});
			// The page of the server next to the chat opens on this app.
			expect(takeMcpServerAppFocus(server.id)).toBe('report');
		});

		it('does not keep the app for a later chat when the Assistant did not open', async () => {
			provideAssistant();
			openServer.mockResolvedValue(false);
			route.name = MCP_SERVER_APP_VIEW;
			params().appId = 'report';
			capabilityRegistry.provide(capabilities.projectPermissions, {
				scopesFor: () => BUILDER,
				isReadOnly: () => false,
			});
			renderComponent();

			await userEvent.click(await screen.findByTestId('stub-app-assistant'));
			await waitFor(() => expect(openServer).toHaveBeenCalled());
			expect(takeMcpServerAppFocus(server.id)).toBeNull();
		});

		describe('next to the Assistant chat', () => {
			const routeParams = { ...route.params };

			beforeEach(() => {
				route.name = 'InstanceAiThread';
				liveRoute.current!.params = { threadId: 'thread-1' } as unknown as typeof route.params;
				capabilityRegistry.provide(capabilities.projectPermissions, {
					scopesFor: () => BUILDER,
					isReadOnly: () => false,
				});
			});

			afterEach(() => {
				liveRoute.current!.params = { ...routeParams };
			});

			function renderNextToChat() {
				const Host = defineComponent({
					components: { McpServerView },
					template: `<div>
						<McpServerView
							ref="view"
							artifact-mode
							artifact-project-id="project-1"
							artifact-server-id="${server.id}"
						/>
						<button data-test-id="trigger-refresh" type="button" @click="$refs.view.refresh()" />
					</div>`,
				});
				createComponentRenderer(Host, {
					global: { stubs: { McpServerContentsTab: McpServerContentsTabStub } },
				})();
			}

			it('shows the app that the Assistant added or changed, and the server after a removal', async () => {
				renderNextToChat();
				await screen.findByTestId('mcp-server-contents');
				expect(screen.queryByTestId('mcp-server-app-page')).not.toBeInTheDocument();

				// The Assistant built an app: the preview of the app shows at once.
				api.getMcpServer.mockResolvedValue({ ...server, apps: [app] });
				await userEvent.click(screen.getByTestId('trigger-refresh'));
				expect(await screen.findByTestId('mcp-server-app-page')).toHaveAttribute(
					'data-app-id',
					'report',
				);

				// The user goes back to the server. A change of another thing keeps the user there.
				await userEvent.click(screen.getByTestId('stub-app-back'));
				api.getMcpServer.mockResolvedValue({ ...server, name: 'Revenue tools', apps: [app] });
				await userEvent.click(screen.getByTestId('trigger-refresh'));
				await waitFor(() =>
					expect(screen.getByTestId('mcp-server-name')).toHaveTextContent('Revenue tools'),
				);
				expect(screen.queryByTestId('mcp-server-app-page')).not.toBeInTheDocument();

				// A change of the app shows its page again.
				api.getMcpServer.mockResolvedValue({ ...server, apps: [{ ...app, html: '<h1>New</h1>' }] });
				await userEvent.click(screen.getByTestId('trigger-refresh'));
				await screen.findByTestId('mcp-server-app-page');

				api.getMcpServer.mockResolvedValue({ ...server, apps: [] });
				await userEvent.click(screen.getByTestId('trigger-refresh'));
				await screen.findByTestId('mcp-server-contents');
				expect(screen.queryByTestId('mcp-server-app-page')).not.toBeInTheDocument();
				// The chat is next to the page, so no route changes.
				expect(push).not.toHaveBeenCalled();
			});

			it('shows the app that the Assistant changed after the user saved sample data of another app', async () => {
				const other = { ...app, id: 'orders', name: 'Orders' };
				const saved = { ...app, samples: { get_pipeline: { data: [{ total: 1 }] } } };
				api.getMcpServer.mockResolvedValue({ ...server, apps: [app, other] });
				requestMcpServerAppFocus(server.id, 'report');
				renderNextToChat();
				await screen.findByTestId('mcp-server-app-page');

				Object.assign(savedApp, { server, apps: [saved, other] });
				await userEvent.click(screen.getByTestId('stub-app-save'));

				api.getMcpServer.mockResolvedValue({
					...server,
					apps: [saved, { ...other, html: '<h1>New</h1>' }],
				});
				await userEvent.click(screen.getByTestId('trigger-refresh'));
				await waitFor(() =>
					expect(screen.getByTestId('mcp-server-app-page')).toHaveAttribute(
						'data-app-id',
						'orders',
					),
				);
			});

			it('opens on the app that the user sent to the Assistant', async () => {
				api.getMcpServer.mockResolvedValue({ ...server, apps: [app] });
				requestMcpServerAppFocus(server.id, 'report');
				renderNextToChat();
				expect(await screen.findByTestId('mcp-server-app-page')).toHaveAttribute(
					'data-app-id',
					'report',
				);
				// The request applies one time. A later tab of the server opens on the server.
				expect(takeMcpServerAppFocus(server.id)).toBeNull();
			});
		});
	});
});
