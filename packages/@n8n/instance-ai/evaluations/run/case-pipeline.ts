// ---------------------------------------------------------------------------
// Case pipeline — the per-row execution phase of an eval run (TRUST-261).
// One row = one scenario of one case in one iteration (scenario-less cases get
// a single build-only sentinel row). `runRow` owns the whole row lifecycle:
// build lookup (via the build orchestrator), sentinel/build-fail short
// circuits, the agent and workflow scenario loops with transient retry,
// expectation-verdict attachment, the framework_issue guard that keeps infra
// errors from being scored as builder regressions, and eager per-build
// cleanup when a build's last row completes. Both drivers (LangSmith
// evaluate() and the direct loop) run rows through here.
// ---------------------------------------------------------------------------

import type { InstanceAiRunDebugResponse } from '@n8n/api-types';

import type { BuildOrchestrator } from './build-orchestrator';
import { directRunNeedsSerialScenarios, withSeedTableResets } from './direct-agent-run';
import { sentinelOutcomeFromVerdicts, type TargetOutput } from './reshape';
import { EvalUsageMeter } from '../../src/utils/eval-usage';
import type { CliArgs } from '../cli/args';
import {
	agentContextWithConfigOverrides,
	draftAgentVerdict,
	seededAgentConfig,
	seededAgentResolution,
	findAgentArtifactRef,
	type AgentScenarioContext,
} from '../harness/agent-execution';
import { AgentRunError } from '../harness/agent-conversation';
import {
	agentRunOptions,
	isDirectAgentRun,
	isExpectationGraded,
} from '../harness/agent-run-schema';
import { buildFailedOnInfra, harnessFault } from '../harness/build-workflow';
import { cleanupBuild, effectiveTimeoutMs } from '../harness/cleanup';
import type { EvalLogger } from '../harness/logger';
import { selectScenarioWorkflowId } from '../harness/scenario-execution';
import {
	scenariosRequireSerialSeeding,
	workflowDataTableKeys,
	workflowDeduplicates,
	type ScenarioSeedContext,
} from '../harness/seed-tables';
import {
	classifyScenarioExecutionError,
	extractErrorMessage,
	MAX_EXEC_ATTEMPTS,
	PROVIDER_OUTAGE_ROOT_CAUSE,
	shouldRetryScenarioExecution,
} from '../harness/transient-error';
import { BUILD_ONLY_SCENARIO_NAME, type DatasetExampleInputs } from '../langsmith/dataset-sync';
import type { AgentModelResolution } from '../credentials/model-resolver';
import type { BuildExpectationResult, ExecutionScenario, WorkflowTestCase } from '../types';

const NO_SEED_MAPPING_REASON =
	'Scenario declares seedDataTables but the build provided no seeded-table mapping ' +
	'(prebuilt builds do not seed data tables) — refusing to run without the declared rows';

/** Row inputs: the per-scenario fields (dataset example shape) plus the
 *  iteration tag the drivers stamp when expanding for N iterations. */
export type ScenarioRowInputs = DatasetExampleInputs & { _iteration?: number };

export interface CasePipelineDeps {
	args: CliArgs;
	logger: EvalLogger;
	testCaseByFileSlug: Map<string, WorkflowTestCase>;
	orchestrator: BuildOrchestrator;
	// Side-band state written at build time (by the orchestrator), read per row.
	buildExpectationsByKey: Map<string, Promise<BuildExpectationResult[]>>;
	agentContextByKey: Map<string, Promise<AgentScenarioContext>>;
	runDebugByThreadId: Map<string, Promise<InstanceAiRunDebugResponse[]>>;
	/** Usage of the eval's own model calls, per `iteration:fileSlug`. Filled here. */
	harnessUsageByKey: Map<string, EvalUsageMeter>;
	/** Own-model resolutions of each case's seeded Agents, positional to `seed.agents`. */
	agentModelResolutionsByFileSlug?: Map<string, AgentModelResolution[]>;
}

