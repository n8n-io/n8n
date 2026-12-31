import {
	type CredentialProvider,
	type SerializableAgentState,
	type StreamChunk,
} from '@n8n/agents';
import { APPROVAL_RESUME_SCHEMA } from '@n8n/agents/tool';
import { zodToJsonSchema } from '@n8n/ai-utilities/json-schema';
import { toolCallSimulationSchema, type ToolCallSimulation } from '@n8n/api-types';
import type { TelemetryProxy } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { ForbiddenError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import { userHasScopes } from '@/permissions.ee/check-access';

import type { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import type { AgentExecutionService } from '../agent-execution.service';
import { AgentTestRunService } from '../agent-test-run.service';
import type { AgentValidationService } from '../agent-validation.service';
import type { AgentExecution } from '../entities/agent-execution.entity';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { SimulationSession } from '../simulation/simulation-session';
import type { SimulationSessionService } from '../simulation/simulation-session.service';

vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn(),
}));

const agentId = 'agent-1';
const projectId = 'project-1';
const user = mock<User>({ id: 'user-1' });
const credentialProvider = mock<CredentialProvider>();
const preparedDraftRunInput = {
	agentId,
	projectId,
	message: 'Hi',
	user,
	sessionId: 'session-1',
};
const approvalResumeSchema = (() => {
	const schema = zodToJsonSchema(APPROVAL_RESUME_SCHEMA);
	if (schema === null) throw new Error('Failed to generate approval resume schema');
	return schema;
})();

function suspendedApprovalCheckpoint(
	resumeSchema: typeof approvalResumeSchema = approvalResumeSchema,
	persistence: SerializableAgentState['persistence'] = {
		threadId: 'session-1',
		resourceId: 'draft-chat:user-1',
	},
): SerializableAgentState {
	return {
		status: 'suspended',
		persistence,
		messageList: { messages: [], historyIds: [], inputIds: [], responseIds: [] },
		pendingToolCalls: {
			'tool-call-1': {
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				toolName: 'delete_record',
				input: { id: 'record-1' },
				suspended: true,
				suspendPayload: {
					type: 'approval',
					toolName: 'delete_record',
					args: { id: 'record-1' },
				},
				resumeSchema,
			},
		},
	};
}

function makeService() {
	const agentExecutionService = mock<AgentExecutionService>();
	const agentValidationService = mock<AgentValidationService>();
	const agentExecutionOrchestratorService = mock<AgentExecutionOrchestratorService>();
	const n8nCheckpointStorage = mock<N8NCheckpointStorage>();
	const simulationSessions = mock<SimulationSessionService>();
	simulationSessions.openForDraftRun.mockResolvedValue(undefined);
	simulationSessions.needsTestChatLock.mockResolvedValue(true);
	agentExecutionService.findThreadById.mockResolvedValue(null);
	agentExecutionService.canUseDraftThread.mockResolvedValue(true);
	agentValidationService.validateAgentIsRunnable.mockResolvedValue({ missing: [] });
	vi.mocked(userHasScopes).mockResolvedValue(true);
	const telemetry = mock<TelemetryProxy>();
	const logger = mockLogger();

	return {
		service: new AgentTestRunService(
			agentExecutionService,
			agentValidationService,
			agentExecutionOrchestratorService,
			n8nCheckpointStorage,
			simulationSessions,
			telemetry,
			logger,
		),
		telemetry,
		logger,
		agentExecutionService,
		agentValidationService,
		agentExecutionOrchestratorService,
		n8nCheckpointStorage,
		simulationSessions,
	};
}

