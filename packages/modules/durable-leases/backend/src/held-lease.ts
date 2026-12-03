import type { LeaseHolderFence, LeaseRepository } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { LeaseEndedError } from '@n8n/leases';
import type { Lease, LeaseEndReason } from '@n8n/leases';

import type { LeaseTransaction } from './durable-lease.service';
import type { FenceBound } from './fence-bound';

interface HeldLeaseArgs {
	kind: string;
	key: string;
	data: Record<string, unknown>;
	fencingToken: number;
	leaseSessionId: string;
	createdAtMs: number;
	leases: LeaseRepository;
	onEnded: () => void;
	onReady: () => void;
	onFenceChecked: (held: boolean) => void;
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

	private readonly onEnded: () => void;

	private readonly onReady: () => void;

	private readonly onFenceChecked: (held: boolean) => void;

	private readonly remainingMs: () => number | undefined;

	private readonly fenceBound: FenceBound;

	private readonly controller = new AbortController();

	private endReason: LeaseEndReason | undefined;

	private readyMarked = false;

	private ended = false;

	constructor(args: HeldLeaseArgs) {
		this.kind = args.kind;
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
		if (this.endReason !== undefined) throw new LeaseEndedError(this.endReason);
		if (this.readyMarked) return;
		const marked = await this.leases.markReadyIfStillHeld(this.fence, {});
		// The lease can end while `markReadyIfStillHeld` runs.
		if (this.endReason !== undefined) throw new LeaseEndedError(this.endReason);
		if (!marked) {
			this.abort('lost');
			throw new LeaseEndedError('lost');
		}
		if (this.readyMarked) return;
		this.readyMarked = true;
		if (!this.ended) this.onReady();
	}

	/**
	 * On Postgres before 17, a transaction that stays busy with many short statements is not bounded.
	 * On Postgres 17 and later, a non-zero `transaction_timeout` that the operator sets applies instead of the fence bound when it is longer.
	 * On Postgres before 17, the fence timeouts replace lower operator timeouts until the transaction ends.
	 */
	async isHeld(ctx: LeaseTransaction): Promise<boolean> {
		if (ctx.trx === undefined) {
			throw new UnexpectedError(
				`Lease fencing for kind "${this.kind}" and key "${this.key}" needs a transaction`,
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
			if (remaining === undefined || remaining <= 0) return false;
			// Rounded up because a timeout of 0 turns the Postgres timeout off.
			const timeoutMs = Math.ceil(remaining);
			await this.leases.limitFencedTransaction(
				{ statementTimeoutMs: timeoutMs, idleInTransactionTimeoutMs: timeoutMs },
				ctx,
			);
		}

		return await this.leases.lockAndCheckStillHeld(this.fence, ctx);
	}
}
