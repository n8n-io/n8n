import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { agentActions } from '..';
import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';

import {
	AgentsService,
	AgentsSettingsService,
	AgentTestRunService,
	AgentValidationService,
	AgentExecutionService,
	AgentExecutionRepository,
	SafeTestingFlagGate,
	AgentTaskService,
	AgentWriteLockService,
	AttachableWorkflowsService,
} from '@/modules/agents';
import { CredentialsService } from '@/credentials/credentials.service';
import { userHasScopes } from '@/permissions.ee/check-access';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));
vi.mock('@/credentials/credentials.service', () => ({ CredentialsService: class {} }));
vi.mock('@/modules/agents', () => ({
	AgentsService: class {},
	AgentsSettingsService: class {},
	AgentTestRunService: class {},
	AgentValidationService: class {},
	AgentExecutionService: class {},
	AgentExecutionRepository: class {},
	AgentsCredentialProvider: class {},
	SafeTestingFlagGate: class {},
	PUBLIC_API_SOURCE: 'public_api',
	AgentTaskService: class {},
	AgentWriteLockService: class {},
	AttachableWorkflowsService: class {},
	createRunOperationContext: () => ({}),
	parseChatHistoryPage: () => ({ limit: 10 }),
}));

type Agent = NonNullable<Awaited<ReturnType<AgentsService['findById']>>>;
type Thread = NonNullable<Awaited<ReturnType<AgentExecutionService['findAccessibleThreadById']>>>;
type Session = Awaited<ReturnType<AgentExecutionService['getThreads']>>['threads'][number];
type Execution = NonNullable<Awaited<ReturnType<AgentExecutionRepository['findExecution']>>>;

