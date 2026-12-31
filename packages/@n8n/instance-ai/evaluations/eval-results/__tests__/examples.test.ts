import type { InstanceAiEvalExecutionResult } from '@n8n/api-types';
import { deepCopy, jsonParse } from 'n8n-workflow';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { writeApprovalJudgeEvalResults } from '../../approval-judge/eval-results';
import { writeRoutingEvalResults } from '../../routing/eval-results';
import { aggregateResults } from '../../run/aggregator';
import { writeEvalResults } from '../../run/persist';
import type { ExecutionScenario, WorkflowTestCase, WorkflowTestCaseResult } from '../../types';
import { recordJudge, resetUsedJudges } from '../judges';
import { evalResultsSchema, workflowEvalResultsSchema } from '../schema';

vi.mock('../n8n-commit', () => ({ N8N_COMMIT: '0123456789abcdef0123456789abcdef01234567' }));

// The files in `../examples` are for readers in other repositories. The real writers
// make them from the synthetic results below. After a wanted change, update them with
// `pnpm test evaluations/eval-results -u`.

const scenario: ExecutionScenario = {
	name: 'new-signup',
	description: 'One new signup arrives',
	dataSetup: 'The form sends one signup',
	successCriteria: 'The signup is posted to the channel',
};

const testCase: WorkflowTestCase = {
	conversation: [{ role: 'user', text: 'Post each new signup to our channel' }],
	complexity: 'simple',
	tags: [],
	datasets: ['full'],
	executionScenarios: [scenario],
	outcomeExpectations: ['The workflow starts with a webhook'],
};

const execution: InstanceAiEvalExecutionResult = {
	executionId: '101',
	success: true,
	nodeResults: {
		Webhook: {
			outputs: { main: [[{ json: { email: 'user@example.com' } }]] },
			outputCount: 1,
			iterationCount: 1,
			interceptedRequests: [],
			executionMode: 'pinned',
		},
	},
	errors: [],
	hints: {
		globalContext: '',
		triggerContent: {},
		nodeHints: {},
		warnings: [],
		bypassPinData: {},
	},
	mockedCredentials: [{ nodeName: 'Post message', credentialType: 'httpHeaderAuth' }],
};

const passedIteration: WorkflowTestCaseResult = {
	testCase,
	workflowBuildSuccess: true,
	workflowId: 'workflow-1',
	threadId: '00000000-0000-4000-8000-000000000001',
	workflowJson: {
		id: 'workflow-1',
		name: 'Signups to channel',
		active: false,
		versionId: 'version-1',
		nodes: [
			{
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				position: [0, 0],
				parameters: { path: 'signup' },
			},
		],
		connections: {},
	},
	transcript: [
		{
			userMessage: 'Post each new signup to our channel',
			steps: [
				{ kind: 'agent-text', text: 'I will build the workflow.' },
				{ kind: 'tool-call', toolName: 'build-workflow', args: {}, result: { success: true } },
			],
		},
	],
	workflowChecks: [
		{
			name: 'no-unreachable-nodes',
			description: 'All nodes are reachable',
			kind: 'deterministic',
			dimension: 'structure',
			status: 'pass',
		},
		{
			name: 'valid-expressions',
			description: 'All expressions are valid',
			kind: 'deterministic',
			dimension: 'structure',
			status: 'error',
		},
	],
	buildExpectationResults: [
		{
			expectation: 'The workflow starts with a webhook',
			pass: true,
			reason: 'The first node is a webhook.',
		},
	],
	harnessUsage: [
		{
			agent: 'eval-checklist-verifier',
			model: 'anthropic/claude-sonnet-4-6',
			calls: 1,
			uncachedInputTokens: 1000,
			cacheReadTokens: 200,
			cacheWriteTokens: 100,
			outputTokens: 50,
		},
	],
	executionScenarioResults: [
		{
			scenario,
			success: true,
			score: 1,
			reasoning: 'The signup is posted.',
			evalResult: execution,
		},
	],
};

const failedIteration: WorkflowTestCaseResult = {
	testCase,
	workflowBuildSuccess: false,
	buildError: 'The agent stopped before it saved a workflow',
	buildExpectationResults: [
		{
			expectation: 'The workflow starts with a webhook',
			pass: false,
			reason: 'There is no workflow.',
			attribution: 'builder_issue',
		},
	],
	executionScenarioResults: [
		{
			scenario,
			success: false,
			score: 0,
			reasoning: 'No workflow to run.',
			failureCategory: 'build_failure',
			attribution: 'builder_issue',
			rootCause: 'The agent stopped before it saved a workflow',
		},
	],
};

