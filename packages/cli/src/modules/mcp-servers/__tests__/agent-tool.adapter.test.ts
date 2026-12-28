import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { User, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { ForbiddenError, UserError } from '@n8n/errors';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { mock } from 'vitest-mock-extended';

import { AgentChatExecutionService } from '@/modules/agents/agent-chat-execution.service';
import { AgentExecutionOrchestratorService } from '@/modules/agents/agent-execution-orchestrator.service';
import { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import { runRequiresApproval } from '@/modules/agents/agent-public-run.service';
import { SESSION_STOPPED_REASON } from '@/modules/agents/agent-session-stop-reason';
import { AgentTestRunService } from '@/modules/agents/agent-test-run.service';
import { AgentsService } from '@/modules/agents/agents.service';
import type { AgentExecutionThread } from '@/modules/agents/entities/agent-execution-thread.entity';
import type { AgentExecution } from '@/modules/agents/entities/agent-execution.entity';
import { N8nMemory } from '@/modules/agents/integrations/n8n-memory';
import type { AgentExecutionStreamChunk } from '@/modules/agents/types/agent-steering';
import type { CredentialsService } from '@/credentials/credentials.service';
import { withAgentTraceListener } from '@/observability/agent-trace-listener';
import { userHasScopes } from '@/permissions.ee/check-access';

import { AgentToolAdapter } from '../agent-tool.adapter';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));
vi.mock('@/modules/agents/agents.service', () => ({ AgentsService: class {} }));
vi.mock('@/modules/agents/agent-public-run.service', () => ({ runRequiresApproval: vi.fn() }));
vi.mock('@/modules/agents/agent-execution.service', () => ({ AgentExecutionService: class {} }));
vi.mock('@/modules/agents/agent-chat-execution.service', () => ({
	AgentChatExecutionService: class {},
}));
vi.mock('@/modules/agents/agent-execution-orchestrator.service', () => ({
	AgentExecutionOrchestratorService: class {},
}));
vi.mock('@/modules/agents/integrations/n8n-memory', () => ({ N8nMemory: class {} }));
vi.mock('@/modules/agents/agent-test-run.service', () => ({ AgentTestRunService: class {} }));
vi.mock('@/modules/agents/utils/agent-credential-provider', () => ({
	createAgentCredentialProvider: vi.fn(() => ({ list: vi.fn() })),
}));

type ProjectAgent = NonNullable<Awaited<ReturnType<AgentsService['findById']>>>;

const PROJECT_ID = 'project-1';
const CALLER = { serverId: 'server-1', userId: 'user-1' };
const OPTIONS = { waitMs: 1_000, maxRunMs: 60_000 };

const PERSONALISATION = {
	icon: 'bot',
	gradient: { from: '#000000', to: '#ffffff', angle: 90, fromStop: 0, toStop: 100 },
};

function agent(overrides: Partial<ProjectAgent> = {}): ProjectAgent {
	const result = mock<ProjectAgent>({
		id: 'agent-1',
		name: 'Copywriter',
		projectId: PROJECT_ID,
		isArchived: false,
		activeVersionId: 'v1',
		activeVersion: mock({
			schema: mock({ description: 'Writes posts.' }),
		}),
		integrations: [],
		...overrides,
	});
	result.schema = {
		description: 'Draft text.',
		personalisation: PERSONALISATION,
	} as ProjectAgent['schema'];
	return result;
}

async function* chunks(...items: AgentExecutionStreamChunk[]) {
	for (const item of items) yield await Promise.resolve(item);
}

