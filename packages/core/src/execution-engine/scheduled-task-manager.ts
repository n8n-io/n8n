import { Logger } from '@n8n/backend-common';
import { CronLoggingConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { CronJob, CronTime } from 'cron';
import type { Cron } from 'n8n-workflow';

import { InstanceSettings } from '@/instance-settings';

type CronKey = string; // see `ScheduledTaskManager.toCronKey`
type RegisteredCron = { job: CronJob; summary: string; ctx: ScheduledTaskContext };
type CronsByGroup = Map<string, Map<CronKey, RegisteredCron>>;

export type ScheduledTaskGroup = {
	type: string;
	id: string;
};

export type ScheduledTaskContext = {
	group: ScheduledTaskGroup;
	targetId: string;
	timezone: string;
	expression: string;
	recurrence?: Cron['recurrence'];
};

@Service()
export class ScheduledTaskManager {
	private readonly cronsByGroupType = new Map<string, CronsByGroup>();

	private logInterval?: NodeJS.Timeout;

	/** Crons currently active instance-wide, to display in logs. */
	private get loggableCrons() {
		const loggableCrons: Record<string, string[]> = {};

		for (const [groupType, cronsByGroup] of this.cronsByGroupType) {
			for (const [groupId, crons] of cronsByGroup) {
				loggableCrons[`${groupType}GroupId-${groupId}`] = Array.from(crons.values()).map(
					({ summary }) => summary,
				);
			}
		}

		return loggableCrons;
	}

	constructor(
		private readonly instanceSettings: InstanceSettings,
		private readonly logger: Logger,
		{ activeInterval }: CronLoggingConfig,
	) {
		this.logger = this.logger.scoped('cron');

		if (activeInterval === 0) return;

		this.logInterval = setInterval(() => {
			if (Object.keys(this.loggableCrons).length === 0) return;
			this.logger.debug('Currently active crons', { active: this.loggableCrons });
		}, activeInterval * Time.minutes.toMilliseconds);
		this.logInterval.unref?.();
	}

	/**
	 * @param onTick - Callback invoked when the cron fires.
	 */
	register(ctx: ScheduledTaskContext, onTick: (scheduledTime: Date) => void): boolean {
		const { group, targetId, timezone, expression, recurrence } = ctx;

		if (!this.instanceSettings.isLeader) {
			this.logger.debug(
				'Skipped cron registration on follower instance',
				this.getRegistrationLogFields(ctx),
			);
			return false;
		}

		const summary = recurrence?.activated
			? `${expression} (every ${recurrence.intervalSize} ${recurrence.typeInterval})`
			: expression;

		const groupCrons = this.getGroupCrons(group);
		const key = this.toCronKey(ctx);

		if (groupCrons?.has(key)) {
			this.logger.warn(
				'Skipped registration for already registered cron',
				this.getRegistrationLogFields(ctx),
			);
			return false;
		}

		// `scheduledTime` always holds the canonical time of the upcoming
		// fire. We use it as a unique key to identify the cron execution.
		// It gets updated on each tick.
		const cronTime = new CronTime(expression, timezone);
		const computeNext = (): Date => cronTime.sendAt().toJSDate();
		let scheduledTime: Date = computeNext();

		const handleTick = () => {
			if (!this.instanceSettings.isLeader) return;

			// Capture the time this firing was scheduled for, then advance
			// `scheduledTime` to the next upcoming fire.
			const firedFor = scheduledTime;
			scheduledTime = computeNext();

			this.logger.debug('Executing cron', {
				groupType: group.type,
				groupId: group.id,
				targetId,
				cron: summary,
				instanceRole: this.instanceSettings.instanceRole,
			});

			onTick(firedFor);
		};

		const job: CronJob = new CronJob(
			expression,
			handleTick,
			/* onComplete= */ undefined,
			/* start= */ true,
			timezone,
		);

		this.setCron(group, key, { job, summary, ctx });

		this.logger.debug('Registered cron', {
			groupType: group.type,
			groupId: group.id,
			targetId,
			cron: summary,
			instanceRole: this.instanceSettings.instanceRole,
		});

		return true;
	}

	/** Registers a one-off CronJob for a future Date using the same cancellation groups as recurring jobs. */
	registerOnce(
		group: ScheduledTaskGroup,
		targetId: string,
		date: Date,
		onTick: (scheduledTime: Date) => void,
	): boolean {
		if (!this.instanceSettings.isLeader || !(date.getTime() > Date.now())) return false;
		const summary = date.toISOString();
		const ctx: ScheduledTaskContext = {
			group,
			targetId,
			expression: summary,
			timezone: 'UTC',
		};
		const key = this.toCronKey(ctx);
		if (this.getGroupCrons(group)?.has(key)) return false;

		const job = new CronJob(date, () => {
			const jobs = this.getGroupCrons(group);
			if (jobs?.get(key)?.job !== job) return;
			jobs.delete(key);
			if (jobs.size === 0) this.deleteGroupCrons(group);
			if (this.instanceSettings.isLeader) onTick(date);
		});
		this.setCron(group, key, { job, summary, ctx });
		job.start();
		return true;
	}

	/** Returns whether any crons were registered for the group and got stopped. */
	deregisterGroup(group: ScheduledTaskGroup): boolean {
		const groupCrons = this.getGroupCrons(group);

		if (!groupCrons || groupCrons.size === 0) return false;

		const summaries: string[] = [];

		for (const cron of groupCrons.values()) {
			summaries.push(cron.summary);
			void cron.job.stop();
		}

		this.deleteGroupCrons(group);

		this.logger.info('Deregistered all crons', {
			groupType: group.type,
			groupId: group.id,
			crons: summaries,
			instanceRole: this.instanceSettings.instanceRole,
		});

		return true;
	}

	getGroupIds(groupType: string): string[] {
		return Array.from(this.cronsByGroupType.get(groupType)?.keys() ?? []);
	}

	/** Sizes of the in-memory collections, for diagnostics and tests. */
	getDiagnosticCounts() {
		let crons = 0;
		for (const cronsByGroup of this.cronsByGroupType.values()) {
			for (const groupCrons of cronsByGroup.values()) crons += groupCrons.size;
		}
		return { crons };
	}

	getTargetIds(group: ScheduledTaskGroup): string[] {
		const groupCrons = this.getGroupCrons(group);
		if (!groupCrons) return [];

		const targetIds = new Set<string>();
		for (const cron of groupCrons.values()) {
			targetIds.add(cron.ctx.targetId);
		}

		return Array.from(targetIds);
	}

	/** Deregister the crons registered for a single target of a group. */
	deregisterTarget(group: ScheduledTaskGroup, targetId: string): void {
		const groupCrons = this.getGroupCrons(group);

		if (!groupCrons || groupCrons.size === 0) return;

		const summaries: string[] = [];

		for (const [key, cron] of groupCrons) {
			if (cron.ctx.targetId !== targetId) continue;
			summaries.push(cron.summary);
			void cron.job.stop();
			groupCrons.delete(key);
		}

		if (groupCrons.size === 0) this.deleteGroupCrons(group);

		if (summaries.length === 0) return;

		this.logger.info('Deregistered crons', {
			groupType: group.type,
			groupId: group.id,
			targetId,
			crons: summaries,
			instanceRole: this.instanceSettings.instanceRole,
		});
	}

	hasGroup(group: ScheduledTaskGroup): boolean {
		const groupCrons = this.getGroupCrons(group);
		return groupCrons !== undefined && groupCrons.size > 0;
	}

	hasTarget(group: ScheduledTaskGroup, targetId: string): boolean {
		return this.getTargetIds(group).includes(targetId);
	}

	deregisterGroups(groupType: string): void {
		for (const groupId of this.getGroupIds(groupType)) {
			this.deregisterGroup({ type: groupType, id: groupId });
		}
	}

	private getGroupCrons(group: ScheduledTaskGroup) {
		return this.cronsByGroupType.get(group.type)?.get(group.id);
	}

	private deleteGroupCrons(group: ScheduledTaskGroup) {
		const cronsByGroup = this.cronsByGroupType.get(group.type);
		if (!cronsByGroup) return;

		cronsByGroup.delete(group.id);
		if (cronsByGroup.size === 0) this.cronsByGroupType.delete(group.type);
	}

	private setCron(group: ScheduledTaskGroup, key: CronKey, cron: RegisteredCron) {
		let cronsByGroup = this.cronsByGroupType.get(group.type);
		if (!cronsByGroup) {
			cronsByGroup = new Map();
			this.cronsByGroupType.set(group.type, cronsByGroup);
		}

		const groupCrons = cronsByGroup.get(group.id);
		if (!groupCrons) {
			cronsByGroup.set(group.id, new Map([[key, cron]]));
		} else {
			groupCrons.set(key, cron);
		}
	}

	private getRegistrationLogFields(ctx: ScheduledTaskContext) {
		return {
			groupType: ctx.group.type,
			groupId: ctx.group.id,
			targetId: ctx.targetId,
			timezone: ctx.timezone,
			expression: ctx.expression,
			recurrence: ctx.recurrence,
			instanceRole: this.instanceSettings.instanceRole,
		};
	}

	private toCronKey(ctx: ScheduledTaskContext): CronKey {
		const { recurrence, group, ...rest } = ctx;
		const flattened: Record<string, unknown> = !recurrence
			? { ...rest, groupType: group.type, groupId: group.id }
			: {
					...rest,
					groupType: group.type,
					groupId: group.id,
					recurrenceActivated: recurrence.activated,
					...(recurrence.activated && {
						recurrenceIndex: recurrence.index,
						recurrenceIntervalSize: recurrence.intervalSize,
						recurrenceTypeInterval: recurrence.typeInterval,
					}),
				};

		const sorted = Object.keys(flattened)
			.sort()
			.reduce<Record<string, unknown>>((result, key) => {
				result[key] = flattened[key];
				return result;
			}, {});

		return JSON.stringify(sorted);
	}
}
