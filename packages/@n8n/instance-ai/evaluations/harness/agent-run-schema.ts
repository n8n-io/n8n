// ---------------------------------------------------------------------------
// Agent runtime case contract. Shared with lang-tracer:
// `agentRun` on the case says how its seeded Agent is run, and `sessions` on a
// scenario say how the simulated user talks to it.
// ---------------------------------------------------------------------------

import {
	agentConfigOverrideError,
	instanceAiEvalAgentApprovalPolicySchema,
	instanceAiEvalAgentRunOptionsSchema,
	mergeAgentConfigOverrides,
} from '@n8n/api-types';
import { z } from 'zod';

/** Marks a direct run's results in `eval-results.json` (`testCases[].buildPath`),
 *  so lang-tracer keeps them apart from assistant builds. */
export const DIRECT_AGENT_BUILD_PATH = 'agent-direct';

export const DEFAULT_MAX_USER_TURNS = 6;
export const MAX_USER_TURNS = 20;
export const MAX_SESSIONS = 5;

/** A case with `agentRun` restores its seeded Agent and runs the scenarios
 *  against it directly, with no assistant turn, and with the Agent as seeded:
 *  its memory is on when the seeded config has it on. A case without `agentRun`
 *  is an assistant build, as before. `configOverrides` is sent as it is on every
 *  turn of the run; turn memory off with `{ memory: { enabled: false } }`. */
export const AgentRunSchema = z.strictObject(
	{
		/** The seed id of the Agent under test. Defaults to the first seeded Agent. */
		agent: z.string().min(1).optional(),
		configOverrides: instanceAiEvalAgentRunOptionsSchema.shape.configOverrides,
		/** The time the Agent sees as now (ISO date-time with offset), so a
		 *  date-dependent case gives the same result on any day. */
		now: instanceAiEvalAgentRunOptionsSchema.shape.now,
		/** The IANA timezone the Agent sees with `now`. Default: the instance's. */
		timezone: instanceAiEvalAgentRunOptionsSchema.shape.timezone,
		/** Removed and ignored: a direct run always keeps the seeded memory. Still
		 *  accepted so stored cases load; `selectCases` warns about it. */
		keepMemory: z.boolean().optional(),
		previewChat: instanceAiEvalAgentRunOptionsSchema.shape.previewChat,
	},
	{
		error: (issue) =>
			issue.code === 'unrecognized_keys'
				? 'agentRun takes only agent, configOverrides, now, timezone and previewChat. Any agentRun runs the seeded Agent directly, so there is no mode — remove it'
				: undefined,
	},
);

export type AgentRun = z.infer<typeof AgentRunSchema>;

/** A case with `agentRun` runs its seeded Agent directly. */
export function isDirectAgentRun(testCase: { agentRun?: AgentRun }): boolean {
	return testCase.agentRun !== undefined;
}

/** Index in `seed.agents` of the Agent under test: the one `agentRun.agent`
 *  names, else the first. -1 when the seed does not declare it. */
export function agentUnderTestIndex(
	agentRun: AgentRun | undefined,
	seedAgents: Array<{ id: string }>,
): number {
	const wanted = agentRun?.agent;
	if (wanted === undefined) return seedAgents.length > 0 ? 0 : -1;
	return seedAgents.findIndex((agent) => agent.id === wanted);
}

interface AgentRunOptionsCase {
	agentRun?: AgentRun;
	seed?: { mode: string; agents?: Array<{ id: string; config?: unknown }> };
}

/** Whether the Agent under test runs with memory: its seeded config with the
 *  case's overrides merged in, as the run applies them. */
function runsWithMemory(testCase: AgentRunOptionsCase): boolean {
	const agents = testCase.seed?.mode === 'inline' ? (testCase.seed.agents ?? []) : [];
	const seeded = agents[agentUnderTestIndex(testCase.agentRun, agents)]?.config;
	const overrides = testCase.agentRun?.configOverrides;
	const config = overrides ? mergeAgentConfigOverrides(seeded, overrides) : seeded;
	if (typeof config !== 'object' || config === null) return false;
	const memory = (config as { memory?: { enabled?: unknown } }).memory;
	return memory?.enabled === true;
}

