import type { McpServerEventDeliveryMode } from '@n8n/api-types';
import { Service } from '@n8n/di';

export interface LiveSubscription {
	id: string;
	serverId: string;
	eventName: string;
	arguments: Record<string, unknown>;
	mode: McpServerEventDeliveryMode;
	userId: string;
	clientName: string;
	since: Date;
	lastActivityAt: Date;
	deliveredCount: number;
}

export type NewLiveSubscription = Pick<
	LiveSubscription,
	'serverId' | 'eventName' | 'arguments' | 'userId' | 'clientName'
>;

export interface LiveSubscriptionHandle {
	delivered(count?: number): void;
	touch(): void;
	close(): void;
}

/** A poll subscription counts as live for this long after its last poll. */
const POLL_LIVE_MS = 90_000;

/**
 * The subscriptions that this process serves now, for the editor. The client owns its
 * subscriptions, and the protocol has no list of them on the server. So this is only what n8n
 * observes: open streams and recent polls. It is in memory, for one main instance.
 */
@Service()
export class McpServerEventSubscriptions {
	private readonly live = new Map<string, LiveSubscription>();

	private nextId = 1;

	/** A stream that opened. The handle closes it when the stream ends. */
	open(subscription: NewLiveSubscription): LiveSubscriptionHandle {
		const id = `push-${this.nextId++}`;
		const now = new Date();
		const entry: LiveSubscription = {
			...subscription,
			id,
			mode: 'push',
			since: now,
			lastActivityAt: now,
			deliveredCount: 0,
		};
		this.live.set(id, entry);
		return {
			delivered: (count = 1) => {
				entry.deliveredCount += count;
				entry.lastActivityAt = new Date();
			},
			touch: () => {
				entry.lastActivityAt = new Date();
			},
			close: () => {
				this.live.delete(id);
			},
		};
	}

	/** One poll of a subscription. The same person, client, event, and arguments are one entry. */
	polled(subscription: NewLiveSubscription, delivered: number) {
		const id = `poll-${JSON.stringify([
			subscription.serverId,
			subscription.userId,
			subscription.clientName,
			subscription.eventName,
			subscription.arguments,
		])}`;
		const now = new Date();
		const entry = this.live.get(id);
		if (entry) {
			entry.lastActivityAt = now;
			entry.deliveredCount += delivered;
			return;
		}
		this.live.set(id, {
			...subscription,
			id,
			mode: 'poll',
			since: now,
			lastActivityAt: now,
			deliveredCount: delivered,
		});
	}

	list(serverId: string): LiveSubscription[] {
		const cutoff = Date.now() - POLL_LIVE_MS;
		const result: LiveSubscription[] = [];
		for (const [id, entry] of this.live) {
			if (entry.mode === 'poll' && entry.lastActivityAt.getTime() < cutoff) {
				this.live.delete(id);
				continue;
			}
			if (entry.serverId === serverId) result.push(entry);
		}
		return result.sort((a, b) => a.since.getTime() - b.since.getTime());
	}
}
