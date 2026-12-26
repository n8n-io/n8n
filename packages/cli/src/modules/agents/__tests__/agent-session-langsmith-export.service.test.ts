import { setN8nVersion } from '@n8n/backend-common';
import { mockLogger } from '@n8n/backend-test-utils';
import type { CustomFetch, HttpTransport, OutboundHttp } from '@n8n/backend-network';
import type { User } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { NotFoundError } from '@n8n/errors';
import type { AiService } from '@/services/ai.service';

import { AgentSessionLangSmithExportService } from '../agent-session-langsmith-export.service';
import type { AgentExecutionService, ThreadDetail } from '../agent-execution.service';
import type { AgentExecution } from '../entities/agent-execution.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';

const batchIngestRunsMock = vi.hoisted(() => vi.fn());

vi.mock('langsmith', () => ({
	Client: class {
		batchIngestRuns = batchIngestRunsMock;
	},
}));

function makeThread(overrides: Partial<AgentExecutionThread> = {}): AgentExecutionThread {
	return {
		id: 'parent-thread',
		agentId: 'parent-agent',
		agentName: 'Parent Agent',
		projectId: 'project-1',
		title: 'Debug session',
		emoji: null,
		parentThreadId: null,
		parentAgentId: null,
		taskId: null,
		taskVersionId: null,
		testChat: false,
		sessionNumber: 1,
		totalPromptTokens: 12,
		totalCompletionTokens: 8,
		totalCost: 0.04,
		totalDuration: 1000,
		createdAt: new Date('2026-08-14T09:00:00.000Z'),
		updatedAt: new Date('2026-08-14T09:00:01.000Z'),
		...overrides,
	} as AgentExecutionThread;
}

function makeExecution(overrides: Partial<AgentExecution> = {}): AgentExecution {
	return {
		id: 'parent-execution',
		threadId: 'parent-thread',
		status: 'success',
		startedAt: new Date('2026-08-14T09:00:00.000Z'),
		stoppedAt: new Date('2026-08-14T09:00:01.000Z'),
		duration: 1000,
		userMessage: 'Help robin@example.com',
		attachments: [
			{ id: 'attachment-1', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 42 },
		],
		model: 'anthropic/claude-sonnet',
		promptTokens: 12,
		completionTokens: 8,
		totalTokens: 20,
		cost: 0.04,
		timeline: [
			{
				type: 'text',
				content: 'Reply to robin@example.com',
				timestamp: Date.parse('2026-08-14T09:00:00.100Z'),
				endTime: Date.parse('2026-08-14T09:00:00.200Z'),
			},
			{
				type: 'tool-call',
				kind: 'tool',
				name: 'search',
				toolCallId: 'tool-success',
				input: {
					query: 'find docs',
					apiKey: 'top-secret-key',
					privateKey: 'first-value',
					private_key: 'second-value',
					'private-key': 'third-value',
					level1: {
						level2: {
							level3: {
								level4: {
									level5: {
										level6: {
											level7: {
												level8: { password: 'deep-boundary-secret' },
											},
										},
									},
								},
							},
						},
					},
				},
				output: { result: 'found' },
				startTime: Date.parse('2026-08-14T09:00:00.300Z'),
				endTime: Date.parse('2026-08-14T09:00:00.400Z'),
				success: true,
			},
			{
				type: 'tool-call',
				kind: 'node',
				name: 'failing_tool',
				toolCallId: 'tool-failure',
				input: {},
				output: { message: 'Failed for robin@example.com' },
				startTime: Date.parse('2026-08-14T09:00:00.500Z'),
				endTime: Date.parse('2026-08-14T09:00:00.600Z'),
				success: false,
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 4,
				nodeDisplayName: 'HTTP Request',
				nodeParameters: { authentication: 'none' },
			},
			{
				type: 'tool-call',
				kind: 'tool',
				name: 'delegate_subagent',
				toolCallId: 'inline-child',
				input: { task: 'Inline research' },
				output: { answer: 'Inline answer' },
				startTime: Date.parse('2026-08-14T09:00:00.700Z'),
				endTime: Date.parse('2026-08-14T09:00:00.800Z'),
				success: true,
				childTrace: {
					text: 'Inline answer',
					reasoningSegments: [],
					steps: [{ toolCallId: 'inline-tool', toolName: 'lookup', running: false }],
				},
			},
			{
				type: 'tool-call',
				kind: 'tool',
				name: 'delegate_subagent',
				toolCallId: 'configured-child',
				input: { task: 'Configured research' },
				output: { threadId: 'child-thread', answer: 'Configured answer' },
				startTime: Date.parse('2026-08-14T09:00:00.900Z'),
				endTime: Date.parse('2026-08-14T09:00:01.000Z'),
				success: true,
			},
		],
		error: null,
		hitlStatus: null,
		source: 'chat',
		storedAt: 'db',
		createdAt: new Date('2026-08-14T09:00:00.000Z'),
		updatedAt: new Date('2026-08-14T09:00:01.000Z'),
		...overrides,
	} as AgentExecution;
}

