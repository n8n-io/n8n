import type {
	GuardrailDecision,
	GuardrailModelCallContext,
	GuardrailToolCallContext,
	ModelGuardrail,
	TokenUsage,
} from '../../../types';
import { createBudgetGuardrail } from '../budget-guardrail';
import { GuardrailRunner } from '../guardrail-runner';
import { spendLedger } from './spend-ledger';

const allow: GuardrailDecision = { action: 'allow' };
const stop = (code: string): GuardrailDecision => ({ action: 'stop', code });

function makeHook(overrides: Partial<ModelGuardrail> = {}) {
	return {
		before: vi.fn<NonNullable<ModelGuardrail['before']>>().mockResolvedValue({ action: 'allow' }),
		after: vi.fn<NonNullable<ModelGuardrail['after']>>().mockResolvedValue(undefined),
		beforeTool: vi.fn<NonNullable<ModelGuardrail['beforeTool']>>().mockResolvedValue(allow),
		afterTool: vi.fn<NonNullable<ModelGuardrail['afterTool']>>().mockResolvedValue(undefined),
		...overrides,
	};
}

function runnerFor(hooks: ModelGuardrail[]): GuardrailRunner {
	const runner = GuardrailRunner.from({ hooks, agentId: 'agent-1', threadId: 'thread-1' });
	if (!runner) throw new Error('expected a runner');
	return runner;
}

const modelCtx: GuardrailModelCallContext = {
	callId: 'call-1',
	model: 'openai/gpt-4o-mini',
	source: 'turn',
	input: 'hello',
};

const toolCtx: GuardrailToolCallContext = {
	toolCallId: 'tc-1',
	toolName: 'echo',
	input: { v: 'x' },
	runId: 'run-1',
};

