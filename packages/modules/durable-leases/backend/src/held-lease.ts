import type { LeaseHolderFence, LeaseRepository, StoredLeaseKey } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { LeaseEndedError } from '@n8n/leases';
import type { Lease, LeaseEndReason } from '@n8n/leases';
import { raceAbort } from '@n8n/utils/race-abort';

import type { LeaseTransaction } from './durable-lease.service';
import type { FenceBound } from './fence-bound';

// Below this, the round trips before the fence query can outlast the timeouts and end the connection.
const MIN_SESSION_REMAINING_MS = 1000;

interface HeldLeaseArgs {
	kind: string;
	id: number;
	key: StoredLeaseKey;
	data: Record<string, unknown>;
	fencingToken: number;
	leaseSessionId: string;
	createdAtMs: number;
	leases: LeaseRepository;
	onEnded: () => void;
	onReady: () => void;
	onFenceChecked: (held: boolean) => void;
	remainingMs: () => number | undefined;
	readyTimeoutMs: number;
	fenceBound: FenceBound;
}

/** A claimed lease of any kind. The provider gives it to the kind's handler as that kind's `Lease`. */
export class HeldLease implements Omit<Lease<LeaseTransaction>, 'kind' | 'key'> {
	readonly kind: string;

	readonly id: number;

	readonly key: StoredLeaseKey;

	readonly data: Record<string, unknown>;

	readonly fencingToken: number;

	readonly group = undefined;

	readonly leaseSessionId: string;

	readonly createdAtMs: number;

	private readonly leases: LeaseRepository;

	private readonly onEnded: () => void;

	private readonly onReady: () => void;

	private readonly onFenceChecked: (held: boolean) => void;

	private readonly remainingMs: () => number | undefined;

	private readonly readyTimeoutMs: number;

	private readonly fenceBound: FenceBound;

	private readonly controller = new AbortController();

	private endReason: LeaseEndReason | undefined;

	private readyMarked = false;

	private lastReadyCall: Promise<void> | undefined;

	private ended = false;

	constructor(args: HeldLeaseArgs) {
		this.kind = args.kind;
		this.id = args.id;
		this.key = args.key;
		this.data = args.data;
		this.fencingToken = args.fencingToken;
		this.leaseSessionId = args.leaseSessionId;
		this.createdAtMs = args.createdAtMs;
		this.leases = args.leases;
		this.onEnded = args.onEnded;
		this.onReady = args.onReady;
		this.onFenceChecked = args.onFenceChecked;
		this.remainingMs = args.remainingMs;
		this.readyTimeoutMs = args.readyTimeoutMs;
		this.fenceBound = args.fenceBound;
	}

	get signal(): AbortSignal {
		return this.controller.signal;
	}

	get fence(): LeaseHolderFence {
		return {
			leaseKind: this.kind,
			id: this.id,
			leaseSessionId: this.leaseSessionId,
			fencingToken: this.fencingToken,
		};
	}

	get isReady(): boolean {
		return this.readyMarked;
	}

	getEndReason(): LeaseEndReason | undefined {
		return this.endReason;
	}

	abort(reason: LeaseEndReason): boolean {
		if (this.endReason !== undefined) return false;
		this.endReason = reason;
		this.controller.abort(new LeaseEndedError(reason));
		this.finish();
		return true;
	}

	finish(): void {
		if (this.ended) return;
		this.ended = true;
		this.onEnded();
	}

	async ready(): Promise<void> {
		const call = this.markReady();
		this.lastReadyCall = call;
		return await call;
	}

	/** Settles once the last `ready()` call settles, which is no later than an abort of the lease. */
	async readyCallSettled(): Promise<void> {
		await this.lastReadyCall?.then(
			() => {},
			() => {},
		);
	}

	private async markReady(): Promise<void> {
		if (this.endReason !== undefined) throw new LeaseEndedError(this.endReason);
		if (this.readyMarked) return;
		const marked = await raceAbort(
			this.writeReadyMark(),
			this.signal,
			() => this.signal.reason as LeaseEndedError,
		);
		// The lease can end while `markReadyIfStillHeld` runs.
		if (this.endReason !== undefined) throw new LeaseEndedError(this.endReason);
		if (!marked) {
			this.abort('lost');
			throw new LeaseEndedError('lost');
		}
	}

	/** Records a committed mark also when the lease ended before the write settled. */
	private async writeReadyMark(): Promise<boolean> {
		const marked = await this.leases.markReadyIfStillHeld(this.fence, this.readyTimeoutMs, {});
		// A committed mark counts for release, but only a live lease counts toward the ready gauge.
		if (marked && !this.readyMarked) {
			this.readyMarked = true;
			if (!this.ended) this.onReady();
		}
		return marked;
	}

	/**
	 * Returns true when the lease is still held, and then keeps another holder from claiming it until the transaction of `ctx` ends.
	 * On Postgres before 17, a transaction that stays busy with many short statements is not bounded, and the fence timeouts replace the operator's for the rest of the transaction.
	 * On Postgres 17 and later, a `transaction_timeout` that was in force when the transaction began applies instead of the fence bound.
	 */
	async isHeld(ctx: LeaseTransaction): Promise<boolean> {
		if (ctx.trx === undefined) {
			throw new UnexpectedError(
				`Lease fencing for kind "${this.kind}" and key ${JSON.stringify(this.key)} needs a transaction`,
			);
		}
		let held = false;
		try {
			held = await this.checkFence(ctx);
			return held;
		} finally {
			this.onFenceChecked(held);
		}
	}

	private async checkFence(ctx: LeaseTransaction): Promise<boolean> {
		if (this.signal.aborted) return false;

		const bound = this.fenceBound;
		if (bound.type === 'transaction') {
			await this.leases.limitFencedTransaction({ transactionTimeoutMs: bound.timeoutMs }, ctx);
		} else if (bound.type === 'session-remaining') {
			const remaining = this.remainingMs();
			if (remaining === undefined || remaining < MIN_SESSION_REMAINING_MS) return false;
			const timeoutMs = Math.ceil(remaining);
			await this.leases.limitFencedTransaction(
				{ statementTimeoutMs: timeoutMs, idleInTransactionTimeoutMs: timeoutMs },
				ctx,
			);
		}

		return await this.leases.lockAndCheckStillHeld(this.fence, ctx);
	}
}
