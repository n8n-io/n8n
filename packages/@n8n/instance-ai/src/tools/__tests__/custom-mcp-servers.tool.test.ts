import type {
	InstanceAiPermissions,
	McpServerChangeset,
	McpServerResponse,
	McpServerToolResponse,
} from '@n8n/api-types';
import type { Mock } from 'vitest';

import { executeTool, parseToolInput } from '../../__tests__/tool-test-utils';
import type { InstanceAiContext, InstanceAiCustomMcpServerService } from '../../types';
import { createCustomMcpServersTool } from '../custom-mcp-servers.tool';

const DRAFT_NOTE = 'The change goes to the draft. Publish the server to make it live.';
const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const DRAFT_VERSION_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a06';
const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a02';

const server: McpServerResponse = {
	id: SERVER_ID,
	projectId: 'project-1',
	project: { name: 'Marketing', type: 'team' },
	name: 'Marketing Tools',
	slug: 'marketing-tools',
	publishedSlug: 'marketing-tools',
	description: 'Tools for the campaign team',
	draftVersionId: DRAFT_VERSION_ID,
	publishState: {
		status: 'published',
		hasPendingChanges: false,
		publishedVersionNumber: 1,
		draftVersionId: DRAFT_VERSION_ID,
	},
	createdAt: '2026-11-20T00:00:00.000Z',
	updatedAt: '2026-11-21T00:00:00.000Z',
};

const tool: McpServerToolResponse = {
	id: TOOL_ID,
	serverId: SERVER_ID,
	kind: 'workflow',
	targetId: 'workflow-1',
	toolName: 'get_campaign_stats',
	description: 'Reads the stats of one campaign',
	draftSource: 'defaults',
	position: 0,
	brokenReason: null,
	unpublishedChange: null,
	createdAt: '2026-11-20T00:00:00.000Z',
	updatedAt: '2026-11-20T00:00:00.000Z',
};

const app = {
	id: 'stats',
	name: 'Stats',
	html: '<output>Campaign</output>',
	entryToolIds: [TOOL_ID],
	appOnlyToolIds: [],
	sharedToolIds: [],
	samples: { get_campaign_stats: { data: [{ impressions: 7 }] } },
};

const agentTool: McpServerToolResponse = {
	...tool,
	id: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a03',
	kind: 'agent',
	targetId: 'agent-1',
	toolName: 'support_agent',
	description: 'Answers support questions',
	brokenReason: 'needs_approval',
};

const nodeTool: McpServerToolResponse = {
	...tool,
	id: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a04',
	kind: 'node',
	targetId: null,
	toolName: 'send_slack_message',
	description: 'Sends a message to Slack',
	nodeName: 'Send Slack message',
	nodeType: 'n8n-nodes-base.slackTool',
};

const slackNode = {
	name: 'Send Slack message',
	nodeType: 'n8n-nodes-base.slackTool',
	nodeTypeVersion: 2.3,
	nodeParameters: {
		channelId: 'C123',
		text: "={{ $fromAI('text', 'The message text', 'string') }}",
	},
	credentials: { slackApi: { id: 'cred-1', name: 'Slack account' } },
};

const skill: McpServerToolResponse = {
	...tool,
	id: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a05',
	kind: 'skill',
	targetId: 'skill-1',
	toolName: 'Brand voice',
	description: 'Write in our voice',
};

const changeset: McpServerChangeset = {
	draftVersionId: DRAFT_VERSION_ID,
	publishedVersionNumber: 1,
	name: { published: server.name, draft: server.name },
	slug: { published: 'old-tools', draft: server.slug },
	description: { published: '', draft: server.description },
	capabilities: [
		{
			key: TOOL_ID,
			kind: 'workflow',
			name: 'get_campaign_stats',
			previousName: null,
			change: 'added',
		},
	],
	blockers: [],
};
const detail = {
	...server,
	publishedSlug: 'old-tools',
	publishState: { ...server.publishState, hasPendingChanges: true },
	serverUrl: 'https://n8n.test/mcp-servers/old-tools',
	previewUrl: 'https://n8n.test/mcp-servers/marketing-tools/preview',
	changeset,
	tools: [tool],
	toolDraftsAvailable: true,
};

type ServiceMock = { [K in keyof InstanceAiCustomMcpServerService]: Mock };

function createService(): ServiceMock {
	return {
		list: vi.fn().mockResolvedValue([server]),
		get: vi.fn().mockResolvedValue(detail),
		getServer: vi.fn().mockResolvedValue(server),
		getTool: vi.fn().mockResolvedValue({ server, tool, toolDraftsAvailable: true }),
		workflowNames: vi.fn().mockResolvedValue([]),
		assertCanWrite: vi.fn().mockResolvedValue(undefined),
		publish: vi.fn().mockResolvedValue(server),
		unpublish: vi.fn().mockResolvedValue(server),
		revert: vi.fn().mockResolvedValue(server),
		create: vi.fn().mockResolvedValue(server),
		update: vi.fn().mockResolvedValue(server),
		delete: vi.fn().mockResolvedValue(undefined),
		listToolCandidates: vi.fn().mockResolvedValue({ candidates: [], unusable: 0, more: false }),
		addTools: vi.fn().mockResolvedValue([tool]),
		updateTool: vi.fn().mockResolvedValue(tool),
		generateTool: vi.fn().mockResolvedValue({ status: 'drafted', tool }),
		removeTool: vi.fn().mockResolvedValue(undefined),
		listAgentCandidates: vi.fn().mockResolvedValue([]),
		addAgentTool: vi.fn().mockResolvedValue(agentTool),
		checkNodeTool: vi.fn().mockResolvedValue(undefined),
		addNodeTool: vi.fn().mockResolvedValue(nodeTool),
		getToolDetail: vi.fn().mockResolvedValue({
			...nodeTool,
			sourceName: null,
			inputs: [],
			outputs: null,
			node: slackNode,
		}),
		updateNodeTool: vi.fn().mockResolvedValue(nodeTool),
		listSkillCandidates: vi.fn().mockResolvedValue({ candidates: [], more: false }),
		skillNames: vi.fn().mockResolvedValue([]),
		addSkills: vi.fn().mockResolvedValue([skill]),
	};
}

function createContext(
	service: ServiceMock,
	overrides: Partial<Omit<InstanceAiContext, 'permissions'>> & {
		permissions?: Partial<InstanceAiPermissions>;
	} = {},
): InstanceAiContext {
	return {
		userId: 'user-1',
		customMcpServerService: service,
		credentialService: {
			get: vi.fn(async (id: string) => ({ id, name: `Stored name of ${id}`, type: 'slackApi' })),
		},
		nodeService: { getDescription: vi.fn().mockRejectedValue(new Error('Unknown node type')) },
		permissions: {},
		...overrides,
	} as unknown as InstanceAiContext;
}

function suspendCtx(suspend: Mock) {
	return { resumeData: undefined, suspend } as never;
}

function resumeCtx(approved: boolean, scope?: 'once' | 'session') {
	return { resumeData: { approved, ...(scope ? { scope } : {}) }, suspend: vi.fn() } as never;
}