/** The options the eval endpoint takes from `agentRun`. A direct run uses the
 *  Agent as seeded: `keepMemory` is sent exactly when its memory is on (the
 *  case's own `keepMemory` is ignored), so a memory-off run is not treated as
 *  a memory run. */
export function agentRunOptions(testCase: AgentRunOptionsCase) {
	const { agentRun } = testCase;
	if (!agentRun) return undefined;
	const { configOverrides, now, timezone, previewChat } = agentRun;
	return {
		...(runsWithMemory(testCase) ? { keepMemory: true } : {}),
		...(configOverrides !== undefined ? { configOverrides } : {}),
		...(now !== undefined ? { now } : {}),
		...(timezone !== undefined ? { timezone } : {}),
		...(previewChat === true ? { previewChat } : {}),
	};
}

/** A simulated user who talks to the Agent for up to `maxTurns` user messages,
 *  steered by `goal`. A session is the same thing in a new thread. */
export const AgentUserTurnsSchema = z
	.object({
		goal: z.string().min(1),
		maxTurns: z.number().int().min(1).max(MAX_USER_TURNS).prefault(DEFAULT_MAX_USER_TURNS),
	})
	.strict();

export type AgentUserTurns = z.infer<typeof AgentUserTurnsSchema>;

/** Separates the parts of an expectation unit key. */
export const EXPECTATION_KEY_SEPARATOR = ' › ';

/** A scenario name or expectation with the separator would make keys ambiguous. */
function separatorMessage(subject: string): string {
	return `${subject} contains "${EXPECTATION_KEY_SEPARATOR}", which separates the parts of an expectation key — rephrase it`;
}

/** Separate pass/fail statements about one Agent run, like a workflow case's
 *  outcomeExpectations. A scenario passes only if all of them hold. */
export const AgentExpectationsSchema = z.array(z.string().min(1)).superRefine((list, ctx) => {
	// Each expectation is a unit keyed by its text, so a repeat would merge into one.
	const seen = new Set<string>();
	for (const [index, text] of list.entries()) {
		if (text.includes(EXPECTATION_KEY_SEPARATOR)) {
			ctx.addIssue({
				code: 'custom',
				path: [index],
				message: separatorMessage(`expectation "${text}"`),
			});
		}
		if (seen.has(text)) {
			ctx.addIssue({
				code: 'custom',
				path: [index],
				message: `expectation "${text}" is listed twice — each expectation is graded as its own unit, keyed by its text`,
			});
		}
		seen.add(text);
	}
});

/** What the eval answers when a tool call asks for approval:
 *  `approve` (the default), `deny`, or `{ deny: [tool names] }`. */
export const AgentApprovalsSchema = instanceAiEvalAgentApprovalPolicySchema;

export type AgentApprovals = z.infer<typeof AgentApprovalsSchema>;

/** A session may grade what happened in it, e.g. recall in a later session.
 *  `firstMessage` is sent word for word as the session's first message;
 *  without it the simulated user writes the opening from `goal`. Its
 *  `approvals` replaces the scenario's for the session. */
export const AgentSessionSchema = AgentUserTurnsSchema.extend({
	firstMessage: z.string().min(1).optional(),
	expectations: AgentExpectationsSchema.optional(),
	approvals: AgentApprovalsSchema.optional(),
}).strict();

export type AgentSession = z.infer<typeof AgentSessionSchema>;

export const AgentSessionsSchema = z.array(AgentSessionSchema).min(1).max(MAX_SESSIONS);

/** The scenario fields only an Agent run reads. */
export const agentScenarioFields = {
	/** Required (≥1, here or on a session) in direct mode. */
	expectations: AgentExpectationsSchema.optional(),
	/** Deprecated: use one session instead. Still runs, as one session that
	 *  opens with the seed's message; `selectCases` warns about it. */
	userTurns: AgentUserTurnsSchema.optional(),
	/** Omitted = a single opening message. One thread per session, all for the
	 *  same user (episodic memory). */
	sessions: AgentSessionsSchema.optional(),
	/** Omitted = every approval request is granted. */
	approvals: AgentApprovalsSchema.optional(),
};

