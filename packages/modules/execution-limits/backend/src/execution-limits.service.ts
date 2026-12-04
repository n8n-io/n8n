import {
	executionLimitSettingsSchema,
	type ExecutionLimitPeriodUnit,
	type ExecutionLimitSettings,
} from '@n8n/api-types';
import { ProjectRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import {
	diffLimitSettings,
	instanceLimitsFrom,
	isDefaultProjectLimitAboveInstanceLimit,
	resolveProjectPolicies,
	toProjectLimits,
} from './execution-limit-rules';
import { ExecutionLimitSettingsStore } from './execution-limit-settings.store';
import { ExecutionLimitWriter } from './execution-limit.writer';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type { ExecutionUsage } from './execution-usage';
import { ExecutionUsageService } from './execution-usage.service';
import type { ApplicableLimits, Page, PageRequest, ProjectUsage } from './execution-limits.types';

@Service()
export class ExecutionLimitsService {
	constructor(
		private readonly settingsStore: ExecutionLimitSettingsStore,
		private readonly snapshot: ExecutionLimitsSnapshot,
		private readonly writer: ExecutionLimitWriter,
		private readonly usageService: ExecutionUsageService,
		private readonly assignmentRepository: ExecutionLimitAssignmentRepository,
		private readonly projectRepository: ProjectRepository,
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
	 * The usage of the current period of one team project, with the limits of its policy.
	 * A given `period` changes only the period of the count. The limits stay those of the
	 * policy. A project with no policy has `null` limits and needs a `period`. Reads the
	 * database, so not for an execution start.
	 */
	async getProjectUsage(
		projectId: string,
		period?: ExecutionLimitPeriodUnit,
	): Promise<ProjectUsage> {
		const [project] = await this.projectRepository.findTypesByIds([projectId]);
		// Personal projects get a policy in a later version, so they have no usage to read yet.
		if (project?.type !== 'team') {
			throw new NotFoundError(`The team project ${projectId} does not exist`);
		}

		const [limits = null] = await this.findLimitsOfProjects([projectId]);
		const countedPeriod = period ?? limits?.periodUnit;
		if (!countedPeriod) {
			throw new BadRequestError(
				`The project ${projectId} has no execution limit policy, so it has no period to count over. Give a period: day, week, or month.`,
			);
		}

		const usage = await this.usageService.getUsage({
			scope: { type: 'project', projectId },
			period: countedPeriod,
		});

		return { projectId, usage, limits };
	}

	/**
	 * One page of the projects that have a policy, sorted by project ID, each with the usage of
	 * the current period of its own policy. Only team projects can have a policy. Reads the
	 * database, so not for an execution start.
	 */
	async listProjectUsage(page: PageRequest): Promise<Page<ProjectUsage>> {
		const { items: projectIds, count } =
			await this.assignmentRepository.findPageOfProjectsWithPolicy(page, {});
		const limits = await this.findLimitsOfProjects(projectIds);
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

	/** The limits of each project, in the order of `projectIds`, from the same rule as the limit check. */
	private async findLimitsOfProjects(projectIds: string[]) {
		const rows = await this.assignmentRepository.findAssignmentsOfProjects(projectIds, {});
		const { byProject } = resolveProjectPolicies(rows);

		return projectIds.map((projectId) => {
			const row = byProject.get(projectId);
			return row ? toProjectLimits(row) : null;
		});
	}

	/**
	 * Changes the given settings and keeps the others. A `null` maximum removes that limit.
	 * An instance limit below the maximum of a policy is accepted. The policy stays as it is.
	 * The default limit for new projects cannot be above the instance limit.
	 */
	async updateSettings(
		changes: Partial<ExecutionLimitSettings>,
		updatedBy: string | null,
		loginId?: string,
	): Promise<ExecutionLimitSettings> {
		return await this.writer.commit(updatedBy, loginId, async (ctx, current) => {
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

			return { result: merged.data, changes: diffLimitSettings(current, merged.data) };
		});
	}
}
