import { AgentRunError } from '../harness/agent-conversation';
import type { InstanceAiEvalLlmUsage } from '@n8n/api-types';

import { EvalUsageMeter, recordEvalUsage } from '../../src/utils/eval-usage';
import type { CliArgs } from '../cli/args';
import type { AgentModelResolution } from '../credentials/model-resolver';
import type { BuildResult } from '../harness/build-workflow';
import { cleanupBuild } from '../harness/cleanup';
import type { EvalLogger } from '../harness/logger';
import { PROVIDER_OUTAGE_ROOT_CAUSE } from '../harness/transient-error';
import { BUILD_ONLY_SCENARIO_NAME } from '../langsmith/dataset-sync';
import type { BuildOrchestrator, CachedBuild, LaneState } from '../run/build-orchestrator';
import { createCasePipeline, type CasePipelineDeps } from '../run/case-pipeline';
import type { TestCaseCredential, WorkflowTestCase } from '../types';

// Characterization tests for the per-row execution pipeline extracted in
// TRUST-261: sentinel / build-fail / agent / workflow dispatch, transient
// retry, expectation attachment, the framework_issue guard, and eager
// per-build cleanup. Both drivers run rows through runRow — keep these green
// through the decomposition.

vi.mock('../harness/cleanup', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../harness/cleanup')>();
	return {
		...actual,
		cleanupBuild: vi.fn().mockResolvedValue(true),
	};
});

const silentLogger: EvalLogger = {
	info: () => {},
	verbose: () => {},
	success: () => {},
	warn: () => {},
	error: () => {},
	isVerbose: false,
};

function okBuild(overrides: Partial<BuildResult> = {}): BuildResult {
	return {
		success: true,
		workflowId: 'wf-1',
		workflowJsons: [{ nodes: [{}, {}] } as never],
		createdWorkflowIds: [],
		createdDataTableIds: [],
		...overrides,
	};
}

function makeLane(): LaneState {
	return {
		runner: {
			client: {} as never,
			baseUrl: 'http://lane1.test',
			preRunWorkflowIds: new Set<string>(),
			preRunDataTableIds: new Set<string>(),
			preRunFolderIds: new Set<string>(),
			claimedWorkflowIds: new Set<string>(),
			createdCredentialIds: new Set<string>(),
			workflowIdsToDelete: new Set<string>(),
		},
		laneNum: 1,
		activeBuilds: 0,
		inflightKeys: new Set<string>(),
		tracedBuild: vi.fn() as unknown as LaneState['tracedBuild'],
		tracedExecute: vi.fn() as unknown as LaneState['tracedExecute'],
		tracedExecuteAgent: vi.fn() as unknown as LaneState['tracedExecuteAgent'],
	};
}

function scenarioCase(scenarioNames: string[]): WorkflowTestCase {
	return {
		conversation: [{ role: 'user', text: 'build a thing' }],
		complexity: 'simple',
		tags: [],
		datasets: ['full'],
		executionScenarios: scenarioNames.map((name) => ({
			name,
			description: 'd',
			dataSetup: 's',
			successCriteria: 'c',
		})),
	};
}

function rowInputs(
	scenarioName: string,
): Parameters<ReturnType<typeof createCasePipeline>['runRow']>[0] {
	return {
		testCaseFile: 'case-a',
		scenarioName,
		scenarioDescription: 'd',
		dataSetup: 's',
		successCriteria: 'c',
		_iteration: 0,
	};
}

function makeOrchestrator(cached: CachedBuild): BuildOrchestrator {
	const buildCache = new Map<string, Promise<CachedBuild>>([['0:case-a', Promise.resolve(cached)]]);
	return {
		getOrBuild: vi.fn().mockResolvedValue(cached),
		buildCache,
		orphanedBuilds: [],
		buildDurations: new Map(),
	};
}

function makeDeps(
	orchestrator: BuildOrchestrator,
	overrides: Partial<CasePipelineDeps> = {},
): CasePipelineDeps {
	return {
		args: { timeoutMs: 900_000, keepWorkflows: false } as CliArgs,
		logger: silentLogger,
		testCaseByFileSlug: new Map([['case-a', scenarioCase(['happy-path'])]]),
		orchestrator,
		buildExpectationsByKey: new Map(),
		agentContextByKey: new Map(),
		runDebugByThreadId: new Map(),
		harnessUsageByKey: new Map(),
		...overrides,
	};
}

function usageOf(agent: string, calls: number): InstanceAiEvalLlmUsage {
	return {
		agent,
		model: 'anthropic/claude-sonnet-4-6',
		calls,
		uncachedInputTokens: 100 * calls,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		outputTokens: 10 * calls,
	};
}

beforeEach(() => {
	vi.mocked(cleanupBuild).mockClear();
	vi.mocked(cleanupBuild).mockResolvedValue(true);
});

