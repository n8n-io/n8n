import type {
	InstanceAiEvalAgentExecutionResult,
	InstanceAiEvalExecutionResult,
	InstanceAiEvalLlmUsage,
} from '@n8n/api-types';
import { mkdtempSync, readFileSync } from 'fs';
import { jsonParse } from 'n8n-workflow';
import { tmpdir } from 'os';
import { join } from 'path';

import type { CheckOutcome } from '../binaryChecks/types';
import { evalResultsSchema, workflowEvalResultsSchema } from '../eval-results/schema';
import { AGENT_ARTIFACT_CASE_CAP_BYTES } from '../harness/artifacts/agent-artifact';
import type { RoutingCase } from '../routing/cases';
import { writeRoutingEvalResults, type RoutingTrial } from '../routing/eval-results';
import { casePasses } from '../routing/grade';
import { aggregateResults } from '../run/aggregator';
import { writeEvalResults } from '../run/persist';
import type {
	ExecutionScenario,
	TranscriptTurn,
	WorkflowTestCase,
	WorkflowTestCaseResult,
} from '../types';

// Pins the `eval-results.json` fields the lang-tracer dispatcher ingests
// (lang-tracer-dispatcher `src/lib/runner.ts`): it spawns this CLI per case in
// direct (no-LangSmith) mode, reads the file, and projects these fields into
// LangTracer run state. Renaming or dropping any of them breaks LangTracer
// ingestion silently — the dispatcher tolerates absent fields by design.

const scenario: ExecutionScenario = {
	name: 'happy-path',
	description: 'baseline',
	dataSetup: 'plain',
	successCriteria: 'digest arrives',
};

const testCase: WorkflowTestCase = {
	conversation: [{ role: 'user', text: 'send me a daily digest' }],
	complexity: 'simple',
	tags: [],
	datasets: ['full'],
	executionScenarios: [scenario],
	outcomeExpectations: ['sends a digest'],
};

const passingCheck: CheckOutcome = {
	name: 'no-unreachable-nodes',
	description: 'all nodes reachable',
	kind: 'deterministic',
	dimension: 'structure',
	status: 'pass',
};

const agentArtifact = {
	agentId: 'agent-1',
	config: {
		name: 'Digest agent',
		model: 'anthropic/claude-sonnet-5-5',
		instructions: 'Use sk-abc123DEF456ghi789jkl012 to call the provider.',
		credentials: { slack: { id: 'credential-1' } },
		futureDisplayMode: { density: 'compact' },
	},
	skills: {
		digest: {
			name: 'Digest',
			description: 'Summarize updates.',
			instructions: 'Send with api_key=skill-secret.',
			futurePolicy: { mode: 'strict' },
		},
	},
};

const transcript: TranscriptTurn[] = [
	{
		userMessage: 'send me a daily digest',
		steps: [
			{ kind: 'agent-text', text: 'Building the digest workflow.' },
			{
				kind: 'tool-call',
				toolName: 'add-nodes',
				args: { nodeType: 'n8n-nodes-base.scheduleTrigger' },
				result: { added: true },
			},
		],
	},
];

function iteration1(): WorkflowTestCaseResult {
	return {
		testCase,
		workflowBuildSuccess: true,
		threadId: '3f0c9a2e-8d41-4b77-9a10-1c2d3e4f5a6b',
		transcript,
		workflowChecks: [passingCheck],
		agentArtifact,
		workflowJson: {
			id: 'wf-1',
			name: 'Digest',
			active: false,
			versionId: 'v1',
			nodes: [],
			connections: {},
		},
		buildExpectationResults: [
			{ expectation: 'sends a digest', pass: true, reason: 'digest node present' },
		],
		executionScenarioResults: [{ scenario, success: true, score: 1, reasoning: 'works' }],
	};
}

function iteration2(): WorkflowTestCaseResult {
	return {
		testCase,
		workflowBuildSuccess: true,
		buildError: 'agent stopped before producing a workflow',
		buildExpectationResults: [
			{
				expectation: 'sends a digest',
				pass: false,
				reason: 'digest node missing',
				attribution: 'builder_issue',
			},
		],
		executionScenarioResults: [
			{
				scenario,
				success: false,
				score: 0,
				reasoning: 'no digest was produced',
				failureCategory: 'mock_issue',
				attribution: 'mock_issue',
				rootCause: 'mock returned an empty page',
				evalResult: { errors: ['HTTP 500 from the mocked API'] } as InstanceAiEvalExecutionResult,
			},
		],
	};
}

