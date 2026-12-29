/**
 * The example cards of the Improve tab demo. Each model row has one card per example, with now and
 * the model of the row side by side. A row either shows its finished cards, or plays them as a live
 * run that ends in its numbers. Demo only: the text is fixture data.
 */
import { onBeforeUnmount, shallowRef } from 'vue';

import type {
	ImproveExampleConversation,
	ImproveExampleTile,
} from '@/features/agents/components/improve/AgentImproveModelPage.vue';
import { useAgentRunTile } from '@/features/agents/components/runs/useAgentRunTile';
import {
	exampleScript,
	IMPROVE_EXAMPLES,
	improveLanes,
	type ImproveExampleResult,
} from '@/features/agents/utils/improveRunSamples';

/** Gap between the starts of two cards, so they do not move in step. */
const STAGGER_MS = 450;

type Tile = ReturnType<typeof useAgentRunTile>;

export function useImproveDemoRuns() {
	// Shallow: a deep ref would unwrap the refs of each tile.
	const tilesByRow = shallowRef(
		new Map<
			string,
			Array<{ id: string; title: string; tile: Tile; conversation?: ImproveExampleConversation }>
		>(),
	);
	const timers = new Set<ReturnType<typeof setTimeout>>();

	function later(fn: () => void, ms: number) {
		const timer = setTimeout(() => {
			timers.delete(timer);
			fn();
		}, ms);
		timers.add(timer);
	}

	function create(
		rowId: string,
		nowName: string,
		candidateName: string,
		results: ImproveExampleResult[],
	) {
		const lanes = improveLanes(nowName, candidateName);
		const entries = IMPROVE_EXAMPLES.map((example, index) => ({
			id: example.id,
			title: example.title,
			tile: useAgentRunTile(lanes),
			conversation: results[index]
				? {
						question: example.question,
						tool: example.tool,
						reply: results[index].reply,
						goal: example.goal,
						verdict: results[index].verdict,
						model: candidateName,
					}
				: undefined,
		}));
		tilesByRow.value = new Map(tilesByRow.value).set(rowId, entries);
		return entries;
	}

	/** The cards of a finished row, in their quiet, ended form. */
	function showFinished(
		rowId: string,
		nowName: string,
		candidateName: string,
		results: ImproveExampleResult[],
	) {
		if (tilesByRow.value.has(rowId)) return;
		create(rowId, nowName, candidateName, results).forEach(({ tile }, index) => {
			for (const { event } of exampleScript(IMPROVE_EXAMPLES[index], results[index])) {
				tile.push(event);
			}
			tile.settle();
		});
	}

	/** Plays the cards of a row as a live run. `onDone` runs when every card has its verdict. */
	function play(
		rowId: string,
		nowName: string,
		candidateName: string,
		results: ImproveExampleResult[],
		onDone: () => void,
	) {
		const entries = create(rowId, nowName, candidateName, results);
		let left = entries.length;
		entries.forEach(({ tile }, index) => {
			let at = index * STAGGER_MS;
			for (const { event, pauseMs } of exampleScript(IMPROVE_EXAMPLES[index], results[index])) {
				later(() => {
					tile.push(event.type === 'start' ? { type: 'start', at: Date.now() } : event);
					if (event.type === 'end') {
						left -= 1;
						if (left === 0) onDone();
					}
				}, at);
				at += pauseMs;
			}
		});
	}

	function tilesFor(rowId: string): ImproveExampleTile[] | undefined {
		return tilesByRow.value.get(rowId)?.map(({ id, title, tile, conversation }) => ({
			id,
			title,
			conversation,
			phase: tile.phase.value,
			lines: tile.lines.value,
			focusLineId: tile.focusLineId.value,
			startedAt: tile.startedAt.value,
		}));
	}

	/** How many cards of a row have their verdict. */
	function finishedCount(rowId: string): number {
		return (tilesByRow.value.get(rowId) ?? []).filter(({ tile }) =>
			['done', 'ended'].includes(tile.phase.value),
		).length;
	}

	function clear() {
		for (const timer of timers) clearTimeout(timer);
		timers.clear();
		tilesByRow.value = new Map();
	}

	onBeforeUnmount(clear);

	return { showFinished, play, tilesFor, finishedCount, clear };
}