export interface CasePipeline {
	/** Run one scenario row to a TargetOutput. Never rejects: build-phase
	 *  throws and budget aborts come back as framework_issue rows so a driver
	 *  finalizes and persists every OTHER row's completed results. */
	runRow: (inputs: ScenarioRowInputs) => Promise<TargetOutput>;
}

/** The queue decision re-runs the routing the scenario will make; only the run itself logs it. */
const SILENT_LOGGER: EvalLogger = {
	info() {},
	verbose() {},
	success() {},
	warn() {},
	error() {},
	isVerbose: false,
};

/** Turns that got a reply before an Agent run failed: 0 unless the run says otherwise. */
function turnsBeforeError(error: unknown): number {
	return error instanceof AgentRunError ? error.turnCount : 0;
}

export function createCasePipeline(deps: CasePipelineDeps): CasePipeline {
	const {
		args,
		logger,
		testCaseByFileSlug,
		orchestrator,
		buildExpectationsByKey,
		agentContextByKey,
		runDebugByThreadId,
		harnessUsageByKey,
		agentModelResolutionsByFileSlug,
	} = deps;
	const { getOrBuild, buildCache } = orchestrator;

	function usageMeterFor(key: string): EvalUsageMeter {
		let meter = harnessUsageByKey.get(key);
		if (!meter) {
			meter = new EvalUsageMeter();
			harnessUsageByKey.set(key, meter);
		}
		return meter;
	}

	// Rows remaining per `iteration:fileSlug` build. When the last row of a
	// build finishes, its backend artifacts (workflow, data tables, thread — and
	// with the thread its sandbox) are deleted right away instead of at the end
	// of the run: sandboxes have no auto-cleanup, so end-of-run-only deletion
	// let the sandbox runner grow to ~15 GB over a full N=10 baseline.
	// --keep-workflows deliberately keeps everything, thread/sandbox included —
	// it's a debugging flag for small filtered runs, not baselines.
	const remainingRowsByKey = new Map<string, number>();

	function rowsPerCase(fileSlug: string): number {
		const scenarios = testCaseByFileSlug.get(fileSlug)?.executionScenarios?.length ?? 0;
		return Math.max(1, scenarios); // scenario-less cases get one build-only row
	}

	async function releaseCaseRow(iteration: number, fileSlug: string): Promise<void> {
		const key = `${String(iteration)}:${fileSlug}`;
		const remaining = (remainingRowsByKey.get(key) ?? rowsPerCase(fileSlug)) - 1;
		remainingRowsByKey.set(key, remaining);
		if (remaining > 0 || args.keepWorkflows) return;
		const cached = buildCache.get(key);
		if (!cached) return; // evicted (transport failure) — nothing to clean
		try {
			const { build, lane } = await cached;
			// Run-debug capture reads the thread — let it settle before deletion.
			if (build.threadId) await runDebugByThreadId.get(build.threadId)?.catch(() => {});
			// cleanupBuild also deletes any built agent (agent-anchored builds).
			const clean = await cleanupBuild(lane.runner.client, build, logger);
			if (!clean) {
				// Leave the entry in buildCache — the end-of-run pass retries it.
				logger.verbose(
					`  [cleanup] ${fileSlug} (iteration ${String(iteration)}) incomplete, retrying at end of run`,
				);
				return;
			}
			buildCache.delete(key);
			logger.verbose(`  [cleanup] ${fileSlug} (iteration ${String(iteration)}) artifacts deleted`);
		} catch {
			// Best-effort — a failed cleanup must never fail the row.
		}
	}

	// Per-build-key execution chain for seed-table cases (see runScenarioRow).
	const serialExecutionByKey = new Map<string, Promise<unknown>>();
	async function withSerialSeeding<T>(key: string, fn: () => Promise<T>): Promise<T> {
		const prev = serialExecutionByKey.get(key) ?? Promise.resolve();
		const next = prev.then(fn, fn);
		serialExecutionByKey.set(
			key,
			next.then(
				() => undefined,
				() => undefined,
			),
		);
		return await next;
	}

	/** An Agent row that ended in an error still records its turn count. */
	const agentTurnFields = (inputs: ScenarioRowInputs, error: unknown) => {
		const testCase = testCaseByFileSlug.get(inputs.testCaseFile);
		const agentRow = error instanceof AgentRunError || (testCase && isDirectAgentRun(testCase));
		return agentRow ? { agentTurnCount: turnsBeforeError(error) } : {};
	};

	/** A scenario graded by expectations says so on every row. The baseline
	 *  fetch counts such a row as a trial only when it has no verdicts. */
	const markExpectationGraded = (inputs: ScenarioRowInputs, output: TargetOutput): TargetOutput => {
		const scenario = testCaseByFileSlug
			.get(inputs.testCaseFile)
			?.executionScenarios?.find((s) => s.name === inputs.scenarioName);
		return scenario && isExpectationGraded(scenario)
			? { ...output, expectationGraded: true }
			: output;
	};

	const runRow = async (inputs: ScenarioRowInputs): Promise<TargetOutput> =>
		markExpectationGraded(inputs, await runRowOutcome(inputs));

	const runRowOutcome = async (inputs: ScenarioRowInputs): Promise<TargetOutput> => {
		const iteration = inputs._iteration ?? 0;
		try {
			// Only rows start builds, so a build and its judges count on the meter of its own case.
			return await usageMeterFor(`${String(iteration)}:${inputs.testCaseFile}`).run(
				async () => await runScenarioRow(inputs, iteration),
			);
		} catch (error: unknown) {
			// runScenarioRow guards scenario execution internally, but a build-phase
			// throw (getOrBuild) or a budget abort must not reject up to the driver
			// and abort the whole experiment — that would discard every OTHER row's
			// completed results. Record this row as an aborted (framework_issue)
			// output instead so the driver finalizes and writeEvalResults still runs.
			const message = extractErrorMessage(error);
			logger.error(`    ERROR [${inputs.scenarioName}] (${inputs.testCaseFile}): ${message}`);
			const classified = classifyScenarioExecutionError(message);
			return {
				buildSuccess: false,
				passed: false,
				score: 0,
				reasoning: classified.reasoning,
				failureCategory: classified.failureCategory,
				attribution: classified.attribution,
				rootCause: classified.rootCause,
				execErrors: [message],
				...agentTurnFields(inputs, error),
				buildDurationMs: 0,
				execDurationMs: 0,
				nodeCount: 0,
			};
		} finally {
			await releaseCaseRow(iteration, inputs.testCaseFile);
		}
	};

	const runScenarioRow = async (
		inputs: ScenarioRowInputs,
		iteration: number,
	): Promise<TargetOutput> => {
		// Rows carry only the per-scenario prose; the authored scenario is the
		// source of truth for typed extras (seedDataTables) — merge it back so
		// table-backed scenarios seed their declared rows in both drivers.
		const authoredScenarios = testCaseByFileSlug.get(inputs.testCaseFile)?.executionScenarios ?? [];
		const scenario: ExecutionScenario = authoredScenarios.find(
			(s) => s.name === inputs.scenarioName,
		) ?? {
			name: inputs.scenarioName,
			description: inputs.scenarioDescription,
			dataSetup: inputs.dataSetup,
			successCriteria: inputs.successCriteria,
		};

		const {
			build,
			lane: builtOnLane,
			buildDurationMs,
			buildSpend,
		} = await getOrBuild(iteration, inputs.testCaseFile);
		const cacheKey = `${String(iteration)}:${inputs.testCaseFile}`;
		// `claude` spend for this case's build (--build-via-mcp only). Rides on
		// every row of the case like buildDurationMs — dedupe per (iteration, case)
		// when summing (persist takes the first defined value per iteration).
		const buildSpendFields = buildSpend
			? { buildCostUsd: buildSpend.costUsd, buildTurns: buildSpend.turns }
			: {};

		// Agent-anchored build: scenarios target the agent and a missing workflow is
		// not a build failure (helper workflows are its tools) — mirrors the direct loop.
		const agentRef = findAgentArtifactRef(build.artifactRefs);
		const agentRunnable = agentRef !== undefined && build.transcript !== undefined;
		// Recorded on every row of a seeded Agent, including those not run or not scored.
		const modelResolution = agentRef
			? seededAgentResolution(
					agentModelResolutionsByFileSlug?.get(inputs.testCaseFile),
					build.createdAgentIds,
					agentRef.id,
				)
			: undefined;
		const modelResolutionFields = modelResolution ? { modelResolution } : {};

		// Stashed at build time with a `.catch` attached, so awaiting never rejects.
		// Awaited only after each branch's own work is done, keeping the judge off
		// the scenario critical path while persisting verdicts to run outputs.
		const verdictsPromise = buildExpectationsByKey.get(cacheKey);
		// Verdicts arrive already attributed (the orchestrator stamps them where it
		// still knows why the build ended) — attach them as-is.
		const attachExpectations = async (output: TargetOutput): Promise<TargetOutput> => {
			const verdicts = await verdictsPromise;
			// A conversation a budget ended is graded on what was saved by then, but
			// the iteration is neither a pass nor a failure: every row keeps its
			// verdict for the record and is stamped `timeout` + `incomplete`, which
			// keeps it out of the pass rate here and in lang-tracer.
			const stamped: TargetOutput = build.timeout
				? {
						...output,
						buildTimeout: build.timeout,
						incomplete: true,
						attribution: 'timeout',
						failureCategory: 'build_timeout',
					}
				: output;
			return verdicts && verdicts.length > 0
				? { ...stamped, expectationResults: verdicts }
				: stamped;
		};

		// A staged prior run that never produced an execution record leaves the case
		// grading against history the instance does not have. Checked BEFORE every other
		// branch, and independently of `build.success`, because the biting case is a build
		// that succeeded: `buildFailedOnInfra` returns false there, so the case would
		// otherwise be scored as an agent failure on a premise that never existed. A read of
		// another build's workflow takes the same route: the run did not start clean.
		const fault = harnessFault(build);
		if (fault) {
			const capturedAgent = agentRef ? await agentContextByKey.get(cacheKey) : undefined;
			return await attachExpectations({
				buildSuccess: build.success,
				...(agentRef ? { agentId: agentRef.id } : {}),
				...(capturedAgent ? { agentContext: capturedAgent.rendered } : {}),
				...(capturedAgent?.artifact ? { agentArtifact: capturedAgent.artifact } : {}),
				...modelResolutionFields,
				passed: false,
				// A missing premise is not graded, so it stays out of the pass rate. A counted
				// fault fails the run, but as framework_issue, not in the builder's baseline.
				...(fault.counted ? {} : { incomplete: true }),
				score: 0,
				reasoning: `${fault.counted ? 'Harness fault' : 'Not scored'}: ${fault.reason}`,
				failureCategory: 'framework_issue',
				attribution: 'framework_issue',
				execErrors: [fault.reason],
				...(agentRef ? { agentTurnCount: 0 } : {}),
				buildDurationMs,
				...buildSpendFields,
				execDurationMs: 0,
				nodeCount: build.workflowJsons[0]?.nodes.length ?? 0,
				threadId: build.threadId,
				workflowChecks: build.workflowChecks,
				workflowJson: build.workflowJsons[0],
				buildTrace: build.buildTrace,
			});
		}

		// Build-only case — the build plus its expectation judging (in getOrBuild) is the
		// whole test; skip execution. The sentinel's outcome IS the expectation verdicts,
		// so LangSmith pass metrics stay truthful for scenario-less cases. Checked before
		// the workflowId guard because answer-only cases legitimately end without a
		// workflow (workflowExpectedForCase).
		if (inputs.scenarioName === BUILD_ONLY_SCENARIO_NAME && (build.success || agentRunnable)) {
			const verdicts = await verdictsPromise;
			const outcome = sentinelOutcomeFromVerdicts(verdicts);
			const capturedAgent = agentRef ? await agentContextByKey.get(cacheKey) : undefined;
			return {
				buildSuccess: true,
				workflowId: build.workflowId,
				...(agentRef ? { agentId: agentRef.id } : {}),
				...(capturedAgent ? { agentContext: capturedAgent.rendered } : {}),
				...(capturedAgent?.artifact ? { agentArtifact: capturedAgent.artifact } : {}),
				...modelResolutionFields,
				passed: outcome.passed,
				score: outcome.score,
				reasoning: outcome.reasoning,
				failureCategory: outcome.failureCategory,
				attribution: outcome.attribution,
				...(outcome.incomplete ? { incomplete: true } : {}),
				execErrors: [],
				buildDurationMs,
				...buildSpendFields,
				execDurationMs: 0,
				nodeCount: build.workflowJsons[0]?.nodes.length ?? 0,
				threadId: build.threadId,
				workflowChecks: build.workflowChecks,
				workflowJson: build.workflowJsons[0],
				buildTrace: build.buildTrace,
				...(verdicts && verdicts.length > 0 ? { expectationResults: verdicts } : {}),
				// Same neutral stamp the scenario rows get (see `attachExpectations`).
				...(build.timeout
					? {
							buildTimeout: build.timeout,
							incomplete: true,
							attribution: 'timeout' as const,
							failureCategory: 'build_timeout',
						}
					: {}),
			};
		}

		if (!agentRunnable && (!build.success || !build.workflowId)) {
			return await attachExpectations({
				buildSuccess: false,
				passed: false,
				score: 0,
				reasoning: `Build failed: ${build.error ?? 'unknown'}`,
				// Seeding, transport and provider failures are harness/infra problems,
				// not agent build failures — keep them out of the build_failure bucket,
				// which lang-tracer's legacy map reads straight as `builder_issue`.
				// (A timed-out build is re-stamped in `attachExpectations`.)
				failureCategory:
					build.seedingFailed || build.transportFailure ? 'framework_issue' : 'build_failure',
				// The verdict lang-tracer actually stores. A provider outage is infra
				// at the source (TRUST-374/375) — it no longer has to be inferred from
				// the rootCause below.
				attribution: buildFailedOnInfra(build) ? 'framework_issue' : 'builder_issue',
				// Pinned marker kept as the fallback for readers on the legacy contract.
				...(build.providerOutage
					? { rootCause: `${PROVIDER_OUTAGE_ROOT_CAUSE}: ${build.providerOutage}` }
					: {}),
				execErrors: build.error ? [build.error] : [],
				buildDurationMs,
				...buildSpendFields,
				execDurationMs: 0,
				nodeCount: 0,
				threadId: build.threadId,
				workflowChecks: build.workflowChecks,
				buildTrace: build.buildTrace,
				planRejections: build.proxyDecisionStats?.rejection ?? 0,
			});
		}

		const seedThreadId = build.seedThreadId ?? build.threadId;
		const seedContext: ScenarioSeedContext | undefined =
			seedThreadId && build.seededScenarioTableIdsByName
				? { threadId: seedThreadId, tableIdsByName: build.seededScenarioTableIdsByName }
				: undefined;

		// Agent scenario path — real model, mocked tool HTTP. Mirrors the
		// workflow branch below (retry loop, framework_issue guard, output shape).
		if (agentRunnable && agentRef) {
			const testCase = testCaseByFileSlug.get(inputs.testCaseFile);
			// The judge grades the config the run used: the seed plus the case's overrides.
			const capturedAgent = agentContextWithConfigOverrides(
				await agentContextByKey.get(cacheKey),
				testCase?.agentRun?.configOverrides,
			);
			const agentContext = capturedAgent?.rendered ?? '(agent configuration could not be fetched)';
			const agentArtifactFields = {
				...(capturedAgent?.artifact ? { agentArtifact: capturedAgent.artifact } : {}),
				...modelResolutionFields,
			};
			// An Agent that cannot run throws before its first model turn; running it
			// only produces a red the judge pins on the builder. Decide ownership here.
			const draft = draftAgentVerdict(
				capturedAgent?.artifact,
				testCase?.credentials,
				seededAgentConfig(testCase?.seed, build.createdAgentIds, agentRef.id),
				modelResolution,
			);
			if (draft) {
				logger.warn(`    [${scenario.name}] not run: ${draft.reasoning}`);
				return await attachExpectations({
					buildSuccess: true,
					agentId: agentRef.id,
					agentContext,
					...agentArtifactFields,
					passed: false,
					score: 0,
					reasoning: draft.reasoning,
					failureCategory: draft.attribution,
					attribution: draft.attribution,
					...(draft.incomplete ? { incomplete: true } : {}),
					execErrors: [draft.execError],
					agentTurnCount: 0,
					buildDurationMs,
					...buildSpendFields,
					execDurationMs: 0,
					nodeCount: 0,
					threadId: build.threadId,
					buildTrace: build.buildTrace,
					planRejections: build.proxyDecisionStats?.rejection ?? 0,
				});
			}
			if ((scenario.seedDataTables?.length ?? 0) > 0 && !seedContext) {
				logger.error(`    ERROR [${scenario.name}]: ${NO_SEED_MAPPING_REASON}`);
				return await attachExpectations({
					buildSuccess: true,
					agentId: agentRef.id,
					agentContext,
					...agentArtifactFields,
					passed: false,
					score: 0,
					reasoning: NO_SEED_MAPPING_REASON,
					failureCategory: 'framework_issue',
					attribution: 'framework_issue',
					execErrors: [NO_SEED_MAPPING_REASON],
					agentTurnCount: 0,
					buildDurationMs,
					...buildSpendFields,
					execDurationMs: 0,
					nodeCount: 0,
					threadId: build.threadId,
					buildTrace: build.buildTrace,
					planRejections: build.proxyDecisionStats?.rejection ?? 0,
				});
			}
			// A direct run resets every seed table before each scenario.
			const agentRunScenario =
				testCase && isDirectAgentRun(testCase) ? withSeedTableResets(testCase, scenario) : scenario;
			const runAgentScenario = async (): Promise<TargetOutput> => {
				const agentExecStart = Date.now();
				let agentResult;
				for (let attempt = 1; ; attempt++) {
					try {
						agentResult = await builtOnLane.tracedExecuteAgent({
							agentId: agentRef.id,
							scenario: agentRunScenario,
							agentContext,
							buildTrace: build.buildTrace,
							timeoutMs: effectiveTimeoutMs(
								testCaseByFileSlug.get(inputs.testCaseFile)?.complexity,
								args.timeoutMs,
							),
							testCaseName: inputs.testCaseFile,
							seedContext,
							projectId: agentRef.projectId,
							...(testCase && isDirectAgentRun(testCase)
								? { agentRun: agentRunOptions(testCase) }
								: {}),
						});
						break;
					} catch (error: unknown) {
						const errorMessage = extractErrorMessage(error);
						if (shouldRetryScenarioExecution(errorMessage, attempt)) {
							logger.warn(
								`    [${scenario.name}] agent execution attempt ${attempt}/${MAX_EXEC_ATTEMPTS} failed (${errorMessage}); retrying`,
							);
							await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
							continue;
						}
						logger.error(`    ERROR [${scenario.name}]: ${errorMessage}`);
						return await attachExpectations({
							buildSuccess: true,
							agentId: agentRef.id,
							agentContext,
							...agentArtifactFields,
							passed: false,
							score: 0,
							reasoning: `Agent scenario execution error: ${errorMessage}`,
							failureCategory: 'framework_issue',
							attribution: 'framework_issue',
							execErrors: [errorMessage],
							agentTurnCount: turnsBeforeError(error),
							buildDurationMs,
							...buildSpendFields,
							execDurationMs: Date.now() - agentExecStart,
							nodeCount: 0,
							threadId: build.threadId,
							buildTrace: build.buildTrace,
							planRejections: build.proxyDecisionStats?.rejection ?? 0,
						});
					}
				}

				const agentFailureCategory = agentResult.success ? undefined : agentResult.failureCategory;
				const agentRootCause = agentResult.success ? undefined : agentResult.rootCause;
				const agentAttribution = agentResult.success ? undefined : agentResult.attribution;
				return await attachExpectations({
					buildSuccess: true,
					agentId: agentRef.id,
					agentContext,
					...agentArtifactFields,
					agentEvalResult: agentResult.agentEvalResult,
					passed: agentResult.success,
					score: agentResult.score,
					reasoning: agentResult.reasoning,
					failureCategory: agentFailureCategory,
					attribution: agentAttribution,
					rootCause: agentRootCause,
					...(agentResult.incomplete ? { incomplete: true } : {}),
					...(agentResult.expectationResults
						? { scenarioExpectationResults: agentResult.expectationResults }
						: {}),
					...(agentResult.agentTurnCount !== undefined
						? { agentTurnCount: agentResult.agentTurnCount }
						: {}),
					...(agentResult.agentTranscript ? { agentTranscript: agentResult.agentTranscript } : {}),
					execErrors: agentResult.agentEvalResult?.errors ?? [],
					buildDurationMs,
					...buildSpendFields,
					execDurationMs: Date.now() - agentExecStart,
					nodeCount: 0,
					threadId: build.threadId,
					buildTrace: build.buildTrace,
					planRejections: build.proxyDecisionStats?.rejection ?? 0,
				});
			};
			const serial =
				scenariosRequireSerialSeeding(authoredScenarios) ||
				(testCase !== undefined && directRunNeedsSerialScenarios(testCase));
			return serial
				? await withSerialSeeding(cacheKey, runAgentScenario)
				: await runAgentScenario();
		}
		if (!build.workflowId) {
			// agentRunnable without an agentRef is unreachable; this narrows for TS
			// and guards the workflow path below.
			throw new Error(`No runnable artifact for scenario ${scenario.name}`);
		}
		// Captured as a const so the narrowing survives into the closure below.
		const workflowId = build.workflowId;

		if ((scenario.seedDataTables?.length ?? 0) > 0 && !seedContext) {
			const reason = NO_SEED_MAPPING_REASON;
			logger.error(`    ERROR [${scenario.name}]: ${reason}`);
			return await attachExpectations({
				buildSuccess: true,
				workflowId,
				passed: false,
				score: 0,
				reasoning: reason,
				failureCategory: 'framework_issue',
				attribution: 'framework_issue',
				execErrors: [reason],
				buildDurationMs,
				...buildSpendFields,
				execDurationMs: 0,
				nodeCount: build.workflowJsons[0]?.nodes.length ?? 0,
				threadId: build.threadId,
				buildTrace: build.buildTrace,
				planRejections: build.proxyDecisionStats?.rejection ?? 0,
			});
		}
		const runWorkflowScenario = async (): Promise<TargetOutput> => {
			const execStart = Date.now();
			const nodeCount = build.workflowJsons[0]?.nodes.length ?? 0;
			let result;
			for (let attempt = 1; ; attempt++) {
				try {
					result = await builtOnLane.tracedExecute({
						workflowId,
						scenario,
						workflowJsons: build.workflowJsons,
						buildTrace: build.buildTrace,
						seedContext,
						fileSlug: inputs.testCaseFile,
						simRefs: build.simRefs,
						liveTurn:
							testCaseByFileSlug.get(inputs.testCaseFile)?.seed?.mode === 'replay'
								? build.transcript?.find((turn) => !turn.seeded)?.userMessage
								: undefined,
						timeoutMs: effectiveTimeoutMs(
							testCaseByFileSlug.get(inputs.testCaseFile)?.complexity,
							args.timeoutMs,
						),
					});
					break;
				} catch (error: unknown) {
					const errorMessage = extractErrorMessage(error);
					if (shouldRetryScenarioExecution(errorMessage, attempt)) {
						logger.warn(
							`    [${scenario.name}] execution attempt ${attempt}/${MAX_EXEC_ATTEMPTS} failed (${errorMessage}); retrying`,
						);
						await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
						continue;
					}
					// Mirror direct mode's per-scenario guard — without this, n8n API errors,
					// verifier timeouts, or a per-iteration budget abort from
					// executeWithLlmMock / verifyChecklist would escape to the driver, come
					// back as a Run with null outputs, and be misclassified as builder
					// regressions by the feedback extractor. classifyScenarioExecutionError
					// stamps framework_issue + a timeout-flavoured rootCause for budget aborts.
					logger.error(`    ERROR [${scenario.name}]: ${errorMessage}`);
					const classified = classifyScenarioExecutionError(errorMessage);
					return await attachExpectations({
						buildSuccess: true,
						workflowId: build.workflowId,
						passed: false,
						score: 0,
						reasoning: classified.reasoning,
						failureCategory: classified.failureCategory,
						attribution: classified.attribution,
						rootCause: classified.rootCause,
						execErrors: [errorMessage],
						buildDurationMs,
						...buildSpendFields,
						execDurationMs: Date.now() - execStart,
						nodeCount,
						threadId: build.threadId,
						workflowChecks: build.workflowChecks,
						workflowJson: build.workflowJsons[0],
						buildTrace: build.buildTrace,
						planRejections: build.proxyDecisionStats?.rejection ?? 0,
					});
				}
			}
			const execDurationMs = Date.now() - execStart;

			// Strip failure fields on pass: the verifier sometimes returns "."
			// placeholders instead of omitting them.
			const failureCategory = result.success ? undefined : result.failureCategory;
			const rootCause = result.success ? undefined : result.rootCause;
			const attribution = result.success ? undefined : result.attribution;

			return await attachExpectations({
				buildSuccess: true,
				workflowId: build.workflowId,
				scenarioWorkflowId: result.workflowId,
				passed: result.success,
				score: result.score,
				reasoning: result.reasoning,
				failureCategory,
				attribution,
				rootCause,
				...(result.incomplete ? { incomplete: true } : {}),
				execErrors: result.evalResult?.errors ?? [],
				evalResult: result.evalResult,
				buildDurationMs,
				...buildSpendFields,
				execDurationMs,
				nodeCount,
				threadId: build.threadId,
				workflowChecks: build.workflowChecks,
				workflowJson: build.workflowJsons[0],
				buildTrace: build.buildTrace,
				planRejections: build.proxyDecisionStats?.rejection ?? 0,
			});
		};
		// Scenarios of one case share tables by name, so seeded rows must not
		// interleave — the retired direct loop ran them at concurrency 1; rows now
		// arrive independently, so the gate is a per-build-key chain instead.
		// Remove Duplicates keeps its keys per WORKFLOW on the backend, and the eval
		// resets them around every run, so a deduping scenario queues on the backend
		// and the workflow it will actually run: a sibling entry point, or a prebuilt
		// id that several iterations share. With no workflow JSON to read, it queues.
		// The server empties and refills the workflow's Data Tables before each run,
		// so runs that bind one table on a lane queue on that table, across cases too.
		const targetWorkflowId = selectScenarioWorkflowId(
			scenario,
			workflowId,
			build.workflowJsons,
			SILENT_LOGGER,
		);
		const target = build.workflowJsons.find((wf) => wf?.id === targetWorkflowId);
		const dedupes = target
			? workflowDeduplicates(target)
			: build.workflowJsons.length === 0 || build.workflowJsons.some(workflowDeduplicates);
		const lane = builtOnLane.runner.baseUrl;
		const tableKeys = target
			? workflowDataTableKeys(target)
			: build.workflowJsons.flatMap(workflowDataTableKeys);
		// Unique, or a run would wait on itself; sorted, so two runs take shared keys
		// in the same order.
		const queueKeys = [
			...new Set([
				...(dedupes ? [`${lane}:workflow:${targetWorkflowId}`] : []),
				...tableKeys.map((key) => `${lane}:data-table:${key}`),
			]),
		].sort();
		const runQueued = queueKeys.reduceRight<() => Promise<TargetOutput>>(
			(run, key) => async () => await withSerialSeeding(key, run),
			runWorkflowScenario,
		);
		return scenariosRequireSerialSeeding(authoredScenarios)
			? await withSerialSeeding(cacheKey, runQueued)
			: await runQueued();
	};

	return { runRow };
}
