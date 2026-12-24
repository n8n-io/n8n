import type {
	AssistantUsageResponse,
	AssistantUsageProjectsResponse,
	AssistantUsageProjectsSortBy,
	AssistantUsageUsersResponse,
	AssistantUsageUsersSortBy,
	InstanceAiAutoApprovalDecider,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { InstanceAiConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import type { BuilderUsageItem, InstanceAiChangedArtifact } from '@n8n/instance-ai';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import omit from 'lodash/omit';
import { DateTime } from 'luxon';

import type { AssistantUsageEventType } from './database/assistant-usage-event.entity';
import {
	type AssistantUsageRange,
	AssistantUsageRepository,
	type NewAssistantTokenUsage,
	type UsageDay,
} from './database/assistant-usage.repository';

/** The user, the thread and the working project of the thread that a record belongs to. */
export type AssistantUsageScope = { userId: string; threadId: string; projectId: string | null };

/** A thing that a user did with the Assistant, with its details. */
export type AssistantUserAction =
	| { type: 'message-sent' }
	| { type: 'card-answered'; data: { toolName: string; approved: boolean } }
	| {
			type: 'response-rated';
			resourceType: 'agent-execution';
			resourceId: string;
			data: { rating: 'up' | 'down' };
	  };

type UserReportQuery = AssistantUsageRange & {
	offset: number;
	limit: number;
	sortBy?: AssistantUsageUsersSortBy;
};

type ProjectReportQuery = Omit<AssistantUsageRange, 'projectId'> & {
	offset: number;
	limit: number;
	sortBy?: AssistantUsageProjectsSortBy;
};

/** The length of the `model` column. */
const MAX_MODEL_LENGTH = 128;

/**
 * One row for each usage item. A report has one item for each model and price
 * bucket, so a model can have two rows. Items without tokens are dropped.
 */
function toTokenRows(
	scope: AssistantUsageScope,
	usage: BuilderUsageItem[],
): NewAssistantTokenUsage[] {
	return usage
		.map((item) => ({
			...scope,
			model: item.model.slice(0, MAX_MODEL_LENGTH),
			inputTokens: Math.round(item.uncachedInput + item.cacheRead + item.cacheWrite),
			outputTokens: Math.round(item.output),
			cacheReadTokens: Math.round(item.cacheRead),
			cacheWriteTokens: Math.round(item.cacheWrite),
		}))
		.filter((row) => row.inputTokens + row.outputTokens > 0);
}

/**
 * Records what users do with the n8n Assistant, and what the Assistant does for
 * them: the actions that Auto mode approves, the resources that it creates and
 * changes, and the tokens of its model calls. Adds the records up for the admin
 * usage page. The records outlive threads, so the history stays when users delete
 * their conversations. Each record is best effort: a failure is logged, and never
 * affects the turn.
 */
@Service()
export class AssistantUsageService {
	constructor(
		private readonly logger: Logger,
		private readonly repository: AssistantUsageRepository,
		private readonly config: InstanceAiConfig,
	) {
		this.logger = this.logger.scoped('instance-ai');
	}

	/** Records a thing that the user did in a turn. */
	async recordAction(scope: AssistantUsageScope, action: AssistantUserAction): Promise<void> {
		await this.bestEffort(scope.threadId, action.type, async () => {
			await this.repository.addEvent({ ...scope, ...action }, {});
		});
	}

	/** Records a thing that the user did outside a turn. It gets the project of the thread. */
	async recordThreadAction(
		scope: Omit<AssistantUsageScope, 'projectId'>,
		action: AssistantUserAction,
	): Promise<void> {
		await this.bestEffort(scope.threadId, action.type, async () => {
			await this.repository.addThreadEvent({ ...scope, ...action }, {});
		});
	}

	/** Records the tokens of model calls of the Assistant: turns, background calls and helper calls. */
	async recordTokens(scope: AssistantUsageScope, usage: BuilderUsageItem[]): Promise<void> {
		await this.bestEffort(scope.threadId, 'tokens-used', async () => {
			await this.repository.addTokenUsage(toTokenRows(scope, usage), {});
		});
	}

	/** Records an action that Auto mode approved, so the user saw no card. */
	async recordAutoApproval(
		scope: AssistantUsageScope,
		data: { toolName: string; decidedBy: InstanceAiAutoApprovalDecider },
	): Promise<void> {
		await this.bestEffort(scope.threadId, 'action-auto-approved', async () => {
			await this.repository.addEvent({ ...scope, type: 'action-auto-approved', data }, {});
		});
	}

	/** Records a resource that the Assistant created or changed. A read records nothing. */
	async recordArtifact(
		scope: AssistantUsageScope,
		{ change, type, id, projectId }: InstanceAiChangedArtifact,
	): Promise<void> {
		if (!change) return;
		const eventType = change === 'created' ? 'resource-created' : 'resource-modified';
		await this.bestEffort(scope.threadId, eventType, async () => {
			await this.repository.addResourceEvent(
				{
					type: eventType,
					userId: scope.userId,
					threadId: scope.threadId,
					projectId: projectId ?? scope.projectId,
					resourceType: type,
					resourceId: id,
				},
				{},
			);
		});
	}

	async getSummary(range: AssistantUsageRange) {
		return await this.repository.summarize(range, {});
	}

	async getByTime({ timeZone = 'UTC', ...range }: AssistantUsageRange & { timeZone?: string }) {
		const days = await this.repository.countByDay(range, timeZone, {});
		return fillDays(days, range.startDate, range.endDate, timeZone);
	}

	async getByUser(query: UserReportQuery) {
		const { data, count } = await this.loadUsers(query);
		return { data: data.map((row) => omit(row, 'firstName', 'lastName', 'email')), count };
	}

	async getByProject(query: ProjectReportQuery) {
		const { data, count } = await this.loadProjects(query);
		return { data: data.map((row) => omit(row, 'name', 'type')), count };
	}

	async getUsage(
		query: AssistantUsageRange & { timeZone?: string },
	): Promise<AssistantUsageResponse> {
		const { startDate, endDate, projectId, timeZone } = query;
		const range = { startDate, endDate, projectId };
		const [summary, days] = await Promise.all([
			this.getSummary(range),
			this.getByTime({ ...range, timeZone }),
		]);
		return {
			summary: omit(summary, 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'),
			byDay: days.map((day) => omit(day, 'activeUsers', 'cacheReadTokens', 'cacheWriteTokens')),
		};
	}

	async getUsers(query: {
		startDate: Date;
		endDate: Date;
		projectId?: string;
		skip: number;
		take: number;
		sortBy?: AssistantUsageUsersSortBy;
	}): Promise<AssistantUsageUsersResponse> {
		const { skip, take, ...range } = query;
		const { data, count } = await this.loadUsers({ ...range, offset: skip, limit: take });
		return { data: data.map((row) => omit(row, 'cacheReadTokens', 'cacheWriteTokens')), count };
	}

	private async loadUsers(query: UserReportQuery) {
		const { startDate, endDate, projectId, offset, limit } = query;
		return await this.repository.countByUser(
			{ startDate, endDate, projectId },
			{ skip: offset, take: limit, sortBy: query.sortBy ?? 'messages:desc' },
			{},
		);
	}

	async getProjects(query: {
		startDate: Date;
		endDate: Date;
		skip: number;
		take: number;
		sortBy?: AssistantUsageProjectsSortBy;
	}): Promise<AssistantUsageProjectsResponse> {
		const { skip, take, ...range } = query;
		const { data, count } = await this.loadProjects({ ...range, offset: skip, limit: take });
		return {
			data: data.map((row) => omit(row, 'activeUsers', 'cacheReadTokens', 'cacheWriteTokens')),
			count,
		};
	}

	private async loadProjects(query: ProjectReportQuery) {
		const { startDate, endDate, offset, limit } = query;
		// Tokens first: admins compare projects to share the cost of the model.
		return await this.repository.countByProject(
			{ startDate, endDate },
			{ skip: offset, take: limit, sortBy: query.sortBy ?? 'tokens:desc' },
			{},
		);
	}

	/**
	 * Deletes the usage records past the retention period. The module schedules
	 * this only when a retention period is set. A failure propagates to the caller.
	 */
	async pruneOldEvents(now = Date.now()): Promise<void> {
		const deleted = await this.repository.deleteCreatedBefore(
			new Date(now - this.config.usageMaxAgeDays * Time.days.toMilliseconds),
			{},
		);
		if (deleted > 0) this.logger.debug('Pruned Assistant usage records', { count: deleted });
	}

	private async bestEffort(
		threadId: string,
		type: AssistantUsageEventType,
		write: () => Promise<void>,
	): Promise<void> {
		try {
			await write();
		} catch (error) {
			this.logger.warn('Failed to record Assistant usage', {
				threadId,
				type,
				error: getErrorMessage(error),
			});
		}
	}
}

/** Every day of the range in the time zone, with zeros for days without usage. */
function fillDays(days: UsageDay[], startDate: Date, endDate: Date, timeZone: string): UsageDay[] {
	const byDate = new Map(days.map((day) => [day.date, day]));
	const result: UsageDay[] = [];
	const last = DateTime.fromJSDate(endDate).setZone(timeZone).startOf('day');
	// The controller caps the range, so this loop is short.
	for (
		let current = DateTime.fromJSDate(startDate).setZone(timeZone).startOf('day');
		current <= last;
		current = current.plus({ days: 1 })
	) {
		const date = current.toISODate();
		if (!date) continue;
		result.push(
			byDate.get(date) ?? {
				date,
				conversations: 0,
				messages: 0,
				workflowsCreated: 0,
				agentsCreated: 0,
				dataTablesCreated: 0,
				inputTokens: 0,
				outputTokens: 0,
				activeUsers: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		);
	}
	return result;
}
