import type { IRunData, ITaskData } from 'n8n-workflow';

import { getGatewayCreditsBackupFailures } from './gatewayCreditsBackupFailure';

const task = (startTime: number, node: string, reason: 'customUrl' | 'noCredits'): ITaskData => ({
	startTime,
	executionIndex: 0,
	executionTime: 1,
	source: [],
	metadata: { gatewayCreditsFallback: { nodes: [], failures: [{ node, reason }] } },
});

describe('getGatewayCreditsBackupFailures', () => {
	it('skips the tasks that started before the given execution start', () => {
		const runData: IRunData = {
			Agent: [task(1_000, 'Old Model', 'customUrl')],
			Chain: [task(3_000, 'New Model', 'customUrl')],
		};

		expect(getGatewayCreditsBackupFailures(runData, 2_000)).toEqual([
			{ node: 'New Model', reason: 'customUrl' },
		]);
	});
});
