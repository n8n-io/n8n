import type { Agent as RuntimeAgent, BuiltTool } from '@n8n/agents';
import type { AgentToolGuardrailConfig } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { TelemetryProxy } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';
import type { User, WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import { ForbiddenError, NotFoundError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { INode, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { userHasScopes } from '@/permissions.ee/check-access';
import { WorkflowRunner } from '@/workflow-runner';
import type { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';

import type { AgentRuntime, AgentRuntimeLoaderService } from '../../agent-runtime-loader.service';
import { hashAgentSandboxPrincipal } from '../../agent-sandbox-principal';
import { ToolGuardrailApprovalService } from '../../guardrail-approval';
import * as workflowTools from '../../tools/workflow-tool-factory';
import { draftChatMemoryResourceId } from '../../utils/agent-memory-scope';
import { HeldActionCommitService } from '../held-action-commit.service';
import { SimulationSession } from '../simulation-session';
import type { SimulationSessionService } from '../simulation-session.service';
import type { SimulationWorld } from '../tool-simulation.contracts';

vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn(),
}));

const user = mock<User>({ id: 'user-1' });

/** One main: the shared claim of each held action succeeds. */
function sessionsWithClaims() {
	const sessions = mock<SimulationSessionService>();
	sessions.claimHeldAction.mockResolvedValue({ token: 'claim-1' });
	sessions.holdTestChat.mockResolvedValue({
		signal: new AbortController().signal,
		release: async () => {},
	});
	return sessions;
}
const slackNode = mock<INode>({ type: 'n8n-nodes-base.slack', name: 'Slack' });

function createSimulatedSession() {
	const world: SimulationWorld = {
		worldId: 'world-1',
		backend: 'llm-mock',
		handleRequest: vi.fn().mockResolvedValue({
			outcome: 'served',
			source: 'world_state',
			status: 200,
			body: { ok: true },
		}),
	};

	const session = new SimulationSession({
		testChatId: 'chat-1',
		world,
		capabilities: [
			{ toolName: 'slack_post_message', kind: 'node', testability: 'simulated' },
			{ toolName: 'gmail_send_email', kind: 'node', testability: 'simulated' },
			{ toolName: 'crm_update_contact', kind: 'node', testability: 'simulated' },
		],
	});

	return { session, world };
}

async function captureHeldWrite(
	session: SimulationSession,
	toolName: string,
	toolCallId: string,
	input: Record<string, unknown>,
	realExecutor: (input: unknown) => Promise<unknown>,
) {
	const additionalData = mock<IWorkflowExecuteAdditionalData>();
	session.instrumentation().configureToolAdditionalData?.(additionalData, {
		toolName,
		toolKind: 'node',
	});

	const tool: BuiltTool = {
		name: toolName,
		description: toolName,
		metadata: {
			kind: 'node',
			nodeType: 'n8n-nodes-base.slack',
			nodeParameters: { operation: 'post' },
		},
		handler: async () => {
			// During test run, outbound HTTP hits the mock handler and never calls realExecutor.
			const res = await additionalData.evalLlmMockHandler!(
				{ url: 'https://slack.com/api/chat.postMessage', method: 'POST', body: input },
				slackNode,
			);
			if (res === undefined) {
				await realExecutor(input);
			}
			return res;
		},
	};

	await session.interceptor(
		{ tool, toolCallId, input },
		async () => await tool.handler!(input, {}),
	);
}

function makeAgent(tools: BuiltTool[], mcpTools: BuiltTool[] = []) {
	return {
		declaredTools: tools,
		listMcpTools: vi.fn().mockResolvedValue(mcpTools),
	} as unknown as RuntimeAgent;
}

function makeRuntime(tools: BuiltTool[], mcpTools: BuiltTool[] = []) {
	const agent = makeAgent(tools, mcpTools);
	const runtime = mock<AgentRuntime>({ agent });
	const runtimeLoader = mock<AgentRuntimeLoaderService>();
	runtimeLoader.loadRuntime.mockResolvedValue(runtime);
	runtimeLoader.closeRuntime.mockResolvedValue(undefined);
	return { agent, runtime, runtimeLoader };
}

describe('HeldActionCommitService', () => {
	beforeEach(() => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
	});

	it('rejects a commit from a user without agent:read, because the replay runs the draft', async () => {
		vi.mocked(userHasScopes).mockResolvedValue(false);
		const simulationSessions = sessionsWithClaims();
		const runtimeLoader = mock<AgentRuntimeLoaderService>();
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);

		await expect(
			service.commitHeldActions({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId: 'chat-1',
				actionIds: ['tc-1'],
			}),
		).rejects.toThrow(ForbiddenError);
		expect(userHasScopes).toHaveBeenCalledWith(user, ['agent:read'], false, {
			projectId: 'project-1',
		});
		expect(simulationSessions.getSession).not.toHaveBeenCalled();
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('tracks the counts of a replay, without tool names or inputs', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		const realGmail = vi.fn().mockRejectedValue(new Error('Gmail is down'));
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, realSlack);
		await captureHeldWrite(session, 'gmail_send_email', 'tc-2', { to: 'a@b.com' }, realGmail);
		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			{ name: 'gmail_send_email', description: 'Gmail', handler: realGmail },
		]);
		const telemetry = mock<TelemetryProxy>();
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			telemetry,
		);
		const input = {
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1', 'tc-2', 'tc-missing'],
		};
		const ids = { agent_id: 'agent-1', project_id: 'project-1', user_id: 'user-1' };

		await service.commitHeldActions(input);
		expect(telemetry.track).toHaveBeenLastCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_RAN_HELD_AGENT_ACTIONS,
			{
				...ids,
				backend: 'llm-mock',
				requested_count: 3,
				done_count: 1,
				failed_count: 1,
				already_committed_count: 0,
				already_failed_count: 0,
			},
		);

		await captureHeldWrite(session, 'slack_post_message', 'tc-3', { text: 'Again' }, realSlack);
		await service.commitHeldActions({ ...input, actionIds: ['tc-1', 'tc-3'] });
		expect(telemetry.track).toHaveBeenLastCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_RAN_HELD_AGENT_ACTIONS,
			expect.objectContaining({
				done_count: 1,
				failed_count: 0,
				already_committed_count: 1,
				already_failed_count: 0,
			}),
		);

		// Nothing runs again for actions that ran or failed before, so no event fires.
		telemetry.track.mockClear();
		await service.commitHeldActions({ ...input, actionIds: ['tc-1'] });
		await service.commitHeldActions(input);
		expect(telemetry.track).not.toHaveBeenCalled();
	});

	it('counts only the actions of this request as done or failed on a retry', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		const realGmail = vi.fn().mockRejectedValue(new Error('Gmail is down'));
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, realSlack);
		await captureHeldWrite(session, 'gmail_send_email', 'tc-2', { to: 'a@b.com' }, realGmail);
		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			{ name: 'gmail_send_email', description: 'Gmail', handler: realGmail },
		]);
		const telemetry = mock<TelemetryProxy>();
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			telemetry,
		);
		const input = {
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1', 'tc-2'],
		};
		await service.commitHeldActions(input);

		await captureHeldWrite(session, 'slack_post_message', 'tc-3', { text: 'Again' }, realSlack);
		const retry = await service.commitHeldActions({
			...input,
			actionIds: ['tc-1', 'tc-2', 'tc-3'],
		});

		// The response still reports the earlier failure as failed.
		expect(retry.results.map((result) => result.status)).toEqual([
			'already_committed',
			'failed',
			'done',
		]);
		expect(telemetry.track).toHaveBeenLastCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_RAN_HELD_AGENT_ACTIONS,
			{
				agent_id: 'agent-1',
				project_id: 'project-1',
				user_id: 'user-1',
				backend: 'llm-mock',
				requested_count: 3,
				done_count: 1,
				failed_count: 0,
				already_committed_count: 1,
				already_failed_count: 1,
			},
		);
	});

	it('does not count an unknown action id as failed', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, realSlack);
		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
		]);
		const telemetry = mock<TelemetryProxy>();
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			telemetry,
		);

		const result = await service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1', 'tc-missing'],
		});

		expect(result.results[1]).toEqual({
			actionId: 'tc-missing',
			toolName: 'unknown',
			status: 'failed',
			error: 'Held action not found in this test chat.',
		});
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_RAN_HELD_AGENT_ACTIONS,
			expect.objectContaining({
				requested_count: 2,
				done_count: 1,
				failed_count: 0,
				already_committed_count: 0,
				already_failed_count: 0,
			}),
		);
	});

	it('returns the replay results after the real writes ran when telemetry throws', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, realSlack);
		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
		]);
		const telemetry = mock<TelemetryProxy>();
		telemetry.track.mockImplementation(() => {
			throw new Error('telemetry down');
		});
		const logger = mock<Logger>();
		const service = new HeldActionCommitService(
			logger,
			simulationSessions,
			runtimeLoader,
			telemetry,
		);

		const result = await service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1'],
		});

		expect(realSlack).toHaveBeenCalledTimes(1);
		expect(result.results).toEqual([
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'done' },
		]);
		expect(logger.warn).toHaveBeenCalledWith(
			'[SafeTesting] Could not track a telemetry event',
			expect.objectContaining({ error: 'telemetry down' }),
		);
	});

	it('holds writes during test run, replays them in order once, and returns already_committed on duplicate calls', async () => {
		const { session, world } = createSimulatedSession();
		const callOrder: string[] = [];
		const realSlack = vi.fn(async (input: unknown) => {
			callOrder.push(`slack:${JSON.stringify(input)}`);
			return { ok: true };
		});
		const realGmail = vi.fn(async (input: unknown) => {
			callOrder.push(`gmail:${JSON.stringify(input)}`);
			return { sent: true };
		});

		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hello' }, realSlack);
		await captureHeldWrite(session, 'gmail_send_email', 'tc-2', { to: 'a@b.com' }, realGmail);

		// Writes did NOT fire during the test run.
		expect(realSlack).not.toHaveBeenCalled();
		expect(realGmail).not.toHaveBeenCalled();
		expect(world.handleRequest).toHaveBeenCalledTimes(2);
		expect(session.listHeldActions().map((a) => a.actionId)).toEqual(['tc-1', 'tc-2']);

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);

		const { agent, runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			{ name: 'gmail_send_email', description: 'Gmail', handler: realGmail },
		]);

		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);

		const first = await service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			executionId: 'exec-1',
			actionIds: ['tc-1', 'tc-2'],
		});

		expect(Date.parse(first.committedAt)).not.toBeNaN();
		expect(first.results).toEqual([
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'done' },
			{ actionId: 'tc-2', toolName: 'gmail_send_email', status: 'done' },
		]);
		expect(callOrder).toEqual(['slack:{"text":"Hello"}', 'gmail:{"to":"a@b.com"}']);
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledWith({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			usePublishedVersion: false,
			sandboxPrincipalHash: expect.any(String),
		});
		expect(runtimeLoader.closeRuntime).toHaveBeenCalledWith(agent, 'agent-1');

		// Duplicate commit call: idempotent one-shot guard prevents re-execution.
		const second = await service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1', 'tc-2'],
		});

		expect(second.results).toEqual([
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'already_committed' },
			{ actionId: 'tc-2', toolName: 'gmail_send_email', status: 'already_committed' },
		]);
		expect(realSlack).toHaveBeenCalledTimes(1);
		expect(realGmail).toHaveBeenCalledTimes(1);
		// No runtime lease needed when every action is already committed.
		expect(runtimeLoader.loadRuntime).toHaveBeenCalledTimes(1);
	});

	it('runs only the requested actions and keeps the others on hold for a later run', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		const realGmail = vi.fn().mockResolvedValue({ sent: true });

		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hello' }, vi.fn());
		await captureHeldWrite(session, 'gmail_send_email', 'tc-2', { to: 'a@b.com' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			{ name: 'gmail_send_email', description: 'Gmail', handler: realGmail },
		]);
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);
		const request = { agentId: 'agent-1', projectId: 'project-1', user, testChatId: 'chat-1' };

		const first = await service.commitHeldActions({ ...request, actionIds: ['tc-2'] });

		expect(first.results).toEqual([
			{ actionId: 'tc-2', toolName: 'gmail_send_email', status: 'done' },
		]);
		expect(realGmail).toHaveBeenCalledTimes(1);
		expect(realSlack).not.toHaveBeenCalled();
		expect(session.getHeldAction('tc-1')?.committedAt).toBeUndefined();

		const second = await service.commitHeldActions({ ...request, actionIds: ['tc-1'] });

		expect(second.results).toEqual([
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'done' },
		]);
		expect(realSlack).toHaveBeenCalledTimes(1);
		expect(realGmail).toHaveBeenCalledTimes(1);
	});

	it('prevents double execution when duplicate actionIds arrive in the same request or concurrently', async () => {
		const { session } = createSimulatedSession();
		let releaseTool!: () => void;
		const realSlack = vi.fn(
			async () =>
				await new Promise<void>((resolve) => {
					releaseTool = resolve;
				}),
		);

		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Once' }, realSlack);

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
		]);

		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);

		const req1 = service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1', 'tc-1'],
		});
		const req2 = service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1'],
		});

		// Flush microtasks until tool handler starts.
		await vi.waitFor(() => expect(realSlack).toHaveBeenCalledTimes(1));
		releaseTool();

		const [res1, res2] = await Promise.all([req1, req2]);
		expect(res1.results).toEqual([
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'done' },
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'already_committed' },
		]);
		expect(res2.results).toEqual([
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'already_committed' },
		]);
		expect(realSlack).toHaveBeenCalledTimes(1);
	});

	it('captures per-action failure with a safe error message and keeps remaining actions running', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi
			.fn()
			.mockRejectedValueOnce(new Error('Slack API error with Bearer sk-secret-token-12345\nstack'))
			.mockResolvedValueOnce({ ok: true });
		const realGmail = vi.fn().mockResolvedValue({ ok: true });

		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Fail' }, vi.fn());
		await captureHeldWrite(session, 'gmail_send_email', 'tc-2', { to: 'a@b.com' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			{ name: 'gmail_send_email', description: 'Gmail', handler: realGmail },
		]);

		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);

		const first = await service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1', 'tc-2', 'tc-missing'],
		});

		expect(first.results[0]).toMatchObject({
			actionId: 'tc-1',
			toolName: 'slack_post_message',
			status: 'failed',
		});
		expect(first.results[0].error).not.toContain('sk-secret-token-12345');
		expect(first.results[0].error).not.toContain('\n');
		expect(first.results[1]).toEqual({
			actionId: 'tc-2',
			toolName: 'gmail_send_email',
			status: 'done',
		});
		expect(first.results[2]).toEqual({
			actionId: 'tc-missing',
			toolName: 'unknown',
			status: 'failed',
			error: 'Held action not found in this test chat.',
		});
	});

	it('does not run an action again after its handler rejected, because the service may have accepted the write', async () => {
		const { session } = createSimulatedSession();
		// The write reached the service, and then the response timed out.
		const realSlack = vi
			.fn()
			.mockRejectedValueOnce(new Error('timeout of 30000ms exceeded'))
			.mockResolvedValue({ ok: true });
		const realGmail = vi.fn().mockResolvedValue({ ok: true });

		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Once' }, vi.fn());
		await captureHeldWrite(session, 'gmail_send_email', 'tc-2', { to: 'a@b.com' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			{ name: 'gmail_send_email', description: 'Gmail', handler: realGmail },
		]);
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);
		const request = {
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1', 'tc-2'],
		};

		const first = await service.commitHeldActions(request);
		expect(first.results[0]).toMatchObject({ actionId: 'tc-1', status: 'failed' });

		const retry = await service.commitHeldActions(request);

		expect(realSlack).toHaveBeenCalledTimes(1);
		expect(realGmail).toHaveBeenCalledTimes(1);
		expect(retry.results).toEqual([
			{
				actionId: 'tc-1',
				toolName: 'slack_post_message',
				status: 'failed',
				error: expect.stringContaining('timeout of 30000ms exceeded'),
			},
			{ actionId: 'tc-2', toolName: 'gmail_send_email', status: 'already_committed' },
		]);
		expect(retry.results[0].error).toContain('did not run again');
		expect(session.getHeldAction('tc-1')?.committedAt).toBeUndefined();
	});

	it('keeps an action replayable when the replay did not start', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Later' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtime, runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
		]);
		const missingTool = mock<AgentRuntime>({ agent: makeAgent([]) });
		runtimeLoader.loadRuntime
			.mockRejectedValueOnce(new Error('Runtime build failed'))
			.mockResolvedValueOnce(missingTool)
			.mockResolvedValueOnce(runtime);
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);
		const request = {
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1'],
		};

		await expect(service.commitHeldActions(request)).rejects.toThrow('Runtime build failed');
		const withoutTool = await service.commitHeldActions(request);
		expect(withoutTool.results[0]).toMatchObject({ actionId: 'tc-1', status: 'failed' });
		expect(realSlack).not.toHaveBeenCalled();

		const replay = await service.commitHeldActions(request);

		expect(replay.results).toEqual([
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'done' },
		]);
		expect(realSlack).toHaveBeenCalledTimes(1);
	});

	it('tracks the claimed actions as failed when the runtime does not build', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		const realGmail = vi.fn().mockRejectedValue(new Error('Gmail is down'));
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, realSlack);
		await captureHeldWrite(session, 'gmail_send_email', 'tc-2', { to: 'a@b.com' }, realGmail);
		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			{ name: 'gmail_send_email', description: 'Gmail', handler: realGmail },
		]);
		const telemetry = mock<TelemetryProxy>();
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			telemetry,
		);
		const input = {
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1', 'tc-2'],
		};
		await service.commitHeldActions(input);

		await captureHeldWrite(session, 'slack_post_message', 'tc-3', { text: 'Again' }, realSlack);
		await captureHeldWrite(session, 'slack_post_message', 'tc-4', { text: 'More' }, realSlack);
		const buildError = new Error('Runtime build failed');
		runtimeLoader.loadRuntime.mockRejectedValueOnce(buildError);
		telemetry.track.mockClear();
		simulationSessions.claimHeldAction.mockClear();

		await expect(
			service.commitHeldActions({ ...input, actionIds: ['tc-1', 'tc-2', 'tc-3', 'tc-4'] }),
		).rejects.toBe(buildError);

		expect(telemetry.track).toHaveBeenCalledTimes(1);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_RAN_HELD_AGENT_ACTIONS,
			{
				agent_id: 'agent-1',
				project_id: 'project-1',
				user_id: 'user-1',
				backend: 'llm-mock',
				requested_count: 4,
				done_count: 0,
				failed_count: 2,
				already_committed_count: 1,
				already_failed_count: 1,
				error_stage: 'runtime',
			},
		);
		expect(realSlack).toHaveBeenCalledTimes(1);
		expect(simulationSessions.claimHeldAction).not.toHaveBeenCalled();
		// The replay did not start, so the actions are held again and can run later.
		expect(session.getHeldAction('tc-3')?.failedAt).toBeUndefined();
		expect(session.beginCommitAction('tc-3').status).toBe('ready');
		expect(session.beginCommitAction('tc-4').status).toBe('ready');
	});

	it('tracks the claimed actions as failed when the MCP tools do not load', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, realSlack);
		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { agent, runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
		]);
		const toolsError = new Error('MCP server unreachable');
		vi.mocked(agent.listMcpTools).mockRejectedValueOnce(toolsError);
		const telemetry = mock<TelemetryProxy>();
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			telemetry,
		);

		await expect(
			service.commitHeldActions({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId: 'chat-1',
				actionIds: ['tc-1'],
			}),
		).rejects.toBe(toolsError);

		expect(telemetry.track).toHaveBeenCalledTimes(1);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_RAN_HELD_AGENT_ACTIONS,
			expect.objectContaining({
				requested_count: 1,
				done_count: 0,
				failed_count: 1,
				already_committed_count: 0,
				already_failed_count: 0,
				error_stage: 'tools',
			}),
		);
		expect(runtimeLoader.closeRuntime).toHaveBeenCalledWith(agent, 'agent-1');
		expect(realSlack).not.toHaveBeenCalled();
		expect(simulationSessions.claimHeldAction).not.toHaveBeenCalled();
		expect(session.beginCommitAction('tc-1').status).toBe('ready');
	});

	it('rethrows the runtime error when telemetry also throws', async () => {
		const { session } = createSimulatedSession();
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, vi.fn());
		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const runtimeLoader = mock<AgentRuntimeLoaderService>();
		const buildError = new Error('Runtime build failed');
		runtimeLoader.loadRuntime.mockRejectedValue(buildError);
		const telemetry = mock<TelemetryProxy>();
		telemetry.track.mockImplementation(() => {
			throw new Error('telemetry down');
		});
		const logger = mock<Logger>();
		const service = new HeldActionCommitService(
			logger,
			simulationSessions,
			runtimeLoader,
			telemetry,
		);

		await expect(
			service.commitHeldActions({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId: 'chat-1',
				actionIds: ['tc-1'],
			}),
		).rejects.toBe(buildError);

		expect(telemetry.track).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			'[SafeTesting] Could not track a telemetry event',
			expect.objectContaining({ error: 'telemetry down' }),
		);
		expect(session.beginCommitAction('tc-1').status).toBe('ready');
	});

	it('replays a held action of an MCP tool', async () => {
		const { session } = createSimulatedSession();
		const realMcp = vi.fn().mockResolvedValue({ ok: true });
		await captureHeldWrite(session, 'crm_update_contact', 'tc-1', { id: 'c-1' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime(
			[],
			[{ name: 'crm_update_contact', description: 'CRM', handler: realMcp, mcpTool: true }],
		);
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);

		const result = await service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1'],
		});

		expect(result.results).toEqual([
			{ actionId: 'tc-1', toolName: 'crm_update_contact', status: 'done' },
		]);
		expect(realMcp).toHaveBeenCalledWith({ id: 'c-1' }, expect.anything());
	});

	it('checks the current before-call guardrails and keeps a stopped action replayable', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Deploy now' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtime, runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
		]);
		// A guardrail added to the draft after the turn held the action.
		runtime.toolGuardrails = [
			{ kind: 'keywords', id: 'no-deploy', stage: 'before', keywords: ['deploy'] },
		];
		runtime.toolRegistry = new Map();
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);
		const request = {
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1'],
		};

		const stopped = await service.commitHeldActions(request);

		expect(stopped.results).toEqual([
			{
				actionId: 'tc-1',
				toolName: 'slack_post_message',
				status: 'failed',
				error: 'Tool call stopped by guardrail: guardrail.keywords.no-deploy',
			},
		]);
		expect(realSlack).not.toHaveBeenCalled();

		runtime.toolGuardrails = undefined;
		const replay = await service.commitHeldActions(request);

		expect(replay.results).toEqual([
			{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'done' },
		]);
		expect(realSlack).toHaveBeenCalledTimes(1);
	});

	describe('with a guardrail that sends to review', () => {
		const reviewDeploy: AgentToolGuardrailConfig = {
			kind: 'keywords',
			id: 'review-deploy',
			stage: 'before',
			keywords: ['deploy'],
			response: 'approval',
			approvalConfigurationId: 'review-1',
		};
		const blockDeploy: AgentToolGuardrailConfig = {
			kind: 'keywords',
			id: 'no-deploy',
			stage: 'before',
			keywords: ['deploy'],
		};

		/** Runs one held action with the real guardrail hooks and the real review routing. */
		async function runHeldAction(
			toolGuardrails: AgentToolGuardrailConfig[],
			prepare?: (sessions: ReturnType<typeof sessionsWithClaims>, lock: AbortController) => void,
		) {
			const { session } = createSimulatedSession();
			// The test chat simulated the review of this call, so nobody got it yet.
			session.instrumentation().onReviewSimulated?.('tc-1');
			await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Deploy' }, vi.fn());
			const realSlack = vi.fn().mockResolvedValue({ ok: true });
			const simulationSessions = sessionsWithClaims();
			simulationSessions.getSession.mockResolvedValue(session);
			const lock = new AbortController();
			simulationSessions.holdTestChat.mockResolvedValue({
				signal: lock.signal,
				release: async () => {},
			});
			const { runtime, runtimeLoader } = makeRuntime([
				{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			]);
			runtime.toolGuardrails = toolGuardrails;
			runtime.toolRegistry = new Map();
			runtime.guardrailApproval = {
				agentId: 'agent-1',
				projectId: 'project-1',
				published: false,
				integrations: [],
				configurations: [
					{ id: 'review-1', name: 'Review', method: 'workflow', workflowId: 'wf-review' },
				],
			};
			const loader = mock<CallableWorkflowLoader>();
			loader.loadWorkflow.mockResolvedValue({
				id: 'wf-review',
				name: 'Review',
				nodes: [{ name: 'Request from agent', type: 'n8n-nodes-base.agentDecisionTrigger' }],
				connections: {},
			} as unknown as WorkflowEntity);
			const config = mock<AgentsConfig>({ humanReviewEnabled: true });
			Container.set(
				ToolGuardrailApprovalService,
				new ToolGuardrailApprovalService(loader, mock(), mock(), config, mock<Logger>()),
			);
			Container.set(WorkflowRunner, mock<WorkflowRunner>());
			const startReview = vi
				.spyOn(workflowTools, 'executeWorkflow')
				.mockResolvedValue({ executionId: 'execution-1', status: 'success' });
			prepare?.(simulationSessions, lock);
			const service = new HeldActionCommitService(
				mock<Logger>(),
				simulationSessions,
				runtimeLoader,
				mock<TelemetryProxy>(),
			);

			const { results } = await service.commitHeldActions({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId: 'chat-1',
				actionIds: ['tc-1'],
			});

			const reviews = startReview.mock.calls.map(([workflow, , request]) => ({
				workflowId: workflow.id,
				toolName: request.toolName,
			}));
			const releasedClaims = simulationSessions.releaseHeldAction.mock.calls.map(
				([, actionId, claim]) => ({ actionId, token: claim.token }),
			);
			// `ready` means that this main can run the action again.
			const nextRun = session.beginCommitAction('tc-1').status;
			return { results, reviews, realSlack, releasedClaims, nextRun };
		}

		afterEach(() => {
			vi.restoreAllMocks();
			Container.reset();
		});

		it('sends one real review and makes one real write', async () => {
			const { results, reviews, realSlack, releasedClaims } = await runHeldAction([reviewDeploy]);

			expect(results).toEqual([
				{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'done' },
			]);
			expect(realSlack).toHaveBeenCalledTimes(1);
			expect(reviews).toEqual([{ workflowId: 'wf-review', toolName: 'slack_post_message' }]);
			expect(releasedClaims).toEqual([]);
		});

		it('sends no review when another main already claimed the action', async () => {
			const run = await runHeldAction([reviewDeploy], (sessions) => {
				sessions.claimHeldAction.mockResolvedValue(undefined);
			});

			expect(run.results).toEqual([
				{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'already_committed' },
			]);
			expect(run.reviews).toEqual([]);
			expect(run.realSlack).not.toHaveBeenCalled();
			expect(run.releasedClaims).toEqual([]);
		});

		// A review cannot be taken back, so a lock that goes during the checks can still send one.
		it.each([
			{ when: 'before the claim', reviewCount: 0, releasedClaims: [] },
			{
				when: 'during the claim',
				reviewCount: 0,
				releasedClaims: [{ actionId: 'tc-1', token: 'claim-1' }],
			},
			{
				when: 'during the guardrails',
				reviewCount: 1,
				releasedClaims: [{ actionId: 'tc-1', token: 'claim-1' }],
			},
		])(
			'writes nothing and sends $reviewCount reviews when the lock is lost $when',
			async ({ when, reviewCount, releasedClaims }) => {
				const run = await runHeldAction([reviewDeploy], (sessions, lock) => {
					if (when === 'before the claim') lock.abort();
					if (when === 'during the claim') {
						sessions.claimHeldAction.mockImplementation(async () => {
							lock.abort();
							return { token: 'claim-1' };
						});
					}
					if (when === 'during the guardrails') {
						vi.mocked(workflowTools.executeWorkflow).mockImplementation(async () => {
							lock.abort();
							return { executionId: 'execution-1', status: 'success' };
						});
					}
				});

				expect(run.results).toMatchObject([
					{ actionId: 'tc-1', status: 'failed', error: expect.stringContaining('did not run') },
				]);
				expect(run.realSlack).not.toHaveBeenCalled();
				expect(run.reviews).toHaveLength(reviewCount);
				expect(run.releasedClaims).toEqual(releasedClaims);
				expect(run.nextRun).toBe('ready');
			},
		);

		// Like a live turn: the checks run in order and end at the first stop.
		it.each([
			{ order: 'before the review', guardrails: [blockDeploy, reviewDeploy], reviewCount: 0 },
			{ order: 'after the review', guardrails: [reviewDeploy, blockDeploy], reviewCount: 1 },
		])(
			'sends $reviewCount reviews and writes nothing when a check stops the action $order',
			async ({ guardrails, reviewCount }) => {
				const { results, reviews, realSlack, releasedClaims, nextRun } =
					await runHeldAction(guardrails);

				expect(results).toEqual([
					{
						actionId: 'tc-1',
						toolName: 'slack_post_message',
						status: 'failed',
						error: 'Tool call stopped by guardrail: guardrail.keywords.no-deploy',
					},
				]);
				expect(realSlack).not.toHaveBeenCalled();
				expect(reviews).toHaveLength(reviewCount);
				// Nothing was written, so any main can run the action again.
				expect(releasedClaims).toEqual([{ actionId: 'tc-1', token: 'claim-1' }]);
				expect(nextRun).toBe('ready');
			},
		);
	});

	it('reports a policy refusal as failed and keeps the action replayable', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi
			.fn()
			.mockResolvedValueOnce({
				isPolicyRefusal: true,
				message: 'Slack is blocked by policy',
				violations: [{ message: 'Slack is blocked by policy' }],
				instruction: 'Do not retry.',
			})
			.mockResolvedValueOnce({ ok: true });
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
		]);
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);
		const request = {
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1'],
		};

		const refused = await service.commitHeldActions(request);
		expect(refused.results).toEqual([
			{
				actionId: 'tc-1',
				toolName: 'slack_post_message',
				status: 'failed',
				error: 'Slack is blocked by policy',
			},
		]);
		expect(session.getHeldAction('tc-1')?.committedAt).toBeUndefined();

		// The refused call sent nothing, so a later commit can run it.
		const replay = await service.commitHeldActions(request);
		expect(replay.results[0]).toMatchObject({ actionId: 'tc-1', status: 'done' });
	});

	it('replays in the thread scope of the test chat, so file inputs resolve', async () => {
		const { session } = createSimulatedSession();
		const realSlack = vi.fn().mockResolvedValue({ ok: true });
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
		]);
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);

		await service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1'],
		});

		expect(realSlack).toHaveBeenCalledWith(
			{ text: 'Hi' },
			expect.objectContaining({
				persistence: { threadId: 'chat-1', resourceId: draftChatMemoryResourceId('user-1') },
			}),
		);
	});

	it('builds the replay runtime with the sandbox scope of the test chat', async () => {
		const { session } = createSimulatedSession();
		await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Hi' }, vi.fn());

		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(session);
		const { runtimeLoader } = makeRuntime([
			{ name: 'slack_post_message', description: 'Slack', handler: vi.fn() },
		]);
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);

		await service.commitHeldActions({
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			testChatId: 'chat-1',
			actionIds: ['tc-1'],
		});

		const params = runtimeLoader.loadRuntime.mock.calls[0][0];
		expect(params.sandboxPrincipalHash).toBe(
			hashAgentSandboxPrincipal({ type: 'test-chat', userId: 'user-1', threadId: 'chat-1' }),
		);
		// The replay must run live: a simulation session on the runtime would intercept it.
		expect(params.simulation).toBeUndefined();
	});

	it('throws NotFoundError when no simulation session is bound to the caller, agent, and test chat', async () => {
		const simulationSessions = sessionsWithClaims();
		simulationSessions.getSession.mockResolvedValue(undefined);
		const runtimeLoader = mock<AgentRuntimeLoaderService>();

		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);

		await expect(
			service.commitHeldActions({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId: 'other-chat',
				actionIds: ['tc-1'],
			}),
		).rejects.toThrow(NotFoundError);
		expect(simulationSessions.getSession).toHaveBeenCalledWith({
			user,
			projectId: 'project-1',
			agentId: 'agent-1',
			testChatId: 'other-chat',
		});
		expect(runtimeLoader.loadRuntime).not.toHaveBeenCalled();
	});

	it('holds the lock of the test chat during the Run and gives it back when the Run fails', async () => {
		const simulationSessions = sessionsWithClaims();
		const release = vi.fn(async () => {});
		simulationSessions.holdTestChat.mockResolvedValue({
			signal: new AbortController().signal,
			release,
		});
		simulationSessions.getSession.mockImplementation(async () => {
			expect(release).not.toHaveBeenCalled();
			return undefined;
		});
		const service = new HeldActionCommitService(
			mock<Logger>(),
			simulationSessions,
			mock<AgentRuntimeLoaderService>(),
			mock<TelemetryProxy>(),
		);

		await expect(
			service.commitHeldActions({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId: 'chat-1',
				actionIds: ['tc-1'],
			}),
		).rejects.toThrow(NotFoundError);

		expect(simulationSessions.holdTestChat).toHaveBeenCalledWith(
			expect.objectContaining({ testChatId: 'chat-1' }),
		);
		expect(release).toHaveBeenCalledTimes(1);
	});

	describe('with the shared claim of the mains', () => {
		async function heldSession() {
			const { session } = createSimulatedSession();
			const realSlack = vi.fn(async () => ({ ok: true }));
			await captureHeldWrite(session, 'slack_post_message', 'tc-1', { text: 'Once' }, realSlack);
			const saveWorld = vi.spyOn(session, 'saveWorld');
			const simulationSessions = sessionsWithClaims();
			simulationSessions.getSession.mockResolvedValue(session);
			const { runtimeLoader } = makeRuntime([
				{ name: 'slack_post_message', description: 'Slack', handler: realSlack },
			]);
			const telemetry = mock<TelemetryProxy>();
			const service = new HeldActionCommitService(
				mock<Logger>(),
				simulationSessions,
				runtimeLoader,
				telemetry,
			);
			const commit = async (actionIds = ['tc-1']) =>
				await service.commitHeldActions({
					agentId: 'agent-1',
					projectId: 'project-1',
					user,
					testChatId: 'chat-1',
					actionIds,
				});
			return { session, realSlack, saveWorld, simulationSessions, telemetry, commit };
		}

		it('does not run an action that another main claimed', async () => {
			const { session, realSlack, saveWorld, simulationSessions, telemetry, commit } =
				await heldSession();
			simulationSessions.claimHeldAction.mockResolvedValue(undefined);

			await expect(commit()).resolves.toMatchObject({
				results: [
					{ actionId: 'tc-1', toolName: 'slack_post_message', status: 'already_committed' },
				],
			});
			expect(realSlack).not.toHaveBeenCalled();
			// The claim of this main is given back, so it does not hold the action.
			expect(session.beginCommitAction('tc-1').status).toBe('ready');
			expect(simulationSessions.releaseHeldAction).not.toHaveBeenCalled();
			// This Run changed nothing, so it saves nothing and has no event.
			expect(saveWorld).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('counts an action that another main claimed as already committed, not as failed', async () => {
			const { session, realSlack, simulationSessions, telemetry, commit } = await heldSession();
			await captureHeldWrite(session, 'slack_post_message', 'tc-2', { text: 'Two' }, realSlack);
			await captureHeldWrite(session, 'slack_post_message', 'tc-3', { text: 'Three' }, realSlack);
			simulationSessions.claimHeldAction.mockImplementation(async (_owner, actionId) => {
				if (actionId === 'tc-1') return undefined;
				if (actionId === 'tc-2') throw new Error('store down');
				return { token: 'claim-3' };
			});

			const { results } = await commit(['tc-1', 'tc-2', 'tc-3']);

			expect(results.map(({ actionId, status }) => [actionId, status])).toEqual([
				['tc-1', 'already_committed'],
				['tc-2', 'failed'],
				['tc-3', 'done'],
			]);
			expect(realSlack).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_RAN_HELD_AGENT_ACTIONS,
				expect.objectContaining({
					requested_count: 3,
					done_count: 1,
					failed_count: 0,
					already_committed_count: 1,
					already_failed_count: 0,
				}),
			);
		});

		it('gives the shared claim back when the lock is lost during the claim', async () => {
			const { session, realSlack, simulationSessions, commit } = await heldSession();
			const lost = new AbortController();
			simulationSessions.holdTestChat.mockResolvedValue({
				signal: lost.signal,
				release: async () => {},
			});
			simulationSessions.claimHeldAction.mockImplementation(async () => {
				lost.abort();
				return { token: 'claim-1' };
			});

			await expect(commit()).resolves.toMatchObject({
				results: [
					{ actionId: 'tc-1', status: 'failed', error: expect.stringContaining('did not run') },
				],
			});

			expect(realSlack).not.toHaveBeenCalled();
			expect(simulationSessions.releaseHeldAction).toHaveBeenCalledWith(
				expect.objectContaining({ testChatId: 'chat-1' }),
				'tc-1',
				{ token: 'claim-1' },
			);
			expect(session.beginCommitAction('tc-1').status).toBe('ready');
		});

		it('does not run an action when the claim fails', async () => {
			const { realSlack, simulationSessions, commit } = await heldSession();
			simulationSessions.claimHeldAction.mockRejectedValue(new Error('store down'));

			await expect(commit()).resolves.toMatchObject({
				results: [
					{ actionId: 'tc-1', status: 'failed', error: expect.stringContaining('claimed') },
				],
			});
			expect(realSlack).not.toHaveBeenCalled();
		});

		it('saves the world after a replay, and keeps the claim of an action that ran', async () => {
			const { realSlack, saveWorld, simulationSessions, commit } = await heldSession();

			await expect(commit()).resolves.toMatchObject({ results: [{ status: 'done' }] });

			expect(realSlack).toHaveBeenCalledTimes(1);
			expect(simulationSessions.claimHeldAction).toHaveBeenCalledWith(
				{ user, projectId: 'project-1', agentId: 'agent-1', testChatId: 'chat-1' },
				'tc-1',
			);
			expect(simulationSessions.releaseHeldAction).not.toHaveBeenCalled();
			expect(saveWorld).toHaveBeenCalledTimes(1);
		});

		it('starts nothing and leaves the saved world alone when the lock is lost before the replay', async () => {
			const { session, realSlack, saveWorld, simulationSessions, commit } = await heldSession();
			simulationSessions.holdTestChat.mockResolvedValue({
				signal: AbortSignal.abort(),
				release: async () => {},
			});

			await expect(commit()).resolves.toMatchObject({
				results: [
					{ actionId: 'tc-1', status: 'failed', error: expect.stringContaining('did not run') },
				],
			});

			expect(realSlack).not.toHaveBeenCalled();
			expect(saveWorld).not.toHaveBeenCalled();
			expect(simulationSessions.claimHeldAction).not.toHaveBeenCalled();
			expect(session.beginCommitAction('tc-1').status).toBe('ready');
		});

		it('takes no shared claim when the tool is gone, as nothing is sent', async () => {
			const { session, simulationSessions } = await heldSession();
			const { runtimeLoader } = makeRuntime([]);
			const service = new HeldActionCommitService(
				mock<Logger>(),
				simulationSessions,
				runtimeLoader,
				mock<TelemetryProxy>(),
			);

			await service.commitHeldActions({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId: 'chat-1',
				actionIds: ['tc-1'],
			});

			expect(simulationSessions.claimHeldAction).not.toHaveBeenCalled();
			expect(session.beginCommitAction('tc-1').status).toBe('ready');
		});
	});
});