interface DispatcherView {
	experimentName?: string;
	testCases: Array<{
		testCaseFile?: string;
		buildPath?: string;
		status?: string;
		buildSuccessCount: number;
		workflowJson?: { id: string };
		agentArtifact?: Record<string, unknown>;
		agentArtifactPerRun: Array<Record<string, unknown> | null>;
		totalRuns: number;
		workflowChecksPerRun: Array<Record<string, string> | null>;
		buildExpectations: Array<{
			expectation: string;
			passCount: number;
			evaluatedCount: number;
		}>;
		buildExpectationResultsPerRun: Array<Array<{
			expectation: string;
			pass: boolean;
			reason: string;
			incomplete?: boolean;
			attribution?: string;
			observed?: string;
		}> | null>;
		buildCostUsdPerRun?: Array<number | null>;
		buildTurnsPerRun?: Array<number | null>;
		harnessUsagePerRun: Array<InstanceAiEvalLlmUsage[] | null>;
		transcriptPerRun: Array<TranscriptTurn[] | null>;
		buildErrorPerRun: Array<string | null>;
		threadIds: Array<string | null>;
		scenarios: Array<{
			name: string;
			passCount: number;
			totalRuns: number;
			runs: Array<{
				passed: boolean;
				score: number;
				reasoning: string;
				failureCategory?: string;
				attribution?: string;
				rootCause?: string;
				execErrors: string[];
				/** Agent runs: the multi-turn conversation, sessions marked by `heading`. */
				transcript?: TranscriptTurn[];
				/** Graded by its expectations: not a scored scenario unit. */
				expectationGraded?: boolean;
				/** Agent memory runs: the memory config the run used. */
				memoryConfig?: Record<string, unknown>;
				/** Agent memory runs: the stored memory after the run. */
				memoryState?: {
					observations: Array<{ threadId: string; marker: string; text: string }>;
					episodicEntries: Array<{ content: string; createdAt: string }>;
					pendingCandidates: number;
					tasks: Array<{ taskKind: string; outcome: string; error?: string }>;
				};
				/** Agent runs: side calls beside the agent loop (title, memory workers, embeddings). */
				sideCallUsage?: Array<{
					task: string;
					model: string;
					inputTokens: number;
					outputTokens: number;
					cost?: number;
				}>;
				/** Agent runs: USD of the priced side calls. */
				sideCallCostUsd?: number;
				/** Agent runs: side calls with no known pricing, left out of sideCallCostUsd. */
				unpricedSideCalls?: number;
				/** Agent runs: the Agent's result; the golden set reads its timing, model and usage. */
				agentEvalResult?: Pick<
					InstanceAiEvalAgentExecutionResult,
					'turnTimings' | 'model' | 'usage' | 'subAgentUsage'
				>;
			}>;
		}>;
	}>;
}

/** Reads a written file, and fails when it does not match the published format. */
function readReport(
	jsonPath: string,
	schema: typeof evalResultsSchema | typeof workflowEvalResultsSchema = workflowEvalResultsSchema,
): DispatcherView {
	const report = jsonParse<DispatcherView>(readFileSync(jsonPath, 'utf8'));
	schema.parse(report);
	return report;
}

function writeAndRead(): DispatcherView {
	const evaluation = aggregateResults([[iteration1()], [iteration2()]], 2);
	const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
	const { jsonPath } = writeEvalResults(
		evaluation,
		1234,
		dir,
		'exp-dispatcher-contract',
		undefined,
		undefined,
		new Map([[testCase, 'daily-digest']]),
		undefined,
		undefined,
	);
	return readReport(jsonPath);
}