/** Case fields that drive the assistant build. A direct run has no assistant
 *  turn, so each would be silently ignored. */
export const ASSISTANT_ONLY_CASE_KEYS = [
	'conversation',
	'processExpectations',
	'outcomeExpectations',
	'messageBudget',
	'promptVersion',
	'allowUserExecution',
	'requiresMemoryCompaction',
	'credentialFixture',
] as const;

/** Seed fields a direct run does not restore. */
const UNRESTORED_SEED_KEYS = ['messages', 'projects', 'priorRuns', 'recordedRuns'] as const;

export interface CaseIssue {
	path: Array<string | number>;
	message: string;
}

interface TableShape {
	name: string;
	columns: Array<{ name: string; type: string }>;
}

/** The case as the contract checks see it. Loose on purpose: only the keys read here. */
export interface AgentRunCaseView {
	agentRun?: AgentRun;
	seed?: {
		mode: string;
		agents?: Array<{ id: string; config?: unknown }>;
		dataTables?: TableShape[];
	} & Partial<Record<string, unknown>>;
	executionScenarios?: AgentScenarioView[];
	[key: string]: unknown;
}

/** A scenario as the contract checks and the judge bridge see it. */
export interface AgentScenarioView {
	name?: string;
	successCriteria?: string;
	seedDataTables?: TableShape[];
	userTurns?: unknown;
	approvals?: unknown;
	expectations?: string[];
	sessions?: Array<Partial<AgentSession>>;
}

/** Every expectation of a scenario: its own, then each session's, in order. */
export function scenarioExpectations(scenario: AgentScenarioView): string[] {
	return [
		...(scenario.expectations ?? []),
		...(scenario.sessions ?? []).flatMap((session) => session.expectations ?? []),
	];
}

/** One graded expectation of an Agent scenario. `key` names the unit in pass
 *  rates and the baseline comparison; `text` is what the judge reads. */
export interface AgentExpectationUnit {
	key: string;
	text: string;
}

/**
 * Every expectation of a scenario as its own unit: the scenario's, then each
 * session's. Keyed `<scenario> › <expectation>`, and `<scenario> › session <n>
 * › <expectation>` for a session's, so the same text in two scenarios or two
 * sessions stays two units.
 */
export function agentExpectationUnits(
	scenario: AgentScenarioView & { name: string },
): AgentExpectationUnit[] {
	const join = (...parts: string[]) => parts.join(EXPECTATION_KEY_SEPARATOR);
	const own = (scenario.expectations ?? []).map((text) => ({
		key: join(scenario.name, text),
		text,
	}));
	const perSession = (scenario.sessions ?? []).flatMap((session, index) => {
		const label = `session ${String(index + 1)}`;
		return (session.expectations ?? []).map((text) => ({
			key: join(scenario.name, label, text),
			text: `In ${label}: ${text}`,
		}));
	});
	return [...own, ...perSession];
}

/** A scenario graded by its expectations is not a scored unit itself: its
 *  expectations are. Its row stays, for display and for runs that never reached
 *  the judge (framework issues). */
export function isExpectationGraded(scenario: AgentScenarioView & { name: string }): boolean {
	return agentExpectationUnits(scenario).length > 0;
}

/** One scenario run as the pass counts see it. */
export interface ScenarioRunView {
	scenario: AgentScenarioView & { name: string };
	incomplete?: boolean;
	expectationResults?: unknown[];
}

/** Whether a scenario run counts as a trial of the scenario itself. An
 *  incomplete run never does. A scenario graded by expectations counts through
 *  their verdicts, so its run counts only when it has none: the run ended
 *  before the judge, and would otherwise vanish from every count. */
export function isScoredScenarioRun(run: ScenarioRunView): boolean {
	if (run.incomplete) return false;
	if (!isExpectationGraded(run.scenario)) return true;
	return (run.expectationResults ?? []).length === 0;
}