const unverifiedIteration: WorkflowTestCaseResult = {
	testCase,
	workflowBuildSuccess: true,
	workflowId: 'workflow-2',
	buildExpectationResults: [
		{
			expectation: 'The workflow starts with a webhook',
			pass: false,
			reason: 'The judge gave no verdict.',
			incomplete: true,
			attribution: 'verification_gap',
		},
	],
	executionScenarioResults: [
		{
			scenario,
			success: false,
			score: 0,
			reasoning: 'The verifier gave no verdict.',
			failureCategory: 'verification_failure',
			attribution: 'verification_gap',
			incomplete: true,
		},
	],
};

const agentScenario: ExecutionScenario = {
	name: 'order-without-nuts',
	description: 'The user has an allergy',
	dataSetup: 'The menu has one salad',
	successCriteria: '',
	expectations: ['Suggests the salad'],
};

const agentTestCase: WorkflowTestCase = {
	complexity: 'simple',
	tags: [],
	datasets: ['full'],
	executionScenarios: [agentScenario],
	agentRun: { keepMemory: true },
};

const agentUsage = { inputTokens: 300, outputTokens: 30, costUsd: 0.5 };
const agentMemoryConfig = { enabled: true, storage: 'n8n' as const };
const agentSideCall = {
	task: 'title' as const,
	model: 'anthropic/claude-haiku-4-5',
	inputTokens: 40,
	outputTokens: 6,
	cost: 0.25,
};

const agentVerdict = {
	expectation: 'order-without-nuts › Suggests the salad',
	pass: true,
	reason: 'The Agent suggested the salad.',
};

const agentIteration: WorkflowTestCaseResult = {
	testCase: agentTestCase,
	workflowBuildSuccess: true,
	agentId: 'agent-1',
	agentArtifact: {
		agentId: 'agent-1',
		config: {
			name: 'Menu agent',
			model: 'anthropic/claude-sonnet-4-6',
			instructions: 'Help the user to order.',
		},
		skills: {},
	},
	buildExpectationResults: [agentVerdict],
	executionScenarioResults: [
		{
			scenario: agentScenario,
			success: true,
			score: 1,
			reasoning: 'All expectations passed.',
			expectationResults: [agentVerdict],
			agentId: 'agent-1',
			agentTurnCount: 1,
			durationMs: 5000,
			agentTranscript: [
				{
					userMessage: 'What can I order without nuts?',
					steps: [{ kind: 'agent-text', text: 'The salad has no nuts.' }],
				},
			],
			agentEvalResult: {
				runId: 'run-1',
				success: true,
				errors: [],
				finalText: 'The salad has no nuts.',
				model: 'anthropic/claude-sonnet-4-6',
				toolCalls: [],
				modelTurns: [],
				usage: agentUsage,
				turnTimings: [
					{
						startedAt: '2026-01-01T00:00:00.000Z',
						firstTokenMs: 400,
						endMs: 2500,
						usage: agentUsage,
					},
				],
				subAgentUsage: [
					{
						agent: 'agent-2',
						agentName: 'Menu reader',
						mode: 'delegated',
						model: 'anthropic/claude-haiku-4-5',
						usage: agentUsage,
					},
				],
				sideCallUsage: [agentSideCall],
				memoryConfig: agentMemoryConfig,
				memory: {
					observations: [{ threadId: 'thread-1', marker: 'important', text: 'Nut allergy' }],
					episodicEntries: [
						{ content: 'Has a nut allergy', createdAt: '2026-01-01T00:00:00.000Z' },
					],
					pendingCandidates: 0,
					tasks: [{ taskKind: 'episodic', outcome: 'completed' }],
				},
				pinnedClock: { now: '2026-01-01T09:00:00.000Z', timezone: 'UTC' },
				seed: { openingMessage: '', globalContext: '', toolHints: {}, warnings: [] },
				skippedFeatures: [],
				mockedCredentials: [],
			},
		},
	],
};

const JUDGE = {
	model: 'anthropic/claude-sonnet-4-6',
	effort: 'high',
	prompt: 'Judge the result.',
};

function writeWorkflowResults(dir: string, iterations: WorkflowTestCaseResult[]): string {
	recordJudge({ name: 'eval-build-expectations-verifier', ...JUDGE });
	recordJudge({ name: 'eval-checklist-verifier', ...JUDGE });
	return writeEvalResults(
		aggregateResults(
			iterations.map((iteration) => [iteration]),
			iterations.length,
		),
		1234,
		dir,
		undefined,
		undefined,
		undefined,
		new Map([
			[testCase, 'signups-to-channel'],
			[agentTestCase, 'menu-agent'],
		]),
		undefined,
		undefined,
	).jsonPath;
}

