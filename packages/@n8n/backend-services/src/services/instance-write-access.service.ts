import { isEnvFeatureEnabled } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { AsyncLocalStorage } from 'node:async_hooks';

/** The unlock of one Promotions Apply. It closes when the Apply ends. */
type PromotionUnlock = { open: boolean };

/**
 * Holds the instance-wide read-only flag so consumers don't have to depend on
 * source-control internals. The source-control module is the only writer: it
 * mirrors its `branchReadOnly` preference here whenever preferences change.
 * When source control is inactive the flag stays false (instance is writable).
 */
@Service()
export class InstanceWriteAccessService {
	private readOnly = false;

	private readonly promotionUnlock = new AsyncLocalStorage<PromotionUnlock>();

	setReadOnly(value: boolean) {
		this.readOnly = value;
	}

	/** False inside an open Promotions unlock, so each check of this flag lets the Apply write. */
	isReadOnly() {
		return this.readOnly && !this.promotionUnlock.getStore()?.open;
	}

	/**
	 * Runs an authorized Promotions Apply with write access on a protected instance. Only the
	 * Promotions Apply calls it, after its own permission checks. Resource permissions, API key
	 * scopes and version checks still apply inside it.
	 *
	 * The unlock is for this Apply only: other requests stay read-only. It closes when `apply`
	 * ends, also for work that `apply` started and that runs later.
	 *
	 * The unlock needs `N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS`, the preview flag of Agents and Skills
	 * in Promotions. Without the flag, `apply` runs and the instance stays protected.
	 */
	async runWithPromotionUnlock<T>(apply: () => Promise<T>): Promise<T> {
		if (!isEnvFeatureEnabled('N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS')) return await apply();
		const unlock: PromotionUnlock = { open: true };
		try {
			return await this.promotionUnlock.run(unlock, apply);
		} finally {
			unlock.open = false;
		}
	}
}