describe('createCasePipeline', () => {
	it('counts the model usage of each row and of its build under the case and iteration', async () => {
		const lane = makeLane();
		// The scenario run reports the server's mock usage, the build the simulated user's.
		vi.mocked(lane.tracedExecute).mockImplementation(async () => {
			recordEvalUsage([usageOf('eval-mock-responder', 2)]);
			return await Promise.resolve({ success: true, score: 1, reasoning: 'works' } as never);
		});
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 42 });
		vi.mocked(orchestrator.getOrBuild).mockImplementation(async () => {
			recordEvalUsage([usageOf('eval-user-proxy', 1)]);
			return await Promise.resolve({ build: okBuild(), lane, buildDurationMs: 42 });
		});
		const harnessUsageByKey = new Map<string, EvalUsageMeter>();
		const pipeline = createCasePipeline(makeDeps(orchestrator, { harnessUsageByKey }));

		await Promise.all([
			pipeline.runRow({ ...rowInputs('happy-path'), _iteration: 0 }),
			pipeline.runRow({ ...rowInputs('happy-path'), _iteration: 1 }),
		]);

		for (const key of ['0:case-a', '1:case-a']) {
			expect(harnessUsageByKey.get(key)?.entries()).toEqual([
				usageOf('eval-user-proxy', 1),
				usageOf('eval-mock-responder', 2),
			]);
		}
	});

	it('runs a workflow scenario row and eagerly cleans up after the last row', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecute).mockResolvedValue({
			success: true,
			score: 1,
			reasoning: 'works',
			workflowId: 'wf-exec',
		} as never);
		const cached: CachedBuild = {
			build: okBuild(),
			lane,
			buildDurationMs: 42,
			buildSpend: { costUsd: 0.42, turns: 6 },
		};
		const orchestrator = makeOrchestrator(cached);
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			buildSuccess: true,
			passed: true,
			score: 1,
			workflowId: 'wf-1',
			scenarioWorkflowId: 'wf-exec',
			nodeCount: 2,
			buildDurationMs: 42,
			// `claude` spend (--build-via-mcp) rides on every row of the case's build.
			buildCostUsd: 0.42,
			buildTurns: 6,
		});
		// Single-scenario case → this was the last row → artifacts deleted eagerly.
		expect(vi.mocked(cleanupBuild)).toHaveBeenCalledTimes(1);
		expect(orchestrator.buildCache.size).toBe(0);
	});

	it("passes a replay case's live opening turn to the run, which the case does not hold", async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecute).mockResolvedValue({ success: true, score: 1 } as never);
		const cached: CachedBuild = {
			build: okBuild({
				transcript: [
					{ userMessage: 'an old question', steps: [], seeded: true },
					{ userMessage: 'forward my Slack mentions', steps: [] },
				],
			}),
			lane,
			buildDurationMs: 1,
		};
		const replayCase: WorkflowTestCase = {
			...scenarioCase(['happy-path']),
			conversation: undefined,
			seed: { mode: 'replay', threadId: 't-1', project: 'instance-ai' },
		} as WorkflowTestCase;
		const pipeline = createCasePipeline(
			makeDeps(makeOrchestrator(cached), {
				testCaseByFileSlug: new Map([['case-a', replayCase]]),
			}),
		);

		await pipeline.runRow(rowInputs('happy-path'));

		expect(vi.mocked(lane.tracedExecute).mock.calls[0][0]).toMatchObject({
			liveTurn: 'forward my Slack mentions',
		});
	});

	// A staged prior run that produced no execution record leaves the case grading
	// against history the instance does not have. The biting case is a build that
	// SUCCEEDED: `buildFailedOnInfra` returns false there, so without this branch the
	// row would be scored as an agent failure on a premise that never existed.
	it('routes a successful build with a failed prior run to framework_issue', async () => {
		const lane = makeLane();
		const cached: CachedBuild = {
			build: { ...okBuild(), priorRunFailed: 'seedWf1: fetch failed' },
			lane,
			buildDurationMs: 42,
		};
		const orchestrator = makeOrchestrator(cached);
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			buildSuccess: true,
			passed: false,
			// Not graded rather than failed — stays out of the builder's baseline.
			incomplete: true,
			failureCategory: 'framework_issue',
			attribution: 'framework_issue',
		});
		expect(String(output.reasoning)).toContain('premise is missing');
		// The scenario must never run: its result would describe absent history.
		expect(vi.mocked(lane.tracedExecute)).not.toHaveBeenCalled();
	});

	// A full tenant quota says nothing about the agent, so the run is not graded.
	it('keeps a build that hit the sandbox quota out of the pass rate', async () => {
		const lane = makeLane();
		const cached: CachedBuild = {
			build: { ...okBuild(), success: false, sandboxQuotaExceeded: true },
			lane,
			buildDurationMs: 42,
		};
		const pipeline = createCasePipeline(makeDeps(makeOrchestrator(cached)));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			passed: false,
			incomplete: true,
			failureCategory: 'framework_issue',
			attribution: 'framework_issue',
		});
		expect(String(output.reasoning)).toContain('tenant quota was full');
		expect(vi.mocked(lane.tracedExecute)).not.toHaveBeenCalled();
	});

	// Unlike a missing premise, a run that did not start clean still counts, so a leak
	// shows in the pass rate. The attribution keeps it out of the builder's numbers.
	it("fails a build that read another build's workflow as framework_issue, and counts it", async () => {
		const lane = makeLane();
		const cached: CachedBuild = {
			build: { ...okBuild(), foreignWorkflowReads: ['other-wf'] },
			lane,
			buildDurationMs: 42,
		};
		const pipeline = createCasePipeline(makeDeps(makeOrchestrator(cached)));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			passed: false,
			failureCategory: 'framework_issue',
			attribution: 'framework_issue',
		});
		expect(output.incomplete).toBeFalsy();
		expect(String(output.reasoning)).toContain('another build');
		expect(vi.mocked(lane.tracedExecute)).not.toHaveBeenCalled();
	});

	// A timeout outranks the fault, as on every other timed-out build.
	it("keeps a timed-out build that read another build's workflow out of the pass rate", async () => {
		const lane = makeLane();
		const timeout = { kind: 'turn' as const, turn: 2, elapsedMs: 900_400 };
		const cached: CachedBuild = {
			build: okBuild({ timeout, foreignWorkflowReads: ['other-wf'] }),
			lane,
			buildDurationMs: 42,
		};
		const pipeline = createCasePipeline(makeDeps(makeOrchestrator(cached)));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			passed: false,
			incomplete: true,
			attribution: 'timeout',
			failureCategory: 'build_timeout',
			buildTimeout: timeout,
		});
		expect(vi.mocked(lane.tracedExecute)).not.toHaveBeenCalled();
	});

	it('preserves agent metadata when a prior run failed', async () => {
		const lane = makeLane();
		const build = okBuild({
			priorRunFailed: 'seedWf1: fetch failed',
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
		});
		const orchestrator = makeOrchestrator({ build, lane, buildDurationMs: 42 });
		const agentArtifact = {
			agentId: 'agent-1',
			config: { name: 'Support agent' },
			skills: {},
		};
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				agentContextByKey: new Map([
					['0:case-a', Promise.resolve({ rendered: 'AGENT CONTEXT', artifact: agentArtifact })],
				]),
			}),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			incomplete: true,
			failureCategory: 'framework_issue',
			agentId: 'agent-1',
			agentContext: 'AGENT CONTEXT',
			agentArtifact,
		});
		expect(vi.mocked(lane.tracedExecute)).not.toHaveBeenCalled();
	});

	it('keeps everything when --keep-workflows is set', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecute).mockResolvedValue({
			success: true,
			score: 1,
			reasoning: 'works',
		} as never);
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 });
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, { args: { timeoutMs: 900_000, keepWorkflows: true } as CliArgs }),
		);

		await pipeline.runRow(rowInputs('happy-path'));

		expect(vi.mocked(cleanupBuild)).not.toHaveBeenCalled();
		expect(orchestrator.buildCache.size).toBe(1);
	});

	it('cleans up only after the last row of a multi-scenario case', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecute).mockResolvedValue({
			success: true,
			score: 1,
			reasoning: 'works',
		} as never);
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 });
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', scenarioCase(['s1', 's2'])]]),
			}),
		);

		await pipeline.runRow(rowInputs('s1'));
		expect(vi.mocked(cleanupBuild)).not.toHaveBeenCalled();

		await pipeline.runRow(rowInputs('s2'));
		expect(vi.mocked(cleanupBuild)).toHaveBeenCalledTimes(1);
	});

	it('returns a build_failure row when the build failed for agent reasons', async () => {
		const lane = makeLane();
		const orchestrator = makeOrchestrator({
			build: okBuild({ success: false, workflowId: undefined, error: 'agent gave up' }),
			lane,
			buildDurationMs: 5,
		});
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			buildSuccess: false,
			passed: false,
			failureCategory: 'build_failure',
			execErrors: ['agent gave up'],
		});
	});

	it('grades the saved workflow of a timed-out conversation but keeps the row out of the pass rate', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecute).mockResolvedValue({
			success: true,
			score: 1,
			reasoning: 'the saved workflow handles the scenario',
		} as never);
		const timeout = { kind: 'turn' as const, turn: 3, elapsedMs: 900_400 };
		const orchestrator = makeOrchestrator({
			build: okBuild({ timeout }),
			lane,
			buildDurationMs: 1_500_000,
		});
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(vi.mocked(lane.tracedExecute)).toHaveBeenCalledTimes(1);
		expect(output).toMatchObject({
			buildSuccess: true,
			passed: true,
			reasoning: 'the saved workflow handles the scenario',
			incomplete: true,
			attribution: 'timeout',
			failureCategory: 'build_timeout',
			buildTimeout: timeout,
		});
	});

	it('stamps a timed-out conversation that saved nothing as build_timeout, not build_failure', async () => {
		const lane = makeLane();
		const timeout = { kind: 'inactivity' as const, turn: 1, elapsedMs: 240_100 };
		const orchestrator = makeOrchestrator({
			build: okBuild({
				success: false,
				workflowId: undefined,
				error: 'Run timed out after 240100ms (inactivity budget, user turn 1)',
				timeout,
			}),
			lane,
			buildDurationMs: 5,
		});
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(vi.mocked(lane.tracedExecute)).not.toHaveBeenCalled();
		expect(output).toMatchObject({
			buildSuccess: false,
			passed: false,
			incomplete: true,
			attribution: 'timeout',
			failureCategory: 'build_timeout',
			buildTimeout: timeout,
			execErrors: ['Run timed out after 240100ms (inactivity budget, user turn 1)'],
		});
	});

	it('classifies transport-failed builds as framework_issue, not build_failure', async () => {
		const lane = makeLane();
		const orchestrator = makeOrchestrator({
			build: okBuild({
				success: false,
				workflowId: undefined,
				error: 'fetch failed',
				transportFailure: true,
			}),
			lane,
			buildDurationMs: 5,
		});
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output.failureCategory).toBe('framework_issue');
	});

	it('stamps the pinned root cause on a provider-outage build so LangTracer sees infra', async () => {
		const lane = makeLane();
		const orchestrator = makeOrchestrator({
			build: okBuild({
				success: false,
				workflowId: undefined,
				error: 'Agent error: Internal server error; No output generated.',
				transportFailure: true,
				providerOutage: 'provider HTTP 529: Overloaded',
			}),
			lane,
			buildDurationMs: 5,
		});
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output.failureCategory).toBe('framework_issue');
		expect(output.rootCause).toBe(`${PROVIDER_OUTAGE_ROOT_CAUSE}: provider HTTP 529: Overloaded`);
	});

	it('scores a build-only sentinel row from the expectation verdicts', async () => {
		const lane = makeLane();
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 7 });
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', scenarioCase([])]]),
				buildExpectationsByKey: new Map([
					[
						'0:case-a',
						Promise.resolve([
							{ expectation: 'sends a digest', pass: true, reason: 'found it' },
							{ expectation: 'no code node', pass: false, reason: 'code node present' },
						]),
					],
				]),
			}),
		);

		const output = await pipeline.runRow(rowInputs(BUILD_ONLY_SCENARIO_NAME));

		// One failing verdict → the sentinel row fails, and verdicts ride along.
		expect(output.buildSuccess).toBe(true);
		expect(output.passed).toBe(false);
		expect(output.expectationResults).toHaveLength(2);
		expect(lane.tracedExecute).not.toHaveBeenCalled();
	});

	it('retries a transient scenario-execution error before giving up', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecute)
			.mockRejectedValueOnce(new Error('fetch failed'))
			.mockResolvedValueOnce({ success: true, score: 1, reasoning: 'works' } as never);
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 });
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output.passed).toBe(true);
		expect(lane.tracedExecute).toHaveBeenCalledTimes(2);
	});

	it('converts a build-phase throw into a framework_issue row instead of rejecting', async () => {
		const lane = makeLane();
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 });
		vi.mocked(orchestrator.getOrBuild).mockRejectedValue(new Error('lane exploded'));
		const pipeline = createCasePipeline(makeDeps(orchestrator));

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			buildSuccess: false,
			passed: false,
			failureCategory: 'framework_issue',
			execErrors: ['lane exploded'],
		});
	});

	describe('a scenario graded by expectations', () => {
		const gradedCase = (): WorkflowTestCase => {
			const testCase = scenarioCase(['happy-path']);
			const [scenario] = testCase.executionScenarios ?? [];
			if (scenario) scenario.expectations = ['Quotes the price'];
			return testCase;
		};

		it('marks its row, so the baseline does not count it as a scenario trial', async () => {
			const lane = makeLane();
			vi.mocked(lane.tracedExecute).mockResolvedValue({
				success: true,
				score: 1,
				reasoning: 'ok',
			} as never);
			const pipeline = createCasePipeline(
				makeDeps(makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 }), {
					testCaseByFileSlug: new Map([['case-a', gradedCase()]]),
				}),
			);

			const output = await pipeline.runRow(rowInputs('happy-path'));

			expect(output.expectationGraded).toBe(true);
		});

		it('marks a build-phase framework_issue row too', async () => {
			const lane = makeLane();
			const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 });
			vi.mocked(orchestrator.getOrBuild).mockRejectedValue(new Error('lane exploded'));
			const pipeline = createCasePipeline(
				makeDeps(orchestrator, { testCaseByFileSlug: new Map([['case-a', gradedCase()]]) }),
			);

			const output = await pipeline.runRow(rowInputs('happy-path'));

			expect(output).toMatchObject({ failureCategory: 'framework_issue', expectationGraded: true });
		});

		it('leaves a scenario without expectations unmarked', async () => {
			const lane = makeLane();
			vi.mocked(lane.tracedExecute).mockResolvedValue({
				success: true,
				score: 1,
				reasoning: 'ok',
			} as never);
			const pipeline = createCasePipeline(
				makeDeps(makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 })),
			);

			const output = await pipeline.runRow(rowInputs('happy-path'));

			expect(output.expectationGraded).toBeUndefined();
		});
	});

	it('routes agent-anchored builds through the agent scenario path', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecuteAgent).mockResolvedValue({
			success: true,
			score: 1,
			reasoning: 'agent did it',
			agentEvalResult: { errors: [] },
		} as never);
		const build = okBuild({
			workflowId: undefined,
			workflowJsons: [],
			transcript: [] as never,
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
		});
		const orchestrator = makeOrchestrator({ build, lane, buildDurationMs: 3 });
		const agentArtifact = {
			agentId: 'agent-1',
			config: { name: 'Support agent', model: 'openai/gpt-5-mini' },
			skills: {},
		};
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				agentContextByKey: new Map([
					['0:case-a', Promise.resolve({ rendered: 'AGENT CONTEXT', artifact: agentArtifact })],
				]),
			}),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			buildSuccess: true,
			passed: true,
			agentId: 'agent-1',
			agentContext: 'AGENT CONTEXT',
			agentArtifact,
			reasoning: 'agent did it',
		});
		expect(lane.tracedExecute).not.toHaveBeenCalled();
		expect(lane.tracedExecuteAgent).toHaveBeenCalledTimes(1);
	});

	it('records the turns an agent run got through before it failed', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecuteAgent).mockRejectedValue(
			new AgentRunError('FRAMEWORK ISSUE: the simulated user failed — rate limited', 2),
		);
		const build = okBuild({
			workflowId: undefined,
			workflowJsons: [],
			transcript: [] as never,
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
		});
		const pipeline = createCasePipeline(
			makeDeps(makeOrchestrator({ build, lane, buildDurationMs: 3 })),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({ attribution: 'framework_issue', agentTurnCount: 2 });
		expect(output.execDurationMs).toEqual(expect.any(Number));
	});

	it('records no turns for a direct case whose setup threw', async () => {
		const lane = makeLane();
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 });
		vi.mocked(orchestrator.getOrBuild).mockRejectedValue(new Error('restore exploded'));
		const directCase = { ...scenarioCase(['happy-path']), agentRun: {} };
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, { testCaseByFileSlug: new Map([['case-a', directCase]]) }),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({ failureCategory: 'framework_issue', agentTurnCount: 0 });
	});

	it('records no turns for an agent run that failed before its first turn', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecuteAgent).mockRejectedValue(new Error('restore failed'));
		const build = okBuild({
			workflowId: undefined,
			workflowJsons: [],
			transcript: [] as never,
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
		});
		const pipeline = createCasePipeline(
			makeDeps(makeOrchestrator({ build, lane, buildDurationMs: 3 })),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output.agentTurnCount).toBe(0);
	});

	it('carries the agent scenario expectation verdicts and turn count on its row', async () => {
		const lane = makeLane();
		const verdict = { expectation: 'happy-path › Quotes the price', pass: false, reason: 'no' };
		vi.mocked(lane.tracedExecuteAgent).mockResolvedValue({
			success: false,
			score: 0,
			reasoning: 'Failed expectations',
			agentEvalResult: { errors: [] },
			expectationResults: [verdict],
			agentTurnCount: 4,
			agentTranscript: [{ userMessage: 'hi', steps: [{ kind: 'agent-text', text: 'hello' }] }],
		} as never);
		const build = okBuild({
			workflowId: undefined,
			workflowJsons: [],
			transcript: [] as never,
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
		});
		const pipeline = createCasePipeline(
			makeDeps(makeOrchestrator({ build, lane, buildDurationMs: 3 })),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output.scenarioExpectationResults).toEqual([verdict]);
		expect(output.agentTurnCount).toBe(4);
		expect(output.agentTranscript).toEqual([
			{ userMessage: 'hi', steps: [{ kind: 'agent-text', text: 'hello' }] },
		]);
	});

	it('does not run a draft Agent and owns the red as framework_issue when no LLM credential was declared', async () => {
		const lane = makeLane();
		const build = okBuild({
			workflowId: undefined,
			workflowJsons: [],
			transcript: [] as never,
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
		});
		const orchestrator = makeOrchestrator({ build, lane, buildDurationMs: 3 });
		const draftArtifact = { agentId: 'agent-1', config: { name: 'Draft', model: '' }, skills: {} };
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				agentContextByKey: new Map([
					['0:case-a', Promise.resolve({ rendered: 'AGENT CONTEXT', artifact: draftArtifact })],
				]),
			}),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({
			passed: false,
			agentId: 'agent-1',
			attribution: 'framework_issue',
			failureCategory: 'framework_issue',
			agentTurnCount: 0,
		});
		expect(lane.tracedExecuteAgent).not.toHaveBeenCalled();
	});

	it('counts googlePalmApi as a declared LLM credential', async () => {
		const lane = makeLane();
		const build = okBuild({
			workflowId: undefined,
			workflowJsons: [],
			transcript: [] as never,
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
		});
		const orchestrator = makeOrchestrator({ build, lane, buildDurationMs: 3 });
		const draftArtifact = { agentId: 'agent-1', config: { name: 'Draft', model: '' }, skills: {} };
		const testCase = { ...scenarioCase(['happy-path']), credentials: [{ type: 'googlePalmApi' }] };
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', testCase]]),
				agentContextByKey: new Map([
					['0:case-a', Promise.resolve({ rendered: 'AGENT CONTEXT', artifact: draftArtifact })],
				]),
			}),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({ passed: false, attribution: 'builder_issue' });
	});

	it('owns a draft Agent as builder_issue when the case declared an LLM credential', async () => {
		const lane = makeLane();
		const build = okBuild({
			workflowId: undefined,
			workflowJsons: [],
			transcript: [] as never,
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
		});
		const orchestrator = makeOrchestrator({ build, lane, buildDurationMs: 3 });
		const draftArtifact = { agentId: 'agent-1', config: { name: 'Draft', model: '' }, skills: {} };
		const testCase = { ...scenarioCase(['happy-path']), credentials: [{ type: 'openAiApi' }] };
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', testCase]]),
				agentContextByKey: new Map([
					['0:case-a', Promise.resolve({ rendered: 'AGENT CONTEXT', artifact: draftArtifact })],
				]),
			}),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({ passed: false, attribution: 'builder_issue' });
		expect(lane.tracedExecuteAgent).not.toHaveBeenCalled();
	});

	describe('a seeded Agent whose model has no declared credential', () => {
		// The restore binds a seeded Agent's model only to a declared credential of
		// its provider's type, and the builder sees only declared credentials. With
		// none declared, the Agent cannot run whatever the builder does.
		const lowTier = (model: string) => ({ modelsByDifficulty: { low: { model, credential: '' } } });
		const seededCase = (credentials: TestCaseCredential[] = [], subAgents?: object) => ({
			...scenarioCase(['happy-path']),
			credentials,
			seed: {
				mode: 'inline',
				messages: [],
				agents: [
					{
						id: 'seed-agent',
						config: { name: 'Support', model: 'anthropic/claude-sonnet-5-5', subAgents },
					},
				],
			},
		});
		// A declared Anthropic credential only runs with a real key behind it.
		beforeEach(() => {
			vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		const runWith = async (opts: {
			testCase: object;
			createdAgentIds: string[];
			model: string;
			subAgents?: object;
			resolutions?: AgentModelResolution[];
			build?: object;
			scenarioName?: string;
		}) => {
			const lane = makeLane();
			vi.mocked(lane.tracedExecuteAgent).mockResolvedValue({
				success: false,
				score: 0,
				reasoning: 'runtime failed',
				agentEvalResult: { errors: [] },
			} as never);
			const build = okBuild({
				workflowId: undefined,
				workflowJsons: [],
				transcript: [] as never,
				artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
				createdAgentIds: opts.createdAgentIds,
				...opts.build,
			});
			const orchestrator = makeOrchestrator({ build, lane, buildDurationMs: 3 });
			const artifact = {
				agentId: 'agent-1',
				config: { name: 'Support', model: opts.model, subAgents: opts.subAgents },
				skills: {},
			};
			const pipeline = createCasePipeline(
				makeDeps(orchestrator, {
					testCaseByFileSlug: new Map([['case-a', opts.testCase as never]]),
					agentContextByKey: new Map([
						['0:case-a', Promise.resolve({ rendered: 'AGENT CONTEXT', artifact })],
					]),
					...(opts.resolutions
						? { agentModelResolutionsByFileSlug: new Map([['case-a', opts.resolutions]]) }
						: {}),
				}),
			);
			return {
				output: await pipeline.runRow(rowInputs(opts.scenarioName ?? 'happy-path')),
				lane,
			};
		};

		it('is not run, and the red is the framework_issue', async () => {
			const { output, lane } = await runWith({
				testCase: seededCase(),
				createdAgentIds: ['agent-1'],
				model: 'anthropic/claude-sonnet-5-5',
			});

			expect(output).toMatchObject({ passed: false, attribution: 'framework_issue' });
			expect(output.reasoning).toContain('anthropicApi');
			expect(lane.tracedExecuteAgent).not.toHaveBeenCalled();
		});

		it('runs when the case declares a credential of the model provider', async () => {
			const { lane } = await runWith({
				testCase: seededCase([{ type: 'anthropicApi', realModelKey: true }]),
				createdAgentIds: ['agent-1'],
				model: 'anthropic/claude-sonnet-5-5',
			});

			expect(lane.tracedExecuteAgent).toHaveBeenCalledTimes(1);
		});

		it('is not run when the declared credential has only a placeholder key', async () => {
			vi.stubEnv('ANTHROPIC_API_KEY', '');
			vi.stubEnv('N8N_AI_ANTHROPIC_KEY', '');

			const { output, lane } = await runWith({
				testCase: seededCase([{ type: 'anthropicApi', realModelKey: true }]),
				createdAgentIds: ['agent-1'],
				model: 'anthropic/claude-sonnet-5-5',
			});

			expect(output).toMatchObject({
				passed: false,
				attribution: 'framework_issue',
				execErrors: ['No real key for anthropicApi'],
			});
			expect(lane.tracedExecuteAgent).not.toHaveBeenCalled();
		});

		it('skips, without counting, an Agent the resolver could not map', async () => {
			const resolution: AgentModelResolution = {
				modelResolution: 'skipped',
				originalModel: 'anthropic/claude-sonnet-5-5',
				slots: [],
				droppedOptions: [],
				credentialTypes: [],
				embeddings: 'none',
				tags: [],
				skip: {
					kind: 'no-model-mapping',
					reason: 'no model mapping for anthropic/claude-sonnet-5-5',
				},
			};

			const { output, lane } = await runWith({
				testCase: seededCase([{ type: 'anthropicApi', realModelKey: true }]),
				createdAgentIds: ['agent-1'],
				model: 'anthropic/claude-sonnet-5-5',
				resolutions: [resolution],
			});

			expect(output).toMatchObject({
				passed: false,
				incomplete: true,
				execErrors: ['Skipped: no model mapping'],
				modelResolution: resolution,
			});
			expect(lane.tracedExecuteAgent).not.toHaveBeenCalled();
		});

		it('records the model resolution on a run', async () => {
			const resolution: AgentModelResolution = {
				modelResolution: 'comparable',
				originalModel: 'azure-openai/my-deployment',
				actualModel: 'anthropic/claude-sonnet-5-5',
				slots: [],
				droppedOptions: [],
				credentialTypes: ['anthropicApi'],
				embeddings: 'none',
				tags: ['model-fallback'],
			};

			const { output, lane } = await runWith({
				testCase: seededCase([{ type: 'anthropicApi', realModelKey: true }]),
				createdAgentIds: ['agent-1'],
				model: 'anthropic/claude-sonnet-5-5',
				resolutions: [resolution],
			});

			expect(lane.tracedExecuteAgent).toHaveBeenCalledTimes(1);
			expect(output.modelResolution).toEqual(resolution);
		});

		it.each([
			['a harness fault', { build: { priorRunFailed: 'seedWf1: fetch failed' } }],
			['a build-only row', { scenarioName: BUILD_ONLY_SCENARIO_NAME }],
		])('records the model resolution on %s', async (_, opts) => {
			const resolution: AgentModelResolution = {
				modelResolution: 'direct',
				originalModel: 'anthropic/claude-sonnet-5-5',
				actualModel: 'anthropic/claude-sonnet-5-5',
				slots: [],
				droppedOptions: [],
				credentialTypes: ['anthropicApi'],
				embeddings: 'none',
				tags: [],
			};

			const { output } = await runWith({
				testCase: seededCase([{ type: 'anthropicApi', realModelKey: true }]),
				createdAgentIds: ['agent-1'],
				model: 'anthropic/claude-sonnet-5-5',
				resolutions: [resolution],
				...opts,
			});

			expect(output.modelResolution).toEqual(resolution);
		});

		it('never blames the framework for an Agent the builder built', async () => {
			// Not among the restored ids: the live turn created it.
			const { output, lane } = await runWith({
				testCase: seededCase(),
				createdAgentIds: ['seed-restored-elsewhere'],
				model: 'anthropic/claude-sonnet-5-5',
			});

			expect(lane.tracedExecuteAgent).toHaveBeenCalledTimes(1);
			expect(output.attribution).not.toBe('framework_issue');
		});

		it('checks a seeded sub-agent model the same way', async () => {
			const { output, lane } = await runWith({
				testCase: seededCase(
					[{ type: 'anthropicApi', realModelKey: true }],
					lowTier('openai/gpt-4.1-nano'),
				),
				createdAgentIds: ['agent-1'],
				model: 'anthropic/claude-sonnet-5-5',
				subAgents: lowTier('openai/gpt-4.1-nano'),
			});

			expect(output).toMatchObject({ passed: false, attribution: 'framework_issue' });
			expect(output.reasoning).toContain('openAiApi');
			expect(lane.tracedExecuteAgent).not.toHaveBeenCalled();
		});

		it('never blames the framework for a sub-agent model the builder changed', async () => {
			const { lane } = await runWith({
				testCase: seededCase(
					[{ type: 'anthropicApi', realModelKey: true }],
					lowTier('openai/gpt-4.1-nano'),
				),
				createdAgentIds: ['agent-1'],
				model: 'anthropic/claude-sonnet-5-5',
				subAgents: lowTier('xai/grok-4'),
			});

			expect(lane.tracedExecuteAgent).toHaveBeenCalledTimes(1);
		});

		it('never blames the framework when the builder changed the seeded model', async () => {
			const { output, lane } = await runWith({
				testCase: seededCase(),
				createdAgentIds: ['agent-1'],
				model: 'xai/grok-4',
			});

			expect(lane.tracedExecuteAgent).toHaveBeenCalledTimes(1);
			expect(output.attribution).not.toBe('framework_issue');
		});
	});
});

