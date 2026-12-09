import { Service } from '@n8n/di';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import { ExecutionLimitAssignmentService } from './execution-limit-assignment.service';
import { toValidLimits } from './execution-limit-policy-input';
import { DEFAULT_INSTANCE_LIMITS, diffInstanceLimits } from './execution-limit-rules';
import { ExecutionLimitWriter } from './execution-limit.writer';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type { ExecutionUsage } from './execution-usage';
import { ExecutionUsageService } from './execution-usage.service';
import type {
	ApplicableLimits,
	ExecutionLimits,
	LimitWriteActor,
	Page,
	PageRequest,
	ProjectUsage,
	ProjectUsageWithPolicy,
} from './execution-limits.types';

@Service()
export class ExecutionLimitsService {
	constructor(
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

	/**
	 * The period and the maximum of the instance policy. An instance with no instance policy
	 * has the default: a month with no maximum.
	 */
	async getInstanceLimits(): Promise<ExecutionLimits> {
		return (await this.assignmentRepository.findInstanceLimits({})) ?? DEFAULT_INSTANCE_LIMITS;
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
	 * Sets the period and the maximum of the instance policy, and makes the policy when there
	 * is none. A `null` maximum removes the limit. An instance limit below the maximum of a
	 * policy is accepted. The policy stays as it is.
	 */
	async updateInstanceLimits(
		limits: ExecutionLimits,
		actor: LimitWriteActor,
	): Promise<ExecutionLimits> {
		const validLimits = toValidLimits(limits);

		return await this.writer.commit(actor, async (ctx, current) => {
			await this.assignmentRepository.setInstanceLimits(validLimits, ctx);

			return {
				result: validLimits,
				changes: diffInstanceLimits(current ?? DEFAULT_INSTANCE_LIMITS, validLimits),
				// The telemetry contract has no policy id and always `updated` for the instance limit.
				report: {
					kind: 'policySaved',
					action: 'updated',
					policyScope: 'instance',
					policyId: null,
					...validLimits,
					projectCount: null,
				},
			};
		});
	}
}
