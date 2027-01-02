/**
 * Turns the run tiles of a comparison into scoreboard rows: one row per gold case, one result cell
 * per model. The tiles already play back the real session steps of each finished run, so the live
 * line follows them. Each cell keeps its own timer: it starts when the page saw the row start and
 * stops when that model's run ends. A run that ended before the page opened shows its session time.
 */
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, ref, watch, type Ref } from 'vue';

import type { ComparisonMetric } from '@/features/agents/components/AgentModelComparisonBlock.vue';
import type {
	RunCellStatus,
	RunRow,
	RunRowLine,
	RunRowsColumn,
	RunRowsTotal,
} from '@/features/agents/components/runs/agentRunRows.types';
import type {
	AgentRunLineData,
	AgentRunLineKind,
} from '@/features/agents/components/runs/agentRunTile.types';
import type { ComparisonRunTile } from '@/features/agents/composables/useComparisonRunTiles';

const STATUS_OF: Record<AgentRunLineKind, RunCellStatus> = {
	waiting: 'idle',
	user: 'running',
	agent: 'running',
	thinking: 'running',
	tool: 'running',
	held: 'running',
	achieved: 'ok',
	not_achieved: 'failed',
	// The check could not run, or the run broke: neither is an assessed miss.
	inconclusive: 'unchecked',
	failed: 'unchecked',
};

const TOTAL_LABELS: Record<string, BaseTextKey> = {
	reached: 'agentRunRows.total.reached',
	cost: 'agentRunRows.total.cost',
	time: 'agentRunRows.total.time',
};

/** The numbers of the comparison block as totals: one value per column, the better one marked. */
export function totalsFromMetrics(
	metrics: ComparisonMetric[],
	nowId: string,
	tryingId: string,
	label: (key: BaseTextKey) => string,
): RunRowsTotal[] {
	return metrics.map((metric) => ({
		id: metric.id,
		label: TOTAL_LABELS[metric.id] ? label(TOTAL_LABELS[metric.id]) : metric.id,
		values: [
			{ columnId: nowId, text: metric.now, better: metric.better === 'now' },
			{ columnId: tryingId, text: metric.trying, better: metric.better === 'trying' },
		],
	}));
}

export function useComparisonRunRows(
	tiles: Ref<ComparisonRunTile[]>,
	columns: Ref<RunRowsColumn[]>,
) {
	const i18n = useI18n();
	const checkingText = i18n.baseText('agents.testRun.explore.playAll.line.checking');
	const goalMissed = i18n.baseText('agentRunRows.goalMissed');

	/** When each cell ended, by row and column, for the cells that the page saw run. */
	const endedAt = ref<Record<string, number>>({});

	const agentLines = (tile: ComparisonRunTile) =>
		new Map(
			tile.lines
				.filter((line): line is AgentRunLineData => line.role === 'agent')
				.map((line) => [line.id, line]),
		);

	function cellStatus(tile: ComparisonRunTile, line: AgentRunLineData | undefined): RunCellStatus {
		if (!line) return 'idle';
		// The verdicts land after the short check.
		if (tile.phase === 'checking') return 'running';
		return STATUS_OF[line.kind];
	}

	watch(
		tiles,
		(value) => {
			const now = Date.now();
			const next = { ...endedAt.value };
			let changed = false;
			for (const tile of value) {
				if (tile.startedAt === undefined) continue;
				const lines = agentLines(tile);
				for (const column of columns.value) {
					const key = `${tile.id}:${column.id}`;
					const status = cellStatus(tile, lines.get(column.id));
					const ended = status === 'ok' || status === 'failed' || status === 'unchecked';
					if (ended && next[key] === undefined) {
						next[key] = now;
						changed = true;
					}
				}
			}
			if (changed) endedAt.value = next;
		},
		{ immediate: true, deep: true },
	);

	function liveLine(tile: ComparisonRunTile, lines: Map<string, AgentRunLineData>) {
		if (tile.phase === 'checking') return { text: checkingText };
		const focus = tile.focusLineId ? lines.get(tile.focusLineId) : undefined;
		const talking = focus ?? [...lines.values()].find((line) => STATUS_OF[line.kind] === 'running');
		if (!talking) return undefined;
		return {
			text: talking.text,
			columnId: talking.id,
			thinking: talking.kind === 'thinking',
		} satisfies RunRowLine;
	}

	const rows = computed((): RunRow[] =>
		tiles.value.map((tile) => {
			const lines = agentLines(tile);
			const done = tile.phase === 'done' || tile.phase === 'ended';
			const cells = columns.value.map((column) => {
				const line = lines.get(column.id);
				return {
					columnId: column.id,
					status: cellStatus(tile, line),
					...(tile.startedAt !== undefined ? { startedAt: tile.startedAt } : {}),
					...(endedAt.value[`${tile.id}:${column.id}`] !== undefined
						? { endedAt: endedAt.value[`${tile.id}:${column.id}`] }
						: {}),
					...(tile.durationByLine[column.id] !== undefined
						? { durationMs: tile.durationByLine[column.id] }
						: {}),
					...(tile.sessionByLine[column.id] ? { sessionId: tile.sessionByLine[column.id] } : {}),
				};
			});
			const statuses = new Set(cells.map((cell) => cell.status));
			const missed =
				done && statuses.has('ok') && statuses.has('failed')
					? cells.find((cell) => cell.status === 'failed')
					: undefined;
			let line: RunRowLine | undefined;
			if (!done) line = liveLine(tile, lines);
			else if (missed) {
				// The report keeps no reason for a verdict. The agent's reply is not the reason, so the
				// line says only that the goal was missed, and opens the replay.
				line = { text: goalMissed, columnId: missed.columnId, plain: true, replay: true };
			} else {
				const first = lines.get(columns.value[0]?.id ?? '');
				line = first?.text ? { text: first.text } : undefined;
			}
			return {
				id: tile.id,
				goal: tile.title,
				cells,
				done,
				watched: tile.animate,
				...(line ? { line } : {}),
				...(missed ? { missedColumnId: missed.columnId } : {}),
			};
		}),
	);

	return { rows };
}