function deferred(): { promise: Promise<unknown>; resolve: (v: unknown) => void } {
	let resolve!: (v: unknown) => void;
	const promise = new Promise<unknown>((r) => (resolve = r));
	return { promise, resolve };
}

describe('seed-table scenarios (TRUST-311 parity)', () => {
	function seededCase(names: string[]): WorkflowTestCase {
		return {
			...scenarioCase(names),
			executionScenarios: names.map((name) => ({
				name,
				description: 'd',
				dataSetup: 's',
				successCriteria: 'c',
				seedDataTables: [
					{
						id: 'seed-table-1',
						name: 'Jobs',
						columns: [{ name: 'id', type: 'string' as const }],
						rows: [{ id: 'row_001' }],
					},
				],
			})),
		};
	}

	it('merges the authored scenario and passes the build seed context to execution', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecute).mockResolvedValue({
			success: true,
			score: 1,
			reasoning: 'ok',
		} as never);
		const orchestrator = makeOrchestrator({
			build: okBuild({ threadId: 'thread-1', seededScenarioTableIdsByName: { Jobs: 'dt-real-1' } }),
			lane,
			buildDurationMs: 1,
		});
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', seededCase(['happy-path'])]]),
			}),
		);

		await pipeline.runRow(rowInputs('happy-path'));

		expect(lane.tracedExecute).toHaveBeenCalledWith(
			expect.objectContaining({
				scenario: expect.objectContaining({
					seedDataTables: [expect.objectContaining({ name: 'Jobs' })],
				}) as unknown,
				seedContext: { threadId: 'thread-1', tableIdsByName: { Jobs: 'dt-real-1' } },
			}),
		);
	});

	it('refuses to run a seeded scenario when the build carries no seeded-table mapping', async () => {
		const lane = makeLane();
		// MCP/prebuilt-shaped build: success, but no thread or table mapping —
		// running would grade the workflow against empty tables.
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 });
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', seededCase(['happy-path'])]]),
			}),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(lane.tracedExecute).not.toHaveBeenCalled();
		expect(output).toMatchObject({
			passed: false,
			failureCategory: 'framework_issue',
			reasoning: expect.stringContaining('no seeded-table mapping') as unknown,
		});
	});

	const seededAgentBuild = (overrides: Partial<BuildResult> = {}) =>
		okBuild({
			workflowId: undefined,
			workflowJsons: [],
			transcript: [] as never,
			artifactRefs: [{ type: 'agent', id: 'agent-1' }] as never,
			...overrides,
		});
	const runnableAgentContext = () =>
		new Map([
			[
				'0:case-a',
				Promise.resolve({
					rendered: 'AGENT CONTEXT',
					artifact: {
						agentId: 'agent-1',
						config: { name: 'Support agent', model: 'openai/gpt-5-mini' },
						skills: {},
					},
				}),
			],
		]);

	it('passes the build seed context to an agent scenario', async () => {
		const lane = makeLane();
		vi.mocked(lane.tracedExecuteAgent).mockResolvedValue({
			success: true,
			score: 1,
			reasoning: 'agent did it',
			agentEvalResult: { errors: [] },
		} as never);
		const orchestrator = makeOrchestrator({
			build: seededAgentBuild({
				threadId: 'thread-1',
				seededScenarioTableIdsByName: { Jobs: 'dt-real-1' },
			}),
			lane,
			buildDurationMs: 1,
		});
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', seededCase(['happy-path'])]]),
				agentContextByKey: runnableAgentContext(),
			}),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(output).toMatchObject({ passed: true, agentId: 'agent-1' });
		expect(lane.tracedExecuteAgent).toHaveBeenCalledWith(
			expect.objectContaining({
				scenario: expect.objectContaining({
					seedDataTables: [expect.objectContaining({ name: 'Jobs' })],
				}) as unknown,
				seedContext: { threadId: 'thread-1', tableIdsByName: { Jobs: 'dt-real-1' } },
			}),
		);
	});

	it('refuses to run a seeded agent scenario when the build carries no seeded-table mapping', async () => {
		const lane = makeLane();
		const orchestrator = makeOrchestrator({ build: seededAgentBuild(), lane, buildDurationMs: 1 });
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', seededCase(['happy-path'])]]),
				agentContextByKey: runnableAgentContext(),
			}),
		);

		const output = await pipeline.runRow(rowInputs('happy-path'));

		expect(lane.tracedExecuteAgent).not.toHaveBeenCalled();
		expect(output).toMatchObject({
			passed: false,
			agentId: 'agent-1',
			failureCategory: 'framework_issue',
			reasoning: expect.stringContaining('no seeded-table mapping') as unknown,
		});
	});

	it('serializes rows of a seeded case so table reseeding cannot interleave', async () => {
		const lane = makeLane();
		const started: string[] = [];
		const first = deferred();
		const second = deferred();
		vi.mocked(lane.tracedExecute).mockImplementation(((execArgs: {
			scenario: { name: string };
		}) => {
			started.push(execArgs.scenario.name);
			return (started.length === 1 ? first.promise : second.promise) as never;
		}) as never);
		const orchestrator = makeOrchestrator({
			build: okBuild({ threadId: 'thread-1', seededScenarioTableIdsByName: { Jobs: 'dt-real-1' } }),
			lane,
			buildDurationMs: 1,
		});
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', seededCase(['s1', 's2'])]]),
			}),
		);

		const rows = Promise.all([pipeline.runRow(rowInputs('s1')), pipeline.runRow(rowInputs('s2'))]);
		await vi.waitFor(() => expect(started).toHaveLength(1));
		for (let i = 0; i < 5; i++) await Promise.resolve();
		// The second seeded row must not start while the first still runs.
		expect(started).toEqual(['s1']);

		first.resolve({ success: true, score: 1, reasoning: 'ok' });
		await vi.waitFor(() => expect(started).toHaveLength(2));
		second.resolve({ success: true, score: 1, reasoning: 'ok' });
		await rows;
	});

	it('does not serialize rows of an unseeded case', async () => {
		const lane = makeLane();
		const started: string[] = [];
		const first = deferred();
		const second = deferred();
		vi.mocked(lane.tracedExecute).mockImplementation(((execArgs: {
			scenario: { name: string };
		}) => {
			started.push(execArgs.scenario.name);
			return (started.length === 1 ? first.promise : second.promise) as never;
		}) as never);
		const orchestrator = makeOrchestrator({ build: okBuild(), lane, buildDurationMs: 1 });
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, {
				testCaseByFileSlug: new Map([['case-a', scenarioCase(['s1', 's2'])]]),
			}),
		);

		const rows = Promise.all([pipeline.runRow(rowInputs('s1')), pipeline.runRow(rowInputs('s2'))]);
		await vi.waitFor(() => expect(started).toHaveLength(2));
		first.resolve({ success: true, score: 1, reasoning: 'ok' });
		second.resolve({ success: true, score: 1, reasoning: 'ok' });
		await rows;
	});
});

