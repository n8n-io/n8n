import { Logger } from '@n8n/backend-common';
import { CodeSandboxConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { withTimeout } from '@n8n/utils/promise/with-timeout';

import { CodeSandboxClient } from './code-sandbox-client';

/** How an execution stops. `ended`: it succeeded, failed or was cancelled. `waiting`: it can resume. */
export type ExecutionStop = 'ended' | 'waiting';

/** The sandbox service accepts no longer grace period. */
const MAX_GRACE_PERIOD_SECONDS = 30 * Time.minutes.toSeconds;
/** The time of a task outside of its run: at most 30 seconds to send the input, and 60 seconds to download the result. */
const TASK_TRANSFER_SECONDS = 90;
/** The max number of delete requests that run at the same time. */
const MAX_RUNNING_DELETES = 20;
/** The sender reaches this number only when the sandbox service does not answer. */
const MAX_WAITING_DELETES = 10_000;
/** The max time of one delete request, with the retries of the sandbox client. */
const DELETE_TIMEOUT_MS = 30 * Time.seconds.toMilliseconds;
/**
 * The max time of the wait for the last deletes. It is short against the time that n8n gives
 * to its stop. A delete of an execution that ended answers only after the sandbox service
 * deleted the sandboxes, so it can take longer.
 */
const LAST_DELETES_TIMEOUT_MS = 5 * Time.seconds.toMilliseconds;

interface GroupDelete {
	group: string;
	gracePeriodSeconds: number;
}

/**
 * Returns the time that the tasks that run get to finish before the sandbox service deletes
 * their sandbox, in whole seconds. An execution that ended gets 0. An execution that waits can
 * resume before a late delete reaches the service, so it gets the max time of one task.
 */
function gracePeriodSecondsOf(stop: ExecutionStop, taskTimeoutSeconds: number): number {
	return stop === 'waiting'
		? Math.min(Math.ceil(taskTimeoutSeconds) + TASK_TRANSFER_SECONDS, MAX_GRACE_PERIOD_SECONDS)
		: 0;
}

/**
 * Deletes code sandbox groups in the background, with a limit on the requests that run at the
 * same time. A delete that fails is only logged, because the sandbox service deletes idle
 * sandboxes.
 */
@Service()
export class GroupDeleteSender {
	private readonly waitingDeletes: GroupDelete[] = [];

	private readonly runningDeletes = new Set<Promise<void>>();

	constructor(
		private readonly client: CodeSandboxClient,
		private readonly config: CodeSandboxConfig,
		private readonly logger: Logger,
	) {}

	/**
	 * Starts the delete of the sandboxes of the group of an execution that stopped. Returns at
	 * once and never throws. For an execution that ended, the service stops the tasks that still
	 * run. For an execution that waits, the tasks that still run can finish.
	 */
	send(group: string, stop: ExecutionStop): void {
		this.dropWaitingDeletesWhenFull();
		this.waitingDeletes.push({
			group,
			gracePeriodSeconds: gracePeriodSecondsOf(stop, this.config.taskTimeoutSeconds),
		});
		this.startWaitingDeletes();
	}

	/**
	 * Waits for the deletes that are not finished, for at most `LAST_DELETES_TIMEOUT_MS`. The
	 * deletes that are not finished at that time are only logged. Never rejects. After the call,
	 * the sender still takes groups.
	 */
	async waitForUnfinishedDeletes(): Promise<void> {
		try {
			await withTimeout(
				this.allDeletesFinished(),
				LAST_DELETES_TIMEOUT_MS,
				() => new OperationalError('The last code sandbox group deletes timed out'),
			);
		} catch (error) {
			this.logger.warn('Stopped the wait for the last code sandbox group deletes', {
				runningDeletes: this.runningDeletes.size,
				waitingDeletes: this.waitingDeletes.length,
				error,
			});
		}
	}

	/** Resolves when no delete runs. A delete that waits starts when a request ends, so then no delete waits. */
	private async allDeletesFinished(): Promise<void> {
		while (this.runningDeletes.size > 0) {
			await Promise.all(this.runningDeletes);
		}
	}

	/** Drops the deletes that wait when their number is at the max, so that the memory use has a limit. */
	private dropWaitingDeletesWhenFull(): void {
		if (this.waitingDeletes.length >= MAX_WAITING_DELETES) {
			this.logger.warn('Dropped the code sandbox group deletes that waited for a request', {
				deletes: this.waitingDeletes.length,
			});
			this.waitingDeletes.length = 0;
		}
	}

	/** Starts the deletes that wait, oldest first, until the max number of requests run. */
	private startWaitingDeletes(): void {
		const freeRequests = MAX_RUNNING_DELETES - this.runningDeletes.size;
		this.waitingDeletes
			.splice(0, Math.max(freeRequests, 0))
			.forEach((groupDelete) => this.start(groupDelete));
	}

	/** Runs one delete, then starts the deletes that wait. */
	private start(groupDelete: GroupDelete): void {
		const runningDelete = this.delete(groupDelete).finally(() => {
			this.runningDeletes.delete(runningDelete);
			this.startWaitingDeletes();
		});
		this.runningDeletes.add(runningDelete);
	}

	/** Sends one delete request. Never rejects: a request that fails is only logged. */
	private async delete({ group, gracePeriodSeconds }: GroupDelete): Promise<void> {
		try {
			await this.client.deleteGroup(
				group,
				gracePeriodSeconds,
				AbortSignal.timeout(DELETE_TIMEOUT_MS),
			);
		} catch (error) {
			this.logger.warn('Failed to delete a code sandbox group', {
				group,
				gracePeriodSeconds,
				error,
			});
		}
	}
}