describe('AgentTestRunService', () => {
	it('executes a prepared draft run without repeating preparation', async () => {
		const { service, agentExecutionOrchestratorService, agentValidationService } = makeService();
		const executionError = new Error('streamed execution failed');
		const chunks: StreamChunk[] = [
			{ type: 'text-delta', id: 'text-1', delta: 'Hello' },
			{ type: 'error', error: executionError },
			{ type: 'text-delta', id: 'text-1', delta: ' there' },
		];
		agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* (config) {
			yield* chunks;
			config.onExecutionRecorded?.('execution-1');
		});
		const onChunk = vi.fn();

		await expect(
			service.executePreparedDraftRun({
				...preparedDraftRunInput,
				attachments: [
					{ id: 'attachment-1', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 5 },
				],
				errorMode: 'forward',
				onChunk,
			}),
		).resolves.toEqual({
			status: 'completed',
			response: 'Hello there',
			executionId: 'execution-1',
		});
		expect(agentValidationService.validateAgentIsRunnable).not.toHaveBeenCalled();
		expect(onChunk).toHaveBeenCalledWith({ type: 'error', error: executionError });
		expect(onChunk).toHaveBeenCalledTimes(3);
		expect(agentExecutionOrchestratorService.executeForChat).toHaveBeenCalledWith(
			expect.objectContaining({
				memory: { threadId: 'session-1', resourceId: 'draft-chat:user-1' },
				attachments: [
					{ id: 'attachment-1', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 5 },
				],
			}),
		);
	});

	it.each([undefined, ''])(
		'prepares a new session with a generated id when sessionId is %j',
		async (sessionId) => {
			const { service, agentExecutionService } = makeService();

			const result = await service.prepareDraftRun({
				agentId,
				projectId,
				user,
				sessionId,
				credentialProvider,
			});

			expect(result).toEqual({
				status: 'ready',
				sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
				sessionMode: 'new',
			});
			expect(agentExecutionService.canUseDraftThread).not.toHaveBeenCalled();
		},
	);

	it('flags a run that stopped on the iteration cap', async () => {
		const { service, agentExecutionOrchestratorService } = makeService();
		agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* (config) {
			config.onExecutionRecorded?.('execution-1');
			yield { type: 'text-delta', id: 'text-1', delta: 'Working on it' };
			yield { type: 'finish', finishReason: 'max-iterations' };
		});

		await expect(service.executePreparedDraftRun(preparedDraftRunInput)).resolves.toEqual({
			status: 'completed',
			response: 'Working on it',
			executionId: 'execution-1',
			maxIterations: true,
		});
	});

	it('resumes a prepared draft run with its selected memory scope', async () => {
		const { service, agentExecutionOrchestratorService, agentExecutionService } = makeService();
		agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
			yield { type: 'text-delta', id: 'text-1', delta: 'continued' };
			config.onExecutionRecorded?.('execution-2');
		});

		await expect(
			service.resumePreparedDraftRun({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				resumeData: { approved: true },
				user,
				expectedMemory: { threadId: 'session-1', resourceId: 'draft-chat:user-1' },
				initialResponse: 'Already ',
			}),
		).resolves.toEqual({
			status: 'completed',
			response: 'Already continued',
			executionId: 'execution-2',
		});
		expect(agentExecutionService.findThreadById).not.toHaveBeenCalled();
		expect(agentExecutionOrchestratorService.resumeForChat).toHaveBeenCalledWith(
			expect.objectContaining({
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				expectedMemory: { threadId: 'session-1', resourceId: 'draft-chat:user-1' },
			}),
		);
	});

	it('reports an observer failure after the execution stream settles', async () => {
		const { service, agentExecutionOrchestratorService } = makeService();
		const abortController = new AbortController();
		const deliveryError = new Error('delivery failed');
		const produced: string[] = [];
		agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* () {
			try {
				yield { type: 'text-delta', id: 'text-1', delta: 'first' };
				produced.push('continued');
				yield { type: 'text-delta', id: 'text-1', delta: 'second' };
			} finally {
				produced.push('settled');
			}
		});
		const onChunk = vi.fn(() => {
			throw deliveryError;
		});

		await expect(
			service.executePreparedDraftRun({
				...preparedDraftRunInput,
				onChunk,
				abortSignal: abortController.signal,
			}),
		).rejects.toBe(deliveryError);
		expect(onChunk).toHaveBeenCalledTimes(1);
		expect(produced).toEqual(['continued', 'settled']);
		expect(abortController.signal.aborted).toBe(false);
	});

	it('runs a draft test and returns its response and execution identifiers', async () => {
		const { service, agentExecutionOrchestratorService } = makeService();
		agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* (config) {
			config.onExecutionRecorded?.('execution-1');
			yield { type: 'text-delta', id: 'text-1', delta: 'Hello ' };
			yield { type: 'text-delta', id: 'text-1', delta: 'there' };
		});

		const result = await service.executeDraftRun({
			agentId,
			projectId,
			message: 'Hi',
			user,
			credentialProvider,
			source: 'instance-ai',
		});

		expect(result).toEqual({
			status: 'completed',
			response: 'Hello there',
			sessionId: expect.any(String),
			executionId: 'execution-1',
		});
		if (result.status !== 'completed') throw new Error('Expected a completed test run');
		expect(agentExecutionOrchestratorService.executeForChat).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId,
				projectId,
				user,
				source: 'instance-ai',
				memory: {
					threadId: result.sessionId,
					resourceId: 'draft-chat:user-1',
				},
			}),
		);
	});

	it('continues a public_api session on the published version in the caller scope', async () => {
		const { service, agentExecutionService, agentExecutionOrchestratorService } = makeService();
		agentExecutionService.canUsePublicApiThread.mockResolvedValue(true);
		agentExecutionOrchestratorService.executeForPublicApiPublished.mockImplementation(
			async function* (config) {
				yield { type: 'text-delta', id: 'text-1', delta: 'Hello' };
				config.onExecutionRecorded?.('execution-1');
			},
		);

		const result = await service.executePublishedRun({
			agentId,
			projectId,
			message: 'Hi',
			user,
			sessionId: 'session-1',
		});

		expect(agentExecutionService.canUsePublicApiThread).toHaveBeenCalledWith(
			'session-1',
			projectId,
			agentId,
			user.id,
			'existing',
		);
		expect(agentExecutionOrchestratorService.executeForPublicApiPublished).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId,
				projectId,
				user,
				memory: { threadId: 'session-1', resourceId: 'public-api:user-1' },
				sessionMode: 'existing',
			}),
		);
		expect(result).toEqual({
			status: 'completed',
			response: 'Hello',
			sessionId: 'session-1',
			executionId: 'execution-1',
		});
	});

	it('mints a public_api session id when none is given', async () => {
		const { service, agentExecutionService, agentExecutionOrchestratorService } = makeService();
		agentExecutionOrchestratorService.executeForPublicApiPublished.mockImplementation(
			async function* (config) {
				config.onExecutionRecorded?.('execution-2');
				yield* [];
			},
		);

		const result = await service.executePublishedRun({
			agentId,
			projectId,
			message: 'Hi',
			user,
		});

		expect(agentExecutionService.canUsePublicApiThread).not.toHaveBeenCalled();
		expect(result).toMatchObject({ status: 'completed', executionId: 'execution-2' });
		if (result.status !== 'completed') throw new Error('Expected a completed run');
		expect(result.sessionId).toEqual(expect.any(String));
		expect(agentExecutionOrchestratorService.executeForPublicApiPublished).toHaveBeenCalledWith(
			expect.objectContaining({
				memory: { threadId: result.sessionId, resourceId: 'public-api:user-1' },
				sessionMode: 'new',
			}),
		);
	});

	it('returns session_not_found for a public_api session the caller cannot use', async () => {
		const { service, agentExecutionService, agentExecutionOrchestratorService } = makeService();
		agentExecutionService.canUsePublicApiThread.mockResolvedValue(false);

		await expect(
			service.executePublishedRun({
				agentId,
				projectId,
				message: 'Hi',
				user,
				sessionId: 'session-1',
			}),
		).resolves.toEqual({ status: 'session_not_found' });
		expect(agentExecutionOrchestratorService.executeForPublicApiPublished).not.toHaveBeenCalled();
	});

	it('returns partial text and every suspension for a continued session', async () => {
		const { service, agentExecutionOrchestratorService } = makeService();
		const chunks: StreamChunk[] = [
			{ type: 'text-delta', id: 'text-1', delta: 'I can do that. ' },
			{
				type: 'tool-call-suspended',
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				toolName: 'delete_record',
				input: { id: 'record-1' },
				suspendPayload: { type: 'approval' },
			},
			{
				type: 'tool-call-suspended',
				runId: 'run-1',
				toolCallId: 'tool-call-2',
				toolName: 'notify_owner',
				resumeSchema: { type: 'object' },
			},
		];
		agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* (config) {
			yield* chunks;
			config.onExecutionRecorded?.('execution-1');
		});

		await expect(
			service.executeDraftRun({
				agentId,
				projectId,
				message: 'Continue',
				sessionId: 'session-1',
				user,
				credentialProvider,
			}),
		).resolves.toEqual({
			status: 'suspended',
			response: 'I can do that. ',
			sessionId: 'session-1',
			executionId: 'execution-1',
			suspensions: [
				{
					runId: 'run-1',
					toolCallId: 'tool-call-1',
					toolName: 'delete_record',
					input: { id: 'record-1' },
					suspendPayload: { type: 'approval' },
				},
				{
					runId: 'run-1',
					toolCallId: 'tool-call-2',
					toolName: 'notify_owner',
					resumeSchema: { type: 'object' },
				},
			],
		});
	});

	it('resumes the same draft session and returns the next suspended segment', async () => {
		const { service, agentExecutionOrchestratorService, n8nCheckpointStorage } = makeService();
		n8nCheckpointStorage.load.mockResolvedValue(suspendedApprovalCheckpoint());
		agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
			config.onExecutionRecorded?.('execution-2');
			yield { type: 'text-delta', id: 'text-1', delta: ' Next step.' };
			yield {
				type: 'tool-call-suspended',
				runId: 'run-2',
				toolCallId: 'tool-call-2',
				toolName: 'notify_owner',
				suspendPayload: {
					type: 'approval',
					toolName: 'notify_owner',
					args: { ownerId: 'owner-1' },
				},
			};
		});

		const result = await service.resumeDraftApproval({
			agentId,
			projectId,
			continuation: {
				sessionId: 'session-1',
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				response: 'First step.',
			},
			approved: true,
			user,
			source: 'instance-ai',
		});

		expect(result).toEqual({
			status: 'suspended',
			response: 'First step. Next step.',
			sessionId: 'session-1',
			executionId: 'execution-2',
			suspensions: [
				{
					runId: 'run-2',
					toolCallId: 'tool-call-2',
					toolName: 'notify_owner',
					suspendPayload: {
						type: 'approval',
						toolName: 'notify_owner',
						args: { ownerId: 'owner-1' },
					},
				},
			],
		});
		expect(agentExecutionOrchestratorService.resumeForChat).toHaveBeenCalledWith(
			expect.objectContaining({
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				resumeData: { approved: true },
				source: 'instance-ai',
				usePublishedVersion: false,
				expectedMemory: {
					threadId: 'session-1',
					resourceId: 'draft-chat:user-1',
				},
			}),
		);
	});

	it.each([
		['missing', undefined],
		['noncanonical', suspendedApprovalCheckpoint({ type: 'object' })],
		[
			'wrong-memory',
			suspendedApprovalCheckpoint(approvalResumeSchema, {
				threadId: 'session-1',
				resourceId: 'draft-chat:another-user',
			}),
		],
	])('rejects a %s approval checkpoint before resuming', async (_label, checkpoint) => {
		const { service, agentExecutionOrchestratorService, n8nCheckpointStorage } = makeService();
		n8nCheckpointStorage.load.mockResolvedValue(checkpoint);

		await expect(
			service.resumeDraftApproval({
				agentId,
				projectId,
				continuation: {
					sessionId: 'session-1',
					runId: 'run-1',
					toolCallId: 'tool-call-1',
					response: '',
				},
				approved: false,
				user,
			}),
		).rejects.toThrow('This test run can no longer be resumed.');
		expect(agentExecutionOrchestratorService.resumeForChat).not.toHaveBeenCalled();
	});

	it('deduplicates suspended run cancellation and reports partial failure', async () => {
		const { service, agentExecutionOrchestratorService } = makeService();
		agentExecutionOrchestratorService.cancelChatRun
			.mockResolvedValueOnce(true)
			.mockResolvedValueOnce(false);

		await expect(
			service.cancelSuspendedRuns({
				agentId,
				userId: user.id,
				suspensions: [{ runId: 'run-1' }, { runId: 'run-1' }, { runId: 'run-2' }],
			}),
		).resolves.toBe(false);
		expect(agentExecutionOrchestratorService.cancelChatRun).toHaveBeenCalledTimes(2);
		expect(agentExecutionOrchestratorService.cancelChatRun).toHaveBeenNthCalledWith(1, {
			agentId,
			runId: 'run-1',
			resourceId: 'draft-chat:user-1',
		});
		expect(agentExecutionOrchestratorService.cancelChatRun).toHaveBeenNthCalledWith(2, {
			agentId,
			runId: 'run-2',
			resourceId: 'draft-chat:user-1',
		});
	});

	it('cancels a suspended run in the memory scope the caller passes', async () => {
		const { service, agentExecutionOrchestratorService } = makeService();
		agentExecutionOrchestratorService.cancelChatRun.mockResolvedValue(true);

		await expect(
			service.cancelSuspendedRuns({
				agentId,
				userId: user.id,
				suspensions: [{ runId: 'run-1' }],
				resourceId: 'public-api:user-1',
			}),
		).resolves.toBe(true);
		expect(agentExecutionOrchestratorService.cancelChatRun).toHaveBeenCalledWith({
			agentId,
			runId: 'run-1',
			resourceId: 'public-api:user-1',
		});
	});

	it('rejects a session owned by another agent without starting a run', async () => {
		const {
			service,
			agentExecutionService,
			agentValidationService,
			agentExecutionOrchestratorService,
		} = makeService();
		agentExecutionService.canUseDraftThread.mockResolvedValue(false);

		await expect(
			service.executeDraftRun({
				agentId,
				projectId,
				message: 'Hi',
				sessionId: 'session-1',
				user,
				credentialProvider,
			}),
		).resolves.toEqual({ status: 'session_not_found' });
		await expect(
			service.resumeDraftRun({
				agentId,
				projectId,
				sessionId: 'session-1',
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				resumeData: { approved: false },
				user,
				response: '',
			}),
		).resolves.toEqual({ status: 'session_not_found' });
		expect(agentValidationService.validateAgentIsRunnable).not.toHaveBeenCalled();
		expect(agentExecutionOrchestratorService.executeForChat).not.toHaveBeenCalled();
		expect(agentExecutionOrchestratorService.resumeForChat).not.toHaveBeenCalled();
	});

	it('rejects a draft run and resume from a user without agent:read', async () => {
		const { service, agentValidationService, agentExecutionOrchestratorService } = makeService();
		vi.mocked(userHasScopes).mockResolvedValue(false);

		await expect(
			service.prepareDraftRun({ agentId, projectId, user, previewChat: true, credentialProvider }),
		).rejects.toThrow(ForbiddenError);
		await expect(
			service.resumePreparedDraftRun({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tool-call-1',
				resumeData: { approved: true },
				user,
				chatSurface: 'preview',
			}),
		).rejects.toThrow(ForbiddenError);
		expect(userHasScopes).toHaveBeenCalledWith(user, ['agent:read'], false, { projectId });
		expect(agentValidationService.validateAgentIsRunnable).not.toHaveBeenCalled();
		expect(agentExecutionOrchestratorService.resumeForChat).not.toHaveBeenCalled();
	});

	it('returns missing configuration without starting a run', async () => {
		const { service, agentValidationService, agentExecutionOrchestratorService } = makeService();
		agentValidationService.validateAgentIsRunnable.mockResolvedValue({
			missing: ['model', 'credential'],
		});

		await expect(
			service.executeDraftRun({
				agentId,
				projectId,
				message: 'Hi',
				user,
				credentialProvider,
			}),
		).resolves.toEqual({
			status: 'agent_misconfigured',
			missing: ['model', 'credential'],
		});
		expect(agentExecutionOrchestratorService.executeForChat).not.toHaveBeenCalled();
	});

	it.each(['headless', 'observed'])('rejects a streamed error for an %s run', async (caller) => {
		const { service, agentExecutionOrchestratorService } = makeService();
		const executionError = new Error('streamed execution failed');
		let settled = false;
		agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* () {
			try {
				yield { type: 'error', error: executionError };
				yield { type: 'finish', finishReason: 'error' };
			} finally {
				settled = true;
			}
		});

		const execution =
			caller === 'headless'
				? service.executeDraftRun({ ...preparedDraftRunInput, credentialProvider })
				: service.executePreparedDraftRun({ ...preparedDraftRunInput, onChunk: vi.fn() });
		await expect(execution).rejects.toBe(executionError);
		expect(settled).toBe(true);
	});

	describe('test runs (safe testing)', () => {
		const toolResult = (toolCallId: string): StreamChunk => ({
			type: 'tool-result',
			toolCallId,
			toolName: 'send_slack',
			output: { ok: true },
		});

		async function runWithStream(
			service: AgentTestRunService,
			orchestrator: ReturnType<typeof makeService>['agentExecutionOrchestratorService'],
			chunks: StreamChunk[],
			onChunk = vi.fn(),
			source?: string,
		) {
			orchestrator.executeForChat.mockImplementation(async function* (config) {
				const session = await config.simulation?.(config.memory.threadId);
				await session?.markTestChat();
				yield* chunks;
				config.onExecutionRecorded?.('execution-1');
			});
			return await service.executePreparedDraftRun({
				...preparedDraftRunInput,
				onChunk,
				...(source !== undefined ? { source } : {}),
			});
		}

		/** Counts the admitted turns as the real session does. */
		function countAdmittedTurns(session: ReturnType<typeof mock<SimulationSession>>) {
			let admitted = 0;
			session.markTestChat.mockImplementation(async () => {
				admitted++;
			});
			session.admittedTurns.mockImplementation(() => admitted);
			return session;
		}

		it('leaves a draft run unchanged when there is no test-run session', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const onChunk = vi.fn();

			const result = await runWithStream(
				service,
				agentExecutionOrchestratorService,
				[toolResult('tc-1')],
				onChunk,
			);

			expect(result).toEqual({ status: 'completed', response: '', executionId: 'execution-1' });
			expect(onChunk).toHaveBeenCalledWith(toolResult('tc-1'));
			expect(simulationSessions.openForDraftRun).toHaveBeenCalledWith({
				user,
				agentId,
				projectId,
				testChatId: 'session-1',
				message: 'Hi',
				testRunRequested: false,
			});
		});

		it.each([
			{ chatMode: 'test' as const, requested: true },
			{ chatMode: 'live' as const, requested: false },
			{ chatMode: undefined, requested: false },
		])(
			'asks for a test run only in test mode (mode: $chatMode)',
			async ({ chatMode, requested }) => {
				const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
				agentExecutionOrchestratorService.executeForChat.mockImplementation(
					async function* (config) {
						await config.simulation?.(config.memory.threadId);
						yield* [];
						config.onExecutionRecorded?.('execution-1');
					},
				);

				await service.executePreparedDraftRun({
					...preparedDraftRunInput,
					...(chatMode ? { chatMode } : {}),
				});

				expect(simulationSessions.openForDraftRun).toHaveBeenCalledWith(
					expect.objectContaining({ testRunRequested: requested }),
				);
			},
		);

		it('streams each tool result with its route, marks the execution and saves the world', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const session = mock<SimulationSession>({ worldId: 'world-1' });
			session.takeDecision.mockImplementation((toolCallId) =>
				toolCallId === 'tc-1'
					? { route: 'simulated_made_up', reason: 'invented_by_llm' }
					: undefined,
			);
			simulationSessions.openForDraftRun.mockResolvedValue(session);
			const onChunk = vi.fn();

			const result = await runWithStream(
				service,
				agentExecutionOrchestratorService,
				[toolResult('tc-1'), toolResult('tc-local')],
				onChunk,
			);

			expect(onChunk).toHaveBeenCalledWith({
				...toolResult('tc-1'),
				simulation: { route: 'simulated_made_up', reason: 'invented_by_llm' },
			});
			expect(onChunk).toHaveBeenCalledWith(toolResult('tc-local'));
			expect(result).toMatchObject({
				status: 'completed',
				simulation: {
					worldId: 'world-1',
					toolCalls: [
						{
							toolCallId: 'tc-1',
							toolName: 'send_slack',
							route: 'simulated_made_up',
							reason: 'invented_by_llm',
						},
					],
				},
			});
			// Another main can run the next turn, so the world is saved after each turn.
			expect(session.saveWorld).toHaveBeenCalledTimes(1);
		});

		it('holds the lock of the test chat from before the session opens until the world is saved', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const order: string[] = [];
			const session = mock<SimulationSession>({ worldId: 'world-1' });
			session.saveWorld.mockImplementation(async () => {
				order.push('save');
			});
			simulationSessions.holdTestChat.mockImplementation(async () => {
				order.push('hold');
				return {
					signal: new AbortController().signal,
					release: async () => {
						order.push('release');
					},
				};
			});
			simulationSessions.openForDraftRun.mockImplementation(async () => {
				order.push('open');
				return session;
			});

			await runWithStream(service, agentExecutionOrchestratorService, [toolResult('tc-1')]);

			expect(order).toEqual(['hold', 'open', 'save', 'release']);
			expect(simulationSessions.holdTestChat).toHaveBeenCalledWith(
				expect.objectContaining({ testChatId: preparedDraftRunInput.sessionId }),
			);
		});

		it('runs a turn of a live chat without the lock of a test chat', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			simulationSessions.needsTestChatLock.mockResolvedValue(false);

			const result = await runWithStream(service, agentExecutionOrchestratorService, [
				{ type: 'text-delta', id: 'text-1', delta: 'Hello' },
			]);

			expect(result).toMatchObject({ status: 'completed', response: 'Hello' });
			expect(simulationSessions.holdTestChat).not.toHaveBeenCalled();
		});

		it('locks and opens the chat again when it became a test chat after the lock check', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const release = vi.fn(async () => {});
			const unlocked = mock<SimulationSession>({ worldId: 'world-1' });
			const locked = mock<SimulationSession>({ worldId: 'world-2' });
			simulationSessions.needsTestChatLock.mockResolvedValue(false);
			simulationSessions.holdTestChat.mockResolvedValue({
				signal: new AbortController().signal,
				release,
			});
			simulationSessions.openForDraftRun.mockImplementation(async () =>
				simulationSessions.holdTestChat.mock.calls.length > 0 ? locked : unlocked,
			);

			const result = await runWithStream(service, agentExecutionOrchestratorService, []);

			expect(result.simulation?.worldId).toBe('world-2');
			expect(release).toHaveBeenCalledTimes(1);
		});

		it('gives back the lock of the test chat when the turn fails', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const release = vi.fn(async () => {});
			simulationSessions.holdTestChat.mockResolvedValue({
				signal: new AbortController().signal,
				release,
			});
			simulationSessions.openForDraftRun.mockResolvedValue(
				mock<SimulationSession>({ worldId: 'world-1' }),
			);
			agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* (config) {
				await config.simulation?.(config.memory.threadId);
				yield* [];
				throw new Error('The model failed');
			});

			await expect(service.executePreparedDraftRun(preparedDraftRunInput)).rejects.toThrow(
				'The model failed',
			);

			expect(release).toHaveBeenCalledTimes(1);
		});

		it.each([
			['before its agent starts', 0, 1],
			['after its agent started', 1, 0],
		])('keeps the chat a test chat when the turn ends %s', async (_, admitted, kept) => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const session = mock<SimulationSession>({ worldId: 'world-1' });
			session.admittedTurns.mockReturnValueOnce(0).mockReturnValue(admitted);
			simulationSessions.openForDraftRun.mockResolvedValue(session);
			const release = vi.fn();
			simulationSessions.holdTestChat.mockResolvedValue({
				signal: new AbortController().signal,
				release,
			});
			// A stop, and also a runtime that does not load.
			agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* (config) {
				await config.simulation?.('session-1');
				yield* [];
				throw new Error('ended early');
			});

			await expect(
				service.executePreparedDraftRun({
					...preparedDraftRunInput,
					source: 'chat',
					onChunk: vi.fn(),
				}),
			).rejects.toThrow('ended early');

			expect(simulationSessions.keepUnstartedTestChat).toHaveBeenCalledTimes(kept);
			if (kept) {
				expect(simulationSessions.keepUnstartedTestChat).toHaveBeenCalledWith(
					expect.objectContaining({ testChatId: 'session-1' }),
					'chat',
				);
				// The next turn waits for the lock and then sees the marker.
				expect(simulationSessions.keepUnstartedTestChat.mock.invocationCallOrder[0]).toBeLessThan(
					release.mock.invocationCallOrder[0],
				);
			}
		});

		it('stores the same decision that it streams, with its evidence', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const session = mock<SimulationSession>({ worldId: 'world-1' });
			const decisions: Record<string, ToolCallSimulation> = {
				'tc-1': {
					route: 'simulated',
					reason: 'served_from_world',
					evidence: ['real_read', 'world_write'],
				},
				'tc-2': { route: 'simulated', reason: 'served_from_world' },
			};
			session.takeDecision.mockImplementation((toolCallId) => decisions[toolCallId]);
			simulationSessions.openForDraftRun.mockResolvedValue(session);
			const onChunk = vi.fn();

			const result = await runWithStream(
				service,
				agentExecutionOrchestratorService,
				[toolResult('tc-1'), toolResult('tc-2')],
				onChunk,
			);

			expect(onChunk.mock.calls).toEqual([
				[{ ...toolResult('tc-1'), simulation: decisions['tc-1'] }],
				[{ ...toolResult('tc-2'), simulation: decisions['tc-2'] }],
			]);
			const stored = result.simulation?.toolCalls;
			expect(stored).toEqual(
				Object.entries(decisions).map(([toolCallId, decision]) => ({
					toolCallId,
					toolName: 'send_slack',
					...decision,
				})),
			);
			// No evidence key appears for a decision that has none.
			expect(Object.keys(stored?.[1] ?? {})).not.toContain('evidence');
			for (const call of stored ?? []) {
				expect(toolCallSimulationSchema.safeParse(call).success).toBe(true);
			}
		});

		it('tracks one event per test turn with counts only', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions, telemetry } =
				makeService();
			const session = countAdmittedTurns(
				mock<SimulationSession>({
					testChatId: 'session-1',
					worldId: 'world-1',
					backend: 'llm-mock',
				}),
			);
			const decisions: Record<string, ToolCallSimulation> = {
				'tc-1': { route: 'simulated', reason: 'served_from_world', evidence: ['world_write'] },
				'tc-2': { route: 'simulated_made_up', reason: 'invented_by_llm' },
				'tc-3': { route: 'blocked', reason: 'not_simulatable' },
			};
			session.takeDecision.mockImplementation((toolCallId) => decisions[toolCallId]);
			session.getHeldAction.mockImplementation((id) =>
				id === 'tc-1' ? mock({ actionId: 'tc-1' }) : undefined,
			);
			simulationSessions.openForDraftRun.mockResolvedValue(session);

			await runWithStream(
				service,
				agentExecutionOrchestratorService,
				[toolResult('tc-1'), toolResult('tc-2'), toolResult('tc-3')],
				vi.fn(),
				'chat',
			);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_TURN_FINISHED,
				{
					agent_id: agentId,
					project_id: projectId,
					user_id: 'user-1',
					thread_id: 'session-1',
					source: 'chat',
					backend: 'llm-mock',
					status: 'completed',
					tool_call_count: 3,
					tool_calls_by_route: { simulated: 1, simulated_made_up: 1, blocked: 1 },
					tool_calls_by_reason: {
						served_from_world: 1,
						invented_by_llm: 1,
						unsupported_by_simulator: 0,
						simulator_unavailable: 0,
						not_simulatable: 1,
					},
					tool_calls_by_evidence: { real_read: 0, world_read: 0, world_write: 1 },
					held_action_count: 1,
				},
			);
		});

		it('tracks a failed test turn, and no event for a live turn', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions, telemetry } =
				makeService();
			await runWithStream(service, agentExecutionOrchestratorService, [toolResult('tc-1')]);
			expect(telemetry.track).not.toHaveBeenCalled();

			simulationSessions.openForDraftRun.mockResolvedValue(
				countAdmittedTurns(mock<SimulationSession>({ backend: undefined })),
			);
			const failure = new Error('model failed');
			await expect(
				runWithStream(service, agentExecutionOrchestratorService, [
					{ type: 'error', error: failure },
				]),
			).rejects.toBe(failure);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_TURN_FINISHED,
				expect.objectContaining({ status: 'failed', backend: 'none', tool_call_count: 0 }),
			);
		});

		it('tracks a turn that forwards a model error as failed', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions, telemetry } =
				makeService();
			simulationSessions.openForDraftRun.mockResolvedValue(
				countAdmittedTurns(mock<SimulationSession>({ backend: 'llm-mock' })),
			);
			agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* (config) {
				const session = await config.simulation?.(config.memory.threadId);
				await session?.markTestChat();
				yield { type: 'error', error: new Error('model failed') };
				yield { type: 'finish', finishReason: 'error' };
				config.onExecutionRecorded?.('execution-1');
			});

			// The chat panel forwards errors to the client, so the run itself resolves.
			await expect(
				service.executePreparedDraftRun({
					...preparedDraftRunInput,
					chatMode: 'test',
					errorMode: 'forward',
					onChunk: vi.fn(),
				}),
			).resolves.toMatchObject({ status: 'completed' });
			expect(simulationSessions.openForDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({ testRunRequested: true }),
			);
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_TURN_FINISHED,
				expect.objectContaining({ status: 'failed', backend: 'llm-mock' }),
			);
		});

		it('tracks a turn that the user stopped as cancelled', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions, telemetry } =
				makeService();
			simulationSessions.openForDraftRun.mockResolvedValue(
				countAdmittedTurns(mock<SimulationSession>({ backend: 'llm-mock' })),
			);

			await runWithStream(service, agentExecutionOrchestratorService, [
				toolResult('tc-1'),
				{ type: 'finish', finishReason: 'cancelled' },
			]);

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_TURN_FINISHED,
				expect.objectContaining({ status: 'cancelled' }),
			);
		});

		it('keeps the turn result and the original error when telemetry throws', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions, telemetry, logger } =
				makeService();
			telemetry.track.mockImplementation(() => {
				throw new Error('telemetry down');
			});
			simulationSessions.openForDraftRun.mockResolvedValue(
				countAdmittedTurns(mock<SimulationSession>({ backend: 'llm-mock' })),
			);

			await expect(
				runWithStream(service, agentExecutionOrchestratorService, [toolResult('tc-1')]),
			).resolves.toMatchObject({ status: 'completed', executionId: 'execution-1' });

			const failure = new Error('model failed');
			await expect(
				runWithStream(service, agentExecutionOrchestratorService, [
					{ type: 'error', error: failure },
				]),
			).rejects.toBe(failure);
			expect(telemetry.track).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenCalledWith(
				'[SafeTesting] Could not track a telemetry event',
				expect.objectContaining({ error: 'telemetry down' }),
			);
		});

		it('tracks no turn when the test chat marker fails, also in a chat with earlier turns', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions, telemetry } =
				makeService();
			const session = countAdmittedTurns(mock<SimulationSession>({ backend: 'llm-mock' }));
			simulationSessions.openForDraftRun.mockResolvedValue(session);
			await runWithStream(service, agentExecutionOrchestratorService, [toolResult('tc-1')]);
			expect(telemetry.track).toHaveBeenCalledTimes(1);

			const failure = new Error('Could not mark the test chat');
			session.markTestChat.mockRejectedValue(failure);
			await expect(
				runWithStream(service, agentExecutionOrchestratorService, [toolResult('tc-2')]),
			).rejects.toBe(failure);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
		});

		it('resolves the session for a resumed draft run too', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const session = mock<SimulationSession>({ worldId: 'world-1' });
			session.takeDecision.mockReturnValue({
				route: 'blocked',
				reason: 'unsupported_by_simulator',
			});
			simulationSessions.openForDraftRun.mockResolvedValue(session);
			agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
				await config.simulation?.('session-1');
				yield toolResult('tc-2');
				config.onExecutionRecorded?.('execution-2');
			});

			const result = await service.resumePreparedDraftRun({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-2',
				resumeData: { approved: true },
				user,
			});

			expect(result).toMatchObject({
				simulation: { toolCalls: [expect.objectContaining({ route: 'blocked' })] },
			});
		});

		it('tracks a turn without a source as unknown', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions, telemetry } =
				makeService();
			simulationSessions.openForDraftRun.mockResolvedValue(
				countAdmittedTurns(mock<SimulationSession>({ testChatId: 'session-1' })),
			);

			await runWithStream(service, agentExecutionOrchestratorService, [toolResult('tc-1')]);

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_TURN_FINISHED,
				expect.objectContaining({ thread_id: 'session-1', source: 'unknown' }),
			);
		});

		it.each([
			{
				name: 'the source of the caller',
				source: 'instance-ai',
				suspended: async () => mock<AgentExecution>({ source: 'chat' }),
				tracked: 'instance-ai',
			},
			{
				name: 'the source of the suspended run, as Preview gives none',
				source: undefined,
				suspended: async () => mock<AgentExecution>({ source: 'chat' }),
				tracked: 'chat',
			},
			{
				name: 'unknown when the suspended run cannot be read',
				source: undefined,
				suspended: async () => await Promise.reject(new Error('database down')),
				tracked: 'unknown',
			},
		])('tracks a resumed turn after a tool approval with $name', async (resumed) => {
			const {
				service,
				agentExecutionOrchestratorService,
				agentExecutionService,
				simulationSessions,
				telemetry,
			} = makeService();
			simulationSessions.openForDraftRun.mockResolvedValue(
				countAdmittedTurns(
					mock<SimulationSession>({ testChatId: 'session-1', backend: 'llm-mock' }),
				),
			);
			agentExecutionService.findLatestSuspendedRun.mockImplementation(resumed.suspended);
			agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
				const session = await config.simulation?.('session-1');
				await session?.markTestChat();
				yield { type: 'finish', finishReason: 'stop' };
				config.onExecutionRecorded?.('execution-2');
			});

			await expect(
				service.resumePreparedDraftRun({
					agentId,
					projectId,
					runId: 'run-1',
					toolCallId: 'tc-2',
					resumeData: { approved: true },
					user,
					...(resumed.source ? { source: resumed.source } : {}),
				}),
			).resolves.toMatchObject({ status: 'completed' });

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_TEST_RUN_TURN_FINISHED,
				expect.objectContaining({
					status: 'completed',
					thread_id: 'session-1',
					source: resumed.tracked,
				}),
			);
		});

		it('captures tool call input for simulated calls and records local tool calls', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			const session = mock<SimulationSession>({ worldId: 'world-1' });
			session.takeDecision.mockImplementation((toolCallId) =>
				toolCallId === 'tc-1'
					? { route: 'simulated_made_up', reason: 'invented_by_llm' }
					: undefined,
			);
			// The session reports local calls itself. `tc-quiet` sent nothing and is neither.
			session.takeLocalCall.mockImplementation((toolCallId) => toolCallId === 'tc-local');
			simulationSessions.openForDraftRun.mockResolvedValue(session);

			const result = await runWithStream(service, agentExecutionOrchestratorService, [
				{
					type: 'tool-call',
					toolCallId: 'tc-1',
					toolName: 'send_email',
					input: { to: 'user@example.com', subject: 'Hello' },
				},
				{
					type: 'tool-result',
					toolCallId: 'tc-1',
					toolName: 'send_email',
					output: { ok: true },
					isError: false,
				},
				{
					type: 'tool-call',
					toolCallId: 'tc-local',
					toolName: 'load_skill',
					input: { name: 'triage' },
				},
				{
					type: 'tool-result',
					toolCallId: 'tc-local',
					toolName: 'load_skill',
					output: { loaded: true },
					isError: false,
				},
				{
					type: 'tool-result',
					toolCallId: 'tc-quiet',
					toolName: 'read_records',
					output: [],
					isError: false,
				},
			]);

			expect(result.simulation).toEqual({
				worldId: 'world-1',
				toolCalls: [
					{
						toolCallId: 'tc-1',
						toolName: 'send_email',
						route: 'simulated_made_up',
						reason: 'invented_by_llm',
						input: { to: 'user@example.com', subject: 'Hello' },
					},
				],
				localToolCalls: [{ toolCallId: 'tc-local', toolName: 'load_skill' }],
			});
		});

		it('forwards chatMode test on executeDraftRun and resumePreparedDraftRun', async () => {
			const { service, agentExecutionOrchestratorService, simulationSessions } = makeService();
			agentExecutionOrchestratorService.executeForChat.mockImplementation(async function* (config) {
				await config.simulation?.(config.memory.threadId);
				yield* [];
				config.onExecutionRecorded?.('execution-1');
			});
			agentExecutionOrchestratorService.resumeForChat.mockImplementation(async function* (config) {
				await config.simulation?.('session-1');
				yield* [];
				config.onExecutionRecorded?.('execution-2');
			});

			await service.executeDraftRun({
				agentId,
				projectId,
				user,
				message: 'Send email',
				credentialProvider,
				chatMode: 'test',
			});

			expect(simulationSessions.openForDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({ testRunRequested: true }),
			);

			simulationSessions.openForDraftRun.mockClear();

			await service.resumePreparedDraftRun({
				agentId,
				projectId,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { approved: true },
				user,
				chatMode: 'test',
			});

			expect(simulationSessions.openForDraftRun).toHaveBeenCalledWith(
				expect.objectContaining({ testRunRequested: true }),
			);
		});
	});
});