describe('GuardrailRunner', () => {
	describe('from()', () => {
		it('returns undefined without options', () => {
			expect(GuardrailRunner.from(undefined)).toBeUndefined();
		});

		it('returns undefined for an empty hook list', () => {
			expect(GuardrailRunner.from({ hooks: [] })).toBeUndefined();
		});

		it('returns a runner when at least one hook is present', () => {
			expect(GuardrailRunner.from({ hooks: [makeHook()] })).toBeInstanceOf(GuardrailRunner);
		});
	});

	describe('hasAfterModelHooks', () => {
		it('is true when a hook can stop or redact the model output', () => {
			const runner = runnerFor([makeHook({ checksOutput: true })]);
			expect(runner.hasAfterModelHooks).toBe(true);
		});

		it('is false when after only records spend', () => {
			const runner = runnerFor([
				createBudgetGuardrail({
					ledger: spendLedger(),
					sessionId: 'session-1',
					sessionCostCapUsd: 1,
				}),
			]);
			expect(runner.hasAfterModelHooks).toBe(false);
		});

		it('is false when no hook checks the model output', () => {
			const runner = runnerFor([{ before: vi.fn(), after: vi.fn() }]);
			expect(runner.hasAfterModelHooks).toBe(false);
		});
	});

	describe('hasBeforeModelHooks', () => {
		it('is true when a hook checks the model input', () => {
			expect(runnerFor([makeHook({ checksInput: true })]).hasBeforeModelHooks).toBe(true);
		});

		it('is false for a budget guardrail', () => {
			const runner = runnerFor([
				createBudgetGuardrail({
					ledger: spendLedger(),
					sessionId: 'session-1',
					sessionCostCapUsd: 1,
				}),
			]);

			expect(runner.hasBeforeModelHooks).toBe(false);
		});
	});

	describe('modelCallContext()', () => {
		it('mints a distinct callId for every call', () => {
			const runner = runnerFor([makeHook()]);

			const first = runner.modelCallContext('turn', 'openai/gpt-4o-mini', 'hello');
			const second = runner.modelCallContext('turn', 'openai/gpt-4o-mini', 'hello');

			expect(first.callId).toEqual(expect.any(String));
			expect(first.callId).not.toBe(second.callId);
		});

		it('copies ids, model, source and input', () => {
			const runner = runnerFor([makeHook()]);

			const ctx = runner.modelCallContext('turn', 'openai/gpt-4o-mini', 'hello');

			expect(ctx).toMatchObject({
				agentId: 'agent-1',
				threadId: 'thread-1',
				model: 'openai/gpt-4o-mini',
				source: 'turn',
				input: 'hello',
			});
		});
	});

	describe('toolCallContext()', () => {
		it('copies the call fields and the ids', () => {
			const runner = runnerFor([makeHook()]);

			const ctx = runner.toolCallContext(toolCtx);

			expect(ctx).toEqual({ ...toolCtx, agentId: 'agent-1', threadId: 'thread-1' });
		});
	});

	describe('before()', () => {
		it('returns the first stop and does not call later hooks', async () => {
			const first = makeHook();
			const second = makeHook({ before: vi.fn().mockResolvedValue(stop('a')) });
			const third = makeHook({ before: vi.fn().mockResolvedValue(stop('b')) });

			const result = await runnerFor([first, second, third]).before(modelCtx);

			expect(result).toEqual({ code: 'a' });
			expect(first.before).toHaveBeenCalledWith(modelCtx);
			expect(second.before).toHaveBeenCalledWith(modelCtx);
			expect(third.before).not.toHaveBeenCalled();
		});

		it('skips hooks without before and returns undefined when all allow', async () => {
			const noBefore: ModelGuardrail = { after: vi.fn() };
			const allowing = makeHook();
			const silent = makeHook({ before: vi.fn().mockResolvedValue(undefined) });

			const result = await runnerFor([noBefore, allowing, silent]).before(modelCtx);

			expect(result).toBeUndefined();
			expect(allowing.before).toHaveBeenCalledTimes(1);
			expect(silent.before).toHaveBeenCalledTimes(1);
		});

		it('skips a content check that already ran and still runs a spend check', async () => {
			const content = makeHook({ checksInput: true });
			const spend = makeHook();
			const ctx = { ...modelCtx };

			const result = await runnerFor([content, spend]).before(ctx, { contentChecked: true });

			expect(result).toBeUndefined();
			expect(content.before).not.toHaveBeenCalled();
			expect(spend.before).toHaveBeenCalledWith(ctx);
		});

		it('threads a before-stage redact into the context and later hooks', async () => {
			const redact = makeHook({
				before: vi
					.fn<NonNullable<ModelGuardrail['before']>>()
					.mockResolvedValue({ action: 'redact', code: 'guardrail.redact', value: 'redacted' }),
			});
			const later = makeHook();

			const ctx = { ...modelCtx };
			const result = await runnerFor([redact, later]).before(ctx);

			expect(result).toBeUndefined();
			expect(ctx.input).toBe('redacted');
			expect(later.before).toHaveBeenCalledWith(ctx);
			expect(vi.mocked(later.before).mock.calls[0]?.[0].input).toBe('redacted');
		});
	});

	describe('after()', () => {
		it('calls every hook with the same ctx and usage', async () => {
			const usage: TokenUsage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
			const first = makeHook();
			const noAfter: ModelGuardrail = { before: vi.fn() };
			const second = makeHook();

			const result = await runnerFor([first, noAfter, second]).after(modelCtx, usage);

			expect(first.after).toHaveBeenCalledWith(modelCtx, usage);
			expect(second.after).toHaveBeenCalledWith(modelCtx, usage);
			expect(result).toBeUndefined();
		});

		it('returns the first stop and does not call later hooks', async () => {
			const first = makeHook();
			const second = makeHook({ after: vi.fn().mockResolvedValue(stop('after.a')) });
			const third = makeHook({ after: vi.fn().mockResolvedValue(stop('after.b')) });
			const usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

			const result = await runnerFor([first, second, third]).after(modelCtx, usage);

			expect(result).toEqual({ stop: { code: 'after.a' } });
			expect(third.after).not.toHaveBeenCalled();
		});

		it('threads an after-stage redact into the context and later hooks', async () => {
			const seen: unknown[] = [];
			const first = makeHook({
				after: vi.fn<NonNullable<ModelGuardrail['after']>>().mockImplementation(async (ctx) => {
					seen.push(ctx.input);
					return { action: 'redact', code: 'guardrail.pii', value: 'masked email' };
				}),
			});
			const second = makeHook({
				after: vi.fn<NonNullable<ModelGuardrail['after']>>().mockImplementation(async (ctx) => {
					seen.push(ctx.input);
					return {
						action: 'redact',
						code: 'guardrail.secretKeys',
						value: `${String(ctx.input)} and key`,
					};
				}),
			});
			const usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
			const ctx = { ...modelCtx };

			const result = await runnerFor([first, second]).after(ctx, usage);

			expect(seen).toEqual(['hello', 'masked email']);
			expect(result).toEqual({ redacted: 'masked email and key' });
			expect(ctx.input).toBe('masked email and key');
		});
	});

	describe('beforeTool()', () => {
		it('returns the first stop and does not call later hooks', async () => {
			const first = makeHook();
			const second = makeHook({ beforeTool: vi.fn().mockResolvedValue(stop('tool.a')) });
			const third = makeHook({ beforeTool: vi.fn().mockResolvedValue(stop('tool.b')) });

			const result = await runnerFor([first, second, third]).beforeTool(toolCtx);

			expect(result).toEqual({ code: 'tool.a' });
			expect(first.beforeTool).toHaveBeenCalledWith(toolCtx);
			expect(third.beforeTool).not.toHaveBeenCalled();
		});

		it('skips hooks without beforeTool and returns undefined when all allow', async () => {
			const noBeforeTool: ModelGuardrail = { afterTool: vi.fn() };
			const allowing = makeHook();

			const result = await runnerFor([noBeforeTool, allowing]).beforeTool(toolCtx);

			expect(result).toBeUndefined();
			expect(allowing.beforeTool).toHaveBeenCalledTimes(1);
		});
	});

	describe('afterTool()', () => {
		it('calls every hook with the same ctx and result', async () => {
			const first = makeHook();
			const noAfterTool: ModelGuardrail = { beforeTool: vi.fn() };
			const second = makeHook();
			const result = { echoed: 'x' };

			await runnerFor([first, noAfterTool, second]).afterTool(toolCtx, result);

			expect(first.afterTool).toHaveBeenCalledWith(toolCtx, result);
			expect(second.afterTool).toHaveBeenCalledWith(toolCtx, result);
		});

		it('returns the first stop and does not call later hooks', async () => {
			const first = makeHook();
			const second = makeHook({ afterTool: vi.fn().mockResolvedValue(stop('tool.a')) });
			const third = makeHook({ afterTool: vi.fn().mockResolvedValue(stop('tool.b')) });

			const result = await runnerFor([first, second, third]).afterTool(toolCtx, {});

			expect(result).toEqual({ stop: { code: 'tool.a' } });
			expect(first.afterTool).toHaveBeenCalledWith(toolCtx, {});
			expect(third.afterTool).not.toHaveBeenCalled();
		});

		it('returns undefined when hooks only observe', async () => {
			const observing = makeHook();
			const voidHook: ModelGuardrail = { afterTool: vi.fn().mockResolvedValue(undefined) };

			const result = await runnerFor([observing, voidHook]).afterTool(toolCtx, {});

			expect(result).toBeUndefined();
		});

		it('threads a before-stage redact into the context and later hooks', async () => {
			const redact = makeHook({
				beforeTool: vi.fn<NonNullable<ModelGuardrail['beforeTool']>>().mockResolvedValue({
					action: 'redact',
					code: 'guardrail.redact',
					value: { rewritten: true },
				}),
			});
			const later = makeHook();

			const ctx = { ...toolCtx };
			const result = await runnerFor([redact, later]).beforeTool(ctx);

			expect(result).toBeUndefined();
			expect(ctx.input).toEqual({ rewritten: true });
			expect(later.beforeTool).toHaveBeenCalledWith(ctx);
			// The rewritten input was visible to the later hook at call time.
			expect(vi.mocked(later.beforeTool).mock.calls[0]?.[0].input).toEqual({ rewritten: true });
		});

		it('stops even when a later hook would redact', async () => {
			const first = makeHook();
			const stopper = makeHook({ beforeTool: vi.fn().mockResolvedValue(stop('tool.a')) });
			const redacts = makeHook({
				beforeTool: vi.fn<NonNullable<ModelGuardrail['beforeTool']>>().mockResolvedValue({
					action: 'redact',
					code: 'guardrail.redact',
					value: { rewritten: true },
				}),
			});

			const ctx = { ...toolCtx };
			const result = await runnerFor([first, stopper, redacts]).beforeTool(ctx);

			expect(result).toEqual({ code: 'tool.a' });
			expect(ctx.input).toBe(toolCtx.input);
			expect(redacts.beforeTool).not.toHaveBeenCalled();
		});

		it('returns the redacted result and lets later hooks see it', async () => {
			const redact = makeHook({
				afterTool: vi.fn<NonNullable<ModelGuardrail['afterTool']>>().mockResolvedValue({
					action: 'redact',
					code: 'guardrail.redact',
					value: { clean: true },
				}),
			});
			const later = makeHook();

			const result = await runnerFor([redact, later]).afterTool(toolCtx, { dirty: true });

			expect(result).toEqual({ redacted: { clean: true } });
			expect(later.afterTool).toHaveBeenCalledWith(toolCtx, { clean: true });
		});
	});
});
