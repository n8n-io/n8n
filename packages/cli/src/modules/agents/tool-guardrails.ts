import type { GuardrailResult } from '@n8n/ai-utilities/guardrails';
import {
	type BudgetGuardrailOptions,
	type ExecutionOptions,
	type GuardrailDecision,
	type GuardrailModelCallContext,
	type GuardrailModelCallDecision,
	type GuardrailNotice,
	type GuardrailToolCallContext,
	type ModelGuardrail,
	type RunOptions,
} from '@n8n/agents';
import {
	MODEL_GUARDRAIL_STAGE_SCOPE,
	TOOL_GUARDRAIL_STAGE_SCOPE,
	isGuardrailRouteFailureReason,
	type AgentGuardrailReviewNotice,
	type AgentModelGuardrailConfig,
	type AgentToolGuardrailConfig,
} from '@n8n/api-types';
import { Container } from '@n8n/di';
import type { LanguageModel } from 'ai';
import { nodeNameToToolName } from 'n8n-workflow';

import { attachGuardrails } from './budget-guardrail';
import type { ToolGuardrailApprovalContext } from './guardrail-approval';
import { ToolGuardrailApprovalService } from './guardrail-approval';
import {
	createGuardrailRunner,
	isModelKind,
	orderByCost,
	responseOf,
	type GuardrailSpend,
	type ResponseContext,
} from './guardrail-checks';
import { createWorkflowGuardrailCheck } from './tools/workflow-guardrail-check';
import type { WorkflowToolContext } from './tools/workflow-tool-factory';
import type { ToolRegistry } from './tool-registry';

/** Absent `stage` uses the kind scope. `both` runs the check before and after. */
function selectedStages(
	stage: 'before' | 'after' | 'both' | undefined,
	scope: ReadonlyArray<'before' | 'after'>,
): Set<'before' | 'after'> {
	if (stage === undefined) return new Set(scope);
	if (stage === 'both') return new Set(['before', 'after']);
	return new Set([stage]);
}

/**
 * Pattern-, model-, and workflow-based tool guardrails for saved agents. Each
 * configured entry becomes one hook that runs at the stages its kind supports:
 * absent `stage` means the kind's scope, absent `tools` means every tool. The
 * check runs on the tool input (before) and the tool result (after). Workflow
 * checks use the structured tool input and run before the call.
 */

/** Resolves an entry's typed refs to runtime tool names. */
function resolveToolNames(
	refs: NonNullable<AgentToolGuardrailConfig['tools']>,
	registry: ToolRegistry,
): Set<string> {
	const names = new Set<string>();
	for (const ref of refs) {
		if (ref.type === 'node') {
			// A node tool registers under the sanitized form of its config
			// name (the config `name` is a human-readable label, e.g.
			// "Google Drive"), so a ref resolves either way.
			if (registry.has(ref.name)) names.add(ref.name);
			const sanitized = nodeNameToToolName(ref.name);
			if (sanitized !== ref.name && registry.has(sanitized)) names.add(sanitized);
			continue;
		}
		// A workflow tool matches by id, so renaming it at runtime still finds it.
		for (const [toolName, entry] of registry) {
			if (entry.kind === 'workflow' && entry.workflowId === ref.workflowId) {
				names.add(toolName);
			}
		}
	}
	return names;
}

/**
 * Sends the flagged content to the approval destination, then reports whether
 * it reached a reviewer. The call itself continues either way.
 */
async function routeApproval(
	approval: {
		service: ToolGuardrailApprovalService;
		context: ToolGuardrailApprovalContext | undefined;
	},
	notice: ((notice: GuardrailNotice) => void) | undefined,
	code: string,
	guardrail: AgentToolGuardrailConfig,
	ctx: GuardrailToolCallContext,
	stage: 'before' | 'after',
	value: unknown,
	result: GuardrailResult,
): Promise<void> {
	const routed = await approval.service.route(approval.context, guardrail, ctx, {
		stage,
		value,
		matchDetails: result.info,
	});
	notice?.(
		routed.routed
			? { code, outcome: 'approval' }
			: { code, outcome: 'approval-failed', reason: routed.reason },
	);
}

/**
 * Narrows a tool guardrail notice to a failed review request, for the chat
 * stream. Other outcomes have no chat surface and are dropped.
 */
