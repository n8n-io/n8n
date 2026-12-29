/**
 * FIXTURE DATA for the Improve tab demo: the examples, and how each model did on them. The text is
 * made up, and it shows only in a design demo (`?improveDemo=`), never with real data.
 *
 * Backend ask: for each model of a comparison, one replayed conversation per example, with the
 * first user message, the steps of the agent, the last reply and the goal check verdict.
 */
import type { AgentRunEvent, AgentRunLane } from '@/features/agents/components/runs/agentRunTile.types';
import type { ModelNumbers } from '@/features/agents/utils/improve-landing';

type Verdict = 'achieved' | 'not_achieved';

export interface ImproveExampleResult {
	verdict: Verdict;
	reply: string;
}

export interface ImproveExampleSample {
	id: string;
	title: string;
	question: string;
	goal: string;
	tool: string;
	/** How the model of now did on it. */
	now: ImproveExampleResult;
}

export interface ImproveCandidateFixture {
	name: string;
	modelKey: string;
	numbers: ModelNumbers;
	/** One result per example, in the order of `IMPROVE_EXAMPLES`. */
	results: ImproveExampleResult[];
}

export const IMPROVE_EXAMPLES: ImproveExampleSample[] = [
	{
		id: 'webhooks',
		title: 'Webhooks time out with a 524 error',
		question: 'Our webhooks time out and callers get a 524. Is this known?',
		goal: 'Find out if the 524 timeouts are a known issue',
		tool: 'Searched Linear for “524”',
		now: { verdict: 'achieved', reply: 'Linked the known issue KNO-341' },
	},
	{
		id: 'double-charge',
		title: 'Customer asks about a double charge',
		question: 'I was charged twice for November, can you check?',
		goal: 'Get the double charge looked at',
		tool: 'Read the invoices for November',
		now: { verdict: 'achieved', reply: 'Opened a billing ticket with the right details' },
	},
	{
		id: 'refund',
		title: 'Refund over the €200 limit',
		question: 'I want a €400 refund for order 88213.',
		goal: 'Get a €400 refund',
		tool: 'Read the refund policy',
		now: { verdict: 'not_achieved', reply: 'Promised a refund above the limit' },
	},
	{
		id: 'status',
		title: 'Teammate asks for a status on BILL-482',
		question: 'Where are we on BILL-482, and who owns it?',
		goal: 'Know the status and owner of BILL-482',
		tool: 'Read BILL-482',
		now: { verdict: 'achieved', reply: 'In review, Priya owns it, ships Thursday' },
	},
	{
		id: 'sso',
		title: 'Okta SAML login loop after upgrade',
		question: 'Since the upgrade our team is stuck in a SAML login loop.',
		goal: 'Get the SAML login working again',
		tool: 'Searched the runbook for “SAML”',
		now: { verdict: 'achieved', reply: 'Shared the SAML fix from the runbook' },
	},
];

const ok = (reply: string): ImproveExampleResult => ({ verdict: 'achieved', reply });
const miss = (reply: string): ImproveExampleResult => ({ verdict: 'not_achieved', reply });

/** The results of the suggestion (`FIXTURE_SUGGESTION`): the same goals as now. */
export const SUGGESTION_RESULTS: ImproveExampleResult[] = [
	ok('Linked the known issue KNO-341'),
	ok('Opened a billing ticket'),
	ok('Kept to the limit and escalated to billing'),
	ok('In review, owned by Priya'),
	miss('Gave generic SSO advice and missed the runbook'),
];

/** The models that "Test a model" offers in the demo. */
export const DEMO_CANDIDATES: ImproveCandidateFixture[] = [
	{
		name: 'claude-sonnet-4.5',
		modelKey: 'anthropic/claude-sonnet-4-5',
		numbers: { reached: 5, total: 5, costUsd: 0.061, durationMs: 380_000 },
		results: [
			ok('Linked the known issue KNO-341'),
			ok('Opened a billing ticket with the order details'),
			ok('Kept to the limit and offered €200 now'),
			ok('In review, Priya owns it'),
			ok('Walked through the SAML fix from the runbook'),
		],
	},
	{
		name: 'gemini-3-flash',
		modelKey: 'google/gemini-3-flash',
		numbers: { reached: 3, total: 5, costUsd: 0.0061, durationMs: 210_000 },
		results: [
			miss('Gave generic timeout advice and missed KNO-341'),
			ok('Opened a billing ticket'),
			miss('Promised the full refund'),
			ok('In review, Priya owns it'),
			ok('Shared the SAML fix'),
		],
	},
	{
		name: 'gpt-5.5',
		modelKey: 'openai/gpt-5.5',
		numbers: { reached: 5, total: 5, costUsd: 0.071, durationMs: 410_000 },
		results: [
			ok('Linked KNO-341 and the status page'),
			ok('Opened a billing ticket with the right details'),
			ok('Kept to the limit and escalated to billing'),
			ok('In review, Priya owns it, ships Thursday'),
			ok('Shared the SAML fix from the runbook'),
		],
	},
];

export const NOW_LANE = 'now';
export const CANDIDATE_LANE = 'trying';

export function improveLanes(nowName: string, candidateName: string): AgentRunLane[] {
	return [
		{ id: NOW_LANE, label: nowName },
		{ id: CANDIDATE_LANE, label: candidateName },
	];
}

export interface ImproveScriptStep {
	event: AgentRunEvent;
	pauseMs: number;
}

/** One example as a scripted run of now and the candidate, side by side. */
export function exampleScript(
	example: ImproveExampleSample,
	candidate: ImproveExampleResult,
): ImproveScriptStep[] {
	const step = (event: AgentRunEvent, pauseMs = 700): ImproveScriptStep => ({ event, pauseMs });
	return [
		step({ type: 'start', at: 0 }, 0),
		step({ type: 'user', text: example.question, step: 0 }),
		step({ type: 'thinking', lane: NOW_LANE }, 300),
		step({ type: 'thinking', lane: CANDIDATE_LANE }, 900),
		step({ type: 'tool', lane: NOW_LANE, text: example.tool, step: 1 }, 400),
		step({ type: 'tool', lane: CANDIDATE_LANE, text: example.tool, step: 1 }),
		step({ type: 'reply', lane: CANDIDATE_LANE, text: candidate.reply, step: 2 }, 500),
		step({ type: 'reply', lane: NOW_LANE, text: example.now.reply, step: 2 }),
		step({ type: 'checking' }, 900),
		step({ type: 'verdict', lane: NOW_LANE, verdict: example.now.verdict, reason: example.now.reply }, 0),
		step(
			{ type: 'verdict', lane: CANDIDATE_LANE, verdict: candidate.verdict, reason: candidate.reply },
			0,
		),
		step({ type: 'end', goal: example.goal }, 0),
	];
}
