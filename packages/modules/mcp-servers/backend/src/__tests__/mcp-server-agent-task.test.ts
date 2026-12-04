import type {
	AgentTurnExecution,
	AgentTurnSnapshot,
	AgentTurnTimelineEvent,
} from '../ports/agent-tool.port';
import {
	declaresTasksExtension,
	parseTaskId,
	toTaskId,
	toTaskState,
	type TaskContext,
} from '../utils/mcp-server-agent-task';

const START = 1_800_000_000_000;
const NOW = START + 30_000;
const SESSION = 'FBIzp0FrOJ2VKYlj:mcp-server:c43ea20f-b5ef-4e3f-a50d-469b29594169';

function execution(overrides: Partial<AgentTurnExecution>): AgentTurnExecution {
	return {
		id: 'e1',
		status: 'running',
		hitlStatus: null,
		finishReason: null,
		createdAt: START + 100,
		updatedAt: NOW - 1_000,
		stoppedAt: null,
		timeline: [],
		...overrides,
	};
}

function toolCall(
	name: string,
	overrides: Partial<Extract<AgentTurnTimelineEvent, { type: 'tool-call' }>> = {},
): AgentTurnTimelineEvent {
	return {
		type: 'tool-call',
		toolCallId: `call-${name}`,
		name,
		displayName: null,
		startTime: START + 200,
		endTime: START + 300,
		success: true,
		...overrides,
	};
}

function snapshot(overrides: Partial<AgentTurnSnapshot> = {}): AgentTurnSnapshot {
	return {
		agentId: 'agent-1',
		agentName: 'Invoice specialist',
		projectId: 'project-1',
		sessionTitle: 'Invoice 4411',
		executions: [],
		pendingApprovals: [],
		waitsForOtherInput: false,
		queuedMessages: 0,
		...overrides,
	};
}

function context(overrides: Partial<TaskContext> = {}): TaskContext {
	return {
		sessionId: SESSION,
		url: 'http://localhost/projects/project-1/agents/agent-1/sessions/x',
		answeredToolCallIds: new Set(),
		queuedMessages: 0,
		startedAt: START,
		now: NOW,
		...overrides,
	};
}

function resultBody(state: ReturnType<typeof toTaskState>) {
	const text = state.result?.content[0]?.text;
	return text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
}

const parked = execution({
	id: 'parked',
	status: 'success',
	hitlStatus: 'suspended',
	updatedAt: NOW - 5_000,
	stoppedAt: NOW - 5_000,
	timeline: [
		{ type: 'text', content: 'Let me send the refund.' },
		{ type: 'suspension', toolCallId: 'call-refund', toolName: 'send_refund' },
	],
});

describe('task ids', () => {
	it('round-trips a session id and a start time within 128 characters', () => {
		const taskId = toTaskId(SESSION, START);
		expect(taskId.length).toBeLessThanOrEqual(128);
		expect(parseTaskId(taskId)).toEqual({ sessionId: SESSION, startedAt: START });
	});

	it.each(['', 'no-separator', '~abc', 'session~', 'session~!!'])('rejects "%s"', (taskId) => {
		expect(parseTaskId(taskId)).toBeNull();
	});
});

describe('declaresTasksExtension', () => {
	it.each([
		[undefined, false],
		[{}, false],
		[{ 'io.modelcontextprotocol/clientCapabilities': {} }, false],
		[
			{
				'io.modelcontextprotocol/clientCapabilities': {
					extensions: { 'io.modelcontextprotocol/tasks': {} },
				},
			},
			true,
		],
	])('reads %j as %s', (envelope, expected) => {
		expect(declaresTasksExtension(envelope)).toBe(expected);
	});
});