export function toReviewFailureSink(
	onFailure: ((notice: AgentGuardrailReviewNotice) => void) | undefined,
): ((notice: GuardrailNotice) => void) | undefined {
	if (!onFailure) return undefined;
	return (notice) => {
		if (notice.outcome !== 'approval-failed' || !isGuardrailRouteFailureReason(notice.reason)) {
			return;
		}
		onFailure({ code: notice.code, reason: notice.reason });
	};
}

function guardrailCallId(
	toolCallId: string,
	guardrail: AgentToolGuardrailConfig,
	stage: 'before' | 'after',
): string {
	return `${toolCallId}:guardrail:${guardrail.kind}:${guardrail.id}:${stage}`;
}

/**
 * Spend call id for a model-stage check. The `Model` suffix tells the ledger
 * apart from a tool-stage check that shares the model call id.
 */
function modelGuardrailCallId(
	modelCallId: string,
	guardrail: AgentModelGuardrailConfig,
	stage: 'before' | 'after',
): string {
	return `${modelCallId}:guardrail:${guardrail.kind}:${guardrail.id}:${stage}Model`;
}

/**
 * A synthetic tool-call context for approval routing: the approval service
 * takes a `GuardrailToolCallContext`, so a model-stage check adapts its
 * context. `toolName` is `model` so the reviewer sees what was checked.
 */
function approvalContextFor(ctx: GuardrailModelCallContext): GuardrailToolCallContext {
	return {
		toolCallId: ctx.callId,
		toolName: 'model',
		input: ctx.input,
		runId: ctx.callId,
		agentId: ctx.agentId,
		threadId: ctx.threadId,
	};
}

function routeModelApproval(
	approval: {
		service: ToolGuardrailApprovalService;
		context: ToolGuardrailApprovalContext | undefined;
	},
	guardrail: AgentModelGuardrailConfig,
	ctx: GuardrailModelCallContext,
	stage: 'before' | 'after',
	value: unknown,
	result: GuardrailResult,
): void {
	void approval.service.route(approval.context, guardrail, approvalContextFor(ctx), {
		stage,
		value,
		matchDetails: result.info,
	});
}

function buildHook(
	guardrail: AgentToolGuardrailConfig,
	registry: ToolRegistry,
	guardrailModel: LanguageModel | undefined,
	spend: Omit<GuardrailSpend, 'callId'> | undefined,
	guardrailWorkflowContext: WorkflowToolContext | undefined,
	approval:
		| { service: ToolGuardrailApprovalService; context: ToolGuardrailApprovalContext | undefined }
		| undefined,
	notice: ((notice: GuardrailNotice) => void) | undefined,
): ModelGuardrail | undefined {
	const stages = selectedStages(guardrail.stage, TOOL_GUARDRAIL_STAGE_SCOPE[guardrail.kind]);
	const toolNames =
		guardrail.tools === undefined ? undefined : resolveToolNames(guardrail.tools, registry);
	const covers = (toolName: string) => toolNames === undefined || toolNames.has(toolName);
	const code = `guardrail.${guardrail.kind}.${guardrail.id}`;
	const response = responseOf(guardrail);

	if (guardrail.kind === 'workflow') {
		// A missing callable context is a construction gap, not a user
		// misconfig, so the hook is skipped — like a model kind without a
		// model. A missing check workflow itself fails closed at run time.
		if (guardrailWorkflowContext === undefined) return undefined;
		const check = createWorkflowGuardrailCheck(guardrail, guardrailWorkflowContext);
		const hook: ModelGuardrail = {};
		const decide = async (
			stage: 'before' | 'after',
			ctx: GuardrailToolCallContext,
			value: unknown,
		): Promise<GuardrailDecision | undefined> => {
			if (!covers(ctx.toolName)) return stage === 'after' ? { action: 'allow' } : undefined;
			const result = await check(ctx.toolName, value, stage, ctx.toolCallId);
			if (result.executionFailed) return { action: 'stop', code };
			if (!result.tripwireTriggered) return stage === 'after' ? { action: 'allow' } : undefined;
			if (response === 'approval') {
				if (approval) {
					await routeApproval(approval, notice, code, guardrail, ctx, stage, value, result);
				}
				return stage === 'after' ? { action: 'allow' } : undefined;
			}
			return { action: 'stop', code };
		};
		if (stages.has('before')) {
			hook.beforeTool = async (ctx) => await decide('before', ctx, ctx.input);
		}
		if (stages.has('after')) {
			hook.afterTool = async (ctx, result) =>
				(await decide('after', ctx, result)) ?? { action: 'allow' };
		}
		return hook;
	}

	const run = createGuardrailRunner(guardrail, { model: guardrailModel, spend });
	if (!run) return undefined;

	const contextFor = (
		stage: 'before' | 'after',
		ctx: GuardrailToolCallContext,
	): ResponseContext => ({
		code,
		response,
		modelKind: isModelKind(guardrail),
		...(approval
			? {
					routeApproval: async (value, result) => {
						await routeApproval(approval, notice, code, guardrail, ctx, stage, value, result);
					},
				}
			: {}),
	});

	const hook: ModelGuardrail = {};
	if (stages.has('before')) {
		hook.beforeTool = async (ctx) => {
			if (!covers(ctx.toolName)) return undefined;
			const decision = await run(
				guardrailCallId(ctx.toolCallId, guardrail, 'before'),
				ctx.input,
				contextFor('before', ctx),
			);
			if (decision?.action === 'redact') notice?.({ code, outcome: 'redact' });
			return decision;
		};
	}
	if (stages.has('after')) {
		hook.afterTool = async (ctx, result): Promise<GuardrailDecision> => {
			if (!covers(ctx.toolName)) return { action: 'allow' };
			const decision = await run(
				guardrailCallId(ctx.toolCallId, guardrail, 'after'),
				result,
				contextFor('after', ctx),
			);
			if (decision?.action === 'redact') notice?.({ code, outcome: 'redact' });
			return decision ?? { action: 'allow' };
		};
	}
	return hook;
}

