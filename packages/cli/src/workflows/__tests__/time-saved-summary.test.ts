import type { INode } from 'n8n-workflow';

import { summarizeTimeSaved } from '@/workflows/time-saved-summary';

const timeSavedNode = (overrides: Partial<INode> = {}): INode => ({
	id: crypto.randomUUID(),
	name: crypto.randomUUID(),
	type: 'n8n-nodes-base.timeSaved',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	...overrides,
});

describe('summarizeTimeSaved', () => {
	it('counts a workflow without a mode as fixed', () => {
		expect(summarizeTimeSaved({ nodes: [], settings: { timeSavedPerExecution: 5 } })).toEqual({
			mode: 'fixed',
			perExecution: 5,
			nodeModes: { once: 0, perItem: 0 },
		});
	});

	it('reports the dynamic mode and counts enabled nodes by calculation mode', () => {
		const summary = summarizeTimeSaved({
			nodes: [
				timeSavedNode(),
				timeSavedNode({ parameters: { mode: 'once' } }),
				timeSavedNode({ parameters: { mode: 'perItem' } }),
				timeSavedNode({ parameters: { mode: 'perItem' }, disabled: true }),
				timeSavedNode({ type: 'n8n-nodes-base.set' }),
			],
			settings: { timeSavedMode: 'dynamic' },
		});

		expect(summary).toEqual({
			mode: 'dynamic',
			perExecution: undefined,
			nodeModes: { once: 2, perItem: 1 },
		});
	});

	it('handles a workflow without settings', () => {
		expect(summarizeTimeSaved({ nodes: [timeSavedNode()] })).toEqual({
			mode: 'fixed',
			perExecution: undefined,
			nodeModes: { once: 1, perItem: 0 },
		});
	});
});
