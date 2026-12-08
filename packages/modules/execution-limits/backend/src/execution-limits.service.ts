import { executionLimitSettingsSchema, type ExecutionLimitSettings } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import { ExecutionLimitAssignmentService } from './execution-limit-assignment.service';
import {
	diffLimitSettings,
	instanceLimitsFrom,
	isDefaultProjectLimitAboveInstanceLimit,
} from './execution-limit-rules';
import { ExecutionLimitSettingsStore } from './execution-limit-settings.store';
import { ExecutionLimitWriter, policySavedReport } from './execution-limit.writer';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type { ExecutionUsage } from './execution-usage';
import { ExecutionUsageService } from './execution-usage.service';
import type {
	ApplicableLimits,
	LimitWriteActor,
	Page,
	PageRequest,
	ProjectUsage,
	ProjectUsageWithPolicy,
} from './execution-limits.types';

@Service()
export class ExecutionLimitsService {
	constructor(
		private readonly settingsStore: ExecutionLimitSettingsStore,
		private readonly snapshot: ExecutionLimitsSnapshot,
		private readonly writer: ExecutionLimitWriter,
		private readonly usageService: ExecutionUsageService,
		private readonly assignmentRepository: ExecutionLimitAssignmentRepository,
		private readonly assignmentService: ExecutionLimitAssignmentService,
	) {}

	/**
	 * The limits that apply to an execution of this project. Reads memory only, so it is safe
	 * at every execution start. `null` means that this process has not loaded the limits yet.
	 * A `null` project has the instance limit only.
	 */
	getApplicableLimits(projectId: string | null): ApplicableLimits | null {
		return this.snapshot.read(projectId);
	}

	/** The period, the instance limit and the default limit for new projects. */
	async getSettings(): Promise<ExecutionLimitSettings> {
		return await this.settingsStore.read({});
	}

	/**
	 * The period unit and the maximum of the instance limit. The one place that reads them,
	 * so a move of the instance limit into a policy changes only this method.
	 */
	private async getInstanceLimits() {
		return instanceLimitsFrom(await this.getSettings());
	}

	/**
	 * The usage of the current period against the instance limit. Reads the database, so not
	 * for an execution start.
	 */
	async getInstanceUsage(): Promise<{ usage: ExecutionUsage; maxExecutions: number | null }> {
		const { periodUnit, maxExecutions } = await this.getInstanceLimits();
		const usage = await this.usageService.getUsage({
			scope: { type: 'instance' },
			period: periodUnit,
		});

		return { usage, maxExecutions };
	}

	/**
	 * The usage of the current period of one team project, against the limit of its policy.
	 * A project with no policy has no period to count over, so its usage and its limits are
	 * `null`. An unknown project is not found, and a personal project is rejected, because it
	 * cannot have a policy yet. Reads the database, so not for an execution start.
	 */
	async getProjectUsage(projectId: string): Promise<ProjectUsage> {
		const limits = await this.assignmentService.getProjectLimits(projectId);
		if (!limits) return { projectId, usage: null, limits: null };

		const usage = await this.usageService.getUsage({
			scope: { type: 'project', projectId },
			period: limits.periodUnit,
		});

		return { projectId, usage, limits };
	}

	/**
	 * One page of the projects that have a policy, sorted by project ID, each with the usage of
	 * the current period of its own policy. Only team projects can have a policy. Reads the
	 * database, so not for an execution start.
	 */
	async listProjectUsage(page: PageRequest): Promise<Page<ProjectUsageWithPolicy>> {
		const { items: projectIds, count } =
			await this.assignmentRepository.findPageOfProjectsWithPolicy(page, {});
		const limits = await this.assignmentService.findLimitsOfProjects(projectIds);
		// A project can lose its policy between the two reads. It then leaves the page.
		const projects = projectIds.flatMap((projectId, index) => {
			const projectLimits = limits[index];
			return projectLimits ? [{ projectId, limits: projectLimits }] : [];
		});
		const usage = await this.usageService.getUsageOfProjects(
			projects.map(({ projectId, limits: { periodUnit } }) => ({ projectId, period: periodUnit })),
		);

		return {
			items: projects.map((project, index) => ({ ...project, usage: usage[index] })),
			count,
		};
	}

	/**
	 * Changes the given settings and keeps the others. A `null` maximum removes that limit.
	 * An instance limit below the maximum of a policy is accepted. The policy stays as it is.
	 * The default limit for new projects cannot be above the instance limit.
	 */
	async updateSettings(
		changes: Partial<ExecutionLimitSettings>,
		actor: LimitWriteActor,
	): Promise<ExecutionLimitSettings> {
		return await this.writer.commit(actor, async (ctx, current) => {
			const merged = executionLimitSettingsSchema.safeParse({ ...current, ...changes });
			if (!merged.success) {
				throw BadRequestError.wrap('The execution limit settings are not valid', merged.error);
			}
			if (isDefaultProjectLimitAboveInstanceLimit(merged.data)) {
				throw new BadRequestError(
					'The default limit for new projects cannot be above the instance limit',
				);
			}

			await this.settingsStore.write(merged.data, ctx);

			const { periodUnit, maxExecutions } = instanceLimitsFrom(merged.data);
			const savesInstanceLimit =
				changes.periodUnit !== undefined || changes.instanceMaxExecutions !== undefined;

			return {
				result: merged.data,
				changes: diffLimitSettings(current, merged.data),
				...(savesInstanceLimit && {
					report: policySavedReport('updated', 'instance', {
						policyId: null,
						periodUnit,
						maxExecutions,
						projectCount: null,
					}),
				}),
			};
		});
	}
}
