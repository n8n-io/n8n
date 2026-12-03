import { builtTelemetry, fakeSpan, fakeTracer } from './support/fake-tracer';
import type { AgentDbMessage } from '../../types/sdk/message';
import type { AgentRuntimeConfig } from '../loop/agent-runtime';
import { loadReplayedMessages, MemoryOrchestrator } from '../memory/memory-orchestrator';
import { InMemoryMemory } from '../memory/memory-store';
import { runObservationLogObserver } from '../memory/observation-log-observer';
import { AgentMessageList } from '../model/message-list';
import { BackgroundTaskTracker } from '../state/background-task-tracker';
import { AgentEventBus } from '../state/event-bus';
import { RuntimeTelemetry } from '../telemetry/runtime-telemetry';

const THREAD_ID = 'thread-1';
const RESOURCE_ID = 'user-1';

function message(id: string, text: string, createdAt: Date): AgentDbMessage {
	return { id, createdAt, role: 'user', content: [{ type: 'text', text }] };
}

async function seedThread(store: InMemoryMemory, messages: AgentDbMessage[]): Promise<void> {
	await store.saveThread({ id: THREAD_ID, resourceId: RESOURCE_ID });
	await store.saveMessages({ threadId: THREAD_ID, resourceId: RESOURCE_ID, messages });
}

function buildOrchestrator(store: InMemoryMemory): MemoryOrchestrator {
	// loadHistoryMessages only reads config.memory + config.observationalMemory;
	// the tracker/event-bus are unused on this path.
	const config = {
		memory: store,
		observationalMemory: {},
	} as unknown as AgentRuntimeConfig;
	return new MemoryOrchestrator(
		config,
		new BackgroundTaskTracker(),
		new AgentEventBus(),
		new RuntimeTelemetry(config),
	);
}

