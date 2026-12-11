/**
 * Measures how often the session goal check agrees with the hand-labelled sessions. It calls a real
 * model, so it is skipped unless both variables are set:
 *
 *   SESSION_GOAL_LIVE_MODEL=anthropic/claude-haiku-4-5 \
 *   SESSION_GOAL_LIVE_API_KEY=<key> \
 *   pnpm test src/modules/agent-evals/session-goal/__tests__/session-goal-agreement.live.test.ts
 *
 * It prints one line with the agreement rate, the tokens, the cost and the latency. It fails when
 * the agreement is below 0.75. The key is read from the environment and is never written anywhere.
 */
import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { LABELLED_SESSIONS } from '../__fixtures__/labelled-sessions';
import { checkSessionGoal, type SessionGoalResult } from '../session-goal-check';

const model = process.env.SESSION_GOAL_LIVE_MODEL;
const apiKey = process.env.SESSION_GOAL_LIVE_API_KEY;
const MIN_AGREEMENT = 0.75;

const percentile95 = (values: number[]): number => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
};

describe.skipIf(!model || !apiKey)(
	'session goal check against labelled sessions (live model)',
	() => {
		it('agrees with the labels', async () => {
			const resolver = { resolve: async () => ({ id: model ?? '', apiKey }) };
			const deps = { resolver, logger: mock<Logger>() };
			const ctx = { agentId: 'agent-labelled', projectId: 'project-labelled', user: mock<User>() };

			const results: Array<{ expected: string; result: SessionGoalResult }> = [];
			for (const { expected, session } of LABELLED_SESSIONS) {
				results.push({ expected, result: await checkSessionGoal(deps, session, ctx) });
			}

			const agreed = results.filter(({ expected, result }) => result.verdict === expected).length;
			const agreement = agreed / results.length;
			const tokens = results.map(({ result }) => result.usage?.totalTokens ?? 0);
			const cost = results.reduce((sum, { result }) => sum + (result.usage?.cost ?? 0), 0);
			const latencies = results.map(({ result }) => result.latencyMs);
			const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
			const errors = results.filter(({ result }) => result.status === 'error').length;

			console.info(
				`[session-goal live] model=${model} agreement=${agreement.toFixed(2)} (${agreed}/${results.length}) ` +
					`errors=${errors} tokens mean=${Math.round(mean(tokens))} total=${tokens.reduce((a, b) => a + b, 0)} ` +
					`cost=$${cost.toFixed(4)} latency mean=${Math.round(mean(latencies))}ms p95=${percentile95(latencies)}ms`,
			);
			for (const { expected, result } of results) {
				if (result.verdict !== expected) {
					console.info(
						`[session-goal live] disagreement: expected ${expected}, got ${result.verdict}`,
					);
				}
			}

			expect(agreement).toBeGreaterThanOrEqual(MIN_AGREEMENT);
		}, 600_000);
	},
);
