import type {
	GuardrailModelCallContext,
	GuardrailModelCallOutcome,
	GuardrailModelCallSource,
	GuardrailStop,
	GuardrailToolCallContext,
	GuardrailToolCallOutcome,
	GuardrailsOptions,
	ModelGuardrail,
	TokenUsage,
} from '../../types';

type GuardrailIds = Pick<GuardrailsOptions, 'agentId' | 'threadId'>;

/**
 * Calls the host-supplied guardrail hooks around model and tool calls. Hooks
 * run in list order, one at a time. The first `stop` wins. The runner holds
 * no per-run state; each call site asks it fresh.
 */
export class GuardrailRunner {
	private constructor(
		private readonly hooks: ModelGuardrail[],
		private readonly ids: GuardrailIds,
	) {}

	/** `undefined` when there is nothing to run, so call sites can skip all work. */
	static from(options: GuardrailsOptions | undefined): GuardrailRunner | undefined {
		if (!options || options.hooks.length === 0) return undefined;
		return new GuardrailRunner(options.hooks, {
			agentId: options.agentId,
			threadId: options.threadId,
		});
	}

	/** True when any hook can stop or redact the model output, so the caller buffers the stream. */
	get hasAfterModelHooks(): boolean {
		return this.hooks.some((hook) => hook.after !== undefined);
	}

	modelCallContext(
		source: GuardrailModelCallSource,
		model: string,
		input: unknown,
	): GuardrailModelCallContext {
		return { callId: crypto.randomUUID(), ...this.ids, model, source, input };
	}

	toolCallContext(call: {
		toolCallId: string;
		toolName: string;
		input: unknown;
		runId: string;
	}): GuardrailToolCallContext {
		return { ...call, ...this.ids };
	}

	async before(ctx: GuardrailModelCallContext): Promise<GuardrailStop | undefined> {
		for (const hook of this.hooks) {
			const decision = await hook.before?.(ctx);
			if (decision?.action === 'stop') return { code: decision.code };
			// A redact rewrites the input the model receives; later hooks see
			// the rewritten value.
			if (decision?.action === 'redact') ctx.input = decision.value;
		}
		return undefined;
	}

	async after(
		ctx: GuardrailModelCallContext,
		usage: TokenUsage | undefined,
	): Promise<GuardrailModelCallOutcome | undefined> {
		let result = ctx.input;
		let redacted = false;
		for (const hook of this.hooks) {
			const decision = await hook.after?.(ctx, usage);
			if (decision?.action === 'stop') return { stop: { code: decision.code } };
			// A redact rewrites the output the user receives.
			if (decision?.action === 'redact') {
				result = decision.value;
				redacted = true;
			}
		}
		return redacted ? { redacted: result } : undefined;
	}

	async beforeTool(ctx: GuardrailToolCallContext): Promise<GuardrailStop | undefined> {
		for (const hook of this.hooks) {
			const decision = await hook.beforeTool?.(ctx);
			if (decision?.action === 'stop') return { code: decision.code };
			// A redact rewrites the input the tool receives; later hooks see
			// the rewritten value.
			if (decision?.action === 'redact') ctx.input = decision.value;
		}
		return undefined;
	}

	async afterTool(
		ctx: GuardrailToolCallContext,
		result: unknown,
	): Promise<GuardrailToolCallOutcome | undefined> {
		let redacted = false;
		for (const hook of this.hooks) {
			const decision = await hook.afterTool?.(ctx, result);
			if (decision?.action === 'stop') return { stop: { code: decision.code } };
			// A redact rewrites the result the model receives
			if (decision?.action === 'redact') {
				result = decision.value;
				redacted = true;
			}
		}
		return redacted ? { redacted: result } : undefined;
	}
}
