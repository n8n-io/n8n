import { describe, expect, it } from 'vitest';

import type { AgentRunLineData } from '@/features/agents/components/runs/agentRunTile.types';
import { compareLanes, formatElapsed } from '@/features/agents/components/runs/agentRunTile.utils';
import {
	applyRunEvent,
	initialRunTileState,
	type AgentRunTileTexts,
} from '@/features/agents/components/runs/useAgentRunTile';

const texts: AgentRunTileTexts = {
	thinking: 'Thinking…',
	waiting: 'Waiting',
	wanted: (goal) => `Wanted: ${goal}`,
};

const agent = (id: string, kind: AgentRunLineData['kind'], label = id): AgentRunLineData => ({
	id,
	role: 'agent',
	kind,
	text: '',
	label,
});

describe('applyRunEvent', () => {
	it('moves a run from queued to done and ends with the goal and the reason', () => {
		let state = initialRunTileState([{ id: 'agent' }], texts);
		expect(state.phase).toBe('queued');

		state = applyRunEvent(state, { type: 'start', at: 10 }, texts);
		state = applyRunEvent(state, { type: 'user', text: 'Hi', step: 0 }, texts);
		expect(state).toMatchObject({ phase: 'running', startedAt: 10, focusLineId: 'user' });
		expect(state.user).toMatchObject({ text: 'Hi', step: 0 });

		state = applyRunEvent(state, { type: 'thinking' }, texts);
		expect(state.agents[0]).toMatchObject({ kind: 'thinking', text: 'Thinking…' });
		expect(state.focusLineId).toBe('agent');

		state = applyRunEvent(state, { type: 'tool', text: 'Read BILL-482', step: 1 }, texts);
		state = applyRunEvent(state, { type: 'checking' }, texts);
		expect(state.phase).toBe('checking');

		state = applyRunEvent(
			state,
			{ type: 'verdict', verdict: 'achieved', reason: 'Gave the status' },
			texts,
		);
		state = applyRunEvent(state, { type: 'end', goal: 'Know the status' }, texts);
		expect(state.phase).toBe('done');
		expect(state.focusLineId).toBeUndefined();
		expect(state.user.text).toBe('Wanted: Know the status');
		expect(state.agents[0]).toMatchObject({ kind: 'achieved', text: 'Gave the status' });
	});

	it('changes only the lane that an event names', () => {
		let state = initialRunTileState([{ id: 'now' }, { id: 'trying' }], texts);
		state = applyRunEvent(state, { type: 'reply', lane: 'trying', text: 'Done' }, texts);
		expect(state.agents.map((line) => line.kind)).toEqual(['waiting', 'agent']);
		expect(state.focusLineId).toBe('trying');
	});
});

describe('compareLanes', () => {
	it('reports one lane as single', () => {
		expect(compareLanes([agent('a', 'achieved')])).toEqual({ kind: 'single', verdict: 'achieved' });
	});

	it('reports lanes that ended the same as same', () => {
		expect(compareLanes([agent('a', 'not_achieved'), agent('b', 'not_achieved')])).toEqual({
			kind: 'same',
			verdict: 'not_achieved',
		});
	});

	it('names the lane that did better or worse than the baseline', () => {
		expect(compareLanes([agent('a', 'not_achieved'), agent('b', 'achieved', 'mini')])).toEqual({
			kind: 'better',
			label: 'mini',
			lineId: 'b',
		});
		expect(compareLanes([agent('a', 'achieved'), agent('b', 'failed', 'mini')])).toMatchObject({
			kind: 'worse',
			label: 'mini',
		});
	});
});

describe('formatElapsed', () => {
	it('shows minutes and seconds', () => {
		expect(formatElapsed(0)).toBe('0:00');
		expect(formatElapsed(65_400)).toBe('1:05');
	});
});
