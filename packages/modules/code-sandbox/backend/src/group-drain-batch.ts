import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';

import { CodeSandboxClient } from './code-sandbox-client';

/** The sandbox service accepts no more groups in one drain request. */
const MAX_GROUPS_PER_REQUEST = 100;
/** The time that the first group waits for more groups. */
const BATCH_DELAY_MS = 1_000;
/** The max time of one drain request, with the retries of the sandbox client. */
const DRAIN_TIMEOUT_MS = 10_000;
/** The batch reaches this number only when the sandbox service does not answer. */
const MAX_WAITING_GROUPS = 10_000;

/**
 * Drains code sandbox groups in batches. A drain that fails is only logged,
 * because the sandbox service deletes idle sandboxes.
 */
@Service()
export class GroupDrainBatch {
	private readonly waitingGroups = new Set<string>();

	private sendTimer?: NodeJS.Timeout;

	constructor(
		private readonly client: CodeSandboxClient,
		private readonly logger: Logger,
	) {}

	/** Adds the group to the next drain request. Returns at once and never throws. */
	add(group: string): void {
		// A group that waits takes no new place, and its send is already scheduled.
		if (!this.waitingGroups.has(group)) {
			this.dropWaitingGroupsWhenFull();
			this.waitingGroups.add(group);
			this.scheduleSend();
		}
	}

	/** Starts the batch delay, unless a send already waits or runs. */
	private scheduleSend(): void {
		this.sendTimer ??= setTimeout(() => {
			void this.sendWaitingGroups();
		}, BATCH_DELAY_MS).unref();
	}

	/** Drops the groups that wait when the batch is full, so that its memory use has a limit. */
	private dropWaitingGroupsWhenFull(): void {
		if (this.waitingGroups.size >= MAX_WAITING_GROUPS) {
			this.logger.warn('Dropped the code sandbox groups that waited for a drain', {
				groups: this.waitingGroups.size,
			});
			this.waitingGroups.clear();
		}
	}

	/** Sends the groups that wait, one request at a time, until no group waits. Never rejects. */
	private async sendWaitingGroups(): Promise<void> {
		while (this.waitingGroups.size > 0) {
			await this.drain(this.takeBatch());
		}
		this.sendTimer = undefined;
	}

	/** Removes the groups of one request from the groups that wait, and returns them. */
	private takeBatch(): string[] {
		const batch = [...this.waitingGroups].slice(0, MAX_GROUPS_PER_REQUEST);
		batch.forEach((group) => this.waitingGroups.delete(group));
		return batch;
	}

	/** Sends one drain request. A request that fails is only logged. */
	private async drain(groups: string[]): Promise<void> {
		try {
			await this.client.drainGroups(groups, AbortSignal.timeout(DRAIN_TIMEOUT_MS));
		} catch (error) {
			this.logger.warn('Failed to drain code sandbox groups', { groups: groups.length, error });
		}
	}
}
