import { type ByteBudget, TenantStore } from './store';
import type { GymLimits } from './types';

/** A service throws it when the tenant cannot hold one more record. */
export class CapacityExceededError extends Error {
	constructor() {
		super('The tenant is full.');
	}
}

/**
 * One isolated world. Each test chat gets its own tenant. A tenant does not see or change the
 * records of another tenant, and a write over a shared seed record makes its own copy. The
 * tenants of a Gym share one byte budget (`maxBytes`), so a full Gym refuses writes in each
 * tenant. A service gets its state in the tenant on the first call to it, so a tenant costs
 * nothing for a service that its chat does not use.
 */
export class Tenant {
	private destroyed = false;

	private readonly store: TenantStore;

	/**
	 * @param key 14 random hex digits, unique among the live tenants of the Gym. It is random, not
	 * a counter, so a tenant that another Gym imports does not take the key of one of its tenants.
	 */
	constructor(
		readonly id: string,
		readonly key: string,
		readonly limits: Readonly<GymLimits>,
		budget: ByteBudget,
		private readonly onDestroy: (tenant: Tenant) => void,
	) {
		this.store = new TenantStore(limits.maxRecordsPerTenant, limits.maxBytesPerTenant, budget);
	}

	get isDestroyed(): boolean {
		return this.destroyed;
	}

	/** The bytes of the records of this tenant, as its byte limit counts them. */
	get usedBytes(): number {
		return this.store.byteSize;
	}

	/** Puts the state back to a new tenant. */
	async reset(): Promise<{ reset: boolean }> {
		this.assertLive();
		this.store.clear();
		return { reset: true };
	}

	async destroy(): Promise<{ deleted: boolean }> {
		if (this.destroyed) return { deleted: false };
		this.destroyed = true;
		this.store.clear();
		this.onDestroy(this);
		return { deleted: true };
	}

	private assertLive() {
		if (this.destroyed) throw new Error(`tenant ${this.id} was destroyed`);
	}
}
