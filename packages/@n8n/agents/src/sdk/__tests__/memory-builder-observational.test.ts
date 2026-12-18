import type { AgentRuntimeConfig } from '../../runtime/loop/agent-runtime';
import { InMemoryMemory } from '../../runtime/memory/memory-store';
import type { BuiltMemory, MemoryConfig } from '../../types';
import { Agent } from '../agent';
import {
	DEFAULT_OBSERVATION_LOG_LOCK_TTL_MS,
	DEFAULT_OBSERVATION_LOG_RENDER_TOKEN_BUDGET,
	Memory,
	resolveMemoryConfigDefaults,
	resolveObservationalMemoryConfig,
} from '../memory';

describe('Memory builder — observation log memory', () => {
	it('omits observationalMemory when not configured', () => {
		const config = new Memory().build();
		expect(config.observationalMemory).toBeUndefined();
		expect(config.observationLog).toBeUndefined();
	});

	it('configures observation-log memory', () => {
		const config = new Memory()
			.observationalMemory({
				observerThresholdTokens: 8_000,
				reflectorThresholdTokens: 24_000,
				renderTokenBudget: 8_000,
				observationLogTailLimit: 20,
				lockTtlMs: 30_000,
			})
			.build();

		expect(config.observationLog).toEqual({ renderTokenBudget: 8_000 });
		expect(config.observationalMemory).toMatchObject({
			observerThresholdTokens: 8_000,
			reflectorThresholdTokens: 24_000,
			observationLogTailLimit: 20,
			lockTtlMs: 30_000,
		});
	});

	it('allows observer callbacks to use SDK default thresholds', () => {
		const observe = async () => await Promise.resolve('');
		const config = new Memory()
			.observationalMemory({
				observe,
			})
			.build();

		expect(config.observationalMemory?.observe).toBe(observe);
		expect(config.observationalMemory?.observerThresholdTokens).toBeUndefined();
	});

	it('allows reflector callbacks to use SDK default thresholds', () => {
		const reflect = async () => await Promise.resolve('{"drop":[],"merge":[]}');
		const config = new Memory()
			.observationalMemory({
				reflect,
			})
			.build();

		expect(config.observationalMemory?.reflect).toBe(reflect);
		expect(config.observationalMemory?.reflectorThresholdTokens).toBeUndefined();
	});

	it('resolves observational memory defaults from the agent model', () => {
		const resolved = resolveObservationalMemoryConfig({}, { defaultModel: 'openai/gpt-4o-mini' });

		expect(resolved).toMatchObject({
			observerThresholdTokens: 50_000,
			renderTokenBudget: 67_500,
			observationLogTailLimit: 20,
			lockTtlMs: DEFAULT_OBSERVATION_LOG_LOCK_TTL_MS,
		});
		// The default window shares set the reflect threshold.
		expect(resolved.reflectorThresholdTokens).toBeUndefined();
		expect(resolved.midRunObservation).toBeUndefined();
		expect(typeof resolved.observe).toBe('function');
		expect(typeof resolved.reflect).toBe('function');
	});

	it('preserves observational memory overrides when resolving defaults', () => {
		const observe = async () => await Promise.resolve('');
		const reflect = async () => await Promise.resolve('{"drop":[],"merge":[]}');
		const resolved = resolveObservationalMemoryConfig(
			{
				observerThresholdTokens: 123,
				reflectorThresholdTokens: 456,
				renderTokenBudget: 789,
				observationLogTailLimit: 3,
				lockTtlMs: 1_000,
				midRunObservation: false,
				observe,
				reflect,
			},
			{ defaultModel: 'openai/gpt-4o-mini' },
		);

		expect(resolved).toMatchObject({
			observerThresholdTokens: 123,
			reflectorThresholdTokens: 456,
			renderTokenBudget: 789,
			observationLogTailLimit: 3,
			lockTtlMs: 1_000,
			midRunObservation: false,
		});
		expect(resolved.observe).toBe(observe);
		expect(resolved.reflect).toBe(reflect);
	});

	it('keeps a reflector threshold set without an observer threshold', () => {
		const resolved = resolveObservationalMemoryConfig(
			{ reflectorThresholdTokens: 456 },
			{ defaultModel: 'openai/gpt-4o-mini' },
		);

		expect(resolved.windowShares).toBeDefined();
		expect(resolved.reflectorThresholdTokens).toBe(456);
	});

	it('preserves explicit observation-log render budget when resolving defaults', () => {
		const resolved = resolveMemoryConfigDefaults(
			{
				memory: new InMemoryMemory(),
				observationLog: { renderTokenBudget: 123 },
				observationalMemory: {},
			} as MemoryConfig,
			{ defaultModel: 'openai/gpt-4o-mini' },
		);

		expect(resolved.observationLog).toEqual({ renderTokenBudget: 123 });
		expect(resolved.observationalMemory?.renderTokenBudget).toBe(123);
	});

	it('lets explicit observational render budget override observation-log render budget', () => {
		const resolved = resolveMemoryConfigDefaults(
			{
				memory: new InMemoryMemory(),
				observationLog: { renderTokenBudget: 123 },
				observationalMemory: { renderTokenBudget: 456 },
			} as MemoryConfig,
			{ defaultModel: 'openai/gpt-4o-mini' },
		);

		expect(resolved.observationLog).toEqual({ renderTokenBudget: 456 });
		expect(resolved.observationalMemory?.renderTokenBudget).toBe(456);
	});

	it('passes resolved observational memory config into the runtime', async () => {
		const memory = new Memory().storage(new InMemoryMemory()).observationalMemory();
		const agent = new Agent('a')
			.model('openai/gpt-4o-mini')
			.instructions('You are a test assistant.')
			.memory(memory);

		const runtimeConfig = await (
			agent as unknown as { build(): Promise<AgentRuntimeConfig> }
		).build();

		expect(runtimeConfig.observationLog).toEqual({
			renderTokenBudget: DEFAULT_OBSERVATION_LOG_RENDER_TOKEN_BUDGET,
		});
		expect(runtimeConfig.observationalMemory).toMatchObject({
			observerThresholdTokens: 50_000,
		});
		expect(runtimeConfig.observationalMemory?.midRunObservation).toBeUndefined();
		expect(typeof runtimeConfig.observationalMemory?.observe).toBe('function');
		expect(typeof runtimeConfig.observationalMemory?.reflect).toBe('function');
	});

	it('passes the memory clock into the runtime', async () => {
		const clock = () => new Date('2025-03-01T09:00:00.000Z');
		const agent = new Agent('a')
			.model('openai/gpt-4o-mini')
			.instructions('You are a test assistant.')
			.memory(new Memory().observationalMemory().clock(clock));

		const runtimeConfig = await (
			agent as unknown as { build(): Promise<AgentRuntimeConfig> }
		).build();

		expect(runtimeConfig.memoryClock).toBe(clock);
	});

	it('dates the default in-process storage with the memory clock', async () => {
		const pinned = new Date('2025-03-01T09:00:00.000Z');
		const { memory } = new Memory().clock(() => pinned).build();

		const thread = await memory.saveThread({ id: 'thread-1', resourceId: 'resource-1' });

		expect(thread.createdAt).toEqual(pinned);
	});

	it('passes midRunObservation through agent build', async () => {
		const memory = new Memory()
			.storage(new InMemoryMemory())
			.observationalMemory({ midRunObservation: false });
		const agent = new Agent('a')
			.model('openai/gpt-4o-mini')
			.instructions('You are a test assistant.')
			.memory(memory);

		const runtimeConfig = await (
			agent as unknown as { build(): Promise<AgentRuntimeConfig> }
		).build();

		expect(runtimeConfig.observationalMemory?.midRunObservation).toBe(false);
	});

	it.each(['minimal', 'non-atomic'])('rejects %s observation-log backends', (kind) => {
		const minimalBackend = {
			getThread: vi.fn().mockResolvedValue(null),
			saveThread: vi.fn().mockResolvedValue({}),
			deleteThread: vi.fn().mockResolvedValue(undefined),
			getMessages: vi.fn().mockResolvedValue([]),
			saveMessages: vi.fn().mockResolvedValue(undefined),
			deleteMessages: vi.fn().mockResolvedValue(undefined),
			describe: () => ({
				name: 'minimal',
				constructorName: 'MinimalMemory',
				connectionParams: null,
			}),
		} as unknown as BuiltMemory;

		let backend: BuiltMemory = minimalBackend;
		if (kind === 'non-atomic') {
			backend = Object.assign(new InMemoryMemory(), { commitObservationLogBatch: undefined });
		}
		expect(() => new Memory().storage(backend).observationalMemory().build()).toThrow(
			/BuiltObservationLogStore/,
		);
	});

	it.each(['getResumeState', 'saveResumeState', 'getCursor', 'getMessagesForObservationScope'])(
		'rejects an observation-log backend without %s',
		(method) => {
			const backend = Object.assign(new InMemoryMemory(), { [method]: undefined });
			expect(() => new Memory().storage(backend).observationalMemory().build()).toThrow(
				/BuiltObservationResumeStore/,
			);
		},
	);

	describe('agent.snapshot.hasObservationalMemory', () => {
		it('is false when no memory is configured', () => {
			const agent = new Agent('a').model('openai/gpt-4o-mini');
			expect(agent.snapshot.hasObservationalMemory).toBe(false);
		});

		it('is false when memory is configured without observational block', () => {
			const memory = new Memory();
			const agent = new Agent('a').model('openai/gpt-4o-mini').memory(memory);
			expect(agent.snapshot.hasObservationalMemory).toBe(false);
		});

		it('is true when observation-log memory is configured', () => {
			const memory = new Memory().observationalMemory();
			const agent = new Agent('a').model('openai/gpt-4o-mini').memory(memory);
			expect(agent.snapshot.hasObservationalMemory).toBe(true);
		});
	});
});
