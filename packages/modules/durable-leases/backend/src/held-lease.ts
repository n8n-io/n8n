import type { LeaseHolderFence, LeaseRepository } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { LeaseEndedError } from '@n8n/leases';
import type { Lease, LeaseEndReason } from '@n8n/leases';

import type { LeaseTransaction } from './durable-lease.service';
import type { FenceBound } from './fence-bound';

// Below this, the round trips before the fence query can outlast the timeouts and end the connection.
const MIN_SESSION_REMAINING_MS = 1000;

interface HeldLeaseArgs {
	kind: string;
	key: string;
	data: Record<string, unknown>;
	fencingToken: number;
	leaseSessionId: string;
	createdAtMs: number;
	leases: LeaseRepository;
	remainingMs: () => number | undefined;
	fenceBound: FenceBound;
}

export class HeldLease implements Lease<LeaseTransaction> {
	readonly kind: string;

	readonly key: string;

	readonly data: Record<string, unknown>;

	readonly fencingToken: number;

	readonly group = undefined;

	readonly leaseSessionId: string;

	readonly createdAtMs: number;

	private readonly leases: LeaseRepository;

	private readonly remainingMs: () => number | undefined;

	private readonly fenceBound: FenceBound;

	private readonly controller = new AbortController();

	private abortReason: LeaseEndReason | undefined;

	private readyMarked = false;

	constructor(args: HeldLeaseArgs) {
		this.kind = args.kind;
		this.key = args.key;
		this.data = args.data;
		this.fencingToken = args.fencingToken;
		this.leaseSessionId = args.leaseSessionId;
		this.createdAtMs = args.createdAtMs;
		this.leases = args.leases;
		this.remainingMs = args.remainingMs;
		this.fenceBound = args.fenceBound;
	}

	get signal(): AbortSignal {
		return this.controller.signal;
	}

	get fence(): LeaseHolderFence {
		return {
			leaseKind: this.kind,
			key: this.key,
			leaseSessionId: this.leaseSessionId,
			fencingToken: this.fencingToken,
		};
	}

	get isReady(): boolean {
		return this.readyMarked;
	}

	get endReason(): LeaseEndReason | undefined {
		return this.abortReason;
	}

	abort(reason: LeaseEndReason): boolean {
		if (this.abortReason !== undefined) return false;
		this.abortReason = reason;
		this.controller.abort(new LeaseEndedError(reason));
		return true;
	}

	async ready(): Promise<void> {
		if (this.abortReason !== undefined) throw new LeaseEndedError(this.abortReason);
		if (this.readyMarked) return;
		const marked = await this.leases.markReadyIfStillHeld(this.fence, {});
		if (marked) this.readyMarked = true;
		// The lease can end while `markReadyIfStillHeld` runs.
		if (this.abortReason !== undefined) throw new LeaseEndedError(this.abortReason);
		if (!marked) {
			this.abort('lost');
			throw new LeaseEndedError('lost');
		}
	}

	/**
	 * Returns true when the lease is still held, and then keeps another holder from claiming it until the transaction of `ctx` ends.
	 * On Postgres before 17, a transaction that stays busy with many short statements is not bounded, and the fence timeouts replace the operator's for the rest of the transaction.
	 * On Postgres 17 and later, a `transaction_timeout` that was in force when the transaction began applies instead of the fence bound.
	 */
	async isHeld(ctx: LeaseTransaction): Promise<boolean> {
		if (ctx.trx === undefined) {
			throw new UnexpectedError(
				`Lease fencing for kind "${this.kind}" and key "${this.key}" needs a transaction`,
			);
		}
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
