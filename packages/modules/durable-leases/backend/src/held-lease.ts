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
	onEnded: () => void;
	onReady: () => void;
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

	async isHeld(_transaction: LeaseTransaction): Promise<boolean> {
		throw new UnexpectedError(
			`Lease fencing is not available for kind "${this.kind}" and key "${this.key}"`,
		);
	}
}
