import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import type {
	AgentRunEvent,
	AgentRunLane,
	AgentRunLineData,
	AgentRunPhase,
} from './agentRunTile.types';

export const USER_LINE_ID = 'user';
const DEFAULT_LANE: AgentRunLane = { id: 'agent' };

export interface AgentRunTileState {
	phase: AgentRunPhase;
	startedAt: number | undefined;
	user: AgentRunLineData;
	agents: AgentRunLineData[];
	/** The line that changed last. The tile shows it at full strength and fades the others. */
	focusLineId: string | undefined;
}

export interface AgentRunTileTexts {
	thinking: string;
	waiting: string;
	wanted: (goal: string) => string;
}

export function initialRunTileState(
	lanes: readonly AgentRunLane[],
	texts: AgentRunTileTexts,
): AgentRunTileState {
	return {
		phase: 'queued',
		startedAt: undefined,
		user: { id: USER_LINE_ID, role: 'user', kind: 'user', text: '' },
		agents: lanes.map((lane) => ({
			id: lane.id,
			role: 'agent',
			kind: 'waiting',
			text: texts.waiting,
			label: lane.label,
			runId: lane.runId,
		})),
		focusLineId: undefined,
	};
}

/** Folds one run event into tile state. Pure, so a stream of events always gives the same tile. */
export function applyRunEvent(
	state: AgentRunTileState,
	event: AgentRunEvent,
	texts: AgentRunTileTexts,
): AgentRunTileState {
	const laneId = 'lane' in event && event.lane ? event.lane : state.agents[0]?.id;
	const setLane = (patch: Partial<AgentRunLineData>): AgentRunTileState => ({
		...state,
		phase: state.phase === 'queued' ? 'running' : state.phase,
		agents: state.agents.map((line) => (line.id === laneId ? { ...line, ...patch } : line)),
		focusLineId: laneId,
	});
	const step = 'step' in event ? event.step : undefined;
	const runId = 'runId' in event ? event.runId : undefined;
	const ids = { ...(runId ? { runId } : {}), ...(step !== undefined ? { step } : {}) };

	switch (event.type) {
		case 'start':
			return { ...state, phase: 'running', startedAt: event.at };
		case 'user':
			return {
				...state,
				phase: state.phase === 'queued' ? 'running' : state.phase,
				user: { ...state.user, kind: 'user', text: event.text, ...ids },
				focusLineId: USER_LINE_ID,
			};
		case 'thinking':
			return setLane({ kind: 'thinking', text: event.text ?? texts.thinking, ...ids });
		case 'tool':
			return setLane({ kind: 'tool', text: event.text, ...ids });
		case 'held':
			return setLane({ kind: 'held', text: event.text, ...ids });
		case 'reply':
			return setLane({ kind: 'agent', text: event.text, ...ids });
		case 'checking':
			return { ...state, phase: 'checking' };
		case 'verdict':
			return {
				...setLane({ kind: event.verdict, text: event.reason, ...ids }),
				phase: state.phase,
			};
		case 'end':
			return {
				...state,
				phase: 'done',
				user: event.goal ? { ...state.user, text: texts.wanted(event.goal) } : state.user,
				focusLineId: undefined,
			};
	}
}

/** Turns a stream of run events into the props of one `AgentRunTile`. */
export function useAgentRunTile(lanes: readonly AgentRunLane[] = [DEFAULT_LANE]) {
	const i18n = useI18n();
	const texts: AgentRunTileTexts = {
		thinking: i18n.baseText('agentRunTile.line.thinking'),
		waiting: i18n.baseText('agentRunTile.line.waiting'),
		wanted: (goal) => i18n.baseText('agentRunTile.line.wanted', { interpolate: { goal } }),
	};
	const state = ref<AgentRunTileState>(initialRunTileState(lanes, texts));

	function push(event: AgentRunEvent) {
		state.value = applyRunEvent(state.value, event, texts);
	}

	function reset() {
		state.value = initialRunTileState(lanes, texts);
	}

	/** Settles a finished tile into its quiet form. */
	function settle() {
		if (state.value.phase === 'done') state.value = { ...state.value, phase: 'ended' };
	}

	const lines = computed(() => [state.value.user, ...state.value.agents]);

	return {
		state,
		lines,
		phase: computed(() => state.value.phase),
		startedAt: computed(() => state.value.startedAt),
		focusLineId: computed(() => state.value.focusLineId),
		push,
		reset,
		settle,
	};
}
