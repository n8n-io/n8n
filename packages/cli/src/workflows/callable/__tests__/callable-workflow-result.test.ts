import type { INode, INodeExecutionData, ITaskData } from 'n8n-workflow';

import { collectNodeRuns } from '../callable-workflow-result';

const node = (overrides: Partial<INode> = {}): INode => ({
	id: 'node-1',
	name: 'Step',
	type: 'n8n-nodes-base.code',
	typeVersion: 2,
	position: [0, 0],
	parameters: {},
	...overrides,
});

const taskRun = (...main: INodeExecutionData[][]): ITaskData => ({
	startTime: 1,
	executionIndex: 0,
	executionTime: 2,
	source: [],
	data: { main },
});

const errorOf = (run: ITaskData, overrides?: Partial<INode>) =>
	collectNodeRuns({ Step: [run] }, [node(overrides)])[0].error;

describe('collectNodeRuns', () => {
	it.each([
		['a message', { error: 'Broken' }, { type: 'Error', message: 'Broken' }],
		[
			'an error object',
			{ error: { name: 'Jane Doe', message: 'Not found' }, details: {} },
			{ type: 'Error', message: 'Not found' },
		],
	])('reads %s that a node returned as an item because it continues', (_, json, expected) => {
		expect(errorOf(taskRun([{ json }]), { onError: 'continueRegularOutput' })).toEqual(expected);
		expect(errorOf(taskRun([{ json }]), { continueOnFail: true })).toEqual(expected);
	});

	it('keeps the type of an error that the engine recorded', () => {
		const error = { name: 'NodeApiError', message: 'Not found' } as ITaskData['error'];

		expect(errorOf({ ...taskRun(), error })).toEqual({
			type: 'NodeApiError',
			message: 'Not found',
		});
	});

	it('finds the failed item among successful items', () => {
		const run = taskRun([{ json: { id: 1 } }, { json: { error: 'Broken' } }]);

		expect(errorOf(run, { onError: 'continueRegularOutput' })?.message).toBe('Broken');
	});

	it('reads the error output, where the item also has the input data', () => {
		const run = taskRun([], [{ json: { id: 1, error: 'Broken' } }]);

		expect(errorOf(run, { onError: 'continueErrorOutput' })?.message).toBe('Broken');
	});

	it('does not take output data with an error field for a failure', () => {
		const run = taskRun([{ json: { id: 1, error: 'from the API' } }]);

		expect(errorOf(run, { onError: 'continueRegularOutput' })).toBeUndefined();
		expect(errorOf(taskRun([{ json: { error: 'data' } }]))).toBeUndefined();
	});
});
