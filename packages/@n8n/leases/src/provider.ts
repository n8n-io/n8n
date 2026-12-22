import type {
	Lease,
	LeaseKey,
	LeaseKindName,
	LeaseKindOptions,
	LeaseSource,
	LeaseStatus,
} from './types';

/**
 * The port to the system that decides which process holds each lease. The
 * provider claims, renews, fences and hands over leases.
 */
export interface LeaseProvider<TTransaction> {
	/**
	 * Route the leases of `kind` that this process gets to `hold`. The provider
	 * builds each {@link Lease}, aborts its signal with a `LeaseEndedError`, and
	 * counts a failed start when `hold` throws or returns before `ready()`.
	 * After a rejection, the caller can call `registerHolder` again for the same `kind`.
	 */
	registerHolder<K extends LeaseKindName>(
		kind: K,
		options: LeaseKindOptions,
		hold: (lease: Lease<TTransaction, K>) => Promise<void>,
	): Promise<void>;

	/** Set where the provider reads the desired leases of `kind`. */
	registerSource<K extends LeaseKindName>(kind: K, source: LeaseSource<K>): void;

	/**
	 * Make the leases of `kind` match the source: add the missing ones, remove
	 * the extra ones, and hand over the ones whose data changed. With `scope`,
	 * read and change only the leases with those keys.
	 */
	sync<K extends LeaseKindName>(kind: K, scope?: ReadonlyArray<LeaseKey<K>>): Promise<void>;

	/** The state of each of `keys`. Keys that the provider does not know are left out. */
	status<K extends LeaseKindName>(
		kind: K,
		keys: ReadonlyArray<LeaseKey<K>>,
	): Promise<Array<LeaseStatus<K>>>;
}
