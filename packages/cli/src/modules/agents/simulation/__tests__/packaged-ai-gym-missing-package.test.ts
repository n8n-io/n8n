import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { PackagedAiGym } from '../gym/packaged-ai-gym';

const loadAiGym = vi.hoisted(() => vi.fn());
// `@n8n/ai-gym` is an optional dependency. npm skips it on a platform that it does not list.
vi.mock('@n8n/ai-gym', () => {
	loadAiGym();
	throw Object.assign(new Error("Cannot find package '@n8n/ai-gym'"), {
		code: 'ERR_MODULE_NOT_FOUND',
	});
});

describe('PackagedAiGym when the @n8n/ai-gym package is not installed', () => {
	function packagedGym() {
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		return { logger, gym: new PackagedAiGym(logger) };
	}

	afterEach(() => {
		loadAiGym.mockClear();
	});

	it('does not load the package when the service is created', () => {
		packagedGym();

		expect(loadAiGym).not.toHaveBeenCalled();
	});

	it('reports that the Gym did not load, one time, and logs the cause', async () => {
		const { logger, gym } = packagedGym();

		await expect(gym.ready()).rejects.toThrow('The AI Gym did not load on this instance.');
		await expect(gym.openTenant('tenant-1')).rejects.toThrow(
			'The AI Gym did not load on this instance.',
		);
		await expect(gym.vendorForNodeType('n8n-nodes-base.slack')).rejects.toThrow(
			'The AI Gym did not load on this instance.',
		);

		// The failed load is final: the package is not imported again.
		expect(loadAiGym).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalledTimes(1);
		// Vitest wraps the error of a mock factory, so the test checks only that a cause is logged.
		expect(logger.error).toHaveBeenCalledWith(
			'The AI Gym did not load. Agent test chats cannot simulate tools.',
			{ error: expect.any(String) },
		);
	});

	it('shuts down without an error', async () => {
		const { gym } = packagedGym();
		await expect(gym.ready()).rejects.toThrow();

		await expect(gym.shutdown()).resolves.toBeUndefined();
	});
});