describe('custom-mcp-servers tool', () => {
	let service: ServiceMock;

	beforeEach(() => {
		service = createService();
	});

	it('lists the servers of a project', async () => {
		const tool = createCustomMcpServersTool(createContext(service));

		const result = await executeTool(tool, { action: 'list', projectId: 'project-1' });

		expect(service.list).toHaveBeenCalledWith('project-1');
		expect(result).toEqual({
			servers: [
				{
					id: SERVER_ID,
					projectId: 'project-1',
					projectName: 'Marketing',
					name: 'Marketing Tools',
					slug: 'marketing-tools',
					description: 'Tools for the campaign team',
				},
			],
		});
	});

	it('reads the draft apps and tools, and says whether "Generate" works', async () => {
		service.get.mockResolvedValue({ ...detail, apps: [app] });
		const tool = createCustomMcpServersTool(createContext(service));

		const result = await executeTool(tool, {
			action: 'get',
			serverId: SERVER_ID,
			projectId: 'project-1',
		});

		expect(service.get).toHaveBeenCalledWith({ serverId: SERVER_ID, projectId: 'project-1' });
		expect(result).toEqual({
			server: {
				id: SERVER_ID,
				projectId: 'project-1',
				projectName: 'Marketing',
				name: 'Marketing Tools',
				slug: 'marketing-tools',
				description: 'Tools for the campaign team',
				publishState: detail.publishState,
				serverUrl: 'https://n8n.test/mcp-servers/old-tools',
				previewUrl: 'https://n8n.test/mcp-servers/marketing-tools/preview',
				changeset,
				// The overview has no HTML and no sample data: one app can use 100,000 characters.
				apps: [
					{
						id: 'stats',
						name: 'Stats',
						entryToolIds: [TOOL_ID],
						appOnlyToolIds: [],
						sharedToolIds: [],
						sampleToolNames: ['get_campaign_stats'],
						htmlLength: app.html.length,
					},
				],
			},
			tools: [
				{
					id: TOOL_ID,
					kind: 'workflow',
					workflowId: 'workflow-1',
					toolName: 'get_campaign_stats',
					description: 'Reads the stats of one campaign',
					brokenReason: null,
				},
			],
			generateAvailable: true,
		});
	});

	it('reads the HTML and samples of one app with appId, without its inline base64 data', async () => {
		const photo = 'iVBORw0KGgo'.repeat(40);
		service.get.mockResolvedValue({
			...detail,
			apps: [{ ...app, html: `<img src="data:image/png;base64,${photo}">` }],
		});
		const tool = createCustomMcpServersTool(createContext(service));

		const result = await executeTool(tool, { action: 'get', serverId: SERVER_ID, appId: 'stats' });

		expect(result).toMatchObject({
			app: {
				id: 'stats',
				html: expect.stringMatching(
					/^<img src="data:image\/png;base64,\[base64 [0-9a-f]{8}, 440 characters omitted\]">$/,
				),
				samples: app.samples,
			},
		});
		expect(
			await executeTool(tool, { action: 'get', serverId: SERVER_ID, appId: 'support' }),
		).toEqual({ success: false, refused: true, reason: 'The server has no app "support".' });
	});

	it.each(['publish', 'unpublish', 'revert'] as const)(
		'requires separate approval for %s even with a session grant',
		async (action) => {
			const context = createContext(service, {
				sessionApprovedToolKeys: new Set([`custom-mcp-servers:${action}`]),
			});
			const input = { action, serverId: SERVER_ID, versionName: 'Add stats' };
			const suspend = vi.fn();
			const mcp = createCustomMcpServersTool(context);
			await executeTool(mcp, input, suspendCtx(suspend));
			const [card, options] = suspend.mock.calls[0];
			expect(card.message).toContain('Added: get_campaign_stats');
			expect(card.message).toContain('old-tools');
			if (action === 'unpublish') expect(card.severity).toBe('destructive');
			if (action === 'publish') expect(card.message).toContain(detail.previewUrl);
			const denied = await executeTool(mcp, input, resumeCtx(false));
			expect(denied).toMatchObject({ denied: true });
			expect(service[action]).not.toHaveBeenCalled();

			const result = await executeTool(mcp, input, { ...options, resumeData: { approved: true } });
			expect(result).toMatchObject({
				success: true,
				serverMutated: true,
				server: { id: SERVER_ID },
			});
			const ref = { serverId: SERVER_ID, projectId: undefined };
			if (action === 'publish') {
				expect(service.publish).toHaveBeenCalledWith(ref, {
					draftVersionId: DRAFT_VERSION_ID,
					versionName: 'Add stats',
				});
			} else if (action === 'revert') {
				expect(service.revert).toHaveBeenCalledWith(ref, DRAFT_VERSION_ID);
			} else {
				expect(service.unpublish).toHaveBeenCalledWith(ref);
			}
		},
	);

	it('shows app visibility changes by tool name before publishing', async () => {
		const appChanges = [
			{
				id: 'stats',
				name: 'Stats',
				change: 'changed',
				before: { entry: ['get_campaign_stats'], appOnly: [], shared: ['send_slack_message'] },
				after: { entry: ['get_campaign_stats'], appOnly: ['send_slack_message'], shared: [] },
			},
		];
		service.get.mockResolvedValue({ ...detail, changeset: { ...changeset, appChanges } });
		const suspend = vi.fn();
		await executeTool(
			createCustomMcpServersTool(createContext(service)),
			{ action: 'publish', serverId: SERVER_ID, versionName: 'Adjust visibility' },
			suspendCtx(suspend),
		);
		const [{ message }] = suspend.mock.calls[0];
		expect(message).toContain('Changed app "Stats"');
		expect(message).toContain(
			'Before: Entry: get_campaign_stats; App only: none; Shared: send_slack_message',
		);
		expect(message).toContain(
			'After: Entry: get_campaign_stats; App only: send_slack_message; Shared: none',
		);
	});

	it('summarizes HTML and sample changes without repeating unchanged tools at publish', async () => {
		const access = { entry: ['get_campaign_stats'], appOnly: [], shared: [] };
		const appChanges: McpServerChangeset['appChanges'] = [
			{
				id: 'stats',
				name: 'Stats',
				change: 'changed',
				before: access,
				after: { ...access },
				sourceChanged: true,
				samplesChanged: true,
			},
		];
		service.get.mockResolvedValue({ ...detail, changeset: { ...changeset, appChanges } });
		const suspend = vi.fn();
		await executeTool(
			createCustomMcpServersTool(createContext(service)),
			{ action: 'publish', serverId: SERVER_ID, versionName: 'New layout' },
			suspendCtx(suspend),
		);
		const [{ message }] = suspend.mock.calls[0];
		expect(message).toContain('Changed app "Stats" — HTML and samples changed');
		expect(message.match(/Entry: get_campaign_stats/g)).toHaveLength(1);
	});

	it('returns the names of blocking dependencies instead of asking to publish', async () => {
		const blockers = [
			{ kind: 'workflow', targetName: 'Campaign stats', reason: 'not_published' },
			{ kind: 'agent', targetName: 'Campaign assistant', reason: 'not_published' },
		];
		service.get.mockResolvedValue({ ...detail, changeset: { ...changeset, blockers } });
		const suspend = vi.fn();
		const result = await executeTool(
			createCustomMcpServersTool(createContext(service)),
			{ action: 'publish', serverId: SERVER_ID, versionName: 'Update tools' },
			suspendCtx(suspend),
		);
		expect(result).toMatchObject({
			success: false,
			refused: true,
			blockers,
			previewUrl: detail.previewUrl,
		});
		expect(suspend).not.toHaveBeenCalled();
		expect(service.publish).not.toHaveBeenCalled();
	});

	it.each(['publish', 'revert'])(
		'does not offer to %s when the draft is already live',
		async (action) => {
			service.get.mockResolvedValue({ ...detail, publishState: server.publishState });
			const suspend = vi.fn();
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action, serverId: SERVER_ID, versionName: 'Update tools' },
				suspendCtx(suspend),
			);
			expect(result).toMatchObject({ success: false, refused: true });
			expect(suspend).not.toHaveBeenCalled();
		},
	);

	it.each(['revert', 'unpublish'])('does not offer to %s an unpublished server', async (action) => {
		service.get.mockResolvedValue({
			...detail,
			publishState: { status: 'unpublished', publishedVersionNumber: null },
		});
		const suspend = vi.fn();
		const result = await executeTool(
			createCustomMcpServersTool(createContext(service)),
			{ action, serverId: SERVER_ID },
			suspendCtx(suspend),
		);
		expect(result).toMatchObject({ success: false, refused: true });
		expect(suspend).not.toHaveBeenCalled();
	});

	describe('create', () => {
		const input = {
			action: 'create',
			projectId: 'project-1',
			name: 'Marketing Tools',
			description: 'Tools for the campaign team',
		};

		it('asks for approval first, with the server name on the card', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(service.create).not.toHaveBeenCalled();
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'Marketing Tools',
					message: `Create a custom MCP server at the URL /mcp-servers/marketing-tools. ${DRAFT_NOTE}`,
					severity: 'info',
				}),
			);
		});

		it('refuses without a card when the name gives no slug', async () => {
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ ...input, name: 'マーケティング' },
				suspendCtx(suspend),
			);

			expect(result).toMatchObject({ success: false, refused: true });
			expect(suspend).not.toHaveBeenCalled();
			expect(service.assertCanWrite).not.toHaveBeenCalled();
		});

		it('creates the server after the approval', async () => {
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				resumeCtx(true),
			);

			expect(service.create).toHaveBeenCalledWith({
				projectId: 'project-1',
				name: 'Marketing Tools',
				slug: 'marketing-tools',
				description: 'Tools for the campaign team',
			});
			expect(result).toMatchObject({ success: true, server: { id: SERVER_ID } });
			expect(result).not.toHaveProperty('serverMutated');
		});

		it('creates nothing when the user denies', async () => {
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				resumeCtx(false),
			);

			expect(service.create).not.toHaveBeenCalled();
			expect(result).toEqual({ success: false, denied: true, reason: 'User denied the action' });
		});

		it('does not ask again in this conversation after an approval for the session', async () => {
			const grantSessionToolApproval = vi.fn();
			await executeTool(
				createCustomMcpServersTool(createContext(service, { grantSessionToolApproval })),
				input,
				resumeCtx(true, 'session'),
			);
			expect(grantSessionToolApproval).toHaveBeenCalledWith('custom-mcp-servers:create');

			const suspend = vi.fn();
			await executeTool(
				createCustomMcpServersTool(
					createContext(service, {
						sessionApprovedToolKeys: new Set(['custom-mcp-servers:create']),
					}),
				),
				input,
				suspendCtx(suspend),
			);

			expect(suspend).not.toHaveBeenCalled();
			expect(service.create).toHaveBeenCalledTimes(2);
		});

		it('keeps the grant to this action, so other writes still ask', async () => {
			const context = createContext(service, {
				sessionApprovedToolKeys: new Set(['custom-mcp-servers:create']),
			});
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(context),
				{ action: 'add-tools', serverId: SERVER_ID, workflowIds: ['workflow-2'] },
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalled();
			expect(service.addTools).not.toHaveBeenCalled();
		});
	});

	describe('write access', () => {
		it.each<[Record<string, unknown>, string]>([
			[{ action: 'delete', serverId: SERVER_ID, projectId: 'project-2' }, 'delete'],
			[{ action: 'update', serverId: SERVER_ID, name: 'Other' }, 'update'],
			[{ action: 'remove-tool', serverId: SERVER_ID, toolId: TOOL_ID }, 'update'],
			[{ action: 'create', name: 'Sales Tools' }, 'create'],
			[{ action: 'add-tools', serverId: SERVER_ID, workflowIds: ['workflow-1'] }, 'update'],
			[{ action: 'update-tool', serverId: SERVER_ID, toolId: TOOL_ID, toolName: 'x_y' }, 'update'],
			[{ action: 'generate', serverId: SERVER_ID, toolId: TOOL_ID }, 'update'],
			[{ action: 'add-agent-tool', serverId: SERVER_ID, agentId: 'agent-1' }, 'update'],
			[{ action: 'add-node-tool', serverId: SERVER_ID, node: slackNode }, 'update'],
			[{ action: 'add-skills', serverId: SERVER_ID, skillIds: ['skill-1'] }, 'update'],
		])('shows no card when the user cannot make the change: %j', async (input, change) => {
			service.assertCanWrite.mockRejectedValue(
				new Error('User does not have the required permissions in this project'),
			);
			const suspend = vi.fn();

			await expect(
				executeTool(createCustomMcpServersTool(createContext(service)), input, suspendCtx(suspend)),
			).rejects.toThrow('User does not have the required permissions in this project');

			expect(service.assertCanWrite).toHaveBeenCalledWith(input.projectId, change);
			expect(suspend).not.toHaveBeenCalled();
		});

		it('reads one tool, not the whole server, for a tool card', async () => {
			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action: 'update-tool', serverId: SERVER_ID, toolId: TOOL_ID, description: 'New' },
				suspendCtx(vi.fn()),
			);

			expect(service.getTool).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				TOOL_ID,
			);
			expect(service.get).not.toHaveBeenCalled();
		});
	});

	describe('delete', () => {
		const input = { action: 'delete', serverId: SERVER_ID, projectId: 'project-1' };

		it('asks first, with a destructive card that names the server', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(service.delete).not.toHaveBeenCalled();
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'Marketing Tools',
					message:
						'Delete the server. AI clients lose access to its tools now. Its URL /mcp-servers/marketing-tools stays reserved. You cannot undo this.',
					severity: 'destructive',
				}),
			);
		});

		it('asks again even when the user allowed other writes for this conversation', async () => {
			const suspend = vi.fn();
			const context = createContext(service, {
				sessionApprovedToolKeys: new Set([
					'custom-mcp-servers:delete',
					'custom-mcp-servers:create',
				]),
			});

			await executeTool(createCustomMcpServersTool(context), input, suspendCtx(suspend));

			expect(suspend).toHaveBeenCalled();
			expect(service.delete).not.toHaveBeenCalled();
		});

		it('deletes the server after the approval', async () => {
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				resumeCtx(true),
			);

			expect(service.delete).toHaveBeenCalledWith({ serverId: SERVER_ID, projectId: 'project-1' });
			expect(result).toEqual({ success: true, serverMutated: true, serverId: SERVER_ID });
		});

		it('deletes without asking when an admin always allows it', async () => {
			const suspend = vi.fn();
			const context = createContext(service, { permissions: { deleteMcpServer: 'always_allow' } });

			await executeTool(createCustomMcpServersTool(context), input, suspendCtx(suspend));

			expect(suspend).not.toHaveBeenCalled();
			expect(service.delete).toHaveBeenCalled();
		});

		it('refuses when an admin blocked it', async () => {
			const suspend = vi.fn();
			const context = createContext(service, { permissions: { deleteMcpServer: 'blocked' } });

			const result = await executeTool(
				createCustomMcpServersTool(context),
				input,
				suspendCtx(suspend),
			);

			expect(result).toEqual({ success: false, denied: true, reason: 'Action blocked by admin' });
			expect(suspend).not.toHaveBeenCalled();
			expect(service.delete).not.toHaveBeenCalled();
		});
	});

	it('asks before it changes the name or the description of a server', async () => {
		const tool = createCustomMcpServersTool(createContext(service));
		const input = { action: 'update', serverId: SERVER_ID, name: 'Campaign Tools' };
		const suspend = vi.fn();

		await executeTool(tool, input, suspendCtx(suspend));
		expect(suspend).toHaveBeenCalledWith(
			expect.objectContaining({
				resourceName: 'Marketing Tools',
				message: `Rename the server to "Campaign Tools". ${DRAFT_NOTE}`,
				severity: 'info',
			}),
		);
		expect(service.update).not.toHaveBeenCalled();

		await executeTool(tool, input, resumeCtx(true));
		expect(service.update).toHaveBeenCalledWith(
			{ serverId: SERVER_ID, projectId: undefined },
			{ name: 'Campaign Tools' },
		);
	});

	it('refuses before approval when an HTML edit of an app does not apply', async () => {
		service.get.mockResolvedValue({ ...detail, apps: [app] });
		const suspend = vi.fn();
		const result = await executeTool(
			createCustomMcpServersTool(createContext(service)),
			{
				action: 'update',
				serverId: SERVER_ID,
				app: { id: 'stats', htmlEdits: [{ oldString: 'Leads', newString: 'Reach' }] },
			},
			suspendCtx(suspend),
		);
		expect(result).toMatchObject({
			refused: true,
			reason: expect.stringContaining('does not contain "Leads"'),
		});
		expect(suspend).not.toHaveBeenCalled();
		expect(service.update).not.toHaveBeenCalled();
	});

	it('changes only the sent part of one app, and names the edit without showing its contents', async () => {
		const support = {
			...app,
			id: 'support',
			name: 'Support',
			entryToolIds: [agentTool.id],
			samples: { support_agent: { data: 'Example reply' } },
		};
		service.get.mockResolvedValue({ ...detail, tools: [tool, agentTool], apps: [app, support] });
		const mcp = createCustomMcpServersTool(createContext(service));
		const input = {
			action: 'update',
			serverId: SERVER_ID,
			app: { id: 'stats', htmlEdits: [{ oldString: 'Campaign', newString: 'New view' }] },
		};
		const suspend = vi.fn();
		await executeTool(mcp, input, suspendCtx(suspend));
		const [{ message, severity }] = suspend.mock.calls[0];
		expect(message).toContain('"Stats" (stats) — HTML changed');
		expect(message).not.toMatch(/Support|New view|Campaign|Example reply/);
		// The tools of the apps did not change, so the card does not list them again.
		expect(message).not.toMatch(/Entry:|Visibility applies/);
		expect(severity).toBe('info');

		await executeTool(mcp, input, resumeCtx(true));
		// The save names the draft that the patch read, so a change in between fails the save.
		expect(service.update).toHaveBeenCalledWith(
			{ serverId: SERVER_ID, projectId: undefined },
			{
				apps: [{ ...app, html: '<output>New view</output>' }, support],
				draftVersionId: DRAFT_VERSION_ID,
			},
		);
	});

	it('does not apply an approval to a draft that the card did not show', async () => {
		const before = { ...detail, tools: [tool, nodeTool], apps: [app] };
		service.get.mockResolvedValue(before);
		const mcp = createCustomMcpServersTool(createContext(service));
		const input = { action: 'update', serverId: SERVER_ID, app: { id: 'stats', remove: true } };
		const suspend = vi.fn();
		await executeTool(mcp, input, suspendCtx(suspend));
		const [, options] = suspend.mock.calls[0];
		expect(options).toEqual({ continuation: DRAFT_VERSION_ID });

		// An editor changes the draft while the card is open.
		service.get.mockResolvedValue({
			...before,
			apps: [{ ...app, appOnlyToolIds: [nodeTool.id] }],
			changeset: { ...before.changeset, draftVersionId: 'a-newer-draft' },
		});
		const result = await executeTool(mcp, input, {
			resumeData: { approved: true },
			suspend: vi.fn(),
			...options,
		} as never);
		expect(result).toMatchObject({
			success: false,
			refused: true,
			reason: expect.stringContaining('The draft changed while the approval was open'),
		});
		expect(service.update).not.toHaveBeenCalled();
	});

	it('shows the visibility of the tools by name when an app gets other tools', async () => {
		service.get.mockResolvedValue({ ...detail, tools: [tool, nodeTool, agentTool], apps: [app] });
		const links = { appOnlyToolIds: [nodeTool.id], sharedToolIds: [agentTool.id] };
		const suspend = vi.fn();
		await executeTool(
			createCustomMcpServersTool(createContext(service)),
			{ action: 'update', serverId: SERVER_ID, app: { id: 'stats', ...links } },
			suspendCtx(suspend),
		);
		expect(suspend).toHaveBeenCalledWith(
			expect.objectContaining({
				message: expect.stringContaining(
					'Entry: get_campaign_stats; App only: send_slack_message; Shared: support_agent',
				),
				severity: 'warning',
			}),
			{ continuation: DRAFT_VERSION_ID },
		);
		expect(suspend.mock.calls[0][0].message).toContain(
			'\nThe change goes to the draft. Publish the server to make it live.',
		);
	});

	it.each([
		['a removal', { remove: true }, 'destructive', 'Remove the app "Stats"'],
		['a change of the tools', { appOnlyToolIds: [nodeTool.id] }, 'warning', 'send_slack_message'],
		['new image domains', { imageDomains: ['cdn.example.com'] }, 'warning', 'cdn.example.com'],
	])('asks for %s also with a session grant', async (_, change, severity, text) => {
		service.get.mockResolvedValue({ ...detail, tools: [tool, nodeTool], apps: [app] });
		const suspend = vi.fn();
		await executeTool(
			createCustomMcpServersTool(
				createContext(service, {
					sessionApprovedToolKeys: new Set(['custom-mcp-servers:update']),
				}),
			),
			{ action: 'update', serverId: SERVER_ID, app: { id: 'stats', ...change } },
			suspendCtx(suspend),
		);
		expect(suspend).toHaveBeenCalledWith(
			expect.objectContaining({ severity, message: expect.stringContaining(text) }),
			{ continuation: DRAFT_VERSION_ID },
		);
		expect(service.update).not.toHaveBeenCalled();
	});

	it('reads the fields of a tool without the data of the last run', async () => {
		service.get.mockResolvedValue({ ...detail, apps: [app] });
		service.getToolDetail.mockResolvedValue({
			...tool,
			sourceName: 'Stats',
			inputs: [],
			outputs: [{ name: 'clicks', type: 'number' }],
			lastResult: { data: [{ clicks: 98765 }] },
		});
		const result = await executeTool(createCustomMcpServersTool(createContext(service)), {
			action: 'get',
			serverId: SERVER_ID,
			toolIds: [tool.id],
		});
		expect(result).toMatchObject({
			toolDetails: [{ id: tool.id, inputs: [], outputs: [{ name: 'clicks', type: 'number' }] }],
		});
		expect(JSON.stringify(result)).not.toContain('98765');
	});

	it('lets a session grant cover edits of the look of an app', async () => {
		service.get.mockResolvedValue({ ...detail, tools: [tool, nodeTool, agentTool], apps: [app] });
		const grantSessionToolApproval = vi.fn();
		const mcp = createCustomMcpServersTool(
			createContext(service, {
				grantSessionToolApproval,
			}),
		);
		const apps = [{ ...app, name: 'Numbers' }];
		const input = {
			action: 'update',
			serverId: SERVER_ID,
			app: { id: 'stats', name: 'Numbers' },
		};
		const suspend = vi.fn();

		await executeTool(mcp, input, suspendCtx(suspend));
		expect(suspend).toHaveBeenCalledOnce();
		expect(service.update).not.toHaveBeenCalled();

		const parsed = parseToolInput(mcp, input);
		if (!parsed.success) throw parsed.error;
		const result = await executeTool(mcp, parsed.data, resumeCtx(true, 'session'));
		expect(service.update).toHaveBeenCalledWith(
			{ serverId: SERVER_ID },
			{ apps, draftVersionId: DRAFT_VERSION_ID },
		);
		expect(result).toMatchObject({ success: true, serverMutated: true });
		expect(grantSessionToolApproval).toHaveBeenCalledWith('custom-mcp-servers:update');
		expect(service.publish).not.toHaveBeenCalled();

		// A later app edit in the same session skips the approval card.
		suspend.mockClear();
		const grantedMcp = createCustomMcpServersTool(
			createContext(service, {
				sessionApprovedToolKeys: new Set(['custom-mcp-servers:update']),
			}),
		);
		const second = await executeTool(grantedMcp, input, suspendCtx(suspend));
		expect(suspend).not.toHaveBeenCalled();
		expect(second).toMatchObject({ success: true, serverMutated: true });
	});

	it('marks its output as untrusted data', () => {
		expect(createCustomMcpServersTool(createContext(service)).outputTrust).toBe('untrusted');
	});

	describe('tool-candidates', () => {
		const candidates = [
			{ workflowId: 'workflow-2', name: 'Lead score', description: null, reason: null },
		];

		it('lists the workflows that can be tools, without asking', async () => {
			service.listToolCandidates.mockResolvedValue({ candidates, unusable: 0, more: false });
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action: 'tool-candidates', serverId: SERVER_ID },
				suspendCtx(suspend),
			);

			expect(result).toEqual({ candidates, more: false, unusableLeftOut: 0 });
			expect(service.listToolCandidates).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				{ query: undefined, limit: 50, includeUnusable: false },
			);
			expect(suspend).not.toHaveBeenCalled();
		});

		it('passes the query and the limit, and says what it left out', async () => {
			service.listToolCandidates.mockResolvedValue({ candidates, unusable: 3, more: true });

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{
					action: 'tool-candidates',
					serverId: SERVER_ID,
					query: 'lead',
					limit: 1,
					includeUnusable: false,
				},
				suspendCtx(vi.fn()),
			);

			expect(service.listToolCandidates).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				{ query: 'lead', limit: 1, includeUnusable: false },
			);
			expect(result).toEqual({
				candidates,
				more: true,
				unusableLeftOut: 3,
				note:
					'More workflows fit. Pass a query, or a higher limit, to see them. ' +
					'3 workflows are left out. Pass includeUnusable to see drafts and other excluded workflows.',
			});
		});
	});

	describe('add-tools', () => {
		const input = {
			action: 'add-tools',
			serverId: SERVER_ID,
			workflowIds: ['workflow-2', 'workflow-4'],
		};

		it('names the workflows on the card', async () => {
			service.workflowNames.mockResolvedValue([{ workflowId: 'workflow-2', name: 'Lead score' }]);
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'Marketing Tools',
					message: `Add 2 workflows as tools: Lead score, workflow-4. ${DRAFT_NOTE}`,
					severity: 'info',
				}),
			);
			expect(service.addTools).not.toHaveBeenCalled();
		});

		it.each([0, 101])('shows no card for %i workflows', async (count) => {
			const suspend = vi.fn();
			const workflowIds = Array.from({ length: count }, (_, i) => `workflow-${i}`);

			await expect(
				executeTool(
					createCustomMcpServersTool(createContext(service)),
					{ ...input, workflowIds },
					suspendCtx(suspend),
				),
			).rejects.toThrow('Invalid input. workflowIds:');
			expect(suspend).not.toHaveBeenCalled();
		});

		it('reads only the names of the given workflows for the card', async () => {
			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(vi.fn()),
			);

			expect(service.workflowNames).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				['workflow-2', 'workflow-4'],
			);
			expect(service.listToolCandidates).not.toHaveBeenCalled();
			expect(service.get).not.toHaveBeenCalled();
		});

		it('adds the tools after the approval', async () => {
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				resumeCtx(true),
			);

			expect(service.addTools).toHaveBeenCalledWith({ serverId: SERVER_ID, projectId: undefined }, [
				'workflow-2',
				'workflow-4',
			]);
			expect(result).toMatchObject({
				success: true,
				serverMutated: true,
				server: { id: SERVER_ID, projectId: 'project-1', name: 'Marketing Tools' },
				tools: [{ id: TOOL_ID, toolName: 'get_campaign_stats' }],
			});
		});
	});

	describe('skills', () => {
		it('lists the skill candidates with the search', async () => {
			const page = {
				candidates: [
					{
						skillId: 'skill-1',
						name: 'Brand voice',
						description: 'Write in our voice',
						scope: 'project',
						reason: null,
					},
				],
				more: false,
			};
			service.listSkillCandidates.mockResolvedValue(page);

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action: 'skill-candidates', serverId: SERVER_ID, query: 'brand' },
				suspendCtx(vi.fn()),
			);

			expect(service.listSkillCandidates).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				{ query: 'brand' },
			);
			expect(result).toEqual(page);
		});

		it('names the skills on the card and says that every connected person gets them', async () => {
			service.skillNames.mockResolvedValue([{ skillId: 'skill-1', name: 'Brand voice' }]);
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action: 'add-skills', serverId: SERVER_ID, skillIds: ['skill-1', 'skill-2'] },
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'Marketing Tools',
					message: `Add 2 skills: Brand voice, skill-2. People who connect get them, also when they cannot open the skill in n8n. ${DRAFT_NOTE}`,
					severity: 'info',
				}),
			);
			expect(service.addSkills).not.toHaveBeenCalled();
		});

		it('adds the skills after the approval', async () => {
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action: 'add-skills', serverId: SERVER_ID, skillIds: ['skill-1'] },
				resumeCtx(true),
			);

			expect(service.addSkills).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				['skill-1'],
			);
			expect(result).toMatchObject({
				success: true,
				serverMutated: true,
				skills: [{ id: skill.id, kind: 'skill', skillId: 'skill-1', toolName: 'Brand voice' }],
			});
		});

		it('removes a skill with remove-tool, with a card for a skill', async () => {
			service.getTool.mockResolvedValue({ server, tool: skill, toolDraftsAvailable: true });
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action: 'remove-tool', serverId: SERVER_ID, toolId: skill.id },
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'Brand voice',
					message: `Remove the skill from Marketing Tools. ${DRAFT_NOTE}`,
				}),
			);
		});

		it.each([
			{ action: 'update-tool', serverId: SERVER_ID, toolId: skill.id, description: 'New' },
			{ action: 'generate', serverId: SERVER_ID, toolId: skill.id },
		])('refuses $action for a skill before the card', async (input) => {
			service.getTool.mockResolvedValue({ server, tool: skill, toolDraftsAvailable: true });
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(result).toEqual({
				success: false,
				refused: true,
				reason: 'A skill keeps its own name and description. Edit the skill instead.',
			});
			expect(suspend).not.toHaveBeenCalled();
			expect(service.updateTool).not.toHaveBeenCalled();
			expect(service.generateTool).not.toHaveBeenCalled();
		});
	});

	it('asks before it changes the text of a tool', async () => {
		const tool = createCustomMcpServersTool(createContext(service));
		const input = {
			action: 'update-tool',
			serverId: SERVER_ID,
			toolId: TOOL_ID,
			toolName: 'campaign_stats',
		};
		const suspend = vi.fn();

		await executeTool(tool, input, suspendCtx(suspend));
		expect(suspend).toHaveBeenCalledWith(
			expect.objectContaining({
				resourceName: 'get_campaign_stats',
				message: `Change the tool name to "campaign_stats". ${DRAFT_NOTE}`,
			}),
		);

		const result = await executeTool(tool, input, resumeCtx(true));
		expect(service.updateTool).toHaveBeenCalledWith(
			{ serverId: SERVER_ID, projectId: undefined },
			TOOL_ID,
			{ toolName: 'campaign_stats' },
		);
		expect(result).toMatchObject({
			success: true,
			serverMutated: true,
			server: { id: SERVER_ID, projectId: 'project-1', name: 'Marketing Tools' },
			tool: { id: TOOL_ID },
		});
	});

	it('asks before it removes a tool', async () => {
		const tool = createCustomMcpServersTool(createContext(service));
		const input = { action: 'remove-tool', serverId: SERVER_ID, toolId: TOOL_ID };
		const suspend = vi.fn();

		await executeTool(tool, input, suspendCtx(suspend));
		expect(suspend).toHaveBeenCalledWith(
			expect.objectContaining({
				resourceName: 'get_campaign_stats',
				message: `Remove the tool from Marketing Tools. ${DRAFT_NOTE}`,
				severity: 'warning',
			}),
		);

		const result = await executeTool(tool, input, resumeCtx(true));
		expect(service.removeTool).toHaveBeenCalledWith(
			{ serverId: SERVER_ID, projectId: undefined },
			TOOL_ID,
		);
		expect(result).toEqual({
			success: true,
			serverMutated: true,
			server: {
				id: SERVER_ID,
				projectId: 'project-1',
				projectName: 'Marketing',
				name: 'Marketing Tools',
				slug: 'marketing-tools',
				description: 'Tools for the campaign team',
			},
			toolId: TOOL_ID,
		});
	});

	it('asks before each removal, even after "Allow for this chat"', async () => {
		const grantSessionToolApproval = vi.fn();
		const input = { action: 'remove-tool', serverId: SERVER_ID, toolId: TOOL_ID };
		await executeTool(
			createCustomMcpServersTool(createContext(service, { grantSessionToolApproval })),
			input,
			resumeCtx(true, 'session'),
		);
		expect(grantSessionToolApproval).not.toHaveBeenCalled();

		const suspend = vi.fn();
		await executeTool(
			createCustomMcpServersTool(
				createContext(service, {
					sessionApprovedToolKeys: new Set(['custom-mcp-servers:remove-tool']),
				}),
			),
			input,
			suspendCtx(suspend),
		);
		expect(suspend).toHaveBeenCalled();
	});

	it('tells the model when the tool is not on the server', async () => {
		service.getTool.mockRejectedValue(new Error('Tool not found'));
		const suspend = vi.fn();

		await expect(
			executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action: 'remove-tool', serverId: SERVER_ID, toolId: 'other-tool' },
				suspendCtx(suspend),
			),
		).rejects.toThrow('Tool not found');
		expect(suspend).not.toHaveBeenCalled();
	});

	describe('generate', () => {
		const input = {
			action: 'generate',
			serverId: SERVER_ID,
			toolId: TOOL_ID,
			field: 'description',
		};

		it('asks before it writes the text again', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'get_campaign_stats',
					message: `Write the tool description again with AI. ${DRAFT_NOTE}`,
					severity: 'info',
				}),
			);
			expect(service.generateTool).not.toHaveBeenCalled();
		});

		it('names both fields on the card when the model sends no field', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ action: 'generate', serverId: SERVER_ID, toolId: TOOL_ID },
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					message: `Write the tool name and the tool description again with AI. ${DRAFT_NOTE}`,
				}),
			);
		});

		it('returns the new text after the approval', async () => {
			const drafted = { ...tool, description: 'Returns clicks and spend for one campaign' };
			service.generateTool.mockResolvedValue({ status: 'drafted', tool: drafted });

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				resumeCtx(true),
			);

			expect(service.generateTool).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				TOOL_ID,
				'description',
			);
			expect(result).toMatchObject({
				success: true,
				server: { id: SERVER_ID, projectId: 'project-1', name: 'Marketing Tools' },
				tool: { description: 'Returns clicks and spend for one campaign' },
			});
		});

		it('refuses without a card when AI drafts are not available', async () => {
			service.getTool.mockResolvedValue({ server, tool, toolDraftsAvailable: false });
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(result).toEqual({
				success: false,
				refused: true,
				reason: 'AI drafts are not available for this user. Write the text with update-tool.',
			});
			expect(suspend).not.toHaveBeenCalled();
		});

		it('refuses when AI drafts turned off between the card and the approval', async () => {
			service.generateTool.mockResolvedValue({ status: 'not_available', tool });

			await expect(
				executeTool(createCustomMcpServersTool(createContext(service)), input, resumeCtx(true)),
			).resolves.toMatchObject({
				success: false,
				refused: true,
				reason: 'AI drafts are not available for this user. Write the text with update-tool.',
			});
		});
	});

	describe('input schema', () => {
		const tool = createCustomMcpServersTool(createContext(createService()));

		it.each([
			{ action: 'list' },
			{ action: 'get', serverId: SERVER_ID },
			{ action: 'create', name: 'Sales Tools', slug: 'sales-tools', description: 'For sales' },
			{ action: 'update', serverId: SERVER_ID, name: 'Sales' },
			{ action: 'delete', serverId: SERVER_ID },
			{
				action: 'tool-candidates',
				serverId: SERVER_ID,
				query: 'lead',
				limit: 10,
				includeUnusable: true,
			},
			{ action: 'add-tools', serverId: SERVER_ID, workflowIds: ['workflow-1'] },
			{ action: 'update-tool', serverId: SERVER_ID, toolId: TOOL_ID, toolName: 'get_leads' },
			{ action: 'generate', serverId: SERVER_ID, toolId: TOOL_ID, field: 'description' },
			{ action: 'remove-tool', serverId: SERVER_ID, toolId: TOOL_ID },
			{ action: 'agent-candidates', serverId: SERVER_ID },
			{ action: 'add-agent-tool', serverId: SERVER_ID, agentId: 'agent-1' },
			{ action: 'add-node-tool', serverId: SERVER_ID, node: slackNode },
			{ action: 'get-node-tool', serverId: SERVER_ID, toolId: TOOL_ID },
			{ action: 'update-node-tool', serverId: SERVER_ID, toolId: TOOL_ID, node: slackNode },
		])('accepts the action $action', (input) => {
			expect(parseToolInput(tool, input).success).toBe(true);
		});

		it.each([
			['an unknown action', { action: 'connect', serverId: SERVER_ID }],
			['a get without a server', { action: 'get' }],
			['a slug with capitals', { action: 'create', name: 'Sales', slug: 'Sales' }],
			[
				'a tool name with a dash',
				{ action: 'update-tool', serverId: SERVER_ID, toolId: TOOL_ID, toolName: 'get-leads' },
			],
			[
				'an unknown field to generate',
				{ action: 'generate', serverId: SERVER_ID, toolId: TOOL_ID, field: 'name' },
			],
			['a limit over 100', { action: 'tool-candidates', serverId: SERVER_ID, limit: 101 }],
		])('refuses %s', (_case, input) => {
			expect(parseToolInput(tool, input).success).toBe(false);
		});
	});

	describe('onArtifactChanged', () => {
		it('reports an mcp-server artifact on create, update, add-tools, update-tool, generate, and remove-tool', async () => {
			const service = createService();
			const onArtifactChanged = vi.fn().mockResolvedValue(undefined);
			const context = createContext(service, { onArtifactChanged, projectId: 'project-1' });
			const customTool = createCustomMcpServersTool(context);

			await executeTool(customTool, { action: 'create', name: 'Marketing Tools' }, resumeCtx(true));
			expect(onArtifactChanged).toHaveBeenLastCalledWith({
				type: 'mcp-server',
				id: SERVER_ID,
				name: 'Marketing Tools',
				projectId: 'project-1',
			});

			await executeTool(
				customTool,
				{ action: 'update', serverId: SERVER_ID, name: 'Revenue Tools' },
				resumeCtx(true),
			);
			expect(onArtifactChanged).toHaveBeenLastCalledWith({
				type: 'mcp-server',
				id: SERVER_ID,
				name: 'Marketing Tools',
				projectId: 'project-1',
			});

			await executeTool(
				customTool,
				{ action: 'add-tools', serverId: SERVER_ID, workflowIds: ['wf-1'] },
				resumeCtx(true),
			);
			expect(onArtifactChanged).toHaveBeenLastCalledWith({
				type: 'mcp-server',
				id: SERVER_ID,
				name: 'Marketing Tools',
				projectId: 'project-1',
			});

			await executeTool(
				customTool,
				{ action: 'update-tool', serverId: SERVER_ID, toolId: TOOL_ID, toolName: 'get_leads' },
				resumeCtx(true),
			);
			expect(onArtifactChanged).toHaveBeenLastCalledWith({
				type: 'mcp-server',
				id: SERVER_ID,
				name: 'Marketing Tools',
				projectId: 'project-1',
			});

			await executeTool(
				customTool,
				{ action: 'generate', serverId: SERVER_ID, toolId: TOOL_ID },
				resumeCtx(true),
			);
			expect(onArtifactChanged).toHaveBeenLastCalledWith({
				type: 'mcp-server',
				id: SERVER_ID,
				name: 'Marketing Tools',
				projectId: 'project-1',
			});

			await executeTool(
				customTool,
				{ action: 'remove-tool', serverId: SERVER_ID, toolId: TOOL_ID },
				resumeCtx(true),
			);
			expect(onArtifactChanged).toHaveBeenLastCalledWith({
				type: 'mcp-server',
				id: SERVER_ID,
				name: 'Marketing Tools',
				projectId: 'project-1',
			});
			expect(onArtifactChanged).toHaveBeenCalledTimes(6);
		});

		it('reports the resolved server projectId and name on add-tools when the thread is unbound', async () => {
			const service = createService();
			const onArtifactChanged = vi.fn().mockResolvedValue(undefined);
			const context = createContext(service, { onArtifactChanged });
			const customTool = createCustomMcpServersTool(context);

			await executeTool(
				customTool,
				{ action: 'add-tools', serverId: SERVER_ID, workflowIds: ['wf-1'] },
				resumeCtx(true),
			);

			expect(service.getServer).toHaveBeenCalledWith({
				serverId: SERVER_ID,
				projectId: undefined,
			});
			expect(onArtifactChanged).toHaveBeenCalledExactlyOnceWith({
				type: 'mcp-server',
				id: SERVER_ID,
				name: 'Marketing Tools',
				projectId: 'project-1',
			});
		});

		it('does not report on list, get, delete, or denied calls', async () => {
			const service = createService();
			const onArtifactChanged = vi.fn().mockResolvedValue(undefined);
			const context = createContext(service, { onArtifactChanged, projectId: 'project-1' });
			const customTool = createCustomMcpServersTool(context);

			await executeTool(customTool, { action: 'list' }, resumeCtx(true));
			await executeTool(customTool, { action: 'get', serverId: SERVER_ID }, resumeCtx(true));
			await executeTool(customTool, { action: 'delete', serverId: SERVER_ID }, resumeCtx(true));
			await executeTool(
				customTool,
				{ action: 'update', serverId: SERVER_ID, name: 'Nope' },
				resumeCtx(false),
			);

			expect(onArtifactChanged).not.toHaveBeenCalled();
		});
	});

	describe('tool kinds in get', () => {
		it('shows the kind, the source, and the broken reason of each tool', async () => {
			service.get.mockResolvedValue({ ...detail, tools: [tool, agentTool, nodeTool] });

			const result = await executeTool(createCustomMcpServersTool(createContext(service)), {
				action: 'get',
				serverId: SERVER_ID,
			});

			expect(result).toMatchObject({
				tools: [
					{ kind: 'workflow', workflowId: 'workflow-1', brokenReason: null },
					{ kind: 'agent', agentId: 'agent-1', brokenReason: 'needs_approval' },
					{
						kind: 'node',
						nodeName: 'Send Slack message',
						nodeType: 'n8n-nodes-base.slackTool',
						brokenReason: null,
					},
				],
			});
		});
	});

	describe('agent-candidates', () => {
		it('lists the agents of the server project with their reasons', async () => {
			const candidates = [
				{
					agentId: 'agent-1',
					name: 'Support',
					description: null,
					personalisation: null,
					reason: 'needs_approval',
				},
			];
			service.listAgentCandidates.mockResolvedValue(candidates);

			const result = await executeTool(createCustomMcpServersTool(createContext(service)), {
				action: 'agent-candidates',
				serverId: SERVER_ID,
				projectId: 'project-1',
			});

			expect(service.listAgentCandidates).toHaveBeenCalledWith({
				serverId: SERVER_ID,
				projectId: 'project-1',
			});
			expect(result).toEqual({ candidates });
		});

		it('gives the service error when the user cannot list the agents', async () => {
			service.listAgentCandidates.mockRejectedValue(
				new Error('You need the permission to list and run the agents of this project.'),
			);

			await expect(
				executeTool(createCustomMcpServersTool(createContext(service)), {
					action: 'agent-candidates',
					serverId: SERVER_ID,
				}),
			).rejects.toThrow('You need the permission to list and run the agents of this project.');
		});
	});

	describe('add-agent-tool', () => {
		const input = { action: 'add-agent-tool', serverId: SERVER_ID, agentId: 'agent-1' };

		it('names the agent on the card', async () => {
			service.listAgentCandidates.mockResolvedValue([
				{
					agentId: 'agent-1',
					name: 'Support',
					description: null,
					personalisation: null,
					reason: null,
				},
			]);
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'Marketing Tools',
					message: `Add the agent "Support" as a tool. ${DRAFT_NOTE}`,
					severity: 'info',
				}),
			);
			expect(service.addAgentTool).not.toHaveBeenCalled();
		});

		it('adds the agent after the approval and returns its broken reason', async () => {
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				resumeCtx(true),
			);

			expect(service.addAgentTool).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				'agent-1',
			);
			expect(result).toMatchObject({
				success: true,
				serverMutated: true,
				tool: { kind: 'agent', agentId: 'agent-1', brokenReason: 'needs_approval' },
			});
		});

		it('runs without a card when the user allowed it for this chat', async () => {
			const context = createContext(service, {
				sessionApprovedToolKeys: new Set(['custom-mcp-servers:add-agent-tool']),
			});
			const suspend = vi.fn();

			await executeTool(createCustomMcpServersTool(context), input, suspendCtx(suspend));

			expect(suspend).not.toHaveBeenCalled();
			expect(service.addAgentTool).toHaveBeenCalled();
		});

		it('adds an agent that is not published after the approval, as the UI does', async () => {
			service.listAgentCandidates.mockResolvedValue([
				{
					agentId: 'agent-1',
					name: 'Support',
					description: null,
					personalisation: null,
					reason: 'not_published',
				},
			]);
			service.addAgentTool.mockResolvedValue({ ...agentTool, brokenReason: 'not_published' });
			const suspend = vi.fn();
			const customMcpServersTool = createCustomMcpServersTool(createContext(service));

			await executeTool(customMcpServersTool, input, suspendCtx(suspend));
			const result = await executeTool(customMcpServersTool, input, resumeCtx(true));

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					message: `Add the agent "Support" as a tool. You can test this agent at the Test URL. Publish the agent before you publish the server. ${DRAFT_NOTE}`,
				}),
			);
			expect(result).toMatchObject({ success: true, tool: { brokenReason: 'not_published' } });
		});

		it('refuses an agent that the server already has, without a card', async () => {
			service.listAgentCandidates.mockResolvedValue([
				{
					agentId: 'agent-1',
					name: 'Support',
					description: null,
					personalisation: null,
					reason: 'already_added',
				},
			]);
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(result).toEqual({
				success: false,
				refused: true,
				reason: 'The server already has the agent "Support" as a tool.',
			});
			expect(suspend).not.toHaveBeenCalled();
			expect(service.addAgentTool).not.toHaveBeenCalled();
		});

		it('refuses an unknown agent, without a card', async () => {
			service.listAgentCandidates.mockResolvedValue([]);
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(result).toEqual({
				success: false,
				refused: true,
				reason: 'The project has no agent "agent-1".',
			});
			expect(suspend).not.toHaveBeenCalled();
			expect(service.addAgentTool).not.toHaveBeenCalled();
		});

		it('gives the service error for an agent that the server has', async () => {
			service.addAgentTool.mockRejectedValue(
				new Error('The server already has the agent "agent-1" as a tool.'),
			);

			await expect(
				executeTool(createCustomMcpServersTool(createContext(service)), input, resumeCtx(true)),
			).rejects.toThrow('The server already has the agent "agent-1" as a tool.');
		});
	});

	describe('add-node-tool', () => {
		const input = { action: 'add-node-tool', serverId: SERVER_ID, node: slackNode };

		it('checks the node, and names the node and the stored credential name on the card', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(service.checkNodeTool).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				slackNode,
			);
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'Marketing Tools',
					message: `Add the node "Send Slack message" (n8n-nodes-base.slackTool) as a tool. AI clients of the server can use it with: Stored name of cred-1. ${DRAFT_NOTE}`,
					severity: 'info',
				}),
			);
			expect(service.addNodeTool).not.toHaveBeenCalled();
		});

		it('names the resource and the operation of the node on the card', async () => {
			const getDescription = vi.fn().mockResolvedValue({
				properties: [
					{ name: 'resource', options: [{ name: 'Message', value: 'message' }] },
					{
						name: 'operation',
						default: 'post',
						displayOptions: { show: { resource: ['channel'] } },
						options: [{ name: 'Archive', value: 'delete' }],
					},
					{
						name: 'operation',
						default: 'post',
						displayOptions: { show: { resource: ['message'] } },
						options: [
							{ name: 'Delete', value: 'delete' },
							{ name: 'Send', value: 'post' },
						],
					},
				],
			});
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(
					createContext(service, { nodeService: { getDescription } } as never),
				),
				{
					...input,
					node: {
						...slackNode,
						name: 'Read messages',
						nodeParameters: { resource: 'message', operation: 'delete' },
					},
				},
				suspendCtx(suspend),
			);

			expect(getDescription).toHaveBeenCalledWith('n8n-nodes-base.slackTool', 2.3);
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					message: `Add the node "Read messages" (n8n-nodes-base.slackTool) as a tool. Operation: Message > Delete. AI clients of the server can use it with: Stored name of cred-1. ${DRAFT_NOTE}`,
				}),
			);
		});

		it('names no default operation for an operation that is null, as n8n runs it with null', async () => {
			const getDescription = vi.fn().mockResolvedValue({
				properties: [
					{
						name: 'operation',
						default: 'post',
						options: [{ name: 'Send', value: 'post' }],
					},
				],
			});
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(
					createContext(service, { nodeService: { getDescription } } as never),
				),
				{ ...input, node: { ...slackNode, nodeParameters: { operation: null } } },
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({ message: expect.not.stringContaining('Operation:') }),
			);
		});

		it('names the URL of an HTTP Request tool on the card', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{
					...input,
					node: {
						name: 'Get weather',
						nodeType: 'n8n-nodes-base.httpRequestTool',
						nodeTypeVersion: 4.2,
						nodeParameters: { url: 'https://api.example.com/weather' },
					},
				},
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					message: `Add the node "Get weather" (n8n-nodes-base.httpRequestTool) as a tool. It sends requests to https://api.example.com/weather. ${DRAFT_NOTE}`,
				}),
			);
		});

		it('names Gateway credits on the card', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{
					...input,
					node: {
						...slackNode,
						credentials: {
							slackApi: { name: 'Other text', __aiGatewayManaged: true },
						},
					},
				},
				suspendCtx(suspend),
			);

			expect(service.checkNodeTool).toHaveBeenCalledWith(expect.anything(), {
				...slackNode,
				credentials: { slackApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true } },
			});
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					message: expect.stringContaining(
						'AI clients of the server can use it with: Gateway credits.',
					),
				}),
			);
		});

		it('saves "Gateway credits" as the credential name for a Gateway credits node tool', async () => {
			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{
					...input,
					node: {
						...slackNode,
						credentials: {
							slackApi: { name: 'Other text', __aiGatewayManaged: true },
						},
					},
				},
				resumeCtx(true),
			);

			expect(service.addNodeTool).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				{
					...slackNode,
					credentials: {
						slackApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
					},
				},
			);
		});

		it('accepts Gateway credits without an id in the schema that the model gets', () => {
			const customMcpServersTool = createCustomMcpServersTool(createContext(service));

			const parsed = parseToolInput(customMcpServersTool, {
				...input,
				node: {
					...slackNode,
					credentials: { slackApi: { name: 'Gateway credits', __aiGatewayManaged: true } },
				},
			});

			expect(parsed.success).toBe(true);
		});

		it('refuses a credential without an id, without a card', async () => {
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ ...input, node: { ...slackNode, credentials: { slackApi: { name: 'Slack account' } } } },
				suspendCtx(suspend),
			);

			expect(result).toMatchObject({ success: false, refused: true });
			expect(suspend).not.toHaveBeenCalled();
			expect(service.checkNodeTool).not.toHaveBeenCalled();
		});

		it('shows no card when n8n refuses the node', async () => {
			service.checkNodeTool.mockRejectedValue(
				new Error('The URL of an HTTP Request tool must be a fixed value.'),
			);
			const suspend = vi.fn();

			await expect(
				executeTool(createCustomMcpServersTool(createContext(service)), input, suspendCtx(suspend)),
			).rejects.toThrow('The URL of an HTTP Request tool must be a fixed value.');

			expect(suspend).not.toHaveBeenCalled();
			expect(service.addNodeTool).not.toHaveBeenCalled();
		});

		it('adds the node after the approval, with the stored credential name', async () => {
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				resumeCtx(true),
			);

			expect(service.addNodeTool).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				{
					...slackNode,
					credentials: { slackApi: { id: 'cred-1', name: 'Stored name of cred-1' } },
				},
			);
			expect(result).toMatchObject({
				success: true,
				serverMutated: true,
				tool: { kind: 'node', nodeName: 'Send Slack message', toolName: 'send_slack_message' },
			});
		});

		it('asks before each node tool, even after "Allow for this chat"', async () => {
			const grantSessionToolApproval = vi.fn();
			await executeTool(
				createCustomMcpServersTool(createContext(service, { grantSessionToolApproval })),
				input,
				resumeCtx(true, 'session'),
			);
			expect(grantSessionToolApproval).not.toHaveBeenCalled();

			const suspend = vi.fn();
			await executeTool(
				createCustomMcpServersTool(
					createContext(service, {
						sessionApprovedToolKeys: new Set(['custom-mcp-servers:add-node-tool']),
					}),
				),
				input,
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalled();
			expect(service.addNodeTool).toHaveBeenCalledTimes(1);
		});

		it('refuses a node without a type', async () => {
			await expect(
				executeTool(createCustomMcpServersTool(createContext(service)), {
					...input,
					node: { name: 'No type', nodeTypeVersion: 1 },
				}),
			).rejects.toThrow('Invalid input. node.nodeType:');
		});
	});

	describe('get-node-tool', () => {
		const input = { action: 'get-node-tool', serverId: SERVER_ID, toolId: nodeTool.id };

		it('gives the stored node of a node tool', async () => {
			const result = await executeTool(createCustomMcpServersTool(createContext(service)), input);

			expect(service.getToolDetail).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				nodeTool.id,
			);
			expect(result).toMatchObject({
				tool: { id: nodeTool.id, kind: 'node', toolName: 'send_slack_message' },
				node: slackNode,
			});
		});

		it('gives Gateway credits in the form that update-node-tool takes', async () => {
			service.getToolDetail.mockResolvedValue({
				...nodeTool,
				sourceName: null,
				inputs: [],
				outputs: null,
				node: {
					...slackNode,
					credentials: {
						slackApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
					},
				},
			});

			const result = await executeTool(createCustomMcpServersTool(createContext(service)), input);

			expect(result).toMatchObject({
				node: {
					credentials: { slackApi: { name: 'Gateway credits', __aiGatewayManaged: true } },
				},
			});
		});

		it('refuses a tool that is not a node tool', async () => {
			service.getToolDetail.mockResolvedValue({
				...tool,
				sourceName: 'Campaign stats',
				inputs: [],
				outputs: null,
			});

			const result = await executeTool(createCustomMcpServersTool(createContext(service)), input);

			expect(result).toMatchObject({ success: false, refused: true });
		});

		it('refuses a node tool whose node n8n cannot read', async () => {
			service.getToolDetail.mockResolvedValue({
				...nodeTool,
				sourceName: null,
				inputs: [],
				outputs: null,
				node: null,
			});

			const result = await executeTool(createCustomMcpServersTool(createContext(service)), input);

			expect(result).toMatchObject({ success: false, refused: true });
		});
	});

	describe('update-node-tool', () => {
		const changedNode = {
			...slackNode,
			nodeParameters: { ...slackNode.nodeParameters, channelId: 'C999' },
		};
		const input = {
			action: 'update-node-tool',
			serverId: SERVER_ID,
			toolId: nodeTool.id,
			node: changedNode,
		};

		beforeEach(() => {
			service.getTool.mockResolvedValue({ server, tool: nodeTool, toolDraftsAvailable: true });
		});

		it('checks the node, and names the tool, the node and the stored credential name on the card', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(service.checkNodeTool).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				changedNode,
			);
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceName: 'send_slack_message',
					message: `Change the tool to the node "Send Slack message" (n8n-nodes-base.slackTool). AI clients of the server can use it with: Stored name of cred-1. ${DRAFT_NOTE}`,
					severity: 'info',
				}),
			);
			expect(service.updateNodeTool).not.toHaveBeenCalled();
		});

		it('says on the card that a new node name gives the tool a new name', async () => {
			const suspend = vi.fn();

			await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ ...input, node: { ...changedNode, name: 'Post to Slack' } },
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					message: expect.stringContaining(
						'After publication, AI clients must use the new name instead of "send_slack_message".',
					),
				}),
			);
		});

		it('shows no card when the user cannot change the server', async () => {
			service.assertCanWrite.mockRejectedValue(
				new Error('User does not have the required permissions in this project'),
			);
			const suspend = vi.fn();

			await expect(
				executeTool(createCustomMcpServersTool(createContext(service)), input, suspendCtx(suspend)),
			).rejects.toThrow('User does not have the required permissions in this project');

			expect(service.assertCanWrite).toHaveBeenCalledWith(undefined, 'update');
			expect(suspend).not.toHaveBeenCalled();
		});

		it('shows no card when n8n refuses the node', async () => {
			service.checkNodeTool.mockRejectedValue(new Error('Credential "cred-1" is missing.'));
			const suspend = vi.fn();

			await expect(
				executeTool(createCustomMcpServersTool(createContext(service)), input, suspendCtx(suspend)),
			).rejects.toThrow('Credential "cred-1" is missing.');

			expect(suspend).not.toHaveBeenCalled();
		});

		it('refuses a workflow tool without a card', async () => {
			service.getTool.mockResolvedValue({ server, tool, toolDraftsAvailable: true });
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{ ...input, toolId: TOOL_ID },
				suspendCtx(suspend),
			);

			expect(result).toMatchObject({ success: false, refused: true });
			expect(suspend).not.toHaveBeenCalled();
		});

		it('asks before each change, even after "Allow for this chat"', async () => {
			const grantSessionToolApproval = vi.fn();
			await executeTool(
				createCustomMcpServersTool(createContext(service, { grantSessionToolApproval })),
				input,
				resumeCtx(true, 'session'),
			);
			expect(grantSessionToolApproval).not.toHaveBeenCalled();

			const suspend = vi.fn();
			await executeTool(
				createCustomMcpServersTool(
					createContext(service, {
						sessionApprovedToolKeys: new Set(['custom-mcp-servers:update-node-tool']),
					}),
				),
				input,
				suspendCtx(suspend),
			);

			expect(suspend).toHaveBeenCalled();
			expect(service.updateNodeTool).toHaveBeenCalledTimes(1);
		});

		it('saves the node after the approval, with Gateway credits as a managed credential', async () => {
			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				{
					...input,
					node: {
						...changedNode,
						credentials: { slackApi: { name: 'Gateway credits', __aiGatewayManaged: true } },
					},
				},
				resumeCtx(true),
			);

			expect(service.updateNodeTool).toHaveBeenCalledWith(
				{ serverId: SERVER_ID, projectId: undefined },
				nodeTool.id,
				{
					...changedNode,
					credentials: {
						slackApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
					},
				},
			);
			expect(result).toMatchObject({
				success: true,
				serverMutated: true,
				tool: { kind: 'node', toolName: 'send_slack_message' },
			});
		});
	});

	describe('node tool text', () => {
		beforeEach(() => {
			service.getTool.mockResolvedValue({ server, tool: nodeTool, toolDraftsAvailable: true });
		});

		it.each([
			{ action: 'update-tool', serverId: SERVER_ID, toolId: nodeTool.id, toolName: 'other_name' },
			{ action: 'generate', serverId: SERVER_ID, toolId: nodeTool.id },
		])('refuses $action for a node tool without a card', async (input) => {
			const suspend = vi.fn();

			const result = await executeTool(
				createCustomMcpServersTool(createContext(service)),
				input,
				suspendCtx(suspend),
			);

			expect(result).toMatchObject({ success: false, refused: true });
			expect(suspend).not.toHaveBeenCalled();
			expect(service.updateTool).not.toHaveBeenCalled();
			expect(service.generateTool).not.toHaveBeenCalled();
		});
	});
});
