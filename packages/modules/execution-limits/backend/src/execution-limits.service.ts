import type { ProjectType } from '@n8n/api-types';
import { Service } from '@n8n/di';

import {
	ExecutionLimitAssignmentRepository,
	type ScopeAssignmentRow,
} from './execution-limit-assignment.repository';
import { ExecutionLimitAssignmentService } from './execution-limit-assignment.service';
import { toValidLimits } from './execution-limit-policy-input';
import { DEFAULT_INSTANCE_LIMITS, diffScopeAssignment } from './execution-limit-rules';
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
	getApplicableLimits(
		projectId: string | null,
		projectType: ProjectType | null,
	): ApplicableLimits | null {
		return this.snapshot.read(projectId, projectType);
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
	 * The usage of one project in the current period, against its policy. A team project uses its
	 * own policy. A personal project uses the `personalProjects` policy. With no policy, the usage
	 * and the limits are `null`. Reads the database, so not for an execution start.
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
	 * One page of team projects with a per-project assignment, sorted by project ID, each with its
	 * usage. Personal projects are not listed. Reads the database, so not for an execution start.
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
			const policyId = await this.assignmentRepository.setInstanceLimits(validLimits, ctx);
			const instanceRow = (values: ExecutionLimits): ScopeAssignmentRow => ({
				scope: 'instance',
				policyId,
				name: null,
				...values,
			});

			return {
				result: validLimits,
				changes: diffScopeAssignment(
					'instance',
					current && instanceRow(current),
					instanceRow(validLimits),
				),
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