/** `false` turns a flag off, which is the same as leaving it out. */
function isPresent(value: unknown): boolean {
	if (value === undefined || value === null || value === false) return false;
	return !Array.isArray(value) || value.length > 0;
}

function assistantOnlyIssues(c: AgentRunCaseView): CaseIssue[] {
	return ASSISTANT_ONLY_CASE_KEYS.filter((key) => isPresent(c[key])).map((key) => ({
		path: [key],
		message: `${key} drives the assistant build, which a direct Agent run skips — remove it`,
	}));
}

/** Make sure a case without `agentRun` does not declare collections, which only a direct Agent run restores. */
function agentRunOnlyIssues(c: AgentRunCaseView): CaseIssue[] {
	if (!isPresent(c.seed?.knowledgeCollections)) {
		return [];
	}

	return [
		{
			path: ['seed', 'knowledgeCollections'],
			message:
				'seed.knowledgeCollections works only in agentRun cases for now: add agentRun, or remove it',
		},
	];
}

function seedIssues(c: AgentRunCaseView): CaseIssue[] {
	const seed = c.seed;
	if (seed?.mode !== 'inline' || (seed.agents ?? []).length === 0) {
		return [
			{
				path: ['seed'],
				message:
					'agentRun runs a seeded Agent — the case needs an inline seed with at least one entry in seed.agents',
			},
		];
	}
	return UNRESTORED_SEED_KEYS.filter((key) => isPresent(seed[key])).map((key) => ({
		path: ['seed', key],
		message: `seed.${key} is not restored by a direct Agent run — remove it`,
	}));
}

function agentRefIssues(c: AgentRunCaseView): CaseIssue[] {
	const wanted = c.agentRun?.agent;
	if (wanted === undefined || c.seed?.mode !== 'inline') return [];
	if ((c.seed.agents ?? []).some((agent) => agent.id === wanted)) return [];
	return [
		{
			path: ['agentRun', 'agent'],
			message: `agentRun.agent "${wanted}" is not the id of an Agent the inline seed declares`,
		},
	];
}

/** A timezone only says how the pinned `now` reads. */
function pinnedClockIssues(c: AgentRunCaseView): CaseIssue[] {
	if (c.agentRun?.timezone === undefined || c.agentRun.now !== undefined) return [];
	return [
		{
			path: ['agentRun', 'timezone'],
			message: 'agentRun.timezone sets the zone of the pinned date — set agentRun.now too',
		},
	];
}

/** Overrides must give the Agent under test a valid config, as the server checks too. */
function configOverrideIssues(c: AgentRunCaseView): CaseIssue[] {
	const overrides = c.agentRun?.configOverrides;
	if (overrides === undefined || c.seed?.mode !== 'inline') return [];
	const agents = c.seed.agents ?? [];
	const seeded = agents[agentUnderTestIndex(c.agentRun, agents)];
	if (!seeded) return [];
	const error = agentConfigOverrideError(seeded.config, overrides);
	if (error === undefined) return [];
	return [
		{
			path: ['agentRun', 'configOverrides'],
			message: `agentRun.configOverrides do not give the seeded Agent a valid config: ${error}`,
		},
	];
}

function scenarioCountIssues(c: AgentRunCaseView): CaseIssue[] {
	if ((c.executionScenarios ?? []).length > 0) return [];
	return [
		{
			path: ['executionScenarios'],
			message: 'agentRun grades the Agent by its runs — add at least one executionScenario',
		},
	];
}

function scenarioTurnIssues(c: AgentRunCaseView): CaseIssue[] {
	return (c.executionScenarios ?? []).flatMap((scenario, index): CaseIssue[] => {
		const hasTurns = scenario.userTurns !== undefined;
		const hasSessions = scenario.sessions !== undefined;
		const hasExpectations = scenario.expectations !== undefined;
		const hasApprovals = scenario.approvals !== undefined;
		if (!hasTurns && !hasSessions && !hasExpectations && !hasApprovals) return [];
		if (!c.agentRun) {
			return [
				{
					path: ['executionScenarios', index],
					message:
						'userTurns, sessions, expectations and approvals drive an Agent run — they need agentRun on the case',
				},
			];
		}
		if (!hasTurns || !hasSessions) return [];
		return [
			{
				path: ['executionScenarios', index],
				message: 'a scenario takes userTurns or sessions, not both — each session has its own goal',
			},
		];
	});
}