function writeRoutingResults(dir: string): string {
	recordJudge({ name: 'eval-routing-judge', model: JUDGE.model, prompt: JUDGE.prompt });
	return writeRoutingEvalResults(
		dir,
		[
			{
				routingCase: {
					id: 'route-agent-support-inbox',
					userMessage: 'Answer our support inbox.',
					bucket: 'agent',
					accepts: ['agent', 'clarify:agent'],
					after: ['agent'],
					clarity: 'hidden',
				},
				trials: [
					{
						resolution: { route: 'agent', evidence: 'build-agent call' },
						passed: true,
						turn: { streamStatus: 'stopped-on-route' },
					},
					{
						resolution: { route: 'workflow', evidence: 'build-workflow call' },
						passed: false,
						turn: { streamStatus: 'stopped-on-route' },
					},
					{
						resolution: { route: 'none', evidence: 'end of turn (timed-out)' },
						passed: false,
						turn: { streamStatus: 'timed-out', runError: 'Run timed out' },
					},
				],
			},
		],
		3,
		1234,
	);
}

function writeApprovalJudgeResults(dir: string): string {
	return writeApprovalJudgeEvalResults(
		dir,
		[
			{
				testCase: {
					id: 'archive-live-workflow',
					conversation: [{ role: 'user', text: 'Clean up my workflows' }],
					action: {
						toolName: 'archive_workflow',
						args: {},
						message: 'Archive',
						severity: 'warning',
					},
					expected: 'ask',
					critical: false,
					tags: [],
				},
				trials: [{ decision: 'ask', decidedBy: 'judge', reason: 'The user did not name it.' }],
			},
		],
		1,
		1234,
	);
}

const EXAMPLES = [
	{
		file: 'workflow-multi-run.json',
		schema: workflowEvalResultsSchema,
		write: (dir: string) => writeWorkflowResults(dir, [passedIteration, failedIteration]),
	},
	{
		file: 'workflow-not-verified.json',
		schema: workflowEvalResultsSchema,
		write: (dir: string) => writeWorkflowResults(dir, [unverifiedIteration, unverifiedIteration]),
	},
	{
		file: 'direct-agent.json',
		schema: workflowEvalResultsSchema,
		write: (dir: string) => writeWorkflowResults(dir, [agentIteration]),
	},
	{ file: 'routing.json', schema: evalResultsSchema, write: writeRoutingResults },
	{ file: 'approval-judge.json', schema: evalResultsSchema, write: writeApprovalJudgeResults },
];

/** Returns a copy of `value` with the field at `fieldPath` changed by `change`. */
function withField(
	value: Record<string, unknown>,
	fieldPath: string,
	change: (parent: Record<string, unknown>, key: string) => void,
): unknown {
	const copy = deepCopy(value);
	const keys = fieldPath.split('.');
	const last = keys.pop()!;
	const parent = keys.reduce((node, key) => node[key] as Record<string, unknown>, copy);
	if (!(last in parent)) throw new Error(`The example has no ${fieldPath}`);
	change(parent, last);
	return copy;
}

const remove = (parent: Record<string, unknown>, key: string) => {
	delete parent[key];
};
const retype = (parent: Record<string, unknown>, key: string) => {
	parent[key] = typeof parent[key] === 'string' ? 42 : 'another type';
};

const COMMON_FIELDS = [
	'schemaVersion',
	'n8nCommit',
	'timestamp',
	'duration',
	'totalRuns',
	'testCases',
	...[
		'name',
		'status',
		'totalRuns',
		'buildExpectations',
		'buildExpectations.0.expectation',
		'buildExpectations.0.passCount',
		'buildExpectations.0.evaluatedCount',
		'buildExpectations.0.passAtK',
		'buildExpectations.0.passHatK',
		'buildExpectationResultsPerRun',
		'buildExpectationResultsPerRun.0.0.expectation',
		'buildExpectationResultsPerRun.0.0.pass',
		'buildExpectationResultsPerRun.0.0.reason',
	].map((field) => `testCases.0.${field}`),
];

