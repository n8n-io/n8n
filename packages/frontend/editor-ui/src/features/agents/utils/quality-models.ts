/**
 * The rules behind the model rows of the Quality tab. They read the real comparisons of the agent.
 * Pure, so the rules stay testable without the page.
 */
import type { ModelAggregate, ModelComparisonSummary, ModelRef } from '@n8n/api-types';

import type {
	AgentRunLineData,
	AgentRunPhase,
} from '@/features/agents/components/runs/agentRunTile.types';
import type { ComparisonRunTile } from '@/features/agents/composables/useComparisonRunTiles';
import {
	AGENT_MODEL_PROVIDERS,
	type AgentCredentialsByProvider,
	type AgentModelsByProvider,
} from '@/features/agents/model-providers';
import type { ModelNumbers } from '@/features/agents/utils/quality-landing';
import { sanitizeModelId } from '@/features/agents/utils/model-string';

/** A model that the builder can try, with the credential that runs it. `value` is the model key. */
export interface TryModelChoice {
	value: string;
	label: string;
}

/** The model key of a comparison: `provider/model@credentialId`. */
export const modelKeyOf = ({ model, credential }: ModelRef): string => `${model}@${credential}`;

/** The model and the credential of a model key. `null` for a key without a credential. */
export function parseModelKey(key: string): ModelRef | null {
	const at = key.lastIndexOf('@');
	if (at <= 0 || at === key.length - 1) return null;
	return { model: key.slice(0, at), credential: key.slice(at + 1) };
}

/**
 * The numbers of a row. `null` when the model has no finished run, or when a mean is unknown: a row
 * never shows a made-up zero for a cost or a time that the backend could not measure.
 */
export function numbersOf(
	aggregate: Pick<ModelAggregate, 'achieved' | 'runs' | 'meanCostUsd' | 'meanLatencyMs'>,
): ModelNumbers | null {
	if (aggregate.runs === 0 || aggregate.meanCostUsd === null || aggregate.meanLatencyMs === null) {
		return null;
	}
	return {
		reached: aggregate.achieved,
		total: aggregate.runs,
		costUsd: aggregate.meanCostUsd,
		durationMs: aggregate.meanLatencyMs,
	};
}

/**
 * The comparisons that become rows: the newest comparison of each model that was tried alone, on the
 * model that the agent runs now. A comparison with more than one candidate is left out, because a
 * row stands for one model. The newest comes first.
 */
export function pickTriedComparisons(
	summaries: ModelComparisonSummary[],
	currentModelKey: string | undefined,
): ModelComparisonSummary[] {
	if (!currentModelKey) return [];
	const newestFirst = [...summaries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	const seen = new Set<string>();
	const picked: ModelComparisonSummary[] = [];
	for (const summary of newestFirst) {
		const [candidate, ...others] = summary.modelKeys;
		if (summary.baselineModelKey !== currentModelKey || !candidate || others.length > 0) continue;
		if (seen.has(candidate)) continue;
		seen.add(candidate);
		picked.push(summary);
	}
	return picked;
}

/**
 * The models that the builder can still try: every model that a provider with a credential offers
 * and that runs tools, without the model of now and the models that already have a row.
 */
export function tryModelChoices(
	modelsByProvider: AgentModelsByProvider,
	credentials: AgentCredentialsByProvider | null,
	exclude: ReadonlySet<string>,
): TryModelChoice[] {
	const choices: TryModelChoice[] = [];
	for (const provider of AGENT_MODEL_PROVIDERS) {
		const credential = credentials?.[provider];
		const offer = modelsByProvider[provider];
		if (!credential || !offer) continue;
		for (const option of offer.models) {
			if (!option.metadata.available || !option.metadata.functionCalling) continue;
			const key = modelKeyOf({
				model: `${provider}/${sanitizeModelId(provider, option.model)}`,
				credential,
			});
			if (exclude.has(key)) continue;
			choices.push({ value: key, label: option.name });
		}
	}
	return choices;
}

/** The phase of a whole run tile from the phases of its lanes. */
export function combinePhases(phases: AgentRunPhase[]): AgentRunPhase {
	if (phases.length === 0) return 'queued';
	if (phases.includes('running')) return 'running';
	if (phases.every((phase) => phase === 'queued')) return 'queued';
	if (phases.includes('queued')) return 'running';
	if (phases.includes('checking')) return 'checking';
	return phases.includes('done') ? 'done' : 'ended';
}

/** What the row of a tried model shows while it replays: one lane for each example. */
export interface RowTile {
	phase: AgentRunPhase;
	lines: AgentRunLineData[];
	focusLineId: string | undefined;
	startedAt: number | undefined;
}

/**
 * One run tile for the model of a row, from the tiles of the comparison (one for each example, with
 * the line of that model). The example is the lane, so the lines get the id and the title of the
 * example.
 */
export function rowTile(
	tiles: Array<
		Pick<ComparisonRunTile, 'id' | 'title' | 'phase' | 'lines' | 'focusLineId' | 'startedAt'>
	>,
): RowTile {
	const started = tiles.flatMap(({ startedAt }) => (startedAt === undefined ? [] : [startedAt]));
	return {
		phase: combinePhases(tiles.map(({ phase }) => phase)),
		lines: tiles.flatMap((tile) =>
			tile.lines
				.filter((line) => line.role === 'agent')
				.map((line) => ({ ...line, id: tile.id, label: tile.title })),
		),
		focusLineId: tiles.find((tile) => tile.focusLineId !== undefined)?.id,
		startedAt: started.length > 0 ? Math.min(...started) : undefined,
	};
}
