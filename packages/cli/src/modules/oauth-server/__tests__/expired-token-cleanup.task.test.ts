import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { AccessTokenRepository } from '../database/repositories/oauth-access-token.repository';
import type { RefreshTokenRepository } from '../database/repositories/oauth-refresh-token.repository';
import { ExpiredTokenCleanupTask } from '../expired-token-cleanup.task';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
/** One hour before `NOW`. A token that expired before this moment is past the grace. */
const CUTOFF = Date.parse('2026-12-11T11:00:00.000Z');

const logger = mock<Logger>({ scoped: vi.fn().mockReturnThis() });
const accessTokens = mock<AccessTokenRepository>();
const refreshTokens = mock<RefreshTokenRepository>();

let task: ExpiredTokenCleanupTask;
let signal: AbortSignal;

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers({ toFake: ['Date'], now: NOW });
	// Reset, not only clear: a test can leave queued return values that it did not use.
	accessTokens.deleteExpiredBatch.mockReset().mockResolvedValue(0);
	refreshTokens.deleteExpiredBatch.mockReset().mockResolvedValue(0);
	task = new ExpiredTokenCleanupTask(logger, accessTokens, refreshTokens);
	signal = new AbortController().signal;
});

afterEach(() => {
	vi.useRealTimers();
});

describe('ExpiredTokenCleanupTask', () => {
	it('runs once an hour, one time for the whole cluster', () => {
		expect(task.name).toBe('oauth-expired-token-cleanup');
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: 3600 });
		expect(task.target).toEqual({ scope: 'cluster', scheduler: { retryOnFailure: true } });
	});

	it.each([
		['access tokens', accessTokens],
		['refresh tokens', refreshTokens],
	])(
		'removes the %s that expired more than one hour ago, in batches of 1000 until a batch is not full',
		async (_, repository) => {
			repository.deleteExpiredBatch
				.mockResolvedValueOnce(1000)
				.mockResolvedValueOnce(1000)
				.mockResolvedValueOnce(7);

			await task.run(signal);

			expect(repository.deleteExpiredBatch.mock.calls).toEqual([
				[CUTOFF, 1000, {}],
				[CUTOFF, 1000, {}],
				[CUTOFF, 1000, {}],
			]);
		},
	);

	it('asks for no further batch after the run is aborted', async () => {
		const controller = new AbortController();
		accessTokens.deleteExpiredBatch
			.mockImplementationOnce(async () => {
				controller.abort();
				return 1000;
			})
			.mockResolvedValueOnce(1000);
		refreshTokens.deleteExpiredBatch.mockResolvedValueOnce(1000).mockResolvedValueOnce(1000);

		await task.run(controller.signal);

		expect(accessTokens.deleteExpiredBatch).toHaveBeenCalledTimes(1);
		expect(refreshTokens.deleteExpiredBatch).not.toHaveBeenCalled();
	});

	it('reports the number of removed tokens of each kind', async () => {
		// More refresh tokens than access tokens: the report must not depend on which kind is larger.
		accessTokens.deleteExpiredBatch.mockResolvedValueOnce(7);
		refreshTokens.deleteExpiredBatch.mockResolvedValueOnce(1000).mockResolvedValueOnce(3);

		await task.run(signal);

		expect(logger.info).toHaveBeenCalledTimes(1);
		expect(logger.info).toHaveBeenCalledWith(expect.any(String), {
			accessTokens: 7,
			refreshTokens: 1003,
		});
	});

	it('reports nothing when no token expired', async () => {
		await task.run(signal);

		expect(logger.info).not.toHaveBeenCalled();
	});
});
