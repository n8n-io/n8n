/** Every column that can identify a lease within its kind. A kind uses some of them; the provider stores each in its own column. */
export interface LeaseKeyFields {
	workflowId: string;
	nodeId: string;
}

/**
 * The key type of each lease kind, by kind name. Each key type uses only fields of {@link LeaseKeyFields}.
 * Add a kind with declaration merging: `declare module '@n8n/leases' { interface LeaseKeys { 'my-kind': Pick<LeaseKeyFields, 'workflowId'> } }`.
 */
export interface LeaseKeys {
	'workflow-trigger': { workflowId: string; nodeId: string };
}

export type LeaseKindName = Extract<keyof LeaseKeys, string>;

/** The key of a lease of kind `K`. */
export type LeaseKey<K extends LeaseKindName = LeaseKindName> = LeaseKeys[K];

/** One lease that a kind wants held by exactly one process in the cluster. */
export interface LeaseSpec<K extends LeaseKindName = LeaseKindName> {
	/** Unique within its kind, and stable across restarts. */
	key: LeaseKey<K>;
	/** What the holder needs to arm the resource. A change hands the lease to a new holder. */
	data: Record<string, unknown>;
	/**
	 * Leases with the same group are replicas of one resource. The provider places
	 * them on different holders where it can. A group gives no guarantee about how
	 * many of its leases are held.
	 */
	group?: string;
}

/**
 * Why a holder must let go:
 * - `lost`: the lease is gone, revoked, about to expire, or no longer desired.
 * - `shutdown`: this process is stopping.
 * - `start-timeout`: `ready()` did not come in time.
 */
export type LeaseEndReason = 'lost' | 'shutdown' | 'start-timeout';

/**
 * Checks a lease inside a transaction of the consumer's own store, so that a
 * write that depends on the lease commits only while this process holds it.
 */
export interface LeaseFence<TTransaction> {
	/**
	 * Whether this process still holds the lease at its fencing token. The
	 * provider keeps a `true` answer valid until `transaction` ends, so no other
	 * process can take the lease between this check and the commit. A rollback
	 * to a savepoint set before the call voids a `true` answer.
	 */
	isHeld(transaction: TTransaction): Promise<boolean>;
}

/** One lease that this process holds. */
export interface Lease<TTransaction, K extends LeaseKindName = LeaseKindName>
	extends LeaseFence<TTransaction> {
	readonly kind: K;
	readonly key: LeaseKey<K>;
	readonly data: Record<string, unknown>;
	readonly group: string | undefined;
	/** Increases each time the lease changes holder, also when the key is deleted and created again. */
	readonly fencingToken: number;
	/** Aborts with a `LeaseEndedError` when the holder must let go. */
	readonly signal: AbortSignal;
	/** Report the resource armed. Until then, a throw or a return is a failed start. */
	ready(): Promise<void>;
}

/**
 * Keeps one lease for as long as this process holds it: arm the resource, call
 * `lease.ready()`, wait on `lease.signal`, disarm, return.
 */
export interface LeaseHandler<TTransaction, K extends LeaseKindName = LeaseKindName> {
	hold(lease: Lease<TTransaction, K>): Promise<void>;
}

/** A page of desired leases, in the source's own stable order. */
export interface LeaseSpecPage<K extends LeaseKindName = LeaseKindName> {
	specs: Array<LeaseSpec<K>>;
	/** Opaque cursor for the next page; `undefined` on the last page. */
	nextCursor: string | undefined;
}

/** The source of truth for which leases a kind wants held. */
export interface LeaseSource<K extends LeaseKindName = LeaseKindName> {
	/** The desired leases among `keys`. Keys that are not desired are left out. */
	listDesired(keys: ReadonlyArray<LeaseKey<K>>): Promise<Array<LeaseSpec<K>>>;
	/** One page of all desired leases, starting after `cursor`. */
	pageDesired(cursor: string | undefined, limit: number): Promise<LeaseSpecPage<K>>;
}

export interface LeaseKindOptions {
	/** How long a lease survives without renewal. `undefined` uses the provider default. */
	leaseSeconds?: number;
	/** How long a holder may take to call `ready()`. */
	startTimeoutSeconds: number;
	/** Failed starts allowed before the provider stops trying the lease. `null` is unlimited. */
	maxFailedStarts: number | null;
}

export type LeaseState = 'pending' | 'held' | 'failing';

export interface LeaseStatus<K extends LeaseKindName = LeaseKindName> {
	key: LeaseKey<K>;
	state: LeaseState;
	detail: 'ready' | 'handing-over' | 'starting' | 'unclaimed' | 'backoff' | 'exhausted';
	attempts: number;
	lastError: string | null;
	holder: string | null;
	fencingToken: number;
}

/** A family of leases with one handler, for example the triggers of published workflows. */
export interface LeaseKind<TTransaction, K extends LeaseKindName = LeaseKindName> {
	/** Lower case letters, digits and dashes, starting with a letter, at most `MAX_LEASE_KIND_LENGTH` characters. */
	name: K;
	handler: LeaseHandler<TTransaction, K>;
	source: LeaseSource<K>;
	options?: Partial<LeaseKindOptions>;
}