function setup({ active = true, enabled = true } = {}) {
	const agents = mock<AgentsService>();
	const orchestrator = mock<AgentExecutionOrchestratorService>();
	const executions = mock<AgentExecutionService>();
	const chatExecution = mock<AgentChatExecutionService>();
	const memoryThreads = { getThread: vi.fn() };
	const testRuns = mock<AgentTestRunService>();
	testRuns.prepareDraftRun.mockImplementation(async ({ sessionId }) => ({
		status: 'ready',
		sessionId: sessionId ?? 'draft-session-1',
		sessionMode: sessionId ? 'existing' : 'new',
	}));
	Container.set(AgentTestRunService, testRuns);
	Container.set(AgentsService, agents);
	Container.set(N8nMemory, { getImplementation: () => memoryThreads } as unknown as N8nMemory);
	Container.set(AgentExecutionOrchestratorService, orchestrator);
	Container.set(AgentExecutionService, executions);
	Container.set(AgentChatExecutionService, chatExecution);
	const moduleRegistry = {
		isActive: () => active,
		settings: new Map([['agents', { enabled }]]),
	} as unknown as ModuleRegistry;
	vi.mocked(runRequiresApproval).mockReturnValue(false);
	const users = mock<UserRepository>();
	return {
		adapter: new AgentToolAdapter(
			moduleRegistry,
			mock<Logger>(),
			users,
			mock<CredentialsService>(),
		),
		users,
		testRuns,
		agents,
		orchestrator,
		executions,
		chatExecution,
		memoryThreads,
	};
}

