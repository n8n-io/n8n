// ---------------------------------------------------------------------------
// The format of `eval-results.json`, for the fields that LangTracer reads.
//
// Unknown fields are allowed. A field is required when every writer of that
// file always sets it. Data that comes from the n8n server (`evalResult`,
// `agentEvalResult`) is optional, because the server can be older or newer
// than this harness.
//
// `./examples` has files that the real writers made.
// ---------------------------------------------------------------------------

import { z } from 'zod/v3';

/**
 * Raise this only for a breaking change: a field that a reader uses is removed, renamed,
 * gets another type, or gets another meaning. Do not raise it for a new field.
 */
export const EVAL_RESULTS_SCHEMA_VERSION = 1;

const verdictSchema = z
	.object({
		expectation: z.string(),
		pass: z.boolean(),
		reason: z.string(),
		incomplete: z.boolean().optional(),
		notTested: z.boolean().optional(),
		attribution: z.string().optional(),
		observed: z.string().optional(),
	})
	.passthrough();

const buildExpectationSchema = z
	.object({
		expectation: z.string(),
		passCount: z.number(),
		evaluatedCount: z.number(),
		notTestedCount: z.number().optional(),
		// One number: the value at k = the evaluated trials.
		passAtK: z.number(),
		passHatK: z.number(),
	})
	.passthrough();

const testCaseSchema = z
	.object({
		name: z.string(),
		testCaseFile: z.string().optional(),
		status: z.enum(['verified', 'notVerified']),
		totalRuns: z.number(),
		buildExpectations: z.array(buildExpectationSchema),
		buildExpectationResultsPerRun: z.array(z.array(verdictSchema).nullable()),
	})
	.passthrough();

const judgeSchema = z
	.object({
		/** The name of the judge in the harness, for example `eval-checklist-verifier`. */
		name: z.string(),
		model: z.string(),
		/** The effort that sets the reasoning of the request. Absent when no effort changes the request. */
		effort: z.string().optional(),
		/** Changes when the system prompt of the judge changes. The prompt itself is in git. */
		promptHash: z.string().regex(/^[0-9a-f]{12}$/),
	})
	.passthrough();

export type EvalResultsJudge = z.infer<typeof judgeSchema>;

/** The fields that every `eval-results.json` has, whichever eval wrote it. */
export const evalResultsSchema = z
	.object({
		schemaVersion: z.literal(EVAL_RESULTS_SCHEMA_VERSION),
		/** Commit of the n8n checkout that ran the harness. Null when git could not tell. */
		n8nCommit: z
			.string()
			.regex(/^[0-9a-f]{40}$/)
			.nullable(),
		/**
		 * The model judges that gave the verdicts. Empty when only code graded the run, as in the
		 * approval judge eval. Optional, because the first files of version 1 do not have it.
		 */
		judges: z.array(judgeSchema).optional(),
		timestamp: z.string().datetime(),
		duration: z.number(),
		totalRuns: z.number(),
		testCases: z.array(testCaseSchema),
	})
	.passthrough();

const transcriptSchema = z.array(
	z
		.object({
			userMessage: z.string().optional(),
			heading: z.string().optional(),
			steps: z.array(z.object({ kind: z.string() }).passthrough()),
		})
		.passthrough(),
);

const agentArtifactSchema = z
	.object({
		agentId: z.string().optional(),
		config: z.record(z.unknown()),
		skills: z.record(z.unknown()),
	})
	.passthrough();

const harnessUsageSchema = z
	.object({
		agent: z.string(),
		model: z.string(),
		calls: z.number(),
		uncachedInputTokens: z.number(),
		cacheReadTokens: z.number(),
		cacheWriteTokens: z.number(),
		outputTokens: z.number(),
	})
	.passthrough();

const evalResultSchema = z
	.object({
		executionId: z.string().optional(),
		success: z.boolean().optional(),
		errors: z.array(z.string()).optional(),
		nodeResults: z
			.record(
				z
					.object({
						outputs: z.record(z.unknown()).optional(),
						outputCount: z.number().optional(),
						iterationCount: z.number().optional(),
						firstErrorIteration: z.number().optional(),
						configIssues: z.record(z.array(z.string())).optional(),
					})
					.passthrough(),
			)
			.optional(),
		mockedCredentials: z
			.array(
				z
					.object({ nodeName: z.string().optional(), credentialType: z.string().optional() })
					.passthrough(),
			)
			.optional(),
	})
	.passthrough();

