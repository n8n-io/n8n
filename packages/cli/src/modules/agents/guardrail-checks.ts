import {
	createJailbreakCheckFn,
	createKeywordsCheckFn,
	createNSFWCheckFn,
	createPiiCheckFn,
	createSecretKeysCheckFn,
	createTopicalAlignmentCheckFn,
	createUrlsCheckFn,
	JAILBREAK_PROMPT,
	type CheckFn,
	type GuardrailModelRunner,
	type GuardrailResult,
	NSFW_SYSTEM_PROMPT,
	PIIEntity,
	redactMatches,
	TOPICAL_ALIGNMENT_SYSTEM_PROMPT,
} from '@n8n/ai-utilities/guardrails';
import { chargeModelSpend, type BudgetGuardrailOptions, type GuardrailDecision } from '@n8n/agents';
import {
	TOOL_GUARDRAIL_RESPONSES,
	type AgentModelGuardrailConfig,
	type AgentToolGuardrailConfig,
	type AgentToolGuardrailKind,
} from '@n8n/api-types';
import { generateText, type LanguageModel } from 'ai';

/**
 * Shared guardrail checks for saved agents. Tool hooks and model-call hooks
 * both use this module. A pattern kind checks locally. A model kind runs on
 * the agent's own model and charges its spend. A `block` response stops the
 * call with the code `guardrail.<kind>.<id>`. A `redact` response rewrites the
 * value and removes the matches. An `approval` response hands the flagged
 * content to the caller. The call then continues.
 */

/** The node's default trigger confidence for the model-based kinds. */
const DEFAULT_LLM_THRESHOLD = 0.7;

export type GuardrailSpend = {
	modelId: string;
	budget: BudgetGuardrailOptions;
	callId: string;
};

/** Adapts an AI SDK model to the model-agnostic LLM check seam. */
function toGuardrailModelRunner(
	model: LanguageModel,
	spend: GuardrailSpend | undefined,
): GuardrailModelRunner {
	return async (systemPrompt, input) => {
		const result = await generateText({ model, instructions: systemPrompt, prompt: input });
		if (spend) {
			await chargeModelSpend({
				modelId: spend.modelId,
				usage: result.usage,
				providerMetadata: result.finalStep.providerMetadata,
				callId: spend.callId,
				budget: spend.budget,
			});
		}
		return { text: result.text, ...(result.usage ? { usage: result.usage } : {}) };
	};
}

type ModelGuardrailKind = 'jailbreak' | 'nsfw' | 'topicalAlignment';

type PatternToolGuardrailConfig = Exclude<AgentToolGuardrailConfig, { kind: ModelGuardrailKind }>;

type ModelToolGuardrailConfig = Extract<AgentToolGuardrailConfig, { kind: ModelGuardrailKind }>;

/** The configured response, with the kind's default for configs saved before the field existed. */
export function responseOf<
	T extends { kind: AgentToolGuardrailKind; response?: 'block' | 'redact' | 'approval' },
>(guardrail: T): 'block' | 'redact' | 'approval' {
	return guardrail.response ?? TOOL_GUARDRAIL_RESPONSES[guardrail.kind].default;
}

function buildPatternCheck(guardrail: PatternToolGuardrailConfig): CheckFn | undefined {
	switch (guardrail.kind) {
		case 'keywords':
			return createKeywordsCheckFn({ keywords: guardrail.keywords });
		case 'pii': {
			const entities = guardrail.type === 'selected' ? guardrail.entities : undefined;
			if (entities === undefined) return createPiiCheckFn({});
			return createPiiCheckFn({ entities: entities as PIIEntity[] });
		}
		case 'secretKeys':
			return createSecretKeysCheckFn({ threshold: guardrail.permissiveness });
		case 'urls':
			return createUrlsCheckFn({
				allowedUrls: guardrail.allowedUrls ?? [],
				allowedSchemes: guardrail.allowedSchemes ?? ['https'],
				blockUserinfo: guardrail.blockUserinfo ?? true,
				allowSubdomains: guardrail.allowSubdomains ?? false,
			});
		default:
			return undefined;
	}
}