describe('MemoryOrchestrator.loadHistoryMessages with observational memory', () => {
	const m1 = message('m1', 'first', new Date(2026, 4, 12, 14, 30));
	const m2 = message('m2', 'second', new Date(2026, 4, 12, 14, 31));
	const m3 = message('m3', 'third', new Date(2026, 4, 12, 14, 32));

	it('keeps full history on load and resume when observations are missing', async () => {
		const store = new InMemoryMemory();
		await seedThread(store, [m1, m2, m3]);
		// The cursor alone cannot replace missing observations.
		await store.setCursor({
			observationScopeId: THREAD_ID,
			lastObservedMessageId: m3.id,
			lastObservedAt: m3.createdAt,
			updatedAt: m3.createdAt,
		});

		const loaded = await buildOrchestrator(store).loadHistoryMessages({
			threadId: THREAD_ID,
			resourceId: RESOURCE_ID,
		});

		expect(loaded.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
		const resumed = new AgentMessageList();
		resumed.addHistory([m1, m2, m3]);
		await buildOrchestrator(store).applyObservationMask(resumed, {
			threadId: THREAD_ID,
			resourceId: RESOURCE_ID,
		});
		expect(resumed.llmVisibleMessages().map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
	});

	it('keeps new messages after an empty batch advances beyond older observations', async () => {
		const store = new InMemoryMemory();
		const reviewed = message('reviewed', 'Thanks.', new Date('2099-01-01T00:00:00Z'));
		await seedThread(store, [reviewed]);
		await store.appendObservationLogEntries([
			{
				observationScopeId: THREAD_ID,
				marker: 'critical',
				text: 'Deployment requires approval.',
				createdAt: new Date('2098-01-01T00:00:00Z'),
			},
		]);
		expect(
			await runObservationLogObserver({
				memory: store,
				observationScopeId: THREAD_ID,
				observationLogTailLimit: 20,
				tokenCounter: () => 10,
				observe: async () => await Promise.resolve('NO_OBSERVATIONS'),
			}),
		).toMatchObject({ observationsWritten: 0, cursorAdvanced: true });
		const persistence = { threadId: THREAD_ID, resourceId: RESOURCE_ID };
		const list = new AgentMessageList();
		await buildOrchestrator(store).loadInto(list, { persistence });
		// No resume point yet, and the thread is too small to be worth resuming.
		expect(list.messages().map(({ id }) => id)).toEqual(['reviewed']);
		const newMessage = message('new', 'A new request.', new Date('2099-01-01T00:00:01Z'));

		const resumed = new AgentMessageList();
		resumed.addHistory([reviewed, newMessage]);
		await buildOrchestrator(store).applyObservationMask(resumed, persistence);
		// Without a resume point, a restored run keeps the same full view.
		expect(resumed.llmVisibleMessages().map(({ id }) => id)).toEqual(['reviewed', newMessage.id]);
	});

	it('replays full history when a cursor exists but no resume point', async () => {
		const store = new InMemoryMemory();
		await seedThread(store, [m1, m2, m3]);
		await store.setCursor({
			observationScopeId: THREAD_ID,
			lastObservedMessageId: m1.id,
			lastObservedAt: m1.createdAt,
			updatedAt: m1.createdAt,
		});

		const loaded = await buildOrchestrator(store).loadHistoryMessages({
			threadId: THREAD_ID,
			resourceId: RESOURCE_ID,
		});

		expect(loaded.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
	});

	it('loads only messages after the resume point', async () => {
		const store = new InMemoryMemory();
		await seedThread(store, [m1, m2, m3]);
		await store.setCursor({
			observationScopeId: THREAD_ID,
			lastObservedMessageId: m1.id,
			lastObservedAt: m1.createdAt,
			updatedAt: m1.createdAt,
		});
		await store.appendObservationLogEntries([
			{
				observationScopeId: THREAD_ID,
				marker: 'critical',
				text: 'User context captured.',
				parentId: null,
				createdAt: m1.createdAt,
			},
		]);
		await store.saveResumeState({
			observationScopeId: THREAD_ID,
			resumeFrom: { lastObservedMessageId: m1.id, lastObservedAt: m1.createdAt },
			resumeNotes: 'User context captured.',
			lastRequestTokens: null,
			lastModelId: null,
		});

		const loaded = await buildOrchestrator(store).loadHistoryMessages({
			threadId: THREAD_ID,
			resourceId: RESOURCE_ID,
		});

		expect(loaded.map((m) => m.id)).toEqual(['m2', 'm3']);
		const resumed = new AgentMessageList();
		resumed.addHistory([m1, m2, m3]);
		await buildOrchestrator(store).applyObservationMask(resumed, {
			threadId: THREAD_ID,
			resourceId: RESOURCE_ID,
		});
		expect(resumed.llmVisibleMessages().map((m) => m.id)).toEqual(['m2', 'm3']);

		const continuation = new AgentMessageList();
		continuation.addResponse([
			{
				id: m1.id,
				createdAt: m1.createdAt,
				role: 'assistant',
				content: [{ type: 'text', text: 'First response' }],
			},
		]);
		const orchestrator = buildOrchestrator(store);
		const options = { persistence: { threadId: THREAD_ID, resourceId: RESOURCE_ID } };
		const signal = new AbortController().signal;
		await orchestrator.refreshHistoryForContinuation(continuation, options, signal);
		expect(continuation.llmVisibleMessages().map(({ id }) => id)).toEqual(['m2', 'm3']);

		// A resume point ahead of the observation cursor is stale.
		await store.saveResumeState({
			observationScopeId: THREAD_ID,
			resumeFrom: { lastObservedMessageId: m3.id, lastObservedAt: m3.createdAt },
			resumeNotes: 'Stale notes.',
			lastRequestTokens: null,
			lastModelId: null,
		});
		await orchestrator.refreshHistoryForContinuation(continuation, options, signal);
		expect(continuation.llmVisibleMessages().map(({ id }) => id)).toEqual(['m1', 'm2', 'm3']);
	});

	it('keeps skills loaded before the resume point', async () => {
		const store = new InMemoryMemory();
		const loadSkill: AgentDbMessage = {
			id: m1.id,
			createdAt: m1.createdAt,
			role: 'assistant',
			content: [
				{
					type: 'tool-call',
					toolCallId: 'load-1',
					toolName: 'load_skill',
					input: { skillId: 'workflow-builder' },
					state: 'resolved',
					output: { type: 'content', value: [{ type: 'text', text: 'Skill body' }] },
				},
			],
		};
		await seedThread(store, [loadSkill, m2, m3]);
		await store.setCursor({
			observationScopeId: THREAD_ID,
			lastObservedMessageId: m1.id,
			lastObservedAt: m1.createdAt,
			updatedAt: m1.createdAt,
		});
		await store.appendObservationLogEntries([
			{
				observationScopeId: THREAD_ID,
				marker: 'critical',
				text: 'Builder skill loaded.',
				parentId: null,
				createdAt: m1.createdAt,
			},
		]);
		await store.saveResumeState({
			observationScopeId: THREAD_ID,
			resumeFrom: { lastObservedMessageId: m1.id, lastObservedAt: m1.createdAt },
			resumeNotes: 'Builder skill loaded.',
			lastRequestTokens: null,
			lastModelId: null,
		});

		const list = new AgentMessageList();
		await buildOrchestrator(store).loadInto(list, {
			persistence: { threadId: THREAD_ID, resourceId: RESOURCE_ID },
		});

		expect(list.messages().map(({ id }) => id)).toEqual(['m2', 'm3']);
		expect(list.loadedSkillIds()).toEqual(new Set(['workflow-builder']));
	});

	it('ignores a stale resume point that has no cursor behind it', async () => {
		const store = new InMemoryMemory();
		await seedThread(store, [m1, m2, m3]);
		// The log was reset, but the resume state still points at m2.
		await store.saveResumeState({
			observationScopeId: THREAD_ID,
			resumeFrom: { lastObservedMessageId: m2.id, lastObservedAt: m2.createdAt },
			resumeNotes: 'Old notes.',
			lastRequestTokens: null,
			lastModelId: null,
		});
		const persistence = { threadId: THREAD_ID, resourceId: RESOURCE_ID };

		const loaded = await buildOrchestrator(store).loadHistoryMessages(persistence);
		expect(loaded.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);

		const list = new AgentMessageList();
		await buildOrchestrator(store).loadInto(list, { persistence });
		expect(list.messages().map(({ id }) => id)).toEqual(['m1', 'm2', 'm3']);

		const resumed = new AgentMessageList();
		resumed.addHistory([m1, m2, m3]);
		await buildOrchestrator(store).applyObservationMask(resumed, persistence);
		expect(resumed.llmVisibleMessages().map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
	});

	it('ignores a resume point ahead of the cursor', async () => {
		const store = new InMemoryMemory();
		await seedThread(store, [m1, m2, m3]);
		await store.setCursor({
			observationScopeId: THREAD_ID,
			lastObservedMessageId: m1.id,
			lastObservedAt: m1.createdAt,
			updatedAt: m1.createdAt,
		});
		await store.saveResumeState({
			observationScopeId: THREAD_ID,
			resumeFrom: { lastObservedMessageId: m3.id, lastObservedAt: m3.createdAt },
			resumeNotes: 'Old notes.',
			lastRequestTokens: null,
			lastModelId: null,
		});

		const loaded = await buildOrchestrator(store).loadHistoryMessages({
			threadId: THREAD_ID,
			resourceId: RESOURCE_ID,
		});
		expect(loaded.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
	});

	it('loads full history when no cursor exists yet', async () => {
		const store = new InMemoryMemory();
		await seedThread(store, [m1, m2, m3]);

		const loaded = await buildOrchestrator(store).loadHistoryMessages({
			threadId: THREAD_ID,
			resourceId: RESOURCE_ID,
		});

		expect(loaded.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
	});
});

describe('MemoryOrchestrator.loadHistoryMessages telemetry', () => {
	it('opens a query_memory span with session/owner attributes and post-hoc ids', async () => {
		const store = new InMemoryMemory();
		const m1 = message('m1', 'first', new Date(2026, 4, 12, 14, 30));
		const m2 = message('m2', 'second', new Date(2026, 4, 12, 14, 31));
		await seedThread(store, [m1, m2]);

		const span = fakeSpan();
		const tracer = fakeTracer(span);
		const telemetry = builtTelemetry({ tracer });
		// buildOrchestrator()'s config has no `name`, and loadHistoryMessages
		// uses config.name for gen_ai.agent.name — build a named config directly
		// so that attribute is a real string, matching production (Agent.build()
		// always sets `name`).
		const config = {
			name: 'my-agent',
			memory: store,
			observationalMemory: {},
		} as unknown as AgentRuntimeConfig;
		const orchestrator = new MemoryOrchestrator(
			config,
			new BackgroundTaskTracker(),
			new AgentEventBus(),
			new RuntimeTelemetry(config),
		);

		const loaded = await orchestrator.loadHistoryMessages(
			{ threadId: THREAD_ID, resourceId: RESOURCE_ID },
			telemetry,
		);

		expect(loaded.map((m) => m.id)).toEqual(['m1', 'm2']);
		expect(tracer.startActiveSpan).toHaveBeenCalledTimes(1);
		const [name, options] = tracer.startActiveSpan.mock.calls[0];
		expect(name).toBe('query_memory');
		expect((options as { attributes: Record<string, unknown> }).attributes).toMatchObject({
			'gen_ai.operation.name': 'query_memory',
			'gen_ai.agent.name': 'my-agent',
			'gen_ai.memory.types': ['session'],
			'gen_ai.memory.owners': [RESOURCE_ID],
			'gen_ai.memory.store.types': ['in_memory'],
		});
		expect(span.setAttributes).toHaveBeenCalledWith(
			expect.objectContaining({
				'gen_ai.memory.ids': ['m1', 'm2'],
				'gen_ai.memory.operations': ['query_memory', 'query_memory'],
			}),
		);
	});

	it('does not call describe() on the memory backend when telemetry is undefined', async () => {
		// Regression guard: a third-party BuiltMemory implementation is not
		// required to implement describe() (it's only otherwise used for schema
		// persistence) — memory access must stay telemetry-free by default.
		const store = new InMemoryMemory();
		await seedThread(store, [message('m1', 'first', new Date(2026, 4, 12, 14, 30))]);
		const describeSpy = vi.spyOn(store, 'describe').mockImplementation(() => {
			throw new Error('Method not implemented.');
		});

		const loaded = await buildOrchestrator(store).loadHistoryMessages({
			threadId: THREAD_ID,
			resourceId: RESOURCE_ID,
		});

		expect(loaded.map((m) => m.id)).toEqual(['m1']);
		expect(describeSpy).not.toHaveBeenCalled();
	});
});

describe('loadReplayedMessages', () => {
	const m1 = message('m1', 'first', new Date(2026, 4, 12, 14, 30));
	const m2 = message('m2', 'second', new Date(2026, 4, 12, 14, 31));
	const m3 = message('m3', 'third', new Date(2026, 4, 12, 14, 32));

	async function seedObservedThread(): Promise<InMemoryMemory> {
		const store = new InMemoryMemory();
		await seedThread(store, [m1, m2, m3]);
		await store.appendObservationLogEntries([
			{
				observationScopeId: THREAD_ID,
				marker: 'critical',
				text: 'The user said first.',
				parentId: null,
				createdAt: m1.createdAt,
			},
		]);
		await store.setCursor({
			observationScopeId: THREAD_ID,
			lastObservedMessageId: m1.id,
			lastObservedAt: m1.createdAt,
			updatedAt: m1.createdAt,
		});
		await store.saveResumeState({
			observationScopeId: THREAD_ID,
			resumeFrom: { lastObservedMessageId: m1.id, lastObservedAt: m1.createdAt },
			resumeNotes: 'The user said first.',
			lastRequestTokens: null,
			lastModelId: null,
		});
		return store;
	}

	it('returns the messages after the resume point with observational memory', async () => {
		const store = await seedObservedThread();

		const loaded = await loadReplayedMessages(
			store,
			{ threadId: THREAD_ID, resourceId: RESOURCE_ID },
			{ observationalMemory: true },
		);

		expect(loaded.map((m) => m.id)).toEqual(['m2', 'm3']);
	});

	it('returns the full history without observational memory', async () => {
		const store = await seedObservedThread();

		const loaded = await loadReplayedMessages(
			store,
			{ threadId: THREAD_ID, resourceId: RESOURCE_ID },
			{ observationalMemory: false },
		);

		expect(loaded.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
	});
});

describe('MemoryOrchestrator.loadInto with abandoned suspensions', () => {
	const pendingSetup: AgentDbMessage = {
		id: 'm2',
		createdAt: new Date(2026, 4, 12, 14, 31),
		role: 'assistant',
		content: [
			{
				type: 'tool-call',
				toolCallId: 'tc1',
				toolName: 'setup_workflow',
				input: {},
				state: 'pending',
				suspension: { message: 'Configure credentials for your workflow' },
			},
		],
	};

	async function seedAbandonedSuspension(): Promise<InMemoryMemory> {
		const store = new InMemoryMemory();
		await seedThread(store, [
			message('m1', 'Build a Telegram workflow.', new Date(2026, 4, 12, 14, 30)),
			pendingSetup,
		]);
		return store;
	}

	async function storedToolCallState(store: InMemoryMemory): Promise<unknown> {
		const [stored] = await store.getMessages(THREAD_ID, { limit: 1 });
		return stored && 'content' in stored ? stored.content[0] : undefined;
	}

	it('writes back the settled tool call when the host ends suspensions before fresh runs', async () => {
		const store = await seedAbandonedSuspension();
		const saveMessages = vi.spyOn(store, 'saveMessages');
		const list = new AgentMessageList();

		await buildOrchestrator(store).loadInto(list, {
			persistence: {
				threadId: THREAD_ID,
				resourceId: RESOURCE_ID,
				hostMetadata: { executionId: 'exec-2' },
				persistSettledSuspensions: true,
			},
		});

		// The settled message belongs to an earlier run, so it must not link to this one.
		expect(saveMessages).toHaveBeenCalledWith(
			expect.objectContaining({ messages: [expect.objectContaining({ id: 'm2' })] }),
		);
		const saved = saveMessages.mock.calls[0]?.[0] as { hostMetadata?: unknown } | undefined;
		expect(saved?.hostMetadata).toBeUndefined();
		expect(await storedToolCallState(store)).toMatchObject({
			toolCallId: 'tc1',
			state: 'rejected',
			error: expect.stringContaining('Configure credentials for your workflow'),
		});
		const observed = await runObservationLogObserver({
			memory: store,
			observationScopeId: THREAD_ID,
			observationLogTailLimit: 20,
			tokenCounter: () => 10,
			now: new Date(2026, 4, 12, 14, 40),
			observe: async () => '* IMPORTANT (14:40) Progress noted.',
		});
		expect(observed).toMatchObject({ status: 'ran', cursorAdvanced: true });
	});

	it('shows a background action as pending and leaves its stored call available for resume', async () => {
		const store = await seedAbandonedSuspension();
		const list = new AgentMessageList();

		await buildOrchestrator(store).loadInto(list, {
			pendingBackgroundToolCallIds: ['tc1'],
			persistence: {
				threadId: THREAD_ID,
				resourceId: RESOURCE_ID,
				persistSettledSuspensions: true,
			},
		});

		expect(list.messages()).toContainEqual(
			expect.objectContaining({
				id: 'm2',
				content: [
					expect.objectContaining({
						state: 'resolved',
						output: expect.objectContaining({ status: 'pending_background_action' }),
					}),
				],
			}),
		);
		expect(await storedToolCallState(store)).toMatchObject({ state: 'pending', toolCallId: 'tc1' });
	});

	it('writes back an abandoned call alongside a live background call', async () => {
		const store = new InMemoryMemory();
		const [call] = pendingSetup.content;
		if (call.type !== 'tool-call') throw new Error('Expected a pending tool call');
		await seedThread(store, [
			{
				...pendingSetup,
				content: [call, { ...call, toolCallId: 'abandoned' }],
			},
		]);
		const list = new AgentMessageList();
		await buildOrchestrator(store).loadInto(list, {
			pendingBackgroundToolCallIds: ['tc1'],
			persistence: {
				threadId: THREAD_ID,
				resourceId: RESOURCE_ID,
				persistSettledSuspensions: true,
			},
		});

		const [stored] = await store.getMessages(THREAD_ID, { limit: 1 });
		expect(stored).toMatchObject({
			content: [
				{ toolCallId: 'tc1', state: 'pending' },
				{ toolCallId: 'abandoned', state: 'rejected' },
			],
		});
		expect(list.messages().at(-1)).toMatchObject({
			content: [
				{ toolCallId: 'tc1', state: 'resolved', output: { status: 'pending_background_action' } },
				{ toolCallId: 'abandoned', state: 'rejected' },
			],
		});
	});

	it('keeps the stored tool call pending without the host guarantee', async () => {
		const store = await seedAbandonedSuspension();
		const list = new AgentMessageList();

		await buildOrchestrator(store).loadInto(list, {
			persistence: { threadId: THREAD_ID, resourceId: RESOURCE_ID },
		});

		expect(await storedToolCallState(store)).toMatchObject({ state: 'pending' });
		expect(list.messages().at(-1)).toMatchObject({
			content: [expect.objectContaining({ state: 'rejected' })],
		});
	});
});