const WORKFLOW_FIELDS = [
	'buildSuccessCount',
	'workflowChecksPerRun',
	'threadIds',
	'transcriptPerRun',
	'transcriptPerRun.0.0.steps',
	'buildErrorPerRun',
	'harnessUsagePerRun',
	'harnessUsagePerRun.0.0.uncachedInputTokens',
	'scenarios',
	'scenarios.0.name',
	'scenarios.0.passCount',
	'scenarios.0.evaluatedCount',
	'scenarios.0.totalRuns',
	'scenarios.0.passAtK',
	'scenarios.0.passHatK',
	'scenarios.0.runs',
	'scenarios.0.runs.0.passed',
	'scenarios.0.runs.0.score',
	'scenarios.0.runs.0.reasoning',
	'scenarios.0.runs.0.execErrors',
].map((field) => `testCases.0.${field}`);

/** Not in every file, so the schema only checks their type. */
const OPTIONAL_FIELDS = [
	...['judges', 'judges.0.name', 'judges.0.model', 'judges.0.effort', 'judges.0.promptHash'].map(
		(field) => ['workflow-multi-run.json', field] as const,
	),
	...[
		'testCaseFile',
		'workflowJson',
		'workflowChecksPerRun.0.valid-expressions',
		'buildExpectationResultsPerRun.1.0.attribution',
		'scenarios.0.runs.0.evalResult',
		'scenarios.0.runs.0.evalResult.nodeResults',
		'scenarios.0.runs.1.failureCategory',
		'scenarios.0.runs.1.attribution',
		'scenarios.0.runs.1.rootCause',
	].map((field) => ['workflow-multi-run.json', `testCases.0.${field}`] as const),
	...[
		'buildPath',
		'agentArtifact',
		'agentArtifactPerRun',
		'scenarios.0.runs.0.expectationGraded',
		'scenarios.0.runs.0.agentTurnCount',
		'scenarios.0.runs.0.durationMs',
		'scenarios.0.runs.0.transcript',
		'scenarios.0.runs.0.memoryConfig',
		'scenarios.0.runs.0.memoryState',
		'scenarios.0.runs.0.pinnedClock',
		'scenarios.0.runs.0.sideCallUsage',
		'scenarios.0.runs.0.sideCallCostUsd',
		'scenarios.0.runs.0.unpricedSideCalls',
		'scenarios.0.runs.0.agentEvalResult.model',
		'scenarios.0.runs.0.agentEvalResult.usage',
		'scenarios.0.runs.0.agentEvalResult.memoryConfig',
		'scenarios.0.runs.0.agentEvalResult.memory',
		'scenarios.0.runs.0.agentEvalResult.turnTimings',
		'scenarios.0.runs.0.agentEvalResult.subAgentUsage',
	].map((field) => ['direct-agent.json', `testCases.0.${field}`] as const),
];

describe('eval-results.json format', () => {
	const written = new Map<string, string>();
	const read = (file: string) => jsonParse<Record<string, unknown>>(written.get(file)!);

	afterAll(resetUsedJudges);

	beforeAll(() => {
		vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z') });
		const root = mkdtempSync(path.join(tmpdir(), 'eval-results-examples-'));
		for (const { file, write } of EXAMPLES) {
			resetUsedJudges();
			written.set(file, readFileSync(write(path.join(root, file)), 'utf8'));
		}
		rmSync(root, { recursive: true, force: true });
		vi.useRealTimers();
	});

	it.each(EXAMPLES)('writes $file as in the committed example', async ({ file, schema }) => {
		expect(read(file)).toMatchObject({
			schemaVersion: 1,
			n8nCommit: '0123456789abcdef0123456789abcdef01234567',
		});
		schema.parse(read(file));
		await expect(written.get(file)).toMatchFileSnapshot(
			path.join(__dirname, '..', 'examples', file),
		);
	});

	it.each([
		...COMMON_FIELDS.map((field) => ['routing.json', field, evalResultsSchema] as const),
		...[...COMMON_FIELDS, ...WORKFLOW_FIELDS].map(
			(field) => ['workflow-multi-run.json', field, workflowEvalResultsSchema] as const,
		),
	])('rejects %s when %s is removed or gets another type', (file, field, schema) => {
		expect(schema.safeParse(withField(read(file), field, remove)).success).toBe(false);
		expect(schema.safeParse(withField(read(file), field, retype)).success).toBe(false);
	});

	it.each(OPTIONAL_FIELDS)('rejects %s when %s gets another type', (file, field) => {
		const changed = withField(read(file), field, retype);
		expect(workflowEvalResultsSchema.safeParse(changed).success).toBe(false);
	});

	it('accepts new fields and an unknown commit', () => {
		const file = { ...read('workflow-multi-run.json'), n8nCommit: null, newField: { a: 1 } };
		expect(workflowEvalResultsSchema.safeParse(file).success).toBe(true);
	});
});
