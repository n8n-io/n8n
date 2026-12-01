import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { AgentExecutionOrchestratorService } from '@/modules/agents/agent-execution-orchestrator.service';
import { runRequiresApproval } from '@/modules/agents/agent-public-run.service';
import { SESSION_STOPPED_REASON } from '@/modules/agents/agent-session-stop-reason';
import { AgentsService } from '@/modules/agents/agents.service';
import type { AgentExecutionStreamChunk } from '@/modules/agents/types/agent-steering';
import { userHasScopes } from '@/permissions.ee/check-access';

import { AgentToolAdapter } from '../agent-tool.adapter';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));
vi.mock('@/modules/agents/agents.service', () => ({ AgentsService: class {} }));
vi.mock('@/modules/agents/agent-public-run.service', () => ({ runRequiresApproval: vi.fn() }));
vi.mock('@/modules/agents/agent-execution-orchestrator.service', () => ({
	AgentExecutionOrchestratorService: class {},
}));

type ProjectAgent = NonNullable<Awaited<ReturnType<AgentsService['findById']>>>;

const PROJECT_ID = 'project-1';
const CALLER = { serverId: 'server-1', userId: 'user-1' };
const OPTIONS = { waitMs: 1_000, maxRunMs: 60_000 };

function agent(overrides: Partial<ProjectAgent> = {}): ProjectAgent {
	return mock<ProjectAgent>({
		id: 'agent-1',
		name: 'Copywriter',
		projectId: PROJECT_ID,
		isArchived: false,
		activeVersionId: 'v1',
		activeVersion: mock({
			schema: mock({ description: 'Writes posts.', instructions: 'Write well.' }),
		}),
		schema: mock({ description: 'Draft text.' }),
		integrations: [],
		...overrides,
	});
}

async function* chunks(...items: AgentExecutionStreamChunk[]) {
	for (const item of items) yield await Promise.resolve(item);
}

function setup({ active = true } = {}) {
	const agents = mock<AgentsService>();
	const orchestrator = mock<AgentExecutionOrchestratorService>();
	Container.set(AgentsService, agents);
	Container.set(AgentExecutionOrchestratorService, orchestrator);
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockReturnValue(active);
	vi.mocked(runRequiresApproval).mockReturnValue(false);
	return { adapter: new AgentToolAdapter(moduleRegistry, mock<Logger>()), agents, orchestrator };
}

describe('AgentToolAdapter', () => {
	beforeAll(async () => {
		await import('@/modules/agents/agent-sandbox-principal.js');
	}, 60_000);

	afterEach(() => {
		Container.reset();
		vi.useRealTimers();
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
				{ agentId: 'agent-1', name: 'Copywriter', description: 'Writes posts.', reason: null },
				{
					agentId: 'agent-2',
					name: 'Approver',
					description: 'Writes posts.',
					reason: 'needs_approval',
				},
				{ agentId: 'agent-3', name: 'Draft', description: 'Draft text.', reason: 'not_published' },
			]);
		});

		it('lists nothing when agents are off', async () => {
			const { adapter, agents } = setup({ active: false });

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

		it('refuses an agent with a tool that needs an approval', async () => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(agent());
			vi.mocked(runRequiresApproval).mockReturnValue(true);

			await expect(adapter.check(PROJECT_ID, 'agent-1')).resolves.toEqual({
				callable: false,
				reason: 'needs_approval',
			});
		});

		it('refuses every agent when agents are off', async () => {
			const { adapter } = setup({ active: false });

			await expect(adapter.check(PROJECT_ID, 'agent-1')).resolves.toEqual({
				callable: false,
				reason: 'agents_disabled',
			});
		});
	});

	describe('inspect', () => {
		it.each([
			[true, 'Write well.'],
			[false, null],
		])('gives the instructions only when the user can read agents (%s)', async (canRead, text) => {
			const { adapter, agents } = setup();
			agents.findById.mockResolvedValue(agent());
			vi.mocked(userHasScopes).mockResolvedValue(canRead);

			await expect(adapter.inspect(PROJECT_ID, 'agent-1', mock<User>())).resolves.toEqual({
				sourceName: 'Copywriter',
				instructions: text,
			});
			expect(agents.findById).toHaveBeenCalledWith('agent-1', PROJECT_ID);
			expect(userHasScopes).toHaveBeenCalledWith(expect.anything(), ['agent:read'], false, {
				projectId: PROJECT_ID,
			});
		});
	});

	describe('run', () => {
		it('does not run a broken agent', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent({ activeVersionId: null }));

			await expect(adapter.run(PROJECT_ID, 'agent-1', 'Hi', CALLER, OPTIONS)).resolves.toEqual({
				status: 'refused',
				reason: 'not_published',
			});
			expect(orchestrator.executeForChatPublished).not.toHaveBeenCalled();
		});

		it('runs the published agent in a new thread with no shared memory, and returns its text', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockImplementation(() =>
				chunks(
					{ type: 'text-delta', id: '1', delta: 'Here is ' },
					{ type: 'text-delta', id: '1', delta: 'your post.' },
				),
			);

			const first = await adapter.run(PROJECT_ID, 'agent-1', 'Write a post.', CALLER, OPTIONS);
			await adapter.run(PROJECT_ID, 'agent-1', 'Again.', CALLER, OPTIONS);

			expect(first).toEqual({
				status: 'success',
				text: 'Here is your post.',
				finished: expect.any(Promise),
			});
			const [[firstConfig], [secondConfig]] = orchestrator.executeForChatPublished.mock.calls;
			expect(firstConfig).toMatchObject({
				agentId: 'agent-1',
				projectId: PROJECT_ID,
				message: 'Write a post.',
				integrationType: 'mcp_server',
				allowBackgroundTasks: false,
				episodicScope: { disabled: true },
				memory: { resourceId: 'mcp-server:server-1:user:user-1' },
			});
			expect(firstConfig.memory.threadId).not.toBe(secondConfig.memory.threadId);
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

			await expect(adapter.run(PROJECT_ID, 'agent-1', 'Hi', CALLER, OPTIONS)).resolves.toEqual({
				status: 'error',
				message,
				finished: expect.any(Promise),
			});
		});

		it('returns an error when the run waits for an approval', async () => {
			const { adapter, agents, orchestrator } = setup();
			agents.findById.mockResolvedValue(agent());
			orchestrator.executeForChatPublished.mockReturnValue(
				chunks({
					type: 'tool-call-suspended',
					runId: 'run-1',
					toolCallId: 'call-1',
					toolName: 'send_email',
				} as AgentExecutionStreamChunk),
			);

			const result = await adapter.run(PROJECT_ID, 'agent-1', 'Hi', CALLER, OPTIONS);

			expect(result).toMatchObject({
				status: 'error',
				message: expect.stringContaining('waits for an approval'),
			});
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

			const result = await adapter.run(PROJECT_ID, 'agent-1', 'Hi', CALLER, {
				waitMs: 5,
				maxRunMs: 30,
			});

			expect(result.status).toBe('running');
			await expect('finished' in result && result.finished).resolves.toBeUndefined();
			expect(signal?.reason).toBe(SESSION_STOPPED_REASON);
		});
	});
});
