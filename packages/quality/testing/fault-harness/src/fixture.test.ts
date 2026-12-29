import { scenarioFixture } from './fixture';
import { is, Scenario } from './scenario';
import { HarnessStack } from './stack';

describe('scenarioFixture', () => {
	afterEach(() => vi.restoreAllMocks());

	const options = { workers: 1, runners: 'internal' as const, scale: 6 };
	const testInfo = { outputPath: (name: string) => name, attach: async () => {} };

	it('fails after the test when a check failed', async () => {
		const harness = { n8nContainers: () => [], stop: async () => {} } as unknown as HarnessStack;
		const start = vi.spyOn(HarnessStack, 'start').mockResolvedValue(harness);
		vi.spyOn(Scenario.prototype, 'collectLogs').mockResolvedValue({});

		const run = scenarioFixture(
			{},
			async (scenario) => {
				const { s } = await scenario('demo', options);
				s.verify({ always: [['exit code', 1, is(0)]] });
			},
			testInfo,
		);

		await expect(run).rejects.toThrow('failed check: exit code: 1 is 0');
		expect(start).toHaveBeenCalledWith({ ...options, name: 'demo' });
	});
});
