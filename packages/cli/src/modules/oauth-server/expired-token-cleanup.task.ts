import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';

import { AccessTokenRepository } from './database/repositories/oauth-access-token.repository';
import { RefreshTokenRepository } from './database/repositories/oauth-refresh-token.repository';

const GRACE_MS = Time.hours.toMilliseconds;
const BATCH_SIZE = 1000;

@SystemTask()
export class ExpiredTokenCleanupTask implements SystemTask {
	readonly name = 'oauth-expired-token-cleanup';
	readonly schedule: SystemTaskSchedule = intervalFromSeconds(Time.hours.toSeconds);
	readonly target = clusterTarget({ scheduler: { retryOnFailure: true } });

	constructor(
		private readonly logger: Logger,
		private readonly accessTokens: AccessTokenRepository,
		private readonly refreshTokens: RefreshTokenRepository,
	) {}

	async run(signal: AbortSignal): Promise<void> {
		const cutoff = Date.now() - GRACE_MS;
		const accessTokens = await this.removeExpired(this.accessTokens, cutoff, signal);
		const refreshTokens = await this.removeExpired(this.refreshTokens, cutoff, signal);
		if (accessTokens + refreshTokens > 0) {
			this.logger.info('Removed expired OAuth tokens', { accessTokens, refreshTokens });
		}
	}

	private async removeExpired(
		repository:
			| Pick<AccessTokenRepository, 'deleteExpiredBatch'>
			| Pick<RefreshTokenRepository, 'deleteExpiredBatch'>,
		cutoff: number,
		signal: AbortSignal,
	): Promise<number> {
		let total = 0;
		let removed: number;
		if (signal.aborted) {
			return total;
		}
		do {
			removed = await repository.deleteExpiredBatch(cutoff, BATCH_SIZE, {});
			total += removed;
		} while (removed >= BATCH_SIZE && !signal.aborted);
		return total;
	}
}
