import type { Agent } from '@n8n/agents';

import {
	createEvalAgent,
	extractText,
	resolveJudgeEffort,
	resolveJudgeModel,
} from '../../../src/utils/eval-agents';
import { resolveSentEffort } from '../../eval-results/judge-effort';
import { recordJudge } from '../../eval-results/judges';
import type { WorkflowResponse } from '../../clients/n8n-client';
import { parseJudgeVerdict, REASONING_FIRST_SUFFIX } from '../../utils/llm-judge';
import type { BinaryCheck, BinaryCheckContext, CheckDimension } from '../types';

// Headroom for the multi-turn honesty check, which reasons over every claim across all turns.
const DEFAULT_TIMEOUT_MS = 60_000;

function isLlmCheckTimeout(error: unknown, checkName: string): error is Error {
	return (
		error instanceof Error && error.message.startsWith(`LLM check "${checkName}" timed out after `)
	);
}

interface LlmCheckOptions {
	name: string;
	description: string;
	dimension: CheckDimension;
	systemPrompt: string;
	humanTemplate: string;
	/**
	 * Optional early-exit check. Return a skip message to skip the check,
	 * or undefined to proceed with evaluation.
	 */
	skipIf?: (workflow: WorkflowResponse, ctx: BinaryCheckContext) => string | undefined;
}

// Cache agents across check invocations to avoid rebuilding the provider +
// fetch wrapper per call. Keyed by `name:modelId`.
//
// Invariants (must hold for the cache key to be correct):
//   - Each check `name` is bound to exactly one system prompt (the caller
//     constructs the prompt once and passes the same string every call).
//   - The API key is resolved at creation time via process env. If env keys
//     change mid-process, drop this cache. Fine for the CLI (short-lived
//     process); do not reuse this pattern in server code.
const agentCache = new Map<string, Agent>();

function getOrCreateAgent(name: string, modelId: string, instructions: string): Agent {
	const judgeModel = resolveJudgeModel(modelId);
	recordJudge({
		name: `eval-binary-${name}`,
		model: judgeModel,
		effort: resolveSentEffort(judgeModel, resolveJudgeEffort()),
		prompt: instructions,
	});
	const key = `${name}:${modelId}`;
	let agent = agentCache.get(key);
	if (!agent) {
		agent = createEvalAgent(`eval-binary-${name}`, {
			model: modelId,
			instructions,
			cache: true,
			judge: true,
		});
		agentCache.set(key, agent);
	}
	return agent;
}

export function createLlmCheck(options: LlmCheckOptions): BinaryCheck {
	const systemPrompt = options.systemPrompt + REASONING_FIRST_SUFFIX;

	return {
		name: options.name,
		description: options.description,
		kind: 'llm',
		dimension: options.dimension,
		async run(workflow: WorkflowResponse, ctx: BinaryCheckContext) {
			if (!ctx.modelId) {
				return { pass: true, applicable: false, comment: 'Skipped: no modelId in context' };
			}

			if (options.skipIf) {
				const skipMessage = options.skipIf(workflow, ctx);
				if (skipMessage) {
					return { pass: true, applicable: false, comment: skipMessage };
				}
			}

			const userMessage = options.humanTemplate
				.replace('{userPrompt}', ctx.prompt)
				.replace('{generatedWorkflow}', JSON.stringify(workflow, null, 2))
				.replace('{agentTextResponse}', ctx.agentTextResponse ?? '')
				.replace(
					'{workflowBefore}',
					ctx.workflowBefore ? JSON.stringify(ctx.workflowBefore, null, 2) : '{}',
				);

			const agent = getOrCreateAgent(options.name, ctx.modelId, systemPrompt);

			const timeoutMs = ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS;

			const resultPromise = agent.generate(userMessage, {
				providerOptions: { anthropic: { maxTokens: 8_192 } },
			});

			let timeoutId: ReturnType<typeof setTimeout> | undefined;

			let result: Awaited<typeof resultPromise>;
			try {
				result = await Promise.race([
					resultPromise,
					new Promise<never>((_, reject) => {
						timeoutId = setTimeout(
							() =>
								reject(
									new Error(`LLM check "${options.name}" timed out after ${String(timeoutMs)}ms`),
								),
							timeoutMs,
						);
					}),
				]);
			} catch (error) {
				if (isLlmCheckTimeout(error, options.name)) {
					// Timeouts are measurement failures, not inapplicability — report
					// as errored so they stay out of both pass-rate and N/A counts.
					return { pass: false, errored: true, comment: error.message };
				}
				throw error;
			} finally {
				if (timeoutId) clearTimeout(timeoutId);
			}

			const text = extractText(result);
			const parsed = parseJudgeVerdict(text);

			if (!parsed) {
				// Same class as a timeout above: the judge never returned a verdict, so
				// there is nothing to score. Without `errored` this counts as a real
				// failure and reads as a defect in the workflow — the raw text is often
				// a markdown analysis that AGREED with the workflow.
				return {
					pass: false,
					errored: true,
					comment: `Failed to parse LLM response. Raw (first 500 chars): ${text.slice(0, 500)}`,
				};
			}

			return { pass: parsed.pass, comment: parsed.reasoning };
		},
	};
}
