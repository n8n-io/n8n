import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { SetV2 } from '../v2/SetV2.node';

describe('Test Set Node', () => {
	new NodeTestHarness().setupTests();
});

describe('Edit Fields item processing', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('lets a pending timer run between items during a long mapping', async () => {
		vi.useFakeTimers({ toFake: ['performance', 'setTimeout'] });
		const events: string[] = [];
		const ctx = mock<IExecuteFunctions>();
		ctx.getNode.mockReturnValue(mock<INode>({ typeVersion: 3.5 }));
		ctx.getInputData.mockReturnValue([{ json: {} }, { json: {} }]);
		ctx.getNodeParameter.mockImplementation((name, index, fallback) => {
			if (name === 'mode') return 'manual';
			if (name !== 'assignments') return fallback;

			events.push(`item ${index}`);
			if (index === 0) {
				vi.advanceTimersByTime(100);
				setTimeout(() => events.push('timer'), 0);
			}
			return { assignments: [{ name: 'Row', type: 'number', value: index }] };
		});

		const result = SetV2.prototype.execute.call(ctx);
		await vi.runAllTimersAsync();

		expect(await result).toEqual([
			[
				{ json: { Row: 0 }, pairedItem: { item: 0 } },
				{ json: { Row: 1 }, pairedItem: { item: 1 } },
			],
		]);
		expect(events).toEqual(['item 0', 'timer', 'item 1']);
	});
});
