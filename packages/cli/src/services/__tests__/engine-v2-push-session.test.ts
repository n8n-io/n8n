import { EngineV2PushSession } from '@/services/engine-v2-push-session';

const source = { previousNode: 'Agent', previousNodeOutput: 0, previousNodeRun: 0 };

describe('EngineV2PushSession', () => {
	let session: EngineV2PushSession;

	beforeEach(() => {
		session = new EngineV2PushSession('push-1', 'wf-1');
	});

	it('gives each opened run the next executionIndex', () => {
		const trigger = session.openRun(0);
		const step = session.openStepRun({ stepId: 's1', nodeName: 'Agent', iteration: 0 }, 0);
		const call = session.openSubNodeRun('Tool', 0, source);

		expect([trigger, step, call].map((run) => run.executionIndex)).toEqual([0, 1, 2]);
	});

	it('gives a graph step run the run index of its iteration when it opens', () => {
		const run = session.openStepRun({ stepId: 's1', nodeName: 'Agent', iteration: 2 }, 0);

		expect(run.nodeRun).toEqual({ name: 'Agent', run: 2 });
		expect(session.steps.get('s1')).toBe(run);
	});

	describe('openToolCallRun', () => {
		const action = {
			actionType: 'ExecutionNodeAction',
			id: 'call-1',
			nodeName: 'Calculator',
			type: 'ai_tool',
			input: { query: '1+1' },
			metadata: {},
		};
		const toolStart = {
			stepId: 'tool-1',
			at: '2026-12-22T10:00:00.000Z',
			actionContext: action,
			spawnedBy: { stepId: 'agent' },
		};

		it('opens the run under the sub-node and the run of the agent that called it', () => {
			session.openStepRun({ stepId: 'agent', nodeName: 'Agent', iteration: 1 }, 0);

			const run = session.openToolCallRun(toolStart);

			expect(run?.nodeRun).toEqual({ name: 'Calculator', run: 0 });
			expect(run?.source).toEqual([
				{ previousNode: 'Agent', previousNodeOutput: 0, previousNodeRun: 1 },
			]);
			expect(run?.action).toEqual(action);
			expect(session.steps.get('tool-1')).toBe(run);
		});

		it.each([
			['the start carries no tool call', { ...toolStart, actionContext: undefined }],
			['the agent run is not known', { ...toolStart, spawnedBy: { stepId: 'other' } }],
		])('opens no run when %s', (_, start) => {
			session.openStepRun({ stepId: 'agent', nodeName: 'Agent', iteration: 0 }, 0);

			expect(session.openToolCallRun(start)).toBeUndefined();
			expect(session.steps.has('tool-1')).toBe(false);
		});
	});

	it('gives the runs of each sub-node their run index in the order that they open', () => {
		const runs = ['Tool', 'Model', 'Tool'].map((name) => session.openSubNodeRun(name, 0, source));

		expect(runs.map((run) => run.nodeRun)).toEqual([
			{ name: 'Tool', run: 0 },
			{ name: 'Model', run: 0 },
			{ name: 'Tool', run: 1 },
		]);
	});
});