function buildModelCheck(
	guardrail: ModelToolGuardrailConfig,
	model: LanguageModel,
	spend: GuardrailSpend | undefined,
): CheckFn {
	const run = toGuardrailModelRunner(model, spend);
	const threshold = guardrail.threshold ?? DEFAULT_LLM_THRESHOLD;
	const prompt = guardrail.prompt?.trim();
	if (guardrail.kind === 'jailbreak') {
		return createJailbreakCheckFn({
			run,
			prompt: prompt || JAILBREAK_PROMPT,
			threshold,
		});
	}
	if (guardrail.kind === 'nsfw') {
		return createNSFWCheckFn({
			run,
			prompt: prompt || NSFW_SYSTEM_PROMPT,
			threshold,
		});
	}
	return createTopicalAlignmentCheckFn({
		run,
		prompt: prompt || TOPICAL_ALIGNMENT_SYSTEM_PROMPT,
		threshold,
	});
}

function checkedText(value: unknown): string {
	return JSON.stringify(value) ?? '';
}

/**
 * A check run. `failed` covers a reported failure and a throw. Serialization
 * lives inside the try so a circular or `BigInt` value fails the check
 * instead of escaping as an exception.
 */
type CheckOutcome = { failed: true } | { failed: false; result: GuardrailResult };

async function runCheck(check: CheckFn, value: unknown): Promise<CheckOutcome> {
	try {
		return { failed: false, result: await check(checkedText(value)) };
	} catch {
		return { failed: true };
	}
}

/** The kinds whose check runs on an LLM rather than a local pattern. */
export const MODEL_KINDS: ReadonlySet<AgentToolGuardrailKind> = new Set([
	'jailbreak',
	'nsfw',
	'topicalAlignment',
]);

export function isModelKind<T extends { kind: AgentToolGuardrailKind }>(
	guardrail: T,
): guardrail is T & ModelToolGuardrailConfig {
	return (
		guardrail.kind === 'jailbreak' ||
		guardrail.kind === 'nsfw' ||
		guardrail.kind === 'topicalAlignment'
	);
}

/** Everything a triggered check needs to apply the configured response. */
export interface ResponseContext {
	code: string;
	response: 'block' | 'redact' | 'approval';
	/** A model kind has no local masker, so an approval routes the raw value. */
	modelKind: boolean;
	/**
	 * Routes the flagged content and reports whether it reached a reviewer.
	 * Absent when the run has no approval service: the call still continues,
	 * and nothing is routed.
	 */
	routeApproval?: (value: unknown, result: GuardrailResult) => void | Promise<void>;
}

/**
 * Masks every string the check flags, keeping the value's structure. The
 * check sees the raw string: the serialized scan already carried the
 * trigger, and this pass needs the clean tokens.
 */
async function redactValue(check: CheckFn, value: unknown): Promise<unknown> {
	const isPlainObject = (entry: object): boolean => {
		const proto = Object.getPrototypeOf(entry);
		return proto === Object.prototype || proto === null;
	};
	const walk = async (entry: unknown): Promise<unknown> => {
		if (typeof entry === 'string') {
			let result: GuardrailResult | undefined;
			try {
				result = await check(entry);
			} catch {
				result = undefined;
			}
			if (result && !result.executionFailed && result.tripwireTriggered) {
				return redactMatches(entry, [result]);
			}
			return entry;
		}
		if (Array.isArray(entry)) {
			return await Promise.all(entry.map(async (item) => await walk(item)));
		}
		if (typeof entry === 'object' && entry !== null && isPlainObject(entry)) {
			return Object.fromEntries(
				await Promise.all(
					Object.entries(entry).map(async ([key, item]) => [key, await walk(item)]),
				),
			);
		}
		return entry;
	};
	return await walk(value);
}

