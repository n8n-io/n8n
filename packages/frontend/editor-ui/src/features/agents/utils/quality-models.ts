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
	type AgentModelProvider,
	type AgentModelsByProvider,
} from '@/features/agents/model-providers';
import type { ModelNumbers } from '@/features/agents/utils/quality-landing';
import { sanitizeModelId } from '@/features/agents/utils/model-string';

/** The model key of a comparison: `provider/model@credentialId`. */
export const modelKeyOf = ({ model, credential }: ModelRef): string => `${model}@${credential}`;

/** The model and the credential of a model key. `null` for a key without a credential. */
export function parseModelKey(key: string): ModelRef | null {
	const at = key.lastIndexOf('@');
	if (at <= 0 || at === key.length - 1) return null;
	return { model: key.slice(0, at), credential: key.slice(at + 1) };
}

/**
 * The numbers of a row. `null` only when the model has no finished run. A cost or a time that the
 * backend could not measure stays `null` inside the numbers: a row never shows a made-up zero.
 */
export function numbersOf(
	aggregate: Pick<ModelAggregate, 'achieved' | 'runs' | 'meanCostUsd' | 'meanLatencyMs'>,
): ModelNumbers | null {
	if (aggregate.runs === 0) return null;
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

/** The model key of a model that a provider offers, run with the credential of that provider. */
function tryKeyOf(provider: AgentModelProvider, model: string, credential: string): string {
	return modelKeyOf({ model: `${provider}/${sanitizeModelId(provider, model)}`, credential });
}

/**
 * The models that the builder can still try: every model that a provider with a credential offers
 * and that runs tools, without the model of now and the models that already have a row.
 */
export function tryModelsByProvider(
	modelsByProvider: AgentModelsByProvider,
	credentials: AgentCredentialsByProvider | null,
	exclude: ReadonlySet<string>,
): AgentModelsByProvider {
	const result: AgentModelsByProvider = {};
	for (const provider of AGENT_MODEL_PROVIDERS) {
		const credential = credentials?.[provider];
		const offer = modelsByProvider[provider];
		if (!credential || !offer) continue;
		const models = offer.models.filter(
			(option) =>
				option.metadata.available &&
				option.metadata.functionCalling &&
				!exclude.has(tryKeyOf(provider, option.model, credential)),
		);
		if (models.length > 0) result[provider] = { ...offer, models };
	}
	return result;
}

/** The model key that trying `model` of `provider` would start, or `null` without a credential. */
export function tryKeyFor(
	provider: AgentModelProvider,
	model: string,
	credentials: AgentCredentialsByProvider | null,
): string | null {
	const credential = credentials?.[provider];
	return credential ? tryKeyOf(provider, model, credential) : null;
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
