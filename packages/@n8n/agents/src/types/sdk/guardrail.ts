import type { TokenUsage } from './agent';

export type GuardrailType = 'pii' | 'prompt-injection' | 'moderation' | 'custom';
export type GuardrailStrategy = 'block' | 'redact' | 'warn';
/** Re-exported so the detection vocabulary has one definition (see `@n8n/utils`). */
export type { PiiDetectionType } from '@n8n/utils/redaction/pii-patterns';

export interface BuiltGuardrail {
	readonly name: string;
	readonly guardType: 'pii' | 'prompt-injection' | 'moderation' | 'custom';
	readonly strategy: 'block' | 'redact' | 'warn';
	/** @internal */ readonly _config: Record<string, unknown>;
}

export type GuardrailDecision =
	| { action: 'allow' }
	| { action: 'stop'; code: string }
	| { action: 'redact'; code: string; value: unknown };

/**
 * A model-call hook can allow, stop, or redact: a before-stage redact
 * rewrites the last user message the model receives; an after-stage redact
 * rewrites the model output the user sees.
 */
export type GuardrailModelCallDecision =
	| { action: 'allow' }
	| { action: 'stop'; code: string }
	| { action: 'redact'; code: string; value: unknown };

export type GuardrailStop = { code: string };
export type GuardrailModelCallSource = 'turn' | 'title' | 'memory';

export interface GuardrailModelCallContext {
	/** New id for every attempt, including an empty-turn retry. */
	callId: string;
	agentId?: string;
	threadId?: string;
	model: string;
	source: GuardrailModelCallSource;
	/**
	 * The content the check reads: the last user message for a before-model
	 * hook, the model output text for an after-model hook. A before-stage
	 * redact rewrites this value in place, so the model receives the redacted
	 * text.
	 */
	input: unknown;
}

export interface GuardrailToolCallContext {
	toolCallId: string;
	toolName: string;
	input: unknown;
	runId: string;
	agentId?: string;
	threadId?: string;
}

/**
 * Hooks around model and tool calls. A tool-call hook returns `undefined` or
 * `allow` to continue, `stop` to refuse the call, or `redact` to continue
 * with the rewritten value: a before-stage redact rewrites the tool input,
 * an after-stage redact rewrites the tool result. A model-call hook can
 * allow, stop, or redact: a before-stage redact rewrites the user message,
 * an after-stage redact rewrites the model output.
 */
export interface ModelGuardrail {
	/**
	 * Set when `before` reads the user message. The loop runs these hooks
	 * once for that message. A later step or an empty-turn retry reuses the
	 * result. A hook that only checks spend leaves this unset, so it still
	 * runs before every model call.
	 */
	checksInput?: boolean;
	/**
	 * Set when `after` can stop the turn or rewrite the model output.
	 * The runner buffers the stream only for these hooks. A hook that
	 * only records spend leaves this unset, so the reply keeps streaming.
	 */
	checksOutput?: boolean;
	before?(ctx: GuardrailModelCallContext): Promise<GuardrailModelCallDecision | undefined>;
	after?(
		ctx: GuardrailModelCallContext,
		usage: TokenUsage | undefined,
	): Promise<GuardrailModelCallDecision | undefined>;
	beforeTool?(ctx: GuardrailToolCallContext): Promise<GuardrailDecision | undefined>;
	afterTool?(
		ctx: GuardrailToolCallContext,
		result: unknown,
	): Promise<GuardrailDecision> | Promise<void>;
}

/**
 * What an after-stage tool check decided: stop the call, or continue with the
 * redacted result.
 */
export type GuardrailToolCallOutcome = { stop: GuardrailStop } | { redacted: unknown };

/**
 * What an after-stage model check decided: stop the turn, or continue with
 * the redacted output.
 */
export type GuardrailModelCallOutcome = { stop: GuardrailStop } | { redacted: unknown };

/** Host-supplied on `ExecutionOptions`. The SDK never looks up settings. */
export interface GuardrailsOptions {
	hooks: ModelGuardrail[];
	agentId?: string;
	threadId?: string;
	onNotice?: (notice: GuardrailNotice) => void;
}

export type GuardrailNotice = {
	code: string;
	agentId?: string;
	/**
	 * Marks a non-blocking outcome so the session timeline can show it later.
	 * `approval-failed` means the review request did not reach a reviewer.
	 */
	outcome?: 'redact' | 'approval' | 'approval-failed';
	/** Host-defined cause of an `approval-failed` outcome. */
	reason?: string;
};