describe('scenarios queue on the backend state they reset', () => {
	const TRIGGER = 'n8n-nodes-base.manualTrigger';
	const dedupeWorkflow = (id: string) =>
		({ id, nodes: [{ type: TRIGGER }, { type: 'n8n-nodes-base.removeDuplicates' }] }) as never;

	function laneWithTwoDeferredRuns() {
		const lane = makeLane();
		const started: string[] = [];
		const first = deferred();
		const second = deferred();
		vi.mocked(lane.tracedExecute).mockImplementation(((execArgs: {
			scenario: { name: string };
		}) => {
			started.push(execArgs.scenario.name);
			return (started.length === 1 ? first.promise : second.promise) as never;
		}) as never);
		return { lane, started, first, second };
	}

	async function expectSerialized(
		rows: Promise<unknown>,
		started: string[],
		first: ReturnType<typeof deferred>,
		second: ReturnType<typeof deferred>,
	) {
		await vi.waitFor(() => expect(started).toHaveLength(1));
		for (let i = 0; i < 5; i++) await Promise.resolve();
		// The second row must not start while the first still runs.
		expect(started).toHaveLength(1);
		first.resolve({ success: true, score: 1, reasoning: 'ok' });
		await vi.waitFor(() => expect(started).toHaveLength(2));
		second.resolve({ success: true, score: 1, reasoning: 'ok' });
		await rows;
	}

	it('serializes scenarios routed to a deduping sibling, not only the first workflow', async () => {
		const { lane, started, first, second } = laneWithTwoDeferredRuns();
		// The first workflow has no trigger and no dedupe; the only runnable entry point dedupes.
		const build = okBuild({
			workflowId: 'wf-producer',
			workflowJsons: [
				{ id: 'wf-producer', nodes: [{ type: 'n8n-nodes-base.set' }] },
				dedupeWorkflow('wf-incidents'),
			] as never,
		});
		const pipeline = createCasePipeline(
			makeDeps(makeOrchestrator({ build, lane, buildDurationMs: 1 }), {
				testCaseByFileSlug: new Map([['case-a', scenarioCase(['s1', 's2'])]]),
			}),
		);
		const rows = Promise.all([pipeline.runRow(rowInputs('s1')), pipeline.runRow(rowInputs('s2'))]);
		await expectSerialized(rows, started, first, second);
	});

	it('serializes rows of different iterations that run the same prebuilt workflow', async () => {
		const { lane, started, first, second } = laneWithTwoDeferredRuns();
		// Prebuilt: no workflow JSON to read, one id shared by both iterations.
		const cached = {
			build: okBuild({ workflowId: 'wf-prebuilt', workflowJsons: [] }),
			lane,
			buildDurationMs: 1,
		};
		const orchestrator = makeOrchestrator(cached);
		orchestrator.buildCache.set('1:case-a', Promise.resolve(cached));
		const pipeline = createCasePipeline(
			makeDeps(orchestrator, { testCaseByFileSlug: new Map([['case-a', scenarioCase(['s1'])]]) }),
		);
		const rows = Promise.all([
			pipeline.runRow(rowInputs('s1')),
			pipeline.runRow({ ...rowInputs('s1'), _iteration: 1 }),
		]);
		await expectSerialized(rows, started, first, second);
	});

	it('serializes scenarios whose workflow binds a Data Table', async () => {
		const { lane, started, first, second } = laneWithTwoDeferredRuns();
		const build = okBuild({
			workflowJsons: [
				{
					id: 'wf-1',
					nodes: [
						{ type: TRIGGER },
						{
							type: 'n8n-nodes-base.dataTable',
							parameters: { dataTableId: { __rl: true, mode: 'id', value: 'dt-1' } },
						},
					],
				},
			] as never,
		});
		const pipeline = createCasePipeline(
			makeDeps(makeOrchestrator({ build, lane, buildDurationMs: 1 }), {
				testCaseByFileSlug: new Map([['case-a', scenarioCase(['s1', 's2'])]]),
			}),
		);
		const rows = Promise.all([pipeline.runRow(rowInputs('s1')), pipeline.runRow(rowInputs('s2'))]);
		await expectSerialized(rows, started, first, second);
	});

	it('does not wait on itself when two built workflows bind the same table', async () => {
		const { lane, started, first } = laneWithTwoDeferredRuns();
		const binds = (id: string) => ({
			id,
			nodes: [
				{
					type: 'n8n-nodes-base.dataTable',
					parameters: { dataTableId: { __rl: true, mode: 'name', value: 'Orders' } },
				},
			],
		});
		// No trigger in either workflow, so the run target is unknown and every
		// workflow's tables count.
		const build = okBuild({
			workflowId: 'wf-run',
			workflowJsons: [binds('wf-a'), binds('wf-b')] as never,
		});
		const pipeline = createCasePipeline(
			makeDeps(makeOrchestrator({ build, lane, buildDurationMs: 1 }), {
				testCaseByFileSlug: new Map([['case-a', scenarioCase(['s1'])]]),
			}),
		);
		const row = pipeline.runRow(rowInputs('s1'));
		await vi.waitFor(() => expect(started).toHaveLength(1));
		first.resolve({ success: true, score: 1, reasoning: 'ok' });
		await row;
	});

	it('does not serialize a case whose workflows neither deduplicate nor use a Data Table', async () => {
		const { lane, started, first, second } = laneWithTwoDeferredRuns();
		const build = okBuild({ workflowJsons: [{ id: 'wf-1', nodes: [{ type: TRIGGER }] }] as never });
		const pipeline = createCasePipeline(
			makeDeps(makeOrchestrator({ build, lane, buildDurationMs: 1 }), {
				testCaseByFileSlug: new Map([['case-a', scenarioCase(['s1', 's2'])]]),
			}),
		);
		const rows = Promise.all([pipeline.runRow(rowInputs('s1')), pipeline.runRow(rowInputs('s2'))]);
		await vi.waitFor(() => expect(started).toHaveLength(2));
		first.resolve({ success: true, score: 1, reasoning: 'ok' });
		second.resolve({ success: true, score: 1, reasoning: 'ok' });
		await rows;
	});
});