describe('toTaskState', () => {
	it('is working while the run has not created its execution yet', () => {
		expect(toTaskState(null, context())).toEqual({
			status: 'working',
			statusMessage: 'Starting the agent',
		});
	});

	it('fails a run that never started', () => {
		const state = toTaskState(null, context({ now: START + 120_000 }));
		expect(state.status).toBe('completed');
		expect(state.result?.isError).toBe(true);
	});

	it('ignores executions of an earlier turn of the session', () => {
		const earlier = execution({ status: 'success', createdAt: START - 60_000 });
		expect(toTaskState(snapshot({ executions: [earlier] }), context()).statusMessage).toBe(
			'Starting the agent',
		);
	});

	it('names the open tool call by its display name and step number', () => {
		const running = execution({
			timeline: [
				toolCall('lookup_customer'),
				toolCall('search_invoices', { displayName: 'Search invoices', endTime: 0 }),
			],
		});
		expect(toTaskState(snapshot({ executions: [running] }), context())).toEqual({
			status: 'working',
			statusMessage: 'Step 2: Search invoices',
		});
	});

	it('keeps a tool call that runs longer than the liveness grace working while the heartbeat is fresh', () => {
		const running = execution({
			timeline: [toolCall('long_report', { startTime: NOW - 300_000, endTime: 0 })],
			updatedAt: NOW - 20_000,
		});
		expect(toTaskState(snapshot({ executions: [running] }), context()).status).toBe('working');
	});

	it('fails a running execution whose heartbeat is older than the liveness grace', () => {
		const stale = execution({ updatedAt: NOW - 91_000 });
		const state = toTaskState(snapshot({ executions: [stale] }), context());
		expect(state.status).toBe('completed');
		expect(state.result?.isError).toBe(true);
		expect(resultBody(state)?.error).toContain('stopped responding');
	});

	it('asks for each open approval with the agent, the session, the tool and the input', () => {
		const state = toTaskState(
			snapshot({
				executions: [parked],
				pendingApprovals: [
					{
						toolCallId: 'call-refund',
						toolName: 'send_refund',
						displayName: 'Send refund',
						description: null,
						args: { input: { invoice: '4411', amount: 120 } },
					},
				],
			}),
			context(),
		);
		expect(state.status).toBe('input_required');
		const request = state.inputRequests?.['call-refund'];
		expect(request?.params.message).toContain(
			'Invoice specialist (session "Invoice 4411") wants to run "Send refund".',
		);
		expect(request?.params.message).toContain('\nInvoice: 4411 · Amount: 120');
		expect(request?.params.requestedSchema).toEqual({
			type: 'object',
			properties: {
				note: expect.objectContaining({
					type: 'string',
					title: 'Note to the specialist (optional)',
				}),
			},
			required: [],
		});
	});

	it('puts the approval description on the first line and the inputs on the second line', () => {
		const body = `Hello Jana,\n${'The export works again. '.repeat(100)}`;
		const state = toTaskState(
			snapshot({
				executions: [parked],
				pendingApprovals: [
					{
						toolCallId: 'call-mail',
						toolName: 'send_customer_update',
						displayName: null,
						description: 'Send the update about the export failures to Acme Corp.',
						args: {
							input: {
								to_email: 'jana@acme.example',
								subject: 'Export failures',
								body,
								__approvalDescription: 'hidden',
								cc: null,
							},
						},
					},
				],
			}),
			context(),
		);
		const [first, second, ...rest] = (
			state.inputRequests?.['call-mail']?.params.message ?? ''
		).split('\n');
		expect(first).toBe(
			'Invoice specialist (session "Invoice 4411") wants to run "Send customer update": Send the update about the export failures to Acme Corp.',
		);
		expect(second).toMatch(
			/^To email: jana@acme\.example · Subject: Export failures · Body: Hello Jana, The export works again\./,
		);
		expect(second).toHaveLength(
			'To email: jana@acme.example · Subject: Export failures · Body: '.length + 1_500,
		);
		expect(second.endsWith('...')).toBe(true);
		expect(rest).toEqual([]);
		expect(second).not.toContain('hidden');
		expect(second).not.toContain('Cc');
	});

	it('does not ask again for an approval that was answered but not yet resumed', () => {
		const state = toTaskState(
			snapshot({
				executions: [parked],
				pendingApprovals: [
					{
						toolCallId: 'call-refund',
						toolName: 'send_refund',
						displayName: null,
						description: null,
						args: {},
					},
				],
			}),
			context({ answeredToolCallIds: new Set(['call-refund']), answeredAt: NOW - 1_000 }),
		);
		expect(state).toEqual({ status: 'working', statusMessage: 'Resuming after your answer' });
	});

	it('fails an answered approval whose resume did not start within the grace', () => {
		const state = toTaskState(
			snapshot({
				executions: [parked],
				pendingApprovals: [
					{
						toolCallId: 'call-refund',
						toolName: 'send_refund',
						displayName: null,
						description: null,
						args: {},
					},
				],
			}),
			context({
				answeredToolCallIds: new Set(['call-refund']),
				answeredAt: NOW - 1_000,
				now: NOW + 120_000,
			}),
		);
		expect(state.status).toBe('completed');
		expect(resultBody(state)?.error).toContain('did not reach the agent');
	});

	it('stays working after an answer that came long after the run parked', () => {
		const longParked = execution({ ...parked, updatedAt: NOW - 600_000, stoppedAt: NOW - 600_000 });
		const pending = [
			{
				toolCallId: 'call-refund',
				toolName: 'send_refund',
				displayName: null,
				description: null,
				args: {},
			},
		];
		const answered = context({
			answeredToolCallIds: new Set(['call-refund']),
			answeredAt: NOW - 1_000,
		});
		expect(
			toTaskState(snapshot({ executions: [longParked], pendingApprovals: pending }), answered)
				.status,
		).toBe('working');
		expect(toTaskState(snapshot({ executions: [longParked] }), answered).status).toBe('working');
	});

	it('stays working between the claim of the checkpoint and the start of the resumed run', () => {
		const state = toTaskState(
			snapshot({ executions: [parked] }),
			context({ answeredToolCallIds: new Set(['call-refund']), answeredAt: NOW - 1_000 }),
		);
		expect(state.status).toBe('working');
	});

	it('stays working while the resumed run runs', () => {
		const resumed = execution({ id: 'resumed', hitlStatus: 'resumed', createdAt: NOW - 2_000 });
		const state = toTaskState(
			snapshot({ executions: [parked, resumed] }),
			context({ answeredToolCallIds: new Set(['call-refund']), answeredAt: NOW - 1_000 }),
		);
		expect(state.status).toBe('working');
	});

	it('returns the text of the resumed run and the approval in the activity', () => {
		const resumed = execution({
			id: 'resumed',
			status: 'success',
			hitlStatus: 'resumed',
			createdAt: NOW - 2_000,
			stoppedAt: NOW - 500,
			timeline: [
				{ type: 'hitl-response', toolCallId: 'call-refund', response: { approved: true } },
				toolCall('send_refund', { toolCallId: 'call-refund', displayName: 'Send refund' }),
				{ type: 'text', content: 'The refund is sent.' },
			],
		});
		const state = toTaskState(
			snapshot({ executions: [parked, resumed] }),
			context({ answeredToolCallIds: new Set(['call-refund']), answeredAt: NOW - 1_000 }),
		);
		expect(state.status).toBe('completed');
		const body = resultBody(state);
		expect(body).toMatchObject({
			status: 'completed',
			agent: 'Invoice specialist',
			sessionId: SESSION,
			answer: 'The refund is sent.',
			activity: {
				toolCalls: 1,
				tools: [{ tool: 'Send refund', calls: 1 }],
				approvals: [{ tool: 'Send refund', decision: 'approved' }],
			},
		});
	});

	it('counts a tool call that was parked for an approval and then resumed once', () => {
		const parkedCall = execution({
			...parked,
			timeline: [
				toolCall('send_refund', {
					toolCallId: 'call-refund',
					endTime: START + 300,
					success: false,
				}),
				{ type: 'suspension', toolCallId: 'call-refund', toolName: 'send_refund' },
			],
		});
		const resumed = execution({
			id: 'resumed',
			status: 'success',
			hitlStatus: 'resumed',
			createdAt: NOW - 2_000,
			timeline: [
				{ type: 'hitl-response', toolCallId: 'call-refund', response: { approved: true } },
				toolCall('send_refund', { toolCallId: 'call-refund', displayName: 'Send refund' }),
				{ type: 'text', content: 'Sent.' },
			],
		});
		const state = toTaskState(
			snapshot({ executions: [parkedCall, resumed] }),
			context({ answeredToolCallIds: new Set(['call-refund']), answeredAt: NOW - 1_000 }),
		);
		expect(resultBody(state)?.activity).toMatchObject({
			toolCalls: 1,
			tools: [{ tool: 'Send refund', calls: 1 }],
			failedToolCalls: 0,
		});
	});

	it('fails a parked run whose approval was cancelled without an answer', () => {
		const state = toTaskState(snapshot({ executions: [parked] }), context());
		expect(state.status).toBe('completed');
		expect(state.result?.isError).toBe(true);
	});

	it('stays working when a queued message waits for the next turn', () => {
		const done = execution({ status: 'success', timeline: [{ type: 'text', content: 'Done.' }] });
		expect(
			toTaskState(snapshot({ executions: [done] }), context({ queuedMessages: 1 })).status,
		).toBe('working');
	});

	it('answers with the reply to each message of a steered run', () => {
		const steered = execution({
			status: 'success',
			timeline: [
				{ type: 'text', content: 'Here is the Q3 summary.' },
				{ type: 'input' },
				{ type: 'text', content: 'PINEAPPLE revenue grew 4%.' },
			],
		});
		const state = toTaskState(snapshot({ executions: [steered] }), context());
		expect(resultBody(state)?.answer).toBe('Here is the Q3 summary.\n\nPINEAPPLE revenue grew 4%.');
		expect(resultBody(state)?.activity).toMatchObject({ replies: 2, toolCalls: 0 });
	});

	it('maps a stopped session to cancelled', () => {
		const stopped = execution({ status: 'cancelled' });
		expect(toTaskState(snapshot({ executions: [stopped] }), context()).status).toBe('cancelled');
	});

	it.each([
		['error', null, 'The agent failed'],
		['interrupted', null, 'interrupted'],
		['success', 'guardrail', null],
	] as const)('reports a %s run as a tool error', (status, finishReason, text) => {
		const ended = execution({ status, finishReason });
		const state = toTaskState(snapshot({ executions: [ended] }), context());
		if (text === null) {
			expect(state.result?.isError).toBeUndefined();
			return;
		}
		expect(state.status).toBe('completed');
		expect(state.result?.isError).toBe(true);
		expect(resultBody(state)?.error).toContain(text);
	});

	it('reports a resume that failed before its execution started', () => {
		const state = toTaskState(
			snapshot({ executions: [parked] }),
			context({
				answeredToolCallIds: new Set(['call-refund']),
				answeredAt: NOW - 1_000,
				failure: { at: NOW - 1_000, message: 'The resume failed.' },
			}),
		);
		expect(state.result?.isError).toBe(true);
		expect(resultBody(state)?.error).toBe('The resume failed.');
	});

	it('reports a run that failed before its execution started', () => {
		const state = toTaskState(
			null,
			context({ failure: { at: NOW - 1_000, message: 'The session is busy.' } }),
		);
		expect(resultBody(state)?.error).toBe('The session is busy.');
	});

	it('prefers the status in the database over a recorded failure of a finished run', () => {
		const stopped = execution({ status: 'cancelled', updatedAt: NOW - 5_000 });
		const state = toTaskState(
			snapshot({ executions: [stopped] }),
			context({ failure: { at: NOW - 1_000, message: 'The agent run was stopped.' } }),
		);
		expect(state.status).toBe('cancelled');
	});
});