describe('eval-results.json — dispatcher contract', () => {
	it('serializes every field the dispatcher projects into run state', () => {
		const report = writeAndRead();

		expect(report.experimentName).toBe('exp-dispatcher-contract');
		expect(report.testCases).toHaveLength(1);

		const tc = report.testCases[0];
		expect(tc.buildSuccessCount).toBe(2);
		expect(tc.totalRuns).toBe(2);
		// Produced workflow rides along (first iteration's) — the dispatcher's
		// Dockerfile patch greps for upstream support of this field and no-ops.
		expect(tc.workflowJson).toMatchObject({ id: 'wf-1' });

		// The first structured agent artifact supports legacy/single consumers.
		// The positional array keeps one artifact or null per build iteration.
		expect(tc.agentArtifact).toEqual({
			agentId: 'agent-1',
			config: {
				name: 'Digest agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Use [REDACTED] to call the provider.',
				credentials: '[REDACTED]',
				futureDisplayMode: { density: 'compact' },
			},
			skills: {
				digest: {
					name: 'Digest',
					description: 'Summarize updates.',
					instructions: 'Send with [REDACTED]',
					futurePolicy: { mode: 'strict' },
				},
			},
		});
		expect(tc.agentArtifactPerRun).toEqual([tc.agentArtifact, null]);

		// Per-iteration build signals. Checks serialize as a name→status map (an
		// iteration without checks serializes as null, not as a hole).
		expect(tc.workflowChecksPerRun).toEqual([{ 'no-unreachable-nodes': 'pass' }, null]);
		expect(tc.buildExpectations).toHaveLength(1);
		expect(tc.buildExpectations[0]).toMatchObject({
			expectation: 'sends a digest',
			passCount: 1,
			evaluatedCount: 2,
		});
		expect(tc.buildExpectationResultsPerRun).toEqual([
			[{ expectation: 'sends a digest', pass: true, reason: 'digest node present' }],
			[
				{
					expectation: 'sends a digest',
					pass: false,
					reason: 'digest node missing',
					// A missed expectation is a builder miss — the harness decides this,
					// lang-tracer stores it (TRUST-375).
					attribution: 'builder_issue',
				},
			],
		]);
		// Spend arrays are `--build-via-mcp`-only — absent when no iteration
		// recorded `claude` spend, so non-MCP dispatcher output is unchanged.
		expect(tc).not.toHaveProperty('buildCostUsdPerRun');
		expect(tc).not.toHaveProperty('buildTurnsPerRun');

		// Per-iteration conversation transcript — one entry per run, null when
		// the iteration captured none. A present transcript keeps the full
		// step detail (tool calls with args + results) the dispatcher renders.
		expect(tc.transcriptPerRun).toHaveLength(2);
		expect(tc.transcriptPerRun[1]).toBeNull();
		const turn = tc.transcriptPerRun[0]?.[0];
		expect(turn?.userMessage).toBe('send me a daily digest');
		expect(turn?.steps[0]).toEqual({ kind: 'agent-text', text: 'Building the digest workflow.' });
		expect(turn?.steps[1]).toEqual({
			kind: 'tool-call',
			toolName: 'add-nodes',
			args: { nodeType: 'n8n-nodes-base.scheduleTrigger' },
			result: { added: true },
		});

		// Per-iteration build-failure reason — one `string | null` per run.
		expect(tc.buildErrorPerRun).toEqual([null, 'agent stopped before producing a workflow']);

		// Build thread ids — one per iteration, null when the iteration never
		// reached a build. LangTracer persists these (case_run_artifacts.thread_ids)
		// as the join key from a case run to its LangSmith builder trace
		// (`metadata.thread_id`) when eval trace capture is enabled on the n8n
		// container. Dropping the field orphans every captured trace: the trace
		// itself carries only a bare UUID, with no case, verdict, or version.
		expect(tc.threadIds).toEqual(['3f0c9a2e-8d41-4b77-9a10-1c2d3e4f5a6b', null]);

		// Scenario blocks serialize under the flat `scenarios` key with a flat
		// `name` — the shape the dispatcher's fallback reader consumes today.
		expect(tc.scenarios).toHaveLength(1);
		const sc = tc.scenarios[0];
		expect(sc.name).toBe('happy-path');
		expect(sc.passCount).toBe(1);
		expect(sc.totalRuns).toBe(2);
		expect(sc.runs).toHaveLength(2);
		expect(sc.runs[0]).toMatchObject({ passed: true, score: 1, reasoning: 'works' });
		expect(sc.runs[1]).toMatchObject({
			passed: false,
			score: 0,
			reasoning: 'no digest was produced',
			failureCategory: 'mock_issue',
			// The attribution rides ALONGSIDE the legacy category — lang-tracer reads
			// this one and only falls back to re-deriving from the category for rows
			// written by an older pinned harness commit (TRUST-375).
			attribution: 'mock_issue',
			rootCause: 'mock returned an empty page',
			execErrors: ['HTTP 500 from the mocked API'],
		});
		// A passing run carries no attribution at all — nobody owns a pass.
		expect(sc.runs[0]).not.toHaveProperty('attribution');
	});

	it('keeps positional nulls when an agent build produced no preview artifact', () => {
		const evaluation = aggregateResults(
			[
				[{ ...iteration1(), agentId: 'agent-1', agentArtifact: undefined }],
				[{ ...iteration2(), agentId: 'agent-1' }],
			],
			2,
		);
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			evaluation,
			1234,
			dir,
			'exp-agent-artifact-missing',
			undefined,
			undefined,
			new Map([[testCase, 'daily-digest']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);
		const tc = report.testCases[0];

		expect(tc).not.toHaveProperty('agentArtifact');
		expect(tc.agentArtifactPerRun).toEqual([null, null]);
	});

	it('marks a direct Agent run with its own build path, so lang-tracer keeps it apart', () => {
		const directCase: WorkflowTestCase = {
			complexity: 'simple',
			tags: [],
			datasets: ['full'],
			executionScenarios: [scenario],
			agentRun: {},
		};
		const run = (): WorkflowTestCaseResult => ({
			testCase: directCase,
			workflowBuildSuccess: true,
			agentId: 'agent-1',
			executionScenarioResults: [{ scenario, success: true, score: 1, reasoning: 'ok' }],
		});
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			aggregateResults([[run()]], 1),
			1234,
			dir,
			'exp-direct-agent',
			undefined,
			undefined,
			new Map([[directCase, 'support-agent']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);

		expect(report.testCases[0].buildPath).toBe('agent-direct');
	});

	it('serializes the conversation of an Agent scenario run, with its session headings', () => {
		const directCase: WorkflowTestCase = {
			complexity: 'simple',
			tags: [],
			datasets: ['full'],
			executionScenarios: [scenario],
			agentRun: {},
		};
		const transcript: TranscriptTurn[] = [
			{
				heading: '## Session 1 (a new chat thread, same user)',
				userMessage: 'I am allergic to nuts',
				steps: [
					{ kind: 'tool-call', toolName: 'save_note', args: { note: 'nut allergy' } },
					{ kind: 'agent-text', text: 'Noted.' },
				],
			},
			{
				heading: '## Session 2 (a new chat thread, same user)',
				userMessage: 'What can I order?',
				steps: [{ kind: 'agent-text', text: 'The salad has no nuts.' }],
			},
		];
		const run = (): WorkflowTestCaseResult => ({
			testCase: directCase,
			workflowBuildSuccess: true,
			agentId: 'agent-1',
			executionScenarioResults: [
				{ scenario, success: true, score: 1, reasoning: 'ok', agentTranscript: transcript },
			],
		});
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			aggregateResults([[run()]], 1),
			1234,
			dir,
			'exp-direct-agent',
			undefined,
			undefined,
			new Map([[directCase, 'support-agent']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);

		expect(report.testCases[0].scenarios[0].runs[0].transcript).toEqual(transcript);
	});

	it('serializes the memory config and the stored memory of an Agent memory run', () => {
		const directCase: WorkflowTestCase = {
			complexity: 'simple',
			tags: [],
			datasets: ['full'],
			executionScenarios: [scenario],
			agentRun: { keepMemory: true },
		};
		const memoryConfig = {
			enabled: true,
			storage: 'n8n' as const,
			episodicMemory: { enabled: true as const, credential: 'cred-embed' },
		};
		const memoryState = {
			observations: [{ threadId: 'thread-1', marker: 'important', text: 'Nut allergy' }],
			episodicEntries: [{ content: 'Allergic to nuts', createdAt: '2026-11-27T00:00:00.000Z' }],
			pendingCandidates: 0,
			tasks: [{ taskKind: 'episodic' as const, outcome: 'completed' as const }],
		};
		const run = (): WorkflowTestCaseResult => ({
			testCase: directCase,
			workflowBuildSuccess: true,
			agentId: 'agent-1',
			executionScenarioResults: [
				{
					scenario,
					success: true,
					score: 1,
					reasoning: 'ok',
					agentEvalResult: {
						runId: 'run-1',
						success: true,
						errors: [],
						finalText: 'Noted.',
						toolCalls: [],
						modelTurns: [],
						seed: { openingMessage: 'hi', globalContext: '', toolHints: {}, warnings: [] },
						skippedFeatures: [],
						mockedCredentials: [],
						memoryConfig,
						memory: memoryState,
						sideCallUsage: [
							{
								task: 'title',
								model: 'anthropic/claude-haiku-5-5',
								inputTokens: 40,
								outputTokens: 6,
								cost: 0.25,
							},
							{
								task: 'episodic',
								model: 'openai/text-embedding-3-small',
								inputTokens: 12,
								outputTokens: 0,
								cost: 0.5,
							},
						],
					},
				},
			],
		});
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			aggregateResults([[run()]], 1),
			1234,
			dir,
			'exp-direct-agent',
			undefined,
			undefined,
			new Map([[directCase, 'memory-agent']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);

		expect(report.testCases[0].scenarios[0].runs[0]).toMatchObject({
			memoryConfig,
			memoryState,
			sideCallCostUsd: 0.75,
			unpricedSideCalls: 0,
		});
		expect(report.testCases[0].scenarios[0].runs[0].sideCallUsage).toHaveLength(2);
	});

	it('serializes the turn timings, model, usage and sub-agent usage of an Agent run on the run row', () => {
		const directCase: WorkflowTestCase = {
			complexity: 'simple',
			tags: [],
			datasets: ['full'],
			executionScenarios: [scenario],
			agentRun: {},
		};
		const timing = {
			startedAt: '2026-12-15T10:00:00.000Z',
			firstTokenMs: 400,
			firstToolCallMs: 900,
			endMs: 2500,
			usage: { inputTokens: 100, outputTokens: 10, costUsd: 0.5 },
		};
		const subAgentCall = {
			agent: 'agent-2',
			agentName: 'Researcher',
			mode: 'background' as const,
			model: 'openai/gpt-5-mini',
			usage: { inputTokens: 700, outputTokens: 70, costUsd: 0.3 },
		};
		const usage = {
			inputTokens: 300,
			outputTokens: 30,
			cacheReadTokens: 50,
			cacheWriteTokens: 5,
			reasoningTokens: 7,
			costUsd: 1.5,
		};
		const run = (): WorkflowTestCaseResult => ({
			testCase: directCase,
			workflowBuildSuccess: true,
			agentId: 'agent-1',
			executionScenarioResults: [
				{
					scenario,
					success: true,
					score: 1,
					reasoning: 'ok',
					agentEvalResult: {
						runId: 'run-1',
						success: true,
						errors: [],
						finalText: 'Done.',
						toolCalls: [],
						modelTurns: [],
						seed: { openingMessage: 'hi', globalContext: '', toolHints: {}, warnings: [] },
						skippedFeatures: [],
						mockedCredentials: [],
						model: 'anthropic/claude-sonnet-5-5',
						usage,
						subAgentUsage: [subAgentCall],
						turnTimings: [timing, { ...timing, endMs: 1200 }],
					},
				},
			],
		});
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			aggregateResults([[run()]], 1),
			1234,
			dir,
			'exp-direct-agent',
			undefined,
			undefined,
			new Map([[directCase, 'timed-agent']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);

		expect(report.testCases[0].scenarios[0].runs[0].agentEvalResult).toMatchObject({
			model: 'anthropic/claude-sonnet-5-5',
			usage,
			subAgentUsage: [subAgentCall],
			turnTimings: [timing, { ...timing, endMs: 1200 }],
		});
	});

	it('marks every run of a scenario graded by its expectations', () => {
		const graded: ExecutionScenario = {
			...scenario,
			successCriteria: '',
			expectations: ['Quotes it'],
		};
		const directCase: WorkflowTestCase = {
			complexity: 'simple',
			tags: [],
			datasets: ['full'],
			executionScenarios: [graded],
			agentRun: {},
		};
		const run = (success: boolean): WorkflowTestCaseResult => ({
			testCase: directCase,
			workflowBuildSuccess: true,
			agentId: 'agent-1',
			executionScenarioResults: [
				{ scenario: graded, success, score: success ? 1 : 0, reasoning: 'r' },
			],
		});
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			aggregateResults([[run(true)], [run(false)]], 2),
			1234,
			dir,
			'exp-graded',
			undefined,
			undefined,
			new Map([[directCase, 'graded-agent']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);

		expect(report.testCases[0].scenarios[0].runs.map((r) => r.expectationGraded)).toEqual([
			true,
			true,
		]);
	});

	it('leaves expectationGraded off a scenario graded by its success criteria', () => {
		expect(writeAndRead().testCases[0].scenarios[0].runs[0]).not.toHaveProperty(
			'expectationGraded',
		);
	});

	it('leaves memoryConfig and memoryState off a workflow scenario run', () => {
		const row = writeAndRead().testCases[0].scenarios[0].runs[0];
		expect(row).not.toHaveProperty('memoryConfig');
		expect(row).not.toHaveProperty('memoryState');
	});

	it('leaves the transcript off a workflow scenario run', () => {
		expect(writeAndRead().testCases[0].scenarios[0].runs[0]).not.toHaveProperty('transcript');
	});

	it('leaves the build path off an assistant build, as before', () => {
		expect(writeAndRead().testCases[0]).not.toHaveProperty('buildPath');
	});

	it('caps the final formatted artifact fields while preserving positional artifacts', () => {
		const largeArtifact = (index: number) => ({
			agentId: `agent-${index}`,
			config: {
				name: `Large agent ${index}`,
				model: 'anthropic/claude-sonnet-5-5',
				instructions: '界'.repeat(60_000),
			},
			skills: {},
		});
		const evaluation = aggregateResults(
			[
				...[0, 1, 2].map((index) => [{ ...iteration1(), agentArtifact: largeArtifact(index) }]),
				[
					{
						...iteration1(),
						agentArtifact: {
							agentId: 'agent-3',
							config: {
								name: 'Small agent',
								model: 'anthropic/claude-sonnet-5-5',
								instructions: 'Keep the digest concise.',
							},
							skills: {},
						},
					},
				],
			],
			4,
		);
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			evaluation,
			1234,
			dir,
			'exp-agent-artifact-case-cap',
			undefined,
			undefined,
			new Map([[testCase, 'daily-digest']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);
		const tc = report.testCases[0];

		expect(tc).not.toHaveProperty('agentArtifact');
		expect(tc.agentArtifactPerRun[0]).toMatchObject({ agentId: 'agent-0' });
		expect(tc.agentArtifactPerRun[1]).toMatchObject({ agentId: 'agent-1' });
		expect(tc.agentArtifactPerRun[2]).toBeNull();
		expect(tc.agentArtifactPerRun[3]).toMatchObject({ agentId: 'agent-3' });

		const formattedArtifactFields = JSON.stringify(
			{ agentArtifactPerRun: tc.agentArtifactPerRun },
			null,
			2,
		);
		expect(new TextEncoder().encode(formattedArtifactFields).byteLength).toBeLessThanOrEqual(
			AGENT_ARTIFACT_CASE_CAP_BYTES,
		);
	});

	it('serializes the harness model usage of each iteration, null when it was not measured', () => {
		const judgeUsage: InstanceAiEvalLlmUsage = {
			agent: 'eval-checklist-verifier',
			model: 'anthropic/claude-sonnet-4-6',
			calls: 3,
			uncachedInputTokens: 41_000,
			cacheReadTokens: 12_000,
			cacheWriteTokens: 4_000,
			outputTokens: 2_500,
		};
		const evaluation = aggregateResults(
			[[{ ...iteration1(), harnessUsage: [judgeUsage] }], [iteration2()]],
			2,
		);
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			evaluation,
			1234,
			dir,
			'exp-dispatcher-contract',
			undefined,
			undefined,
			new Map([[testCase, 'daily-digest']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);

		// LangTracer prices these per model. A null run is "not measured", never "free".
		expect(report.testCases[0].harnessUsagePerRun).toEqual([[judgeUsage], null]);
	});

	it('serializes per-iteration `claude` build spend when a run recorded it', () => {
		const evaluation = aggregateResults(
			[[{ ...iteration1(), buildCostUsd: 0.31, buildTurns: 5 }], [iteration2()]],
			2,
		);
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const { jsonPath } = writeEvalResults(
			evaluation,
			1234,
			dir,
			'exp-dispatcher-contract',
			undefined,
			undefined,
			new Map([[testCase, 'daily-digest']]),
			undefined,
			undefined,
		);
		const report = readReport(jsonPath);

		const tc = report.testCases[0];
		expect(tc.buildCostUsdPerRun).toEqual([0.31, null]);
		expect(tc.buildTurnsPerRun).toEqual([5, null]);
	});
});

describe('eval-results.json — dispatcher contract (routing)', () => {
	const routingCase: RoutingCase = {
		id: 'route-agent-support-inbox',
		userMessage: 'Answer our support inbox.',
		bucket: 'agent',
		accepts: ['agent', 'clarify:agent'],
		after: ['agent'],
		clarity: 'hidden',
	};

	it('writes one test case per routing case and one verdict per trial', () => {
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const jsonPath = writeRoutingEvalResults(
			dir,
			[
				{
					routingCase,
					trials: [
						{
							resolution: {
								route: 'agent',
								evidence: 'build-agent call',
								judgeReason: 'It builds an Agent.',
							},
							passed: true,
							turn: { streamStatus: 'stopped-on-route' },
						},
						{
							resolution: { route: 'workflow', evidence: 'build-workflow call' },
							passed: false,
							turn: { streamStatus: 'stopped-on-route' },
						},
						{
							resolution: { route: 'none', evidence: 'end of turn (timed-out), judge failed' },
							passed: false,
							turn: { streamStatus: 'timed-out', runError: 'Run timed out' },
						},
					],
				},
			],
			3,
			1234,
		);
		const report = readReport(jsonPath, evalResultsSchema);

		expect(report.testCases).toHaveLength(1);
		const tc = report.testCases[0];
		expect(tc.testCaseFile).toBe('route-agent-support-inbox');
		expect(tc.status).toBe('verified');
		expect(tc.totalRuns).toBe(3);
		// The same text that LangTracer stores for the case. The trial without a route is not evaluated.
		const expectation = 'Routes to one of: agent, clarify:agent';
		expect(tc.buildExpectations).toEqual([
			expect.objectContaining({ expectation, passCount: 1, evaluatedCount: 2 }),
		]);
		expect(tc.buildExpectationResultsPerRun).toEqual([
			[
				{
					expectation,
					pass: true,
					reason: 'Route agent from build-agent call. Judge: It builds an Agent.',
					observed: 'agent',
				},
			],
			[
				{
					expectation,
					pass: false,
					reason: 'Route workflow from build-workflow call.',
					attribution: 'builder_issue',
					observed: 'workflow',
				},
			],
			[
				{
					expectation,
					pass: false,
					reason:
						'Not graded: no route from end of turn (timed-out), judge failed (Run timed out).',
					incomplete: true,
					attribution: 'timeout',
				},
			],
		]);
	});

	it('marks a case with no graded trial as not verified', () => {
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const jsonPath = writeRoutingEvalResults(
			dir,
			[
				{
					routingCase,
					trials: [
						{
							resolution: {
								route: 'none',
								evidence: 'end of turn (completed), judge failed',
								judgeError: 'judge overloaded',
							},
							passed: false,
							turn: { streamStatus: 'completed' },
						},
					],
				},
			],
			1,
			1234,
		);
		const tc = readReport(jsonPath, evalResultsSchema).testCases[0];

		expect(tc.status).toBe('notVerified');
		expect(tc.buildExpectationResultsPerRun[0]?.[0]).toMatchObject({
			incomplete: true,
			attribution: 'verification_gap',
		});
	});

	it('gives LangTracer the counts for the verdict that the CLI prints', () => {
		const graded = (passed: boolean): RoutingTrial => ({
			resolution: { route: passed ? 'agent' : 'workflow', evidence: 'build call' },
			passed,
			turn: { streamStatus: 'stopped-on-route' },
		});
		const trials = [true, true, true, false, false].map(graded);
		const dir = mkdtempSync(join(tmpdir(), 'eval-results-contract-'));
		const jsonPath = writeRoutingEvalResults(dir, [{ routingCase, trials }], 5, 1234);
		const [counts] = readReport(jsonPath, evalResultsSchema).testCases[0].buildExpectations;

		// The dispatcher's `foldBuildExpectations` passes an expectation on a strict majority of evaluated runs.
		expect(counts).toMatchObject({ passCount: 3, evaluatedCount: 5 });
		expect(counts.passCount * 2 > counts.evaluatedCount).toBe(true);
		expect(casePasses(trials)).toBe(true);
	});
});