function setup(
	options: {
		proxyEnabled?: boolean;
	} = {},
) {
	const agentExecutionService = mock<AgentExecutionService>();
	const threadRepository = mock<AgentExecutionThreadRepository>();
	const aiService = mock<AiService>();
	aiService.isProxyEnabled.mockReturnValue(options.proxyEnabled ?? true);
	aiService.getClient.mockResolvedValue({
		getApiProxyBaseUrl: () => 'https://ai-proxy.example/v1/api-proxy',
		getBuilderApiProxyToken: vi.fn(),
	} as never);
	const transport = mock<HttpTransport>();
	transport.asCustomFetch.mockReturnValue(vi.fn() as unknown as CustomFetch);
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(transport);
	const service = new AgentSessionLangSmithExportService(
		mockLogger(),
		aiService,
		outboundHttp,
		agentExecutionService,
		threadRepository,
		mock<InstanceSettings>({ instanceId: 'instance-1' }),
	);

	return { service, agentExecutionService, threadRepository };
}

function setupSession(execution: AgentExecution, thread = makeThread()) {
	const result = setup();
	result.agentExecutionService.getThreadDetail.mockResolvedValue({
		thread,
		executions: [execution],
	});
	result.threadRepository.findByParentThreadId.mockResolvedValue([]);
	return result;
}

function submittedRuns() {
	return batchIngestRunsMock.mock.calls.flatMap(([{ runCreates }]) => runCreates ?? []);
}