/**
 * Build the `before`/`after` model-call hooks for one `guardrails.main` entry.
 * The check reads `ctx.input` (the last user message for `before`, the model
 * output for `after`) and returns the same `allow`/`stop`/`redact` decision
 * the tool hooks use. A redact rewrites the content the model or the user
 * sees; the stored history keeps the original.
 */
function buildModelHook(
	guardrail: AgentModelGuardrailConfig,
	guardrailModel: LanguageModel | undefined,
	spend: Omit<GuardrailSpend, 'callId'> | undefined,
	guardrailWorkflowContext: WorkflowToolContext | undefined,
	approval:
		| { service: ToolGuardrailApprovalService; context: ToolGuardrailApprovalContext | undefined }
		| undefined,
	notice: ((notice: GuardrailNotice) => void) | undefined,
): ModelGuardrail | undefined {
	const stages = selectedStages(guardrail.stage, MODEL_GUARDRAIL_STAGE_SCOPE[guardrail.kind]);
	const code = `guardrail.${guardrail.kind}.${guardrail.id}`;
	const response = responseOf(guardrail);

	if (guardrail.kind === 'workflow') {
		if (guardrailWorkflowContext === undefined) return undefined;
		const check = createWorkflowGuardrailCheck(guardrail, guardrailWorkflowContext);
		const hook: ModelGuardrail = {};
		if (stages.has('before')) {
			hook.checksInput = true;
			hook.before = async (ctx): Promise<GuardrailModelCallDecision | undefined> => {
				const result = await check('model', ctx.input, 'before');
				if (result.executionFailed) return { action: 'stop', code };
				if (!result.tripwireTriggered) return undefined;
				if (response === 'approval') {
					if (approval) {
						notice?.({ code, outcome: 'approval' });
						routeModelApproval(approval, guardrail, ctx, 'before', ctx.input, result);
					}
					return undefined;
				}
				return { action: 'stop', code };
			};
		}
		if (stages.has('after')) {
			hook.checksOutput = true;
			hook.after = async (ctx): Promise<GuardrailModelCallDecision | undefined> => {
				const result = await check('model', ctx.input, 'after');
				if (result.executionFailed) return { action: 'stop', code };
				if (!result.tripwireTriggered) return undefined;
				if (response === 'approval') {
					if (approval) {
						notice?.({ code, outcome: 'approval' });
						routeModelApproval(approval, guardrail, ctx, 'after', ctx.input, result);
					}
					return undefined;
				}
				return { action: 'stop', code };
			};
		}
		return hook;
	}

	const run = createGuardrailRunner(guardrail, { model: guardrailModel, spend });
	if (!run) return undefined;

	const contextFor = (
		stage: 'before' | 'after',
		ctx: GuardrailModelCallContext,
	): ResponseContext => ({
		code,
		response,
		modelKind: isModelKind(guardrail),
		...(approval
			? {
					routeApproval: (value, result) => {
						// The model path reports the review as sent, then routes it.
						// The route result arrives later and does not change this notice.
						notice?.({ code, outcome: 'approval' });
						routeModelApproval(approval, guardrail, ctx, stage, value, result);
					},
				}
			: {}),
	});

	const hook: ModelGuardrail = {};
	if (stages.has('before')) {
		hook.checksInput = true;
		hook.before = async (ctx): Promise<GuardrailModelCallDecision | undefined> => {
			const decision = await run(
				modelGuardrailCallId(ctx.callId, guardrail, 'before'),
				ctx.input,
				contextFor('before', ctx),
			);
			if (decision?.action === 'redact') notice?.({ code, outcome: 'redact' });
			return decision;
		};
	}
	if (stages.has('after')) {
		hook.checksOutput = true;
		hook.after = async (ctx): Promise<GuardrailModelCallDecision | undefined> => {
			const decision = await run(
				modelGuardrailCallId(ctx.callId, guardrail, 'after'),
				ctx.input,
				contextFor('after', ctx),
			);
			if (decision?.action === 'redact') notice?.({ code, outcome: 'redact' });
			return decision;
		};
	}
	return hook;
}

