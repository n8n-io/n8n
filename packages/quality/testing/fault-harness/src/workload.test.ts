import type { HarnessStack } from './stack';
import { readResponse, STARTING_UP, Workload } from './workload';

describe('readResponse', () => {
	it('accept a 200 and take its body as the execution id', () => {
		expect(readResponse(200, '42')).toEqual({ accepted: true, executionId: '42' });
	});

	it('accept a 200 with an empty body without an execution id', () => {
		expect(readResponse(200, '')).toEqual({ accepted: true, executionId: undefined });
	});

	it('refuse the starting-up answer although its status is 200', () => {
		expect(readResponse(200, STARTING_UP)).toEqual({ accepted: false, executionId: undefined });
	});

	it('accept a 200 whose body only starts with the starting-up text', () => {
		expect(readResponse(200, `${STARTING_UP}!`).accepted).toBe(true);
	});

	it('refuse any other status', () => {
		expect(readResponse(503, STARTING_UP)).toEqual({ accepted: false, executionId: undefined });
		expect(readResponse(0, 'fetch failed')).toEqual({ accepted: false, executionId: undefined });
		expect(readResponse(500, '42')).toEqual({ accepted: false, executionId: undefined });
	});
});

describe('Workload', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it.each([4, 50])('sends one long job each 2.5 s at %i requests a second', async (rate) => {
		const holds: number[] = [];
		const harness = {
			db: { sql: async () => await Promise.resolve('') },
			redis: {},
			api: {
				createCredential: async () => await Promise.resolve('credential'),
				createWorkflow: async () => await Promise.resolve('workflow'),
				waitForWebhook: async () => await Promise.resolve(),
				webhookInBackground: (_path: string, payload: { holdSeconds: number }) => {
					holds.push(payload.holdSeconds);
					return { result: Promise.resolve({ status: 200, body: '1', ms: 1 }), abort: () => {} };
				},
			},
		} as unknown as Pick<HarnessStack, 'api' | 'db' | 'redis' | 'engineDb'>;
		const workload = await Workload.setup(harness);
		workload.start(rate, 20_000);
		vi.advanceTimersByTime(10_000);
		await workload.stop();
		expect(holds.filter((seconds) => seconds === 20)).toHaveLength(4);
	});
});
