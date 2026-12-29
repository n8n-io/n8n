import type { IRunData, ITaskData } from 'n8n-workflow';

import {
	getGatewayCreditsBackupFailureReason,
	getGatewayCreditsBackupFailures,
} from './gatewayCreditsBackupFailure';

const task = (overrides: Partial<ITaskData> = {}): ITaskData => ({
	startTime: 0,
	executionIndex: 0,
	executionTime: 1,
	source: [],
	...overrides,
});
const failed = { error: new Error('401') as ITaskData['error'] };
const failures = (node: string): Partial<ITaskData> => ({
	metadata: { gatewayCreditsFallback: { nodes: [], failures: [{ node, reason: 'customUrl' }] } },
});

describe('getGatewayCreditsBackupFailures', () => {
	it('skips the tasks that started before the given execution start', () => {
		const runData: IRunData = {
			Agent: [task({ ...failures('Old Model'), startTime: 1_000 })],
			Chain: [task({ ...failures('New Model'), startTime: 3_000 })],
		};

		expect(getGatewayCreditsBackupFailures(runData, 2_000)).toEqual([
			{ node: 'New Model', reason: 'customUrl' },
		]);
	});
});

describe('getGatewayCreditsBackupFailureReason', () => {
	const partOf = (previousNode: string, previousNodeRun?: number) => ({
		source: [{ previousNode, previousNodeRun }],
	});
	const runData: IRunData = {
		OpenAI: [task(), task(failures('OpenAI'))],
		// A loop: the backup did not help in the first run. The second run has another error.
		Chain: [task({ ...failed, ...failures('Chat Model') }), task(failed)],
		'Chat Model': [
			task({ ...failed, ...partOf('Chain') }),
			task({ ...failed, ...partOf('Chain', 1) }),
			task(partOf('Chain')),
		],
		Agent: [task(), task({ ...failed, ...failures('Nested Model') })],
		'Agent Tool': [task({ ...failed, ...partOf('Agent', 1) })],
		'Nested Model': [task({ ...failed, ...partOf('Agent Tool') })],
	};

	it.each([
		['the run of a node that has the failure', 'OpenAI', 1, 'customUrl'],
		['another run of the same node', 'OpenAI', 0, undefined],
		['the failed run of a sub-node', 'Chat Model', 0, 'customUrl'],
		['a run of a sub-node that failed with another error', 'Chat Model', 1, undefined],
		['the successful run of a sub-node', 'Chat Model', 2, undefined],
		['a sub-node of a sub-node', 'Nested Model', 0, 'customUrl'],
		['the root node of the sub-node', 'Chain', 0, undefined],
		['a node that did not run', 'Other', 0, undefined],
	])('returns the reason for %s', (_, node, runIndex, reason) => {
		expect(getGatewayCreditsBackupFailureReason(runData, node, runIndex)).toBe(reason);
	});
});
