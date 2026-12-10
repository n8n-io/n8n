import type { LeaseHolderFence, LeaseRepository } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { LeaseEndedError } from '@n8n/leases';
import type { Lease, LeaseEndReason } from '@n8n/leases';

import type { LeaseTransaction } from './durable-lease.service';

interface HeldLeaseArgs {
	kind: string;
	key: string;
	data: Record<string, unknown>;
	fencingToken: number;
	leaseSessionId: string;
	createdAtMs: number;
	leases: LeaseRepository;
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
		// The lease can end while `markReadyIfStillHeld` runs.
		if (this.abortReason !== undefined) throw new LeaseEndedError(this.abortReason);
		if (!marked) {
			this.abort('lost');
			throw new LeaseEndedError('lost');
		}
		this.readyMarked = true;
	}

	async isHeld(_transaction: LeaseTransaction): Promise<boolean> {
		throw new UnexpectedError(
			`Lease fencing is not available for kind "${this.kind}" and key "${this.key}"`,
		);
	}
}