describe('AgentToolAdapter', () => {
	beforeAll(async () => {
		await import('@/modules/agents/agent-sandbox-principal.js');
	}, 60_000);

	afterEach(() => {
		Container.reset();
	});

	it('lets a user add agents only with agent:list and agent:execute in the project', async () => {
		const { adapter } = setup();
		const user = mock<User>();
		vi.mocked(userHasScopes).mockResolvedValue(false);

		await expect(adapter.canAddAgents(user, PROJECT_ID)).resolves.toBe(false);
		expect(userHasScopes).toHaveBeenCalledWith(user, ['agent:list', 'agent:execute'], false, {
			projectId: PROJECT_ID,
		});
	});

	describe('canDelete', () => {
		it('allows the archive or delete of an agent with agent:delete in its project', async () => {
			const { adapter, agents } = setup();
			const user = mock<User>();
			agents.findById.mockResolvedValue(agent({ projectId: 'project-2' }));
			vi.mocked(userHasScopes).mockResolvedValue(true);

			await expect(adapter.canDelete(user, 'agent-1')).resolves.toBe(true);
			expect(agents.findById).toHaveBeenCalledWith('agent-1');
			expect(userHasScopes).toHaveBeenCalledWith(user, ['agent:delete'], false, {
				projectId: 'project-2',
			});
		});

		it('refuses without agent:delete in the project of the agent', async () => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(agent());
			vi.mocked(userHasScopes).mockResolvedValue(false);

			await expect(adapter.canDelete(mock<User>(), 'agent-1')).resolves.toBe(false);
		});

		it('refuses for an agent that does not exist', async () => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(null);

			await expect(adapter.canDelete(mock<User>(), 'agent-1')).resolves.toBe(false);
		});

		it('refuses while Agents is inactive, without a lookup', async () => {
			const { adapter, agents } = setup({ active: false });

			await expect(adapter.canDelete(mock<User>(), 'agent-1')).resolves.toBe(false);
			expect(agents.findById).not.toHaveBeenCalled();
		});
	});

	describe('the trace of a run', () => {
		const exporter = new InMemorySpanExporter();

		beforeEach(() => {
			exporter.reset();
			new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }).register();
		});

		afterEach(() => trace.disable());

		async function runWithTrace(collectTrace: boolean) {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockImplementation(async function* () {
				await Promise.resolve();
				const tracer = withAgentTraceListener(trace.getTracer('agents'));
				const root = tracer.startSpan('invoke_agent');
				tracer.startSpan('chat').end();
				root.end();
				yield* chunks(
					{ type: 'text-delta', id: 't', delta: 'Done' } as AgentExecutionStreamChunk,
					{ type: 'finish', finishReason: 'stop' } as AgentExecutionStreamChunk,
				);
			});
			return await adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi' }, CALLER, {
				...OPTIONS,
				...(collectTrace && { collectTrace }),
			});
		}

		it('returns the root span of the agent, not a later span', async () => {
			const result = await runWithTrace(true);

			const root = exporter.getFinishedSpans().find(({ name }) => name === 'invoke_agent');
			expect(root).toBeDefined();
			expect(result).toMatchObject({
				status: 'success',
				spanContext: { traceId: root?.spanContext().traceId, spanId: root?.spanContext().spanId },
			});
		});

		it('returns no span when the caller does not trace', async () => {
			expect(await runWithTrace(false)).not.toHaveProperty('spanContext');
		});
	});

	describe('list', () => {
		it('lists the agents that are not archived, with the reason for each', async () => {
			const { adapter, agents } = setup();
			const needsApproval = agent({ id: 'agent-2', name: 'Approver' });
			agents.findByProjectId.mockResolvedValue([
				agent(),
				needsApproval,
				agent({ id: 'agent-3', name: 'Draft', activeVersionId: null, activeVersion: null }),
				agent({ id: 'agent-4', isArchived: true }),
			]);
			vi.mocked(runRequiresApproval).mockImplementation(
				({ schema }) => schema === needsApproval.activeVersion?.schema,
			);

			await expect(adapter.list(PROJECT_ID)).resolves.toEqual([
				{
					agentId: 'agent-1',
					name: 'Copywriter',
					description: 'Writes posts.',
					personalisation: PERSONALISATION,
					reason: null,
				},
				{
					agentId: 'agent-2',
					name: 'Approver',
					description: 'Writes posts.',
					personalisation: PERSONALISATION,
					reason: 'needs_approval',
				},
				{
					agentId: 'agent-3',
					name: 'Draft',
					description: 'Draft text.',
					personalisation: PERSONALISATION,
					reason: 'not_published',
				},
			]);
		});

		it.each([
			['the module is off', { active: false }],
			['an admin turned agents off', { enabled: false }],
		])('lists nothing when %s', async (_name, options) => {
			const { adapter, agents } = setup(options);

			await expect(adapter.list(PROJECT_ID)).resolves.toEqual([]);
			expect(agents.findByProjectId).not.toHaveBeenCalled();
		});
	});

	describe('describe', () => {
		it('gives the name and the description of the published version', async () => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(agent());

			await expect(adapter.describe(PROJECT_ID, 'agent-1')).resolves.toEqual({
				callable: true,
				name: 'Copywriter',
				description: 'Writes posts.',
			});
		});

		it.each([
			['not_found', null],
			['not_found', agent({ isArchived: true })],
			['moved', agent({ projectId: 'project-2' })],
			['not_published', agent({ activeVersionId: null })],
		] as const)('refuses with %s', async (reason, found) => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(found);

			await expect(adapter.describe(PROJECT_ID, 'agent-1')).resolves.toEqual({
				callable: false,
				reason,
			});
		});

		it('describes an agent that is not published from its draft when drafts are allowed', async () => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(agent({ activeVersionId: null }));

			await expect(adapter.describe(PROJECT_ID, 'agent-1', { allowDraft: true })).resolves.toEqual({
				callable: true,
				reason: 'not_published',
				name: 'Copywriter',
				description: 'Draft text.',
			});
		});

		it.each([undefined, { allowDraft: true }])(
			'describes a published agent with a tool that needs an approval as callable (%o)',
			async (options) => {
				const { adapter, agents } = setup();
				agents.findById.mockResolvedValue(agent());
				vi.mocked(runRequiresApproval).mockReturnValue(true);

				await expect(adapter.describe(PROJECT_ID, 'agent-1', options)).resolves.toEqual({
					callable: true,
					reason: 'needs_approval',
					name: 'Copywriter',
					description: 'Writes posts.',
				});
			},
		);

		it('refuses an unpublished agent with a tool that needs an approval as not published', async () => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(agent({ activeVersionId: null }));
			vi.mocked(runRequiresApproval).mockReturnValue(true);

			await expect(adapter.describe(PROJECT_ID, 'agent-1')).resolves.toEqual({
				callable: false,
				reason: 'not_published',
			});
		});

		it.each([{ active: false }, { enabled: false }])(
			'refuses every agent when agents are off (%o)',
			async (options) => {
				const { adapter } = setup(options);

				await expect(adapter.describe(PROJECT_ID, 'agent-1')).resolves.toEqual({
					callable: false,
					reason: 'agents_disabled',
				});
			},
		);
	});

	describe('inspect', () => {
		it('gives the name to a user who can read agents', async () => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(agent());
			vi.mocked(userHasScopes).mockResolvedValue(true);

			await expect(adapter.inspect(PROJECT_ID, 'agent-1', mock<User>())).resolves.toEqual({
				sourceName: 'Copywriter',
			});
			expect(agents.findById).toHaveBeenCalledWith('agent-1', PROJECT_ID);
			expect(userHasScopes).toHaveBeenCalledWith(expect.anything(), ['agent:read'], false, {
				projectId: PROJECT_ID,
			});
		});

		it('gives nothing to a user who cannot read agents', async () => {
			const { adapter, agents } = setup();
			vi.mocked(userHasScopes).mockResolvedValue(false);

			await expect(adapter.inspect(PROJECT_ID, 'agent-1', mock<User>())).resolves.toEqual({
				sourceName: null,
			});
			expect(agents.findById).not.toHaveBeenCalled();
		});
	});

	describe('run', () => {
		it('does not run a broken agent', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent({ activeVersionId: null }));

			await expect(
				adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi' }, CALLER, OPTIONS),
			).resolves.toEqual({
				status: 'refused',
				reason: 'not_published',
			});
			expect(orchestrator.executeForChatPublished).not.toHaveBeenCalled();
		});

		it('runs the published agent in a new thread with no shared memory, and returns its last text', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockImplementation(() =>
				chunks(
					{ type: 'text-delta', id: '1', delta: 'Let me look at the brand guide. ' },
					{
						type: 'tool-call',
						toolCallId: 'call-1',
						toolName: 'read_guide',
						input: {},
					} as AgentExecutionStreamChunk,
					{ type: 'text-delta', id: '2', delta: 'Here is ' },
					{ type: 'text-delta', id: '1', delta: 'your post.' },
					{ type: 'finish', finishReason: 'stop' },
				),
			);

			const first = await adapter.run(
				PROJECT_ID,
				'agent-1',
				{ message: 'Write a post.' },
				CALLER,
				OPTIONS,
			);
			await adapter.run(PROJECT_ID, 'agent-1', { message: 'Again.' }, CALLER, OPTIONS);

			const [[firstConfig], [secondConfig]] = orchestrator.executeForChatPublished.mock.calls;
			expect(first).toEqual({
				status: 'success',
				text: 'Here is your post.',
				sessionId: firstConfig.memory.threadId,
				finished: expect.any(Promise),
			});
			expect(firstConfig).toMatchObject({
				agentId: 'agent-1',
				projectId: PROJECT_ID,
				message: 'Write a post.',
				integrationType: 'mcp_server',
				allowBackgroundTasks: false,
				episodicScope: { disabled: true },
				memory: { resourceId: 'mcp-server:server-1:user:user-1' },
				sessionMode: 'new',
			});
			expect(firstConfig.memory.threadId).toMatch(/^agent-1:mcp-server:[0-9a-f-]{36}$/);
			expect(firstConfig.memory.threadId).not.toBe(secondConfig.memory.threadId);
			expect(firstConfig.sandboxPrincipalHash).toBe(secondConfig.sandboxPrincipalHash);
		});

		it('calls the draft of an unpublished agent as the caller, in the draft memory of the caller', async () => {
			const { adapter, agents, orchestrator, users, testRuns } = setup();
			agents.findById.mockResolvedValue(agent({ activeVersionId: null, activeVersion: null }));
			const user = mock<User>({ id: 'user-1', disabled: false });
			users.findByIdWithRole.mockResolvedValue(user);
			orchestrator.executeForChat.mockImplementation(() =>
				chunks(
					{ type: 'text-delta', id: '1', delta: 'Draft answer.' },
					{ type: 'finish', finishReason: 'stop' },
				),
			);

			const result = await adapter.run(
				PROJECT_ID,
				'agent-1',
				{ message: 'Write a post.' },
				CALLER,
				{ ...OPTIONS, draft: true },
			);

			const [[config]] = orchestrator.executeForChat.mock.calls;
			expect(result).toEqual({
				status: 'success',
				text: 'Draft answer.',
				sessionId: 'draft-session-1',
				finished: expect.any(Promise),
			});
			expect(users.findByIdWithRole).toHaveBeenCalledWith('user-1');
			expect(testRuns.prepareDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({ agentId: 'agent-1', projectId: PROJECT_ID, user }),
			);
			expect(config).toMatchObject({
				agentId: 'agent-1',
				projectId: PROJECT_ID,
				message: 'Write a post.',
				user,
				memory: { threadId: 'draft-session-1', resourceId: 'draft-chat:user-1' },
				sessionMode: 'new',
				allowBackgroundTasks: false,
			});
			expect(orchestrator.executeForChatPublished).not.toHaveBeenCalled();
		});

		describe('draft checks', () => {
			const DRAFT = { ...OPTIONS, draft: true };

			function draftSetup() {
				const context = setup();
				context.agents.findById.mockResolvedValue(
					agent({ activeVersionId: null, activeVersion: null }),
				);
				context.users.findByIdWithRole.mockResolvedValue(
					mock<User>({ id: 'user-1', disabled: false }),
				);
				return context;
			}

			it('refuses a disabled caller', async () => {
				const { adapter, users, orchestrator } = draftSetup();
				users.findByIdWithRole.mockResolvedValue(mock<User>({ id: 'user-1', disabled: true }));

				await expect(
					adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi.' }, CALLER, DRAFT),
				).resolves.toEqual({ status: 'refused', reason: 'not_found' });
				expect(orchestrator.executeForChat).not.toHaveBeenCalled();
			});

			it('returns the error of the draft check when the caller cannot run the draft', async () => {
				const { adapter, testRuns, orchestrator } = draftSetup();
				testRuns.prepareDraftRun.mockRejectedValue(
					new ForbiddenError('You do not have permission to run the draft of this agent.'),
				);

				await expect(
					adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi.' }, CALLER, DRAFT),
				).resolves.toMatchObject({
					status: 'error',
					message: 'You do not have permission to run the draft of this agent.',
				});
				expect(orchestrator.executeForChat).not.toHaveBeenCalled();
			});

			it('lists what is missing when the draft is not configured', async () => {
				const { adapter, testRuns, orchestrator } = draftSetup();
				testRuns.prepareDraftRun.mockResolvedValue({
					status: 'agent_misconfigured',
					missing: ['model'],
				});

				await expect(
					adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi.' }, CALLER, DRAFT),
				).resolves.toMatchObject({
					status: 'error',
					message: 'The agent is not ready to run. Finish its configuration: model.',
				});
				expect(orchestrator.executeForChat).not.toHaveBeenCalled();
			});

			it('starts a new session when the session of the caller is not found', async () => {
				const { adapter, testRuns, orchestrator } = draftSetup();
				testRuns.prepareDraftRun.mockResolvedValueOnce({ status: 'session_not_found' });
				orchestrator.executeForChat.mockImplementation(() =>
					chunks({ type: 'text-delta', id: '1', delta: 'New.' }),
				);

				await expect(
					adapter.run(
						PROJECT_ID,
						'agent-1',
						{ message: 'Hi.', sessionId: 'lost-session' },
						CALLER,
						DRAFT,
					),
				).resolves.toMatchObject({ status: 'success', sessionId: 'draft-session-1' });
				expect(testRuns.prepareDraftRun).toHaveBeenLastCalledWith(
					expect.objectContaining({ sessionId: undefined }),
				);
				expect(orchestrator.executeForChat.mock.calls[0][0]).toMatchObject({ sessionMode: 'new' });
			});
		});

		it('refuses an unpublished agent without the draft option', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent({ activeVersionId: null, activeVersion: null }));

			await expect(
				adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi.' }, CALLER, OPTIONS),
			).resolves.toEqual({ status: 'refused', reason: 'not_published' });
			expect(orchestrator.executeForChat).not.toHaveBeenCalled();
		});

		it('continues a session of the same caller and agent', async () => {
			const { adapter, agents, orchestrator, executions, memoryThreads } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockReturnValue(
				chunks({ type: 'text-delta', id: '1', delta: 'Shorter.' }),
			);
			executions.findThreadById.mockResolvedValue({
				projectId: PROJECT_ID,
				agentId: 'agent-1',
			} as AgentExecutionThread);
			memoryThreads.getThread.mockResolvedValue({
				id: 'session-1',
				resourceId: 'mcp-server:server-1:user:user-1',
				createdAt: new Date(),
				updatedAt: new Date(),
			});

			const result = await adapter.run(
				PROJECT_ID,
				'agent-1',
				{ message: 'Make it shorter.', sessionId: 'session-1' },
				CALLER,
				OPTIONS,
			);

			expect(result).toMatchObject({ status: 'success', sessionId: 'session-1' });
			expect(orchestrator.executeForChatPublished).toHaveBeenCalledWith(
				expect.objectContaining({
					memory: { threadId: 'session-1', resourceId: 'mcp-server:server-1:user:user-1' },
					sessionMode: 'existing',
				}),
			);
		});

		it.each([
			['an unknown session', null, 'mcp-server:server-1:user:user-1'],
			[
				'a session of another agent',
				{ projectId: PROJECT_ID, agentId: 'agent-2' },
				'mcp-server:server-1:user:user-1',
			],
			[
				'a session of another project',
				{ projectId: 'project-2', agentId: 'agent-1' },
				'mcp-server:server-1:user:user-1',
			],
			[
				'a session of another user',
				{ projectId: PROJECT_ID, agentId: 'agent-1' },
				'mcp-server:server-1:user:user-2',
			],
			[
				'a session of another server',
				{ projectId: PROJECT_ID, agentId: 'agent-1' },
				'mcp-server:server-2:user:user-1',
			],
			['a session without memory', { projectId: PROJECT_ID, agentId: 'agent-1' }, null],
		])('starts a new session instead of %s', async (_name, thread, resourceId) => {
			const { adapter, agents, orchestrator, executions, memoryThreads } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockReturnValue(chunks());
			executions.findThreadById.mockResolvedValue(thread as AgentExecutionThread | null);
			memoryThreads.getThread.mockResolvedValue(
				resourceId && {
					id: 'session-1',
					resourceId,
					createdAt: new Date(),
					updatedAt: new Date(),
				},
			);

			const result = await adapter.run(
				PROJECT_ID,
				'agent-1',
				{ message: 'Hi', sessionId: 'session-1' },
				CALLER,
				OPTIONS,
			);

			const [[config]] = orchestrator.executeForChatPublished.mock.calls;
			expect(config.memory.threadId).toMatch(/^agent-1:mcp-server:[0-9a-f-]{36}$/);
			expect(config.sessionMode).toBe('new');
			expect(result).toMatchObject({ sessionId: config.memory.threadId });
		});

		it('keeps the thread id within the 128 characters of the database column', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent({ id: 'a'.repeat(36) }));
			orchestrator.executeForChatPublished.mockReturnValue(chunks());

			await adapter.run(
				PROJECT_ID,
				'a'.repeat(36),
				{ message: 'Hi' },
				{ serverId: 's'.repeat(36), userId: 'u'.repeat(36) },
				OPTIONS,
			);

			const [[config]] = orchestrator.executeForChatPublished.mock.calls;
			expect(config.memory.threadId.length).toBeLessThanOrEqual(128);
		});

		it.each([
			[
				'a user error with its message',
				new UserError('The budget is used up.'),
				'The budget is used up.',
			],
			['another error without its text', new Error('connect ECONNREFUSED db:5432'), null],
		])('returns %s', async (_name, error, message) => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockReturnValue(chunks({ type: 'error', error }));

			await expect(
				adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi' }, CALLER, OPTIONS),
			).resolves.toEqual({
				status: 'error',
				message,
				sessionId: expect.any(String),
				finished: expect.any(Promise),
			});
		});

		it('returns a general error for a run that finished with an error and sent no error chunk', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockReturnValue(
				chunks(
					{ type: 'text-delta', id: '1', delta: 'Partial' },
					{ type: 'finish', finishReason: 'error' },
				),
			);

			await expect(
				adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi' }, CALLER, OPTIONS),
			).resolves.toEqual({
				status: 'error',
				message: null,
				sessionId: expect.any(String),
				finished: expect.any(Promise),
			});
		});

		it.each([
			['guardrail', 'limit that its builder set'],
			['max-iterations', 'step limit'],
			['cancelled', 'stopped before it finished'],
		] as const)('returns an error for a run that finished with %s', async (finishReason, text) => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockReturnValue(
				chunks({ type: 'text-delta', id: '1', delta: 'Partial' }, { type: 'finish', finishReason }),
			);

			const result = await adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi' }, CALLER, OPTIONS);

			expect(result).toMatchObject({ status: 'error', message: expect.stringContaining(text) });
		});

		it('cancels a run that waits for an approval, and returns an error', async () => {
			const { adapter, agents, orchestrator, executions, chatExecution } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockReturnValue(
				chunks({
					type: 'tool-call-suspended',
					runId: 'run-1',
					toolCallId: 'call-1',
					toolName: 'send_email',
				} as AgentExecutionStreamChunk),
			);
			executions.findLatestSuspendedRun.mockResolvedValue(mock<AgentExecution>({ id: 'exec-1' }));

			const result = await adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi' }, CALLER, OPTIONS);

			expect(result).toMatchObject({
				status: 'error',
				message: expect.stringContaining('waits for an approval'),
			});
			const [[config]] = orchestrator.executeForChatPublished.mock.calls;
			expect(executions.findLatestSuspendedRun).toHaveBeenCalledWith(config.memory.threadId);
			expect(chatExecution.cancelSessionSuspension).toHaveBeenCalledWith(
				'agent-1',
				config.memory.threadId,
				'exec-1',
			);
		});

		it('answers "running" after the wait, and stops the run cleanly at the hard limit', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent());
			let signal: AbortSignal | undefined;
			orchestrator.executeForChatPublished.mockImplementation((config) => {
				signal = config.abortSignal;
				return (async function* () {
					await new Promise((resolve) => config.abortSignal?.addEventListener('abort', resolve));
					yield* chunks({ type: 'text-delta', id: '1', delta: 'Partial' });
				})();
			});

			const onHardStop = vi.fn();
			const result = await adapter.run(PROJECT_ID, 'agent-1', { message: 'Hi' }, CALLER, {
				waitMs: 5,
				maxRunMs: 30,
				onHardStop,
			});

			expect(result.status).toBe('running');
			await expect('finished' in result && result.finished).resolves.toBeUndefined();
			expect(signal?.reason).toBe(SESSION_STOPPED_REASON);
			expect(onHardStop).toHaveBeenCalledExactlyOnceWith(expect.any(Number));
		});
	});
});