/** Rows are matched by column name, so column order does not matter. */
function columnKey(table: TableShape): string {
	return JSON.stringify(table.columns.map(({ name, type }) => [name, type]).sort());
}

function sameColumns(a: TableShape, b: TableShape): boolean {
	return columnKey(a) === columnKey(b);
}

/** A scenario table with a seed table's name fills that table, so its columns
 *  must be the seed table's: otherwise its rows do not fit the table the Agent uses. */
function scenarioTableIssues(c: AgentRunCaseView): CaseIssue[] {
	const seedTables = c.seed?.mode === 'inline' ? (c.seed.dataTables ?? []) : [];
	return (c.executionScenarios ?? []).flatMap((scenario, index) =>
		(scenario.seedDataTables ?? []).flatMap((table, tableIndex) => {
			const seeded = seedTables.find((seedTable) => seedTable.name === table.name);
			if (!seeded || sameColumns(seeded, table)) return [];
			return [
				{
					path: ['executionScenarios', index, 'seedDataTables', tableIndex, 'columns'],
					message: `scenario table "${table.name}" fills the seed table of that name, so it needs the same columns`,
				},
			];
		}),
	);
}

/** Direct runs are graded by expectations; `successCriteria` is only a summary. */
function scenarioExpectationIssues(c: AgentRunCaseView): CaseIssue[] {
	return (c.executionScenarios ?? []).flatMap((scenario, index) =>
		scenarioExpectations(scenario).length > 0
			? []
			: [
					{
						path: ['executionScenarios', index, 'expectations'],
						message:
							'agentRun grades each scenario by its expectations — add at least one, on the scenario or on a session',
					},
				],
	);
}

/** Scenario names key expectation units: no separator in them, and no repeats. */
function scenarioNameIssues(c: AgentRunCaseView): CaseIssue[] {
	const names = (c.executionScenarios ?? []).map((scenario) => scenario.name);
	return [...names.flatMap(separatorInNameIssues), ...duplicateNameIssues(names)];
}

function separatorInNameIssues(name: string | undefined, index: number): CaseIssue[] {
	if (!name?.includes(EXPECTATION_KEY_SEPARATOR)) return [];
	const path = ['executionScenarios', index, 'name'];
	return [{ path, message: separatorMessage(`scenario name "${name}"`) }];
}

function duplicateNameIssues(names: Array<string | undefined>): CaseIssue[] {
	return names.flatMap((name, index) =>
		name !== undefined && names.indexOf(name) < index
			? [
					{
						path: ['executionScenarios', index, 'name'],
						message: `scenario name "${name}" is used twice — its expectation keys would collide`,
					},
				]
			: [],
	);
}

/** Outside direct mode `successCriteria` is what gets graded, so it stays required. */
function successCriteriaIssues(c: AgentRunCaseView): CaseIssue[] {
	return (c.executionScenarios ?? []).flatMap((scenario, index) =>
		scenario.successCriteria === undefined
			? [{ path: ['executionScenarios', index, 'successCriteria'], message: 'Required' }]
			: [],
	);
}

/** Every way a case breaks the agent runtime contract. Empty when it holds. */
export function findAgentRunIssues(c: AgentRunCaseView): CaseIssue[] {
	const turnIssues = scenarioTurnIssues(c);
	if (c.agentRun === undefined) {
		return [...successCriteriaIssues(c), ...agentRunOnlyIssues(c), ...turnIssues];
	}

	return [
		...assistantOnlyIssues(c),
		...seedIssues(c),
		...agentRefIssues(c),
		...configOverrideIssues(c),
		...pinnedClockIssues(c),
		...scenarioCountIssues(c),
		...scenarioNameIssues(c),
		...scenarioExpectationIssues(c),
		...scenarioTableIssues(c),
		...turnIssues,
	];
}