/**
 * Checks fail closed: a trigger, a reported failure, or a throw all stop a
 * `block` response. A `redact` response re-runs the check on every string of
 * the value and masks the matches in place, so a token that the serialized
 * scan reported with JSON punctuation attached still redacts cleanly. A match
 * that exists only in the serialized form (a serialization artifact, no field
 * content carries it) has nothing to remove, so the call continues. A
 * `approval` response hands the flagged content to `routeApproval` and lets
 * the call continue.
 */
export async function decide(
	check: CheckFn,
	value: unknown,
	rc: ResponseContext,
): Promise<GuardrailDecision | undefined> {
	const outcome = await runCheck(check, value);
	if (outcome.failed || outcome.result.executionFailed) return { action: 'stop', code: rc.code };
	if (!outcome.result.tripwireTriggered) return undefined;
	if (rc.response === 'approval') {
		if (rc.routeApproval) {
			// A pattern check masks its matches locally, so the routed copy
			// shows the reviewer where the flags were without persisting the
			// flagged content in the decision workflow's execution. The model
			// kinds have no local masker; their copy honours the execution-data
			// redaction setting instead (guardrail-approval.ts). The callback
			// reports the route result. A notice here would mark success
			// before that result is known.
			const routed = rc.modelKind ? value : await redactValue(check, value);
			await rc.routeApproval(routed, outcome.result);
		}
		// The call continues: an approval informs, it never gates.
		return undefined;
	}
	if (rc.response === 'block') return { action: 'stop', code: rc.code };

	const rewritten = await redactValue(check, value);
	if (checkedText(rewritten) === checkedText(value)) {
		return undefined;
	}
	return { action: 'redact', code: rc.code, value: rewritten };
}

/** A tool or model guardrail config — the kind-specific fields match across both. */
type AnyGuardrailConfig = AgentToolGuardrailConfig | AgentModelGuardrailConfig;

/**
 * The check for one guardrail. Returns undefined when the check cannot run:
 * a model kind has no model, or the kind has no local check. A model check is
 * built on each run, so parallel runs do not share one ledger id. Accepts
 * both tool and model guardrail configs; the kind-specific fields match.
 */
export function createGuardrailRunner(
	guardrail: AnyGuardrailConfig,
	deps: {
		model: LanguageModel | undefined;
		spend: Omit<GuardrailSpend, 'callId'> | undefined;
	},
):
	| ((
			spendCallId: string,
			value: unknown,
			rc: ResponseContext,
	  ) => Promise<GuardrailDecision | undefined>)
	| undefined {
	if (isModelKind(guardrail)) {
		if (deps.model === undefined) return undefined;
		const model = deps.model;
		return async (spendCallId, value, rc) =>
			await decide(
				buildModelCheck(
					guardrail as ModelToolGuardrailConfig,
					model,
					deps.spend ? { ...deps.spend, callId: spendCallId } : undefined,
				),
				value,
				rc,
			);
	}
	const check = buildPatternCheck(guardrail as PatternToolGuardrailConfig);
	if (!check) return undefined;
	return async (_spendCallId, value, rc) => await decide(check, value, rc);
}

/**
 * Pattern kinds come first. A cheap stop then short-circuits the model call,
 * so a configuration cannot pay LLM spend for a call a pattern already
 * refuses. Workflow checks come last, as the most expensive stop. The runner
 * stops at the first stop, in this order. Works for both tool and model
 * guardrail configs — only the `kind` drives the order.
 */
export function orderByCost<T extends { kind: AgentToolGuardrailKind }>(guardrails: T[]): T[] {
	return [
		...guardrails.filter(
			(guardrail) => guardrail.kind !== 'workflow' && !MODEL_KINDS.has(guardrail.kind),
		),
		...guardrails.filter((guardrail) => MODEL_KINDS.has(guardrail.kind)),
		...guardrails.filter((guardrail) => guardrail.kind === 'workflow'),
	];
}