describe('AgentSessionLangSmithExportService', () => {
	const input = {
		projectId: 'project-1',
		agentId: 'parent-agent',
		threadId: 'parent-thread',
		user: mock<User>({ id: 'user-1' }),
	};

	beforeEach(() => {
		batchIngestRunsMock.mockReset();
		setN8nVersion('1.2.3');
	});

	it('exports a background signal as a chain event', async () => {
		const tasks = [
			{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' },
		] as const;
		const { service } = setupSession(
			makeExecution({
				userMessage: null,
				timeline: [
					{
						type: 'background-task-signal',
						timestamp: 100,
						signal: { tasks: [...tasks] },
					},
				],
			}),
		);
		await service.exportSession(input);
		expect(submittedRuns()).toContainEqual(
			expect.objectContaining({
				name: 'Background task results received',
				run_type: 'chain',
				inputs: { tasks },
			}),
		);
	});

	it('exports additional input from its canonical message reference', async () => {
		const message = {
			id: 'steered',
			role: 'user' as const,
			content: [{ type: 'text' as const, text: 'Use the newer file' }],
		};
		const { service } = setupSession(
			makeExecution({
				inputMessages: [message],
				timeline: [{ type: 'input', messageId: message.id, timestamp: 100 }],
			}),
		);
		await service.exportSession(input);
		expect(submittedRuns()).toContainEqual(
			expect.objectContaining({
				name: 'Additional user input',
				inputs: { message },
			}),
		);
	});

	it('checks the caller for each child before sending a trace', async () => {
		const { service, agentExecutionService, threadRepository } = setup();
		agentExecutionService.getThreadDetail
			.mockResolvedValueOnce({ thread: makeThread(), executions: [makeExecution()] })
			.mockRejectedValueOnce(new NotFoundError('Thread not found'));
		threadRepository.findByParentThreadId.mockResolvedValueOnce([
			makeThread({
				id: 'child-thread',
				agentId: 'child-agent',
				parentThreadId: 'parent-thread',
				parentAgentId: 'parent-agent',
			}),
		]);
		await expect(service.exportSession(input)).rejects.toThrow(NotFoundError);
		expect(agentExecutionService.getThreadDetail).toHaveBeenNthCalledWith(
			1,
			'parent-thread',
			'project-1',
			'parent-agent',
			'user-1',
		);
		expect(agentExecutionService.getThreadDetail).toHaveBeenNthCalledWith(
			2,
			'child-thread',
			'project-1',
			'child-agent',
			'user-1',
		);
		expect(batchIngestRunsMock).not.toHaveBeenCalled();
	});

	it('exports a complete redacted session tree with stable snapshot IDs', async () => {
		const { service, agentExecutionService, threadRepository } = setup();
		const parentDetail: ThreadDetail = {
			thread: makeThread(),
			executions: [makeExecution()],
		};
		const childThread = makeThread({
			id: 'child-thread',
			agentId: 'child-agent',
			agentName: 'Child Agent',
			parentThreadId: 'parent-thread',
			parentAgentId: 'parent-agent',
			createdAt: new Date('2026-08-14T09:00:00.900Z'),
		});
		const childDetail: ThreadDetail = {
			thread: childThread,
			executions: [
				makeExecution({
					id: 'child-execution',
					threadId: 'child-thread',
					userMessage: 'Child input',
					attachments: null,
					timeline: [
						{
							type: 'text',
							content: 'Child response',
							timestamp: Date.parse('2026-08-14T09:00:00.950Z'),
							endTime: Date.parse('2026-08-14T09:00:01.000Z'),
						},
					],
				}),
			],
		};
		agentExecutionService.getThreadDetail.mockImplementation(async (threadId) =>
			threadId === 'parent-thread' ? parentDetail : childDetail,
		);
		threadRepository.findByParentThreadId.mockImplementation(async (threadId) =>
			threadId === 'parent-thread' ? [childThread] : [],
		);

		const firstResult = await service.exportSession(input);
		const firstRuns = submittedRuns();

		expect(batchIngestRunsMock).toHaveBeenCalledTimes(1);
		expect(firstRuns.map((run) => run.name)).toEqual([
			'Agent session: Parent Agent',
			'Agent turn',
			'Agent response',
			'search',
			'failing_tool',
			'delegate_subagent',
			'delegate_subagent',
			'Agent session: Child Agent',
			'Agent turn',
			'Agent response',
		]);
		expect(JSON.stringify(firstRuns)).not.toContain('robin@example.com');
		expect(JSON.stringify(firstRuns)).not.toContain('top-secret-key');
		expect(JSON.stringify(firstRuns)).not.toContain('first-value');
		expect(JSON.stringify(firstRuns)).not.toContain('second-value');
		expect(JSON.stringify(firstRuns)).not.toContain('third-value');
		expect(JSON.stringify(firstRuns)).not.toContain('deep-boundary-secret');
		expect(JSON.stringify(firstRuns)).toContain('[REDACTED]');
		expect(firstRuns[0].extra.metadata).toMatchObject({
			n8nVersion: '1.2.3',
			threadId: 'parent-thread',
			thread_id: 'parent-thread',
		});
		expect(firstRuns.every((run) => run.extra.metadata.thread_id === 'parent-thread')).toBe(true);
		expect(firstRuns[7].extra.metadata.threadId).toBe('child-thread');
		expect(firstRuns[1].inputs.attachments).toEqual([
			{ id: 'attachment-1', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 42 },
		]);
		expect(firstRuns[4]).toMatchObject({
			error: 'Failed for [REDACTED]',
			extra: { metadata: { success: false, nodeType: 'n8n-nodes-base.httpRequest' } },
		});
		expect(firstRuns[5].outputs.childTrace).toMatchObject({
			text: 'Inline answer',
			steps: [{ toolName: 'lookup' }],
		});
		expect(firstRuns[7].parent_run_id).toBe(firstRuns[6].id);
		expect(firstRuns.every((run) => run.session_name === 'n8n-user-agents-debug')).toBe(true);
		expect(firstRuns[0].tags).toBeUndefined();
		expect(firstRuns[0].extra?.metadata).not.toHaveProperty('source');
		expect(firstRuns.every((run) => !('project_name' in run))).toBe(true);

		batchIngestRunsMock.mockClear();
		const secondResult = await service.exportSession(input);
		const secondRuns = submittedRuns();
		expect(secondResult.traceId).toBe(firstResult.traceId);
		expect(secondRuns.map((run) => run.id)).toEqual(firstRuns.map((run) => run.id));

		parentDetail.executions.push(
			makeExecution({
				id: 'new-execution',
				startedAt: new Date('2026-08-14T09:00:02.000Z'),
				stoppedAt: new Date('2026-08-14T09:00:03.000Z'),
				timeline: [],
			}),
		);
		const changedResult = await service.exportSession(input);
		expect(changedResult.traceId).not.toBe(firstResult.traceId);
	});

	it.each([true, false])('writes isTestChat=%s to the root metadata', async (testChat) => {
		const { service } = setupSession(makeExecution({ timeline: [] }), makeThread({ testChat }));

		await service.exportSession(input);

		expect(submittedRuns()[0].extra.metadata.isTestChat).toBe(testChat);
	});

	it('inherits isTestChat from the root thread on nested sub-agent sessions', async () => {
		const { service, agentExecutionService, threadRepository } = setup();
		const rootThread = makeThread({ testChat: true });
		const childThread = makeThread({
			id: 'child-thread',
			agentId: 'child-agent',
			agentName: 'Child Agent',
			parentThreadId: 'parent-thread',
			parentAgentId: 'parent-agent',
			testChat: false,
		});
		const unmatchedChildThread = makeThread({
			id: 'unmatched-child-thread',
			agentId: 'unmatched-child-agent',
			agentName: 'Unmatched Child Agent',
			parentThreadId: 'parent-thread',
			parentAgentId: 'parent-agent',
			testChat: false,
		});
		const grandchildThread = makeThread({
			id: 'grandchild-thread',
			agentId: 'grandchild-agent',
			agentName: 'Grandchild Agent',
			parentThreadId: 'child-thread',
			parentAgentId: 'child-agent',
			testChat: false,
		});
		agentExecutionService.getThreadDetail.mockImplementation(async (threadId) => {
			if (threadId === 'parent-thread') {
				return { thread: rootThread, executions: [makeExecution()] };
			}
			if (threadId === 'child-thread') {
				return {
					thread: childThread,
					executions: [
						makeExecution({
							id: 'child-execution',
							threadId: 'child-thread',
							timeline: [
								{
									type: 'tool-call',
									kind: 'tool',
									name: 'delegate_subagent',
									toolCallId: 'nested-child',
									input: { task: 'Nested research' },
									output: { threadId: 'grandchild-thread', answer: 'Nested answer' },
									startTime: 1,
									endTime: 2,
									success: true,
								},
							],
						}),
					],
				};
			}
			if (threadId === 'unmatched-child-thread') {
				return {
					thread: unmatchedChildThread,
					executions: [makeExecution({ id: 'unmatched-execution', threadId, timeline: [] })],
				};
			}
			return {
				thread: grandchildThread,
				executions: [makeExecution({ id: 'grandchild-execution', threadId, timeline: [] })],
			};
		});
		threadRepository.findByParentThreadId.mockImplementation(async (threadId) => {
			if (threadId === 'parent-thread') return [childThread, unmatchedChildThread];
			if (threadId === 'child-thread') return [grandchildThread];
			return [];
		});

		await service.exportSession(input);

		const sessionRuns = submittedRuns().filter((run) => run.name.startsWith('Agent session: '));
		expect(sessionRuns).toHaveLength(4);
		expect(sessionRuns).toMatchObject([
			{ name: 'Agent session: Parent Agent', extra: { metadata: { isTestChat: true } } },
			{ name: 'Agent session: Child Agent', extra: { metadata: { isTestChat: true } } },
			{ name: 'Agent session: Grandchild Agent', extra: { metadata: { isTestChat: true } } },
			{ name: 'Agent session: Unmatched Child Agent', extra: { metadata: { isTestChat: true } } },
		]);
	});

	it('sends 300 runs in three ordered batches', async () => {
		const timeline = Array.from({ length: 298 }, (_, index) => ({
			type: 'text' as const,
			content: `response-${index}`,
			timestamp: index + 1,
			endTime: index + 1,
		}));
		const { service } = setupSession(makeExecution({ timeline }));

		await service.exportSession(input);

		const batches = batchIngestRunsMock.mock.calls.map(([{ runCreates }]) => runCreates ?? []);
		const runs = batches.flat();
		expect(batches.map((batch) => batch.length)).toEqual([100, 100, 100]);
		expect(runs[99].outputs.text).toBe('response-97');
		expect(runs[100].outputs.text).toBe('response-98');
		expect(runs.at(-1)?.outputs.text).toBe('response-297');
	});

	it('keeps each multi-run batch below five megabytes', async () => {
		// NUL uses six bytes in JSON, so this crosses the byte limit without a slow PII scan.
		const output = '\0'.repeat(40_000);
		const timeline = Array.from({ length: 22 }, (_, index) => ({
			type: 'tool-call' as const,
			kind: 'tool' as const,
			name: `large-output-${index}`,
			toolCallId: `tool-${index}`,
			input: {},
			output: { result: output },
			startTime: index + 1,
			endTime: index + 1,
			success: true,
		}));
		const { service } = setupSession(makeExecution({ timeline }));

		await service.exportSession(input);

		const batches = batchIngestRunsMock.mock.calls.map(([{ runCreates }]) => runCreates ?? []);
		expect(batches).toHaveLength(2);
		for (const batch of batches) {
			expect(Buffer.byteLength(JSON.stringify({ post: batch, patch: [] }))).toBeLessThanOrEqual(
				5 * 1024 * 1024,
			);
		}
		expect(batches.flat()).toHaveLength(24);
	});

	it('rejects a run larger than five megabytes before submission', async () => {
		// NUL uses six bytes in JSON, which keeps the source fixture compact.
		const metadataValue = '\0'.repeat(875_000);
		const { service } = setupSession(
			makeExecution({
				timeline: [
					{
						type: 'tool-call',
						kind: 'node',
						name: 'large-metadata',
						toolCallId: 'large-metadata',
						input: {},
						output: {},
						startTime: 1,
						endTime: 2,
						success: true,
						nodeParameters: { note: metadataValue },
					},
				],
			}),
		);

		await expect(service.exportSession(input)).rejects.toMatchObject({
			message: "Session couldn't be sent to LangSmith. Try again.",
			httpStatusCode: 503,
		});
		expect(batchIngestRunsMock).not.toHaveBeenCalled();
	});

	it('truncates large run fields without truncating metadata', async () => {
		const largeValue = '\0'.repeat(60_000);
		const metadataValue = '\0'.repeat(60_000);
		const { service } = setupSession(
			makeExecution({
				timeline: [
					{
						type: 'tool-call',
						kind: 'node',
						name: 'large-output',
						toolCallId: 'large-output',
						input: { query: largeValue },
						output: { message: largeValue },
						startTime: 1,
						endTime: 2,
						success: false,
						nodeParameters: { note: metadataValue },
					},
				],
			}),
		);

		await service.exportSession(input);

		const toolRun = submittedRuns().find(({ name }) => name === 'large-output');
		const truncated = `${largeValue.slice(0, 50_000)}… [truncated 10000 chars]`;
		expect(toolRun).toMatchObject({
			inputs: { query: truncated },
			outputs: { message: truncated },
			error: truncated,
			extra: { metadata: { nodeParameters: { note: metadataValue } } },
		});
	});

	it('redacts run fields before applying their size limit', async () => {
		const credential = `${'\0'.repeat(49_985)} sk-ant-${'a'.repeat(20)}`;
		const { service } = setupSession(
			makeExecution({
				userMessage: credential,
				error: credential,
				timeline: [
					{
						type: 'tool-call',
						kind: 'tool',
						name: 'credential-output',
						toolCallId: 'credential-output',
						input: { value: credential },
						output: { message: credential },
						startTime: 1,
						endTime: 2,
						success: false,
					},
				],
			}),
		);

		await service.exportSession(input);

		const exportedRuns = JSON.stringify(submittedRuns());
		expect(exportedRuns).not.toContain('sk-ant-');
		expect(exportedRuns).not.toContain('[truncated');
		expect(exportedRuns.match(/\[REDACTED\]/g)).toHaveLength(5);
	});

	it('stops waiting for a stalled batch after 60 seconds', async () => {
		vi.useFakeTimers();
		try {
			batchIngestRunsMock.mockImplementation(async () => await new Promise(() => {}));
			const { service } = setupSession(makeExecution({ timeline: [] }));

			const exportPromise = service.exportSession(input);
			await vi.waitFor(() => expect(batchIngestRunsMock).toHaveBeenCalledOnce());
			const rejection = expect(exportPromise).rejects.toMatchObject({
				message: "Session couldn't be sent to LangSmith. Try again.",
				httpStatusCode: 503,
			});
			await vi.advanceTimersByTimeAsync(60_000);
			await rejection;
		} finally {
			vi.useRealTimers();
		}
	});

	it('exports HITL response timeline events', async () => {
		const { service, agentExecutionService, threadRepository } = setup();
		agentExecutionService.getThreadDetail.mockResolvedValue({
			thread: makeThread(),
			executions: [
				makeExecution({
					timeline: [
						{
							type: 'hitl-response',
							toolCallId: 'tool-approval',
							response: { approved: false, reason: 'Needs changes' },
							timestamp: Date.parse('2026-08-14T09:00:00.500Z'),
						},
					],
				}),
			],
		});
		threadRepository.findByParentThreadId.mockResolvedValue([]);

		await service.exportSession(input);

		const hitlRun = submittedRuns().find(({ name }) => name === 'HITL response');
		expect(hitlRun).toMatchObject({
			inputs: { toolCallId: 'tool-approval' },
			outputs: { approved: false, reason: 'Needs changes' },
		});
	});

	it('exports host events with their name, payload and key', async () => {
		const { service, agentExecutionService, threadRepository } = setup();
		agentExecutionService.getThreadDetail.mockResolvedValue({
			thread: makeThread(),
			executions: [
				makeExecution({
					timeline: [
						{
							type: 'host-event',
							name: 'test.progress',
							key: 'build',
							payload: { done: 1 },
							timestamp: Date.parse('2026-08-14T09:00:00.500Z'),
						},
					],
				}),
			],
		});
		threadRepository.findByParentThreadId.mockResolvedValue([]);

		await service.exportSession(input);

		const hostEventRun = submittedRuns().find(({ name }) => name === 'Host event: test.progress');
		expect(hostEventRun).toMatchObject({
			outputs: { payload: { done: 1 } },
			extra: { metadata: expect.objectContaining({ key: 'build' }) },
		});
	});

	it('rejects before loading data when the AI proxy is disabled', async () => {
		const { service, agentExecutionService } = setup({ proxyEnabled: false });

		await expect(service.exportSession(input)).rejects.toThrow(
			'LangSmith debug export is not enabled',
		);
		expect(agentExecutionService.getThreadDetail).not.toHaveBeenCalled();
		expect(batchIngestRunsMock).not.toHaveBeenCalled();
	});

	it('rejects inaccessible sessions without submitting a run', async () => {
		const { service } = setup();

		await expect(service.exportSession(input)).rejects.toThrow('Thread "parent-thread" not found');
		expect(batchIngestRunsMock).not.toHaveBeenCalled();
	});

	it('rejects when a child session is still running', async () => {
		const child = setup();
		const childThread = makeThread({
			id: 'child-thread',
			agentId: 'child-agent',
			parentThreadId: 'parent-thread',
			parentAgentId: 'parent-agent',
		});
		child.agentExecutionService.getThreadDetail.mockImplementation(async (threadId) => ({
			thread: threadId === 'parent-thread' ? makeThread() : childThread,
			executions: [makeExecution({ status: threadId === 'parent-thread' ? 'success' : 'running' })],
		}));
		child.threadRepository.findByParentThreadId.mockImplementation(async (threadId) =>
			threadId === 'parent-thread' ? [childThread] : [],
		);
		await expect(child.service.exportSession(input)).rejects.toThrow('Session is still running');
		expect(batchIngestRunsMock).not.toHaveBeenCalled();
	});

	it('rejects when blob-stored execution data is unavailable', async () => {
		const { service, agentExecutionService } = setup();
		agentExecutionService.getThreadDetail.mockResolvedValue({
			thread: makeThread(),
			executions: [makeExecution({ storedAt: 'fs', timeline: null })],
		});

		await expect(service.exportSession(input)).rejects.toMatchObject({
			message:
				"Session couldn't be exported because some execution data is unavailable. Try again.",
			httpStatusCode: 503,
		});
		expect(batchIngestRunsMock).not.toHaveBeenCalled();
	});

	it('rejects cyclic child links without submitting a run', async () => {
		const { service, agentExecutionService, threadRepository } = setup();
		const rootThread = makeThread({
			parentThreadId: 'child-thread',
			parentAgentId: 'child-agent',
		});
		const childThread = makeThread({
			id: 'child-thread',
			agentId: 'child-agent',
			parentThreadId: 'parent-thread',
			parentAgentId: 'parent-agent',
		});
		agentExecutionService.getThreadDetail.mockImplementation(async (threadId) => ({
			thread: threadId === 'parent-thread' ? rootThread : childThread,
			executions: [makeExecution({ threadId })],
		}));
		threadRepository.findByParentThreadId.mockImplementation(async (threadId) =>
			threadId === 'parent-thread' ? [childThread] : [rootThread],
		);

		await expect(service.exportSession(input)).rejects.toThrow(
			'Agent session contains a cyclic child link',
		);
		expect(batchIngestRunsMock).not.toHaveBeenCalled();
	});

	it('returns a retryable error when LangSmith submission fails', async () => {
		const { service, agentExecutionService, threadRepository } = setup();
		agentExecutionService.getThreadDetail.mockResolvedValue({
			thread: makeThread(),
			executions: [makeExecution({ timeline: [] })],
		});
		threadRepository.findByParentThreadId.mockResolvedValue([]);
		batchIngestRunsMock.mockRejectedValueOnce(new Error('upstream unavailable'));

		await expect(service.exportSession(input)).rejects.toThrow(
			"Session couldn't be sent to LangSmith. Try again.",
		);
	});
});

describe('AgentSessionLangSmithExportService.exportTurn', () => {
	const turnInput = {
		projectId: 'project-1',
		agentId: 'parent-agent',
		threadId: 'parent-thread',
		executionId: 'turn-2',
		tokenSubject: 'user-1',
		includeChildSession: async () => true,
	};

	beforeEach(() => {
		batchIngestRunsMock.mockReset();
		setN8nVersion('1.2.3');
	});

	function setupTurns(executions: AgentExecution[], thread = makeThread()) {
		const result = setup();
		result.threadRepository.findOneBy.mockResolvedValue(thread);
		result.agentExecutionService.getThreadDetail.mockResolvedValue({ thread, executions });
		result.threadRepository.findByParentThreadId.mockResolvedValue([]);
		return result;
	}

	const firstTurn = () =>
		makeExecution({ id: 'turn-1', userMessage: 'First question', timeline: [] });
	const secondTurn = () =>
		makeExecution({ id: 'turn-2', userMessage: 'Second question', timeline: [] });
	const delegatingTurn = () =>
		makeExecution({
			id: 'turn-2',
			timeline: [
				{
					type: 'tool-call',
					kind: 'tool',
					name: 'delegate_subagent',
					toolCallId: 'configured-child',
					input: { task: 'Research' },
					output: { threadId: 'child-thread', answer: 'Done' },
					startTime: 1,
					endTime: 2,
					success: true,
				},
			],
		});

	function setupDelegation(childExecution: AgentExecution, parentThread = makeThread()) {
		const result = setup();
		const childThread = makeThread({
			id: 'child-thread',
			agentId: 'child-agent',
			agentName: 'Child Agent',
			parentThreadId: 'parent-thread',
			parentAgentId: 'parent-agent',
		});
		result.threadRepository.findOneBy.mockResolvedValue(parentThread);
		result.agentExecutionService.getThreadDetail.mockImplementation(async (threadId) =>
			threadId === 'parent-thread'
				? { thread: parentThread, executions: [delegatingTurn()] }
				: { thread: childThread, executions: [childExecution] },
		);
		result.threadRepository.findByParentThreadId.mockImplementation(async (threadId) =>
			threadId === 'parent-thread' ? [childThread] : [],
		);
		return result;
	}

	it('exports only the requested turn as the root run', async () => {
		const { service } = setupTurns([firstTurn(), secondTurn()]);

		await service.exportTurn(turnInput);

		const runs = submittedRuns();
		expect(runs[0]).toMatchObject({
			name: 'Agent turn',
			inputs: { message: 'Second question' },
			extra: {
				metadata: {
					executionId: 'turn-2',
					threadId: 'parent-thread',
					thread_id: 'parent-thread',
					agentId: 'parent-agent',
					agentName: 'Parent Agent',
					projectId: 'project-1',
					n8nVersion: '1.2.3',
				},
			},
		});
		expect(runs[0].parent_run_id).toBeUndefined();
		expect(JSON.stringify(runs)).not.toContain('First question');
	});

	it('sends collected turns to their own project, apart from manual exports', async () => {
		const { service } = setupTurns([secondTurn()]);

		await service.exportTurn(turnInput);

		const runs = submittedRuns();
		expect(runs.length).toBeGreaterThan(0);
		expect(runs.every((run) => run.session_name === 'n8n-user-agents')).toBe(true);
	});

	it('tags a collected turn with its agent and instance, and keeps where the turn came from', async () => {
		const { service } = setupTurns([secondTurn()]);

		await service.exportTurn(turnInput);

		expect(submittedRuns()[0]).toMatchObject({
			tags: ['agent-trace-collection', 'agent:parent-agent'],
			extra: { metadata: { source: 'chat', traceCollection: true, instanceId: 'instance-1' } },
		});
	});

	it.each([true, false])('writes isTestChat=%s to the root metadata', async (testChat) => {
		const { service } = setupTurns([secondTurn()], makeThread({ testChat }));

		await service.exportTurn(turnInput);

		expect(submittedRuns()[0].extra.metadata.isTestChat).toBe(testChat);
	});

	it('inherits isTestChat from the root thread on delegated sub-agent sessions', async () => {
		const { service } = setupDelegation(
			makeExecution({ id: 'child-turn', threadId: 'child-thread', timeline: [] }),
			makeThread({ testChat: true }),
		);

		await service.exportTurn(turnInput);

		const runs = submittedRuns();
		const childSessionRun = runs.find((run) => run.name === 'Agent session: Child Agent');
		expect(runs[0].extra.metadata.isTestChat).toBe(true);
		expect(childSessionRun?.extra.metadata.isTestChat).toBe(true);
	});

	it('reads a private session through its owner', async () => {
		const { service, agentExecutionService } = setupTurns(
			[secondTurn()],
			makeThread({ accessScope: 'user', ownerId: 'owner-1' }),
		);

		await service.exportTurn(turnInput);

		expect(agentExecutionService.getThreadDetail).toHaveBeenCalledWith(
			'parent-thread',
			'project-1',
			'parent-agent',
			'owner-1',
		);
	});

	it('ignores a later turn that is still running', async () => {
		const { service } = setupTurns([
			secondTurn(),
			makeExecution({ id: 'turn-3', status: 'running', timeline: null }),
		]);

		await service.exportTurn(turnInput);

		expect(batchIngestRunsMock).toHaveBeenCalled();
		expect(JSON.stringify(submittedRuns())).not.toContain('turn-3');
	});

	it('nests the sub-agent session that the turn delegated to', async () => {
		const { service } = setupDelegation(
			makeExecution({ id: 'child-turn', threadId: 'child-thread' }),
		);

		await service.exportTurn(turnInput);

		const runs = submittedRuns();
		const names = runs.map((run) => run.name);
		expect(names.slice(0, 3)).toEqual([
			'Agent turn',
			'delegate_subagent',
			'Agent session: Child Agent',
		]);
		expect(runs.every((run) => run.extra.metadata.thread_id === 'parent-thread')).toBe(true);
		expect(runs[2].extra.metadata.threadId).toBe('child-thread');
	});

	it('leaves out a sub-agent session that is still running', async () => {
		const { service, agentExecutionService } = setupDelegation(
			makeExecution({ id: 'child-turn', status: 'running', timeline: null }),
		);

		await service.exportTurn(turnInput);

		expect(agentExecutionService.getThreadDetail).toHaveBeenCalledTimes(2);
		expect(submittedRuns().map((run) => run.name)).not.toContain('Agent session: Child Agent');
	});

	it('leaves out a sub-agent session whose agent did not opt in', async () => {
		const { service, agentExecutionService } = setupDelegation(
			makeExecution({ id: 'child-turn', threadId: 'child-thread' }),
		);

		await service.exportTurn({
			...turnInput,
			includeChildSession: async (agentId) => agentId !== 'child-agent',
		});

		expect(agentExecutionService.getThreadDetail).toHaveBeenCalledTimes(1);
		expect(submittedRuns().map((run) => run.name)).not.toContain('Agent session: Child Agent');
	});

	it('leaves out a nested sub-agent session whose agent did not opt in', async () => {
		const { service, agentExecutionService, threadRepository } = setupDelegation(
			makeExecution({ id: 'child-turn', threadId: 'child-thread' }),
		);
		const childThread = makeThread({
			id: 'child-thread',
			agentId: 'child-agent',
			agentName: 'Child Agent',
			parentThreadId: 'parent-thread',
			parentAgentId: 'parent-agent',
		});
		const grandchildThread = makeThread({
			id: 'grandchild-thread',
			agentId: 'grandchild-agent',
			agentName: 'Grandchild Agent',
			parentThreadId: 'child-thread',
			parentAgentId: 'child-agent',
		});
		threadRepository.findByParentThreadId.mockImplementation(async (threadId) => {
			if (threadId === 'parent-thread') return [childThread];
			if (threadId === 'child-thread') return [grandchildThread];
			return [];
		});
		agentExecutionService.getThreadDetail.mockImplementation(async (threadId) => {
			if (threadId === 'parent-thread')
				return { thread: makeThread(), executions: [delegatingTurn()] };
			if (threadId === 'child-thread') {
				return {
					thread: childThread,
					executions: [makeExecution({ id: 'child-turn', threadId: 'child-thread' })],
				};
			}
			return {
				thread: grandchildThread,
				executions: [makeExecution({ id: 'grandchild-turn', threadId: 'grandchild-thread' })],
			};
		});

		await service.exportTurn({
			...turnInput,
			includeChildSession: async (agentId) => agentId !== 'grandchild-agent',
		});

		const names = submittedRuns().map((run) => run.name);
		expect(names).toContain('Agent session: Child Agent');
		expect(names).not.toContain('Agent session: Grandchild Agent');
	});

	it('rejects when the turn is not in the session', async () => {
		const { service } = setupTurns([firstTurn()]);

		await expect(service.exportTurn(turnInput)).rejects.toThrow(NotFoundError);
		expect(batchIngestRunsMock).not.toHaveBeenCalled();
	});

	it('rejects before loading data when the AI proxy is disabled', async () => {
		const { service, threadRepository } = setup({ proxyEnabled: false });

		await expect(service.exportTurn(turnInput)).rejects.toThrow(NotFoundError);
		expect(threadRepository.findOneBy).not.toHaveBeenCalled();
	});
});