export function withToolGuardrails<T extends RunOptions & ExecutionOptions>(
	options: T,
	input: {
		toolGuardrails?: AgentToolGuardrailConfig[];
		modelGuardrails?: AgentModelGuardrailConfig[];
		toolRegistry: ToolRegistry;
		guardrailModel?: LanguageModel;
		/** Catalog id of `guardrailModel`. Pricing misses the catalog without it. */
		guardrailModelId?: string;
		/** Set only when a session cap or a monthly budget is on. */
		budget?: BudgetGuardrailOptions;
		/** Callable-workflow machinery for `workflow`-kind guardrail checks. */
		guardrailWorkflowContext?: WorkflowToolContext;
		/** Approval identity for `approval`-response guardrails. */
		guardrailApproval?: ToolGuardrailApprovalContext;
		/**
		 * Receives the notices of the tool guardrails. Falls back to the run's
		 * guardrail notice sink, which forwards only budget notices.
		 */
		onNotice?: (notice: GuardrailNotice) => void;
	},
): T {
	const toolGuardrailConfigs = input.toolGuardrails ?? [];
	const modelGuardrailConfigs = input.modelGuardrails ?? [];
	if (toolGuardrailConfigs.length === 0 && modelGuardrailConfigs.length === 0) return options;

	const spend =
		input.budget && input.guardrailModelId
			? { modelId: input.guardrailModelId, budget: input.budget }
			: undefined;
	const allGuardrails = [...toolGuardrailConfigs, ...modelGuardrailConfigs];
	const approval = allGuardrails.some((guardrail) => responseOf(guardrail) === 'approval')
		? { service: Container.get(ToolGuardrailApprovalService), context: input.guardrailApproval }
		: undefined;

	const hooks: ModelGuardrail[] = [];
	for (const guardrail of orderByCost(toolGuardrailConfigs)) {
		const hook = buildHook(
			guardrail,
			input.toolRegistry,
			input.guardrailModel,
			spend,
			input.guardrailWorkflowContext,
			approval,
			input.onNotice ?? options.guardrails?.onNotice,
		);
		if (hook) hooks.push(hook);
	}
	for (const guardrail of orderByCost(modelGuardrailConfigs)) {
		const hook = buildModelHook(
			guardrail,
			input.guardrailModel,
			spend,
			input.guardrailWorkflowContext,
			approval,
			options.guardrails?.onNotice,
		);
		if (hook) hooks.push(hook);
	}
	if (hooks.length === 0) return options;

	return attachGuardrails(options, hooks, options.guardrails?.onNotice);
}
