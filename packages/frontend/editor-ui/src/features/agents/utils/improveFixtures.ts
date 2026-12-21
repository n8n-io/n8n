/**
 * FIXTURE DATA for the Improve tab. The backend does not have these values yet. Each block is a
 * backend ask. Replace a block with real data, then delete it from this file. Nothing else in the
 * Improve tab reads fixture data.
 *
 * Real data that the tab already reads (not from this file):
 * - "Now", when the agent has a completed model comparison: the baseline of the newest one.
 * - "Testing other models": the candidates of the newest comparisons.
 */
import type { ModelNumbers } from '@/features/agents/utils/improve-landing';

export interface FixtureModel {
	/** The name the rows show. */
	name: string;
	/** `provider/model`, as the agent's config names it. */
	modelKey: string;
	numbers: ModelNumbers;
}

/**
 * Backend ask: the model and the numbers of the first check of the agent, at launch. A history of
 * checks for each agent.
 */
export const FIXTURE_LAUNCH: FixtureModel = {
	name: 'gpt-5.2',
	modelKey: 'openai/gpt-5.2',
	numbers: { reached: 3, total: 5, costUsd: 0.12, durationMs: 540_000 },
};

/**
 * Backend ask: the numbers of the newest check of the model the agent uses now. Used only while
 * the agent has no completed model comparison.
 */
export const FIXTURE_NOW: FixtureModel = {
	name: 'gpt-5.4',
	modelKey: 'openai/gpt-5.4',
	numbers: { reached: 4, total: 5, costUsd: 0.044, durationMs: 445_000 },
};

/**
 * Backend ask: the model that the continuous check suggests, with its numbers on the same gold
 * cases as "Now". `null` when no model did better.
 */
export const FIXTURE_SUGGESTION: FixtureModel | null = {
	name: 'gpt-5.4-mini',
	modelKey: 'openai/gpt-5.4-mini',
	numbers: { reached: 4, total: 5, costUsd: 0.0084, durationMs: 258_000 },
};

/** Backend ask: the settings of the continuous check, for each agent. */
export type ImproveMode = 'off' | 'suggest' | 'apply';
export type ImproveTry = 'both' | 'newer' | 'cheaper';
export type ImproveWhen = 'newModel' | 'weekly';
export type ImproveChannel = 'inbox' | 'inboxSlack' | 'inboxEmail';

export interface ImproveSettings {
	mode: ImproveMode;
	tryWhat: ImproveTry;
	when: ImproveWhen;
	channel: ImproveChannel;
	/** People who hear about it besides the agent's owner. Names, not user IDs. */
	people: string[];
}

export const FIXTURE_SETTINGS: ImproveSettings = {
	mode: 'suggest',
	tryWhat: 'both',
	when: 'newModel',
	channel: 'inbox',
	people: [],
};

/** Backend ask: the reviewer named in the project rules. */
export const FIXTURE_PROJECT_REVIEWER = 'Sam Rivera';

/** Backend ask: the project members who can hear about Improve. */
export const FIXTURE_PROJECT_PEOPLE = ['Sam Rivera', 'Jordan Lee', 'Priya Natarajan'];
