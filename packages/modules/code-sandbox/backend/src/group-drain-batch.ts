import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { withTimeout } from '@n8n/utils/promise/with-timeout';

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
 * The max time of the last send. It is enough for a request and its retries when the sandbox
 * service refuses the requests, and it is short against the time that n8n gives to its stop.
 */
const LAST_SEND_TIMEOUT_MS = 5_000;

/**
 * Drains code sandbox groups in batches. A drain that fails is only logged,
 * because the sandbox service deletes idle sandboxes.
 */
@Service()
export class GroupDrainBatch {
	private readonly waitingGroups = new Set<string>();

	private sendTimer?: NodeJS.Timeout;

	/** The send that started last. It is settled when no send runs. */
	private lastStartedSend: Promise<void> = Promise.resolve();

	/** True from the start of the last send. The batch then takes no group. */
	private isClosed = false;

	constructor(
		private readonly client: CodeSandboxClient,
		private readonly logger: Logger,
	) {}

	/**
	 * Adds the group to the next drain request. Returns at once and never throws.
	 * After `sendLastGroups`, it drops the group and logs it.
	 */
	add(group: string): void {
		if (this.isClosed) {
			this.logger.warn('Dropped a code sandbox group that arrived after the last drain', {
				group,
			});
		} else if (!this.waitingGroups.has(group)) {
			// A group that waits takes no new place, and its send is already scheduled.
			this.dropWaitingGroupsWhenFull();
			this.waitingGroups.add(group);
			this.scheduleSend();
		}
	}

	/**
	 * Sends the groups that wait and waits for the requests in progress, for at most
	 * `LAST_SEND_TIMEOUT_MS`. Requests that are not done at that time are only logged.
	 * After the call, the batch takes no group. Never rejects.
	 */
	async sendLastGroups(): Promise<void> {
		this.isClosed = true;
		try {
			await withTimeout(
				this.sendWithoutBatchDelay(),
				LAST_SEND_TIMEOUT_MS,
				() => new OperationalError('The last code sandbox group drains timed out'),
			);
		} catch (error) {
			this.logger.warn('Stopped the wait for the last code sandbox group drains', { error });
		}
	}

	/** Starts the batch delay, unless a send already waits or runs. */
	private scheduleSend(): void {
		this.sendTimer ??= setTimeout(() => {
			this.lastStartedSend = this.sendWaitingGroups();
		}, BATCH_DELAY_MS).unref();
	}

	/** Ends the batch delay and sends the groups that wait, after the send that runs. Never rejects. */
	private async sendWithoutBatchDelay(): Promise<void> {
		clearTimeout(this.sendTimer);
		this.lastStartedSend = this.lastStartedSend.then(async () => await this.sendWaitingGroups());
		await this.lastStartedSend;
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