const agentUsageSchema = z
	.object({
		inputTokens: z.number(),
		outputTokens: z.number(),
		cacheReadTokens: z.number().optional(),
		cacheWriteTokens: z.number().optional(),
		reasoningTokens: z.number().optional(),
		costUsd: z.number().optional(),
	})
	.passthrough();

const memoryStateSchema = z
	.object({
		observations: z.array(
			z.object({ threadId: z.string(), marker: z.string(), text: z.string() }).passthrough(),
		),
		episodicEntries: z.array(
			z.object({ content: z.string(), createdAt: z.string() }).passthrough(),
		),
		pendingCandidates: z.number(),
		tasks: z.array(
			z
				.object({ taskKind: z.string(), outcome: z.string(), error: z.string().optional() })
				.passthrough(),
		),
	})
	.passthrough();

const agentEvalResultSchema = z
	.object({
		model: z.string().optional(),
		usage: agentUsageSchema.optional(),
		memoryConfig: z.record(z.unknown()).optional(),
		memory: memoryStateSchema.optional(),
		turnTimings: z
			.array(
				z
					.object({
						startedAt: z.string(),
						firstTokenMs: z.number().optional(),
						firstToolCallMs: z.number().optional(),
						endMs: z.number(),
						usage: agentUsageSchema.optional(),
					})
					.passthrough(),
			)
			.optional(),
		subAgentUsage: z
			.array(
				z
					.object({
						agent: z.string(),
						agentName: z.string(),
						mode: z.string(),
						task: z.string().optional(),
						model: z.string().optional(),
						usage: agentUsageSchema,
						reportId: z.string().optional(),
					})
					.passthrough(),
			)
			.optional(),
	})
	.passthrough();

const sideCallUsageSchema = z
	.object({
		task: z.string(),
		model: z.string(),
		inputTokens: z.number(),
		outputTokens: z.number(),
		cost: z.number().optional(),
	})
	.passthrough();

const scenarioRunSchema = z
	.object({
		passed: z.boolean(),
		score: z.number(),
		reasoning: z.string(),
		execErrors: z.array(z.string()),
		incomplete: z.boolean().optional(),
		failureCategory: z.string().optional(),
		attribution: z.string().optional(),
		rootCause: z.string().optional(),
		evalResult: evalResultSchema.optional(),
		// Agent runs only.
		expectationGraded: z.boolean().optional(),
		agentTurnCount: z.number().optional(),
		durationMs: z.number().optional(),
		transcript: transcriptSchema.optional(),
		memoryConfig: z.record(z.unknown()).optional(),
		memoryState: memoryStateSchema.optional(),
		pinnedClock: z
			.object({ now: z.string(), timezone: z.string().optional() })
			.passthrough()
			.optional(),
		sideCallUsage: z.array(sideCallUsageSchema).optional(),
		sideCallCostUsd: z.number().optional(),
		unpricedSideCalls: z.number().optional(),
		agentEvalResult: agentEvalResultSchema.optional(),
	})
	.passthrough();

const scenarioSchema = z
	.object({
		name: z.string(),
		passCount: z.number(),
		evaluatedCount: z.number(),
		totalRuns: z.number(),
		passAtK: z.number(),
		passHatK: z.number(),
		runs: z.array(scenarioRunSchema),
	})
	.passthrough();

/** A file that `eval:instance-ai` wrote. The routing and approval judge evals build
 *  nothing, so their files have only the fields of `evalResultsSchema`. */
export const workflowEvalResultsSchema = evalResultsSchema.extend({
	experimentName: z.string().optional(),
	experimentUrl: z.string().optional(),
	testCases: z.array(
		testCaseSchema.extend({
			buildPath: z.string().optional(),
			buildSuccessCount: z.number(),
			workflowJson: z.record(z.unknown()).optional(),
			agentArtifact: agentArtifactSchema.optional(),
			agentArtifactPerRun: z.array(agentArtifactSchema.nullable()).optional(),
			workflowChecksPerRun: z.array(z.record(z.enum(['pass', 'fail', 'n_a', 'error'])).nullable()),
			threadIds: z.array(z.string().nullable()),
			transcriptPerRun: z.array(transcriptSchema.nullable()),
			buildErrorPerRun: z.array(z.string().nullable()),
			buildCostUsdPerRun: z.array(z.number().nullable()).optional(),
			buildTurnsPerRun: z.array(z.number().nullable()).optional(),
			harnessUsagePerRun: z.array(z.array(harnessUsageSchema).nullable()),
			scenarios: z.array(scenarioSchema),
		}),
	),
});
