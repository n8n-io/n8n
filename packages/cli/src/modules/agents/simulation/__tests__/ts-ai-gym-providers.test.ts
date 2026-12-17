import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { TsAiGym } from '../gym/ts-ai-gym';

const SLACK_NODE = 'n8n-nodes-base.slack';
const LINEAR_NODE = 'n8n-nodes-base.linear';

describe('the providers of a test chat on the TypeScript AI Gym', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	let gym: TsAiGym;

	beforeEach(() => {
		vi.clearAllMocks();
		gym = new TsAiGym(logger);
	});

	afterEach(async () => {
		await gym.shutdown();
	});

	it('ignores a provider ID that the Gym does not know, and warns once', async () => {
		await expect(gym.vendorForNodeType(SLACK_NODE, ['slack', 'slak'])).resolves.toBe('slack');
		await expect(gym.vendorForNodeType(LINEAR_NODE, ['slack', 'slak'])).resolves.toBeUndefined();
		await expect(gym.vendorForHost('slack.com', SLACK_NODE, ['slack', 'slak'])).resolves.toBe(
			'slack',
		);

		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('unknown provider'),
			expect.objectContaining({
				unknownProviders: ['slak'],
				knownProviders: expect.arrayContaining(['slack', 'linear']),
			}),
		);
	});

	it('uses every built-in provider when the flag names no provider that the Gym knows', async () => {
		await expect(gym.vendorForNodeType(SLACK_NODE, ['slak'])).resolves.toBe('slack');
		await expect(gym.vendorForNodeType(LINEAR_NODE, ['slak'])).resolves.toBe('linear');

		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('every built-in provider'),
			expect.objectContaining({ unknownProviders: ['slak'] }),
		);
	});

	it('logs nothing for provider IDs that the Gym knows', async () => {
		await expect(gym.vendorForNodeType(SLACK_NODE, ['slack'])).resolves.toBe('slack');

		expect(logger.warn).not.toHaveBeenCalled();
	});
});
