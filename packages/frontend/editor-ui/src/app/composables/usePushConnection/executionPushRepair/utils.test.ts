import type { ExecutionStatus, ITaskData } from 'n8n-workflow';
import { planExecutionPushRepair, toRunDataByNodeName } from './utils';

function task(executionStatus: ExecutionStatus | undefined, executionIndex = 0): ITaskData {
	return {
		executionIndex,
		startTime: 1000,
		executionTime: 5,
		source: [],
		executionStatus,
		data: { main: [[{ json: { value: 1 } }]] },
	};
}

describe('planExecutionPushRepair', () => {
	it('stops a node whose finished message was lost, and writes its run with the push index', () => {
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Fast', executionIndex: 2 }],
			runsInFlight: [{ nodeName: 'Fast', executionIndex: 2 }],
			liveRunData: {},
			fetchedRunData: { Fast: [task('success', 41)] },
			startedRuns: { Fast: [{ executionIndex: 2, startTime: 500 }] },
		});

		expect(plan).toEqual({
			runsToStop: [{ nodeName: 'Fast', executionIndex: 2 }],
			tasksToWrite: [
				{
					nodeName: 'Fast',
					task: {
						executionIndex: 2,
						startTime: 500,
						executionTime: 5,
						source: [],
						executionStatus: 'success',
						data: { main: [[{ json: { value: 1 } }]] },
					},
				},
			],
		});
	});

	it('keeps the spinner of a node that the server still reports as running', () => {
		// The server is ahead: one run finished there and the next one runs.
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Slow', executionIndex: 3 }],
			runsInFlight: [{ nodeName: 'Slow', executionIndex: 3 }],
			liveRunData: {},
			fetchedRunData: { Slow: [task('success', 6), task('running', 7)] },
			startedRuns: { Slow: [{ executionIndex: 3, startTime: 500 }] },
		});

		expect(plan).toEqual({ runsToStop: [], tasksToWrite: [] });
	});

	it('keeps the spinner of a loop node while the server has fewer finished runs than the editor knows', () => {
		// One iteration finished live and one runs. The server knows only the first,
		// and pads the loop gap with a task that has no status.
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Body', executionIndex: 6 }],
			runsInFlight: [{ nodeName: 'Body', executionIndex: 6 }],
			liveRunData: { Body: [task('success', 4)] },
			fetchedRunData: { Body: [task('success', 10), task(undefined, 11)] },
			startedRuns: {
				Body: [
					{ executionIndex: 4, startTime: 400 },
					{ executionIndex: 6, startTime: 600 },
				],
			},
		});

		expect(plan).toEqual({ runsToStop: [], tasksToWrite: [] });
	});

	it('does not write a loop padding entry over the stopped run', () => {
		// The resumed Wait node finished on the server, which then padded the loop gap.
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Wait', executionIndex: 2 }],
			runsInFlight: [{ nodeName: 'Wait', executionIndex: 2 }],
			liveRunData: { Wait: [task('waiting', 2)] },
			fetchedRunData: { Wait: [task('success', 5), task(undefined, 6)] },
			startedRuns: { Wait: [{ executionIndex: 2, startTime: 500 }] },
		});

		expect(plan).toEqual({
			runsToStop: [{ nodeName: 'Wait', executionIndex: 2 }],
			tasksToWrite: [],
		});
	});

	it('keeps the spinner of a node that waits for a sub-workflow', () => {
		// The engine suspends the step without a waiting message, and sends no new
		// start message when it resumes.
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Execute Workflow', executionIndex: 2 }],
			runsInFlight: [{ nodeName: 'Execute Workflow', executionIndex: 2 }],
			liveRunData: {},
			fetchedRunData: {
				'Execute Workflow': [
					{
						...task('waiting', 5),
						metadata: { subExecution: { executionId: 'sub-1', workflowId: 'wf-sub' } },
					},
				],
			},
			startedRuns: { 'Execute Workflow': [{ executionIndex: 2, startTime: 500 }] },
		});

		expect(plan).toEqual({ runsToStop: [], tasksToWrite: [] });
	});

	it('stops a parked Wait node whose waiting message was lost, and writes its waiting run', () => {
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Wait', executionIndex: 2 }],
			runsInFlight: [{ nodeName: 'Wait', executionIndex: 2 }],
			liveRunData: {},
			fetchedRunData: { Wait: [task('waiting', 5)] },
			startedRuns: { Wait: [{ executionIndex: 2, startTime: 500 }] },
		});

		expect(plan).toEqual({
			runsToStop: [{ nodeName: 'Wait', executionIndex: 2 }],
			tasksToWrite: [{ nodeName: 'Wait', task: { ...task('waiting', 2), startTime: 500 } }],
		});
	});

	it('stops a resumed Wait node whose finished message was lost, and writes its finished run', () => {
		// The live data holds the waiting run, and the resumed run is in flight.
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Wait', executionIndex: 2 }],
			runsInFlight: [{ nodeName: 'Wait', executionIndex: 2 }],
			liveRunData: { Wait: [task('waiting', 2)] },
			fetchedRunData: { Wait: [task('success', 5)] },
			startedRuns: { Wait: [{ executionIndex: 2, startTime: 500 }] },
		});

		expect(plan).toEqual({
			runsToStop: [{ nodeName: 'Wait', executionIndex: 2 }],
			tasksToWrite: [{ nodeName: 'Wait', task: { ...task('success', 2), startTime: 500 } }],
		});
	});

	it('keeps the spinner of a resumed Wait node when the answer was read while it was parked', () => {
		// The waiting and resume messages both arrived during the fetch.
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Wait', executionIndex: 2 }],
			runsInFlight: [{ nodeName: 'Wait', executionIndex: 2 }],
			liveRunData: { Wait: [task('waiting', 2)] },
			fetchedRunData: { Wait: [task('waiting', 5)] },
			startedRuns: { Wait: [{ executionIndex: 2, startTime: 500 }] },
		});

		expect(plan).toEqual({ runsToStop: [], tasksToWrite: [] });
	});

	it('writes the waiting run of a loop iteration whose waiting message was lost', () => {
		// The first iteration finished live. The second parked on the server.
		const plan = planExecutionPushRepair({
			rememberedRuns: [{ nodeName: 'Wait', executionIndex: 6 }],
			runsInFlight: [{ nodeName: 'Wait', executionIndex: 6 }],
			liveRunData: { Wait: [task('success', 4)] },
			fetchedRunData: { Wait: [task('success', 10), task('waiting', 11)] },
			startedRuns: {
				Wait: [
					{ executionIndex: 4, startTime: 400 },
					{ executionIndex: 6, startTime: 600 },
				],
			},
		});

		expect(plan).toEqual({
			runsToStop: [{ nodeName: 'Wait', executionIndex: 6 }],
			tasksToWrite: [{ nodeName: 'Wait', task: { ...task('waiting', 6), startTime: 600 } }],
		});
	});
});

describe('toRunDataByNodeName', () => {
	const names = new Map([
		['id-1', 'Fast'],
		['id-2', '__proto__'],
	]);
	const run = { startTime: 1, executionTime: 2, executionIndex: 0, source: [] };

	it('keys the runs by node name, and leaves out a node that the workflow no longer has', () => {
		const runData = toRunDataByNodeName({ 'id-1': [run], 'id-gone': [run] }, (nodeId) =>
			names.get(nodeId),
		);

		expect(runData).toEqual({ Fast: [run] });
	});

	it('keeps a node named __proto__ as a key of the run data', () => {
		const runData = toRunDataByNodeName({ 'id-2': [run] }, (nodeId) => names.get(nodeId));

		expect(Object.keys(runData)).toEqual(['__proto__']);
		expect(Object.keys(Object.prototype)).toEqual([]);
	});
});