describe('Agent actions', () => {
	const call: Call = {
		user: Object.assign(new User(), { id: 'caller' }),
		ctx: {},
		scopes: ['agent:read', 'agent:execute'],
		signal: new AbortController().signal,
	};
	const catalog = new Catalog(agentActions());
	const registry = mockInstance(ModuleRegistry);
	const settings = mockInstance(AgentsSettingsService);
	const agents = mockInstance(AgentsService);
	const runs = mockInstance(AgentTestRunService);
	const input = { agentId: 'bot', message: 'Hello' };
	const executions = mockInstance(AgentExecutionService);
	const records = mockInstance(AgentExecutionRepository);
	const testing = mockInstance(SafeTestingFlagGate);
	const validation = mockInstance(AgentValidationService);
	mockInstance(CredentialsService);
	const tasks = mockInstance(AgentTaskService);
	const locks = mockInstance(AgentWriteLockService);
	const workflows = mockInstance(AttachableWorkflowsService);

	beforeEach(() => {
		vi.clearAllMocks();
		registry.isActive.mockReturnValue(true);
		settings.getEnabled.mockResolvedValue(true);
		vi.mocked(userHasScopes).mockResolvedValue(true);
		agents.findById.mockResolvedValue(
			mock<Agent>({
				id: 'bot',
				projectId: 'team',
				availableInMCP: false,
				isArchived: false,
				activeVersionId: 'version',
			}),
		);
	});

	it('hides agent operations when the module is off', async () => {
		registry.isActive.mockReturnValue(false);
		expect(catalog.tools(call).map(({ name }) => name)).toEqual(['discover_operations']);
		await expect(catalog.execute(call, 'call_agent', input)).rejects.toThrow(
			'Operation not available',
		);
	});

	it.each(['disabled', 'archived', 'cross-project', 'unpublished', 'missing'])(
		'does not run an agent when %s',
		async (state) => {
			settings.getEnabled.mockResolvedValue(state !== 'disabled');
			agents.findById.mockResolvedValue(
				state === 'missing'
					? null
					: mock<Agent>({
							id: 'bot',
							projectId: state === 'cross-project' ? 'other' : 'team',
							isArchived: state === 'archived',
							activeVersionId: state === 'unpublished' ? null : 'version',
						}),
			);
			vi.mocked(userHasScopes).mockImplementation(
				async (_user, _grants, _global, target) => target.projectId === 'team',
			);
			await expect(catalog.execute(call, 'call_agent', input)).rejects.toThrow(/Agent/);
			expect(runs.executePublishedRun).not.toHaveBeenCalled();
		},
	);

	it.each(['public_api', 'chat', 'n8n_chat_production', 'mcp'])(
		'refuses a draft test on a live %s thread',
		async (source) => {
			testing.isEnabled.mockResolvedValue(true);
			executions.findAccessibleThreadById.mockResolvedValue(
				mock<Thread>({
					id: 'thread',
					accessScope: 'user',
					ownerId: 'caller',
					parentThreadId: null,
					taskId: null,
					testChat: false,
				}),
			);
			records.findFirstSourceByThreadIds.mockResolvedValue(new Map([['thread', source]]));
			await expect(
				catalog.execute(call, 'call_agent', { ...input, sessionId: 'thread', mode: 'draft' }),
			).rejects.toThrow('Session not available');
			expect(runs.executeDraftRun).not.toHaveBeenCalled();
		},
	);

	it('requires draft access on the key even if the user can read the draft', async () => {
		await expect(
			catalog.execute({ ...call, scopes: ['agent:execute'] }, 'call_agent', {
				...input,
				mode: 'draft_live',
			}),
		).rejects.toThrow('Agent not available');
		expect(runs.executeDraftRun).not.toHaveBeenCalled();
	});

	it('does not run live if safe testing is unavailable', async () => {
		testing.isEnabled.mockResolvedValue(false);
		await expect(catalog.execute(call, 'call_agent', { ...input, mode: 'draft' })).rejects.toThrow(
			'Safe testing is unavailable',
		);
		expect(runs.executeDraftRun).not.toHaveBeenCalled();
		expect(runs.executePublishedRun).not.toHaveBeenCalled();
	});

	it('returns actionable validation paths without the underlying resource configuration', async () => {
		validation.validateLoadedAgentConfiguration.mockResolvedValue({
			status: 'invalid',
			issues: [
				{
					code: 'missing_credential',
					path: 'tools.0.credential',
					capability: { kind: 'tool', index: 0, id: 'private' },
				},
			],
		});
		await expect(
			catalog.execute(call, 'read_operation', {
				name: 'validate_agent',
				input: { agentId: 'bot' },
			}),
		).resolves.toEqual({
			status: 'invalid',
			issues: [{ code: 'missing_credential', path: 'tools.0.credential', kind: 'tool', index: 0 }],
		});
	});

	it('does not discover workflows with only agent permissions', async () => {
		await expect(
			catalog.execute(call, 'read_operation', {
				name: 'discover_agent_assets',
				input: { projectId: 'team' },
			}),
		).resolves.toMatchObject({ workflows: [] });
		expect(workflows.list).not.toHaveBeenCalled();
	});

	it('creates a disabled draft task without returning its objective', async () => {
		const task = { name: 'Report', objective: 'Write a report', cronExpression: '0 9 * * *' };
		tasks.create.mockResolvedValue({ ...task, id: 'task', createdAt: '', updatedAt: '' });
		await expect(
			catalog.execute({ ...call, scopes: ['agent:update'] }, 'write_operation', {
				name: 'create_agent_task',
				input: { agentId: 'bot', task },
			}),
		).resolves.toEqual({ taskId: 'task' });
		expect(locks.ensureAgentEditable).toHaveBeenCalledWith('bot');
		expect(tasks.create).toHaveBeenCalledWith(
			'bot',
			'team',
			{ ...task, enabled: false },
			{ user: call.user, modifiedBy: 'user' },
		);
	});

	it('continues a draft test without enabling live tools', async () => {
		testing.isEnabled.mockResolvedValue(true);
		executions.findAccessibleThreadById.mockResolvedValue(
			mock<Thread>({
				id: 'thread',
				accessScope: 'user',
				ownerId: 'caller',
				parentThreadId: null,
				taskId: null,
				testChat: true,
			}),
		);
		records.findFirstSourceByThreadIds.mockResolvedValue(new Map([['thread', 'mcp']]));
		runs.executeDraftRun.mockResolvedValue({
			status: 'completed',
			sessionId: 'thread',
			executionId: 'turn',
			response: 'password=hidden',
			simulation: { toolCalls: [] },
		});
		await expect(
			catalog.execute(call, 'call_agent', { ...input, mode: 'draft', sessionId: 'thread' }),
		).resolves.toMatchObject({
			status: 'completed',
			mode: 'draft',
			sessionId: 'thread',
			response: '[REDACTED]',
		});
		expect(userHasScopes).toHaveBeenCalledWith(call.user, ['agent:execute', 'agent:read'], false, {
			projectId: 'team',
		});
		expect(runs.executeDraftRun).toHaveBeenCalledWith(
			expect.objectContaining({
				chatMode: 'test',
				source: 'mcp',
				sessionId: 'thread',
				projectId: 'team',
				abortSignal: call.signal,
			}),
		);
	});

	it.each([
		{ ownerId: 'other' },
		{ accessScope: 'project' as const },
		{ parentThreadId: 'parent' },
		{ taskId: 'task' },
	])('rejects a session outside the private conversation: %o', async (change) => {
		executions.findAccessibleThreadById.mockResolvedValue(
			mock<Thread>({
				id: 'thread',
				accessScope: 'user',
				ownerId: 'caller',
				parentThreadId: null,
				taskId: null,
				testChat: false,
				...change,
			}),
		);
		records.findFirstSourceByThreadIds.mockResolvedValue(new Map([['thread', 'public_api']]));
		await expect(
			catalog.execute(call, 'read_operation', {
				name: 'get_agent_session',
				input: { agentId: 'bot', sessionId: 'thread' },
			}),
		).rejects.toThrow('Session not available');
		expect(executions.findAccessibleThreadById).toHaveBeenCalledWith(
			'thread',
			'team',
			'bot',
			'caller',
		);
		expect(executions.getThreadDetailPage).not.toHaveBeenCalled();
	});

	it('lists only private draft sessions, without conversation text or tool details', async () => {
		const updatedAt = new Date('2026-01-02T00:00:00Z');
		const nextCursor = '2026-01-02T00:00:00.000Z|test';
		executions.getThreads.mockResolvedValue({
			threads: ['shared', 'test'].map((id) => ({
				...mock<Session>({ id, source: 'mcp', status: 'awaiting', firstMessage: 'private' }),
				updatedAt,
			})),
			nextCursor,
		});
		executions.findAccessibleThreadById.mockImplementation(async (id) =>
			mock<Thread>({
				id,
				accessScope: id === 'shared' ? 'project' : 'user',
				ownerId: 'caller',
				parentThreadId: null,
				taskId: null,
				testChat: true,
			}),
		);
		const cursor = '2026-01-03T00:00:00.000Z|newer';
		await expect(
			catalog.execute(call, 'read_operation', {
				name: 'list_agent_sessions',
				input: { agentId: 'bot', version: 'draft', status: 'awaiting', limit: 2, cursor },
			}),
		).resolves.toEqual({
			sessions: [{ sessionId: 'test', mode: 'draft', status: 'awaiting', updatedAt }],
			nextCursor,
		});
		expect(executions.getThreads).toHaveBeenCalledWith('team', 'bot', 'caller', 2, cursor, {
			scope: 'mine',
			origin: 'mcp',
			status: 'awaiting',
		});
	});

	it('omits a session and its cursor when it is no longer accessible', async () => {
		executions.getThreads.mockResolvedValue({
			threads: [mock<Session>({ id: 'missing', source: 'public_api' })],
			nextCursor: '2026-01-02T00:00:00.000Z|missing',
		});
		executions.findAccessibleThreadById.mockResolvedValue(null);
		await expect(
			catalog.execute(call, 'read_operation', {
				name: 'list_agent_sessions',
				input: { agentId: 'bot' },
			}),
		).resolves.toEqual({ sessions: [], nextCursor: null });
	});

	async function deleteSession(source: string) {
		executions.findAccessibleThreadById.mockResolvedValue(
			mock<Thread>({
				id: 'thread',
				accessScope: 'user',
				ownerId: 'caller',
				parentThreadId: null,
				taskId: null,
				testChat: false,
			}),
		);
		records.findFirstSourceByThreadIds.mockResolvedValue(new Map([['thread', source]]));
		const owner: Call = { ...call, scopes: ['agent:update', 'agent:delete'] };
		return await catalog.execute(owner, 'destructive_operation', {
			name: 'delete_agent_session',
			input: { agentId: 'bot', sessionId: 'thread' },
		});
	}

	it('offers draft edits but no destructive actions with only the agent update grant', () => {
		const tools = catalog.tools({ ...call, scopes: ['agent:update'] }).map(({ name }) => name);
		expect(tools).toContain('write_operation');
		expect(tools).not.toContain('destructive_operation');
	});

	it('deletes only the selected session as the caller with agent update and delete access', async () => {
		executions.deleteThread.mockResolvedValue(true);
		await expect(deleteSession('public_api')).resolves.toEqual({
			sessionId: 'thread',
			deleted: true,
		});
		expect(locks.ensureAgentEditable).toHaveBeenCalledWith('bot');
		expect(executions.deleteThread).toHaveBeenCalledWith('team', 'bot', 'thread', 'caller');
	});

	it('reports that a session is unavailable if it disappears before deletion', async () => {
		executions.deleteThread.mockResolvedValue(false);
		await expect(deleteSession('mcp')).rejects.toThrow('Session not available');
	});

	it('does not delete a private session from another channel', async () => {
		await expect(deleteSession('chat')).rejects.toThrow('Session not available');
		expect(executions.deleteThread).not.toHaveBeenCalled();
	});

	it('shows only conversation text and review status in session history', async () => {
		executions.findAccessibleThreadById.mockResolvedValue(
			mock<Thread>({
				id: 'thread',
				accessScope: 'user',
				ownerId: 'caller',
				parentThreadId: null,
				taskId: null,
				testChat: false,
			}),
		);
		records.findFirstSourceByThreadIds.mockResolvedValue(new Map([['thread', 'public_api']]));
		executions.getThreadDetailPage.mockResolvedValue({
			thread: mock(),
			hasOlder: false,
			executions: [
				mock<Execution>({
					id: 'turn',
					status: 'awaiting',
					userMessage: 'Send it',
					hitlStatus: 'suspended',
					totalTokens: 12,
					timeline: [
						{ type: 'text', content: 'Please confirm.', timestamp: 1 },
						{ type: 'reasoning', content: 'private', timestamp: 2 },
						{
							type: 'suspension',
							toolName: 'send',
							toolCallId: 'tool',
							timestamp: 3,
							input: 'private',
						},
					],
				}),
			],
		});
		await expect(
			catalog.execute(call, 'read_operation', {
				name: 'get_agent_session',
				input: { agentId: 'bot', sessionId: 'thread' },
			}),
		).resolves.toEqual({
			sessionId: 'thread',
			mode: 'published',
			executions: [
				{
					executionId: 'turn',
					status: 'awaiting',
					message: 'Send it',
					response: 'Please confirm.',
					totalTokens: 12,
					pendingApprovals: [{ toolName: 'send' }],
				},
			],
		});
	});

	it('runs a permitted published agent without a separate MCP grant and only shows the tool awaiting review', async () => {
		runs.executePublishedRun.mockResolvedValue({
			status: 'suspended',
			executionId: 'turn',
			sessionId: 'thread',
			response: 'Checking',
			suspensions: [
				{
					runId: 'run',
					toolName: 'send',
					toolCallId: 'tool',
					input: 'private',
					suspendPayload: 'private',
				},
			],
		});
		await expect(catalog.execute(call, 'call_agent', input)).resolves.toEqual({
			mode: 'published',
			status: 'suspended',
			executionId: 'turn',
			sessionId: 'thread',
			response: 'Checking',
			pendingApprovals: [{ toolName: 'send' }],
		});
		expect(runs.executePublishedRun).toHaveBeenCalledWith(
			expect.objectContaining({
				...input,
				user: call.user,
				projectId: 'team',
				abortSignal: call.signal,
			}),
		);
	});
});
