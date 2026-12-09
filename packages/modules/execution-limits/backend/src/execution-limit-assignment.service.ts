import type { PutProjectExecutionLimitDto } from '@n8n/api-types';
import { isForeignKeyConstraintError, ProjectRepository, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import { rejectAboveInstanceLimit, toValidLimits } from './execution-limit-policy-input';
import { ExecutionLimitPolicyRepository } from './execution-limit-policy.repository';
import {
	diffProjectAssignments,
	diffScopeAssignment,
	resolveProjectPolicies,
	toProjectLimits,
} from './execution-limit-rules';
import { ExecutionLimitWriter } from './execution-limit.writer';
import type {
	AssignablePolicyScope,
	ExecutionLimitChange,
	ExecutionLimits,
	Page,
	PageRequest,
	ProjectLimits,
	ProjectOfPolicy,
	SharedPolicy,
} from './execution-limits.types';

/**
 * Sets where the limits of a project or a scope come from: a shared policy, or the
 * project-specific limits of a project.
 */
@Service()
export class ExecutionLimitAssignmentService {
	constructor(
		private readonly writer: ExecutionLimitWriter,
		private readonly policyRepository: ExecutionLimitPolicyRepository,
		private readonly assignmentRepository: ExecutionLimitAssignmentRepository,
		private readonly projectRepository: ProjectRepository,
	) {}

	/**
	 * Gives the shared policy to each team project. It replaces the policy that a project has,
	 * and deletes the project-specific limits of a project.
	 */
	async assignPolicyToProjects(
		policyId: string,
		requestedProjectIds: string[],
		updatedBy: string | null,
		loginId?: string,
	): Promise<SharedPolicy> {
		const projectIds = [...new Set(requestedProjectIds)];
		await this.rejectUnlessTeamProjects(projectIds);

		return await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.writer.commit(updatedBy, loginId, async (ctx) => {
					const policy = await this.getPolicyOrFail(policyId, ctx);

					return await this.auditProjects(projectIds, ctx, async () => {
						await this.assignmentRepository.assignSharedPolicyToProjects(
							policy.id,
							projectIds,
							ctx,
						);

						return policy;
					});
				}),
		);
	}

	async listProjectsOfPolicy(policyId: string, page: PageRequest): Promise<Page<ProjectOfPolicy>> {
		const { id: storedId } = await this.getPolicyOrFail(policyId, {});

		return await this.assignmentRepository.findProjectsOfPolicy(storedId, page, {});
	}

	/**
	 * Removes this shared policy only. Projects with a different policy keep it.
	 * Each id must be a team project, as for an assignment.
	 */
	async unassignPolicyFromProjects(
		policyId: string,
		requestedProjectIds: string[],
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		const projectIds = [...new Set(requestedProjectIds)];
		if (projectIds.length === 0) return;
		await this.rejectUnlessTeamProjects(projectIds);

		await this.writer.commit(updatedBy, loginId, async (ctx) => {
			const { id: storedId } = await this.getPolicyOrFail(policyId, ctx);

			return await this.auditProjects(projectIds, ctx, async () => {
				await this.assignmentRepository.unassignSharedPolicyFromProjects(storedId, projectIds, ctx);
			});
		});
	}

	/** Gives a team project a shared policy or project-specific limits, replacing what it had. */
	async setProjectLimit(
		projectId: string,
		write: PutProjectExecutionLimitDto,
		updatedBy: string | null,
		loginId?: string,
	): Promise<ProjectLimits> {
		if (write.source === 'project') {
			return await this.setProjectSpecificLimits(projectId, write, updatedBy, loginId);
		}

		const { id, name, ...limits } = await this.assignPolicyToProjects(
			write.policyId,
			[projectId],
			updatedBy,
			loginId,
		);
		return { ...limits, policy: { id, name } };
	}

	/**
	 * Sets the project-specific limits of a team project. They replace the shared policy that
	 * the project has. Changed limits cannot be above the instance limit.
	 */
	async setProjectSpecificLimits(
		projectId: string,
		limits: ExecutionLimits,
		updatedBy: string | null,
		loginId?: string,
	): Promise<ProjectLimits> {
		const validLimits = toValidLimits(limits);
		await this.rejectUnlessTeamProjects([projectId]);

		return await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.writer.commit(updatedBy, loginId, async (ctx, settings) => {
					const current = await this.assignmentRepository.findProjectSpecificLimits(projectId, ctx);
					rejectAboveInstanceLimit(validLimits, settings, current);

					return await this.auditProjects([projectId], ctx, async () => {
						const policyId = await this.assignmentRepository.setProjectSpecificLimits(
							projectId,
							validLimits,
							ctx,
						);

						return { ...validLimits, policy: { id: policyId, name: null } };
					});
				}),
		);
	}

	/**
	 * Returns the limit that applies to a team project, read from the database so it shows
	 * the last write. Several policies resolve to the stricter one, as at an execution start.
	 */
	async getProjectLimits(projectId: string): Promise<ProjectLimits | null> {
		await this.rejectUnlessTeamProjects([projectId]);

		const [limits] = await this.findLimitsOfProjects([projectId]);
		return limits;
	}

	/**
	 * The limit of each project, in the order of `projectIds`, from the same rule as the limit
	 * check. `null` means that the project has no limit. Does not check the project type.
	 */
	async findLimitsOfProjects(projectIds: string[]): Promise<Array<ProjectLimits | null>> {
		const rows = await this.assignmentRepository.findAssignmentsOfProjects(projectIds, {});
		const { byProject } = resolveProjectPolicies(rows);

		return projectIds.map((projectId) => {
			const row = byProject.get(projectId);
			return row ? toProjectLimits(row) : null;
		});
	}

	/** Removes the shared policy or the project-specific limits of a team project. */
	async removeProjectLimits(
		projectId: string,
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.rejectUnlessTeamProjects([projectId]);
		// A project with no limit skips the settings lock and the reload of every process.
		// A write that races this read is safe: the last write wins.
		const rows = await this.assignmentRepository.findAssignmentsOfProjects([projectId], {});
		if (rows.length === 0) return;

		await this.writer.commit(updatedBy, loginId, async (ctx) => {
			return await this.auditProjects([projectId], ctx, async () => {
				await this.assignmentRepository.removeAllAssignmentsOfProject(projectId, ctx);
			});
		});
	}

	/** New team projects then get this shared policy. Existing projects keep their policy. */
	async assignPolicyToScope(
		policyId: string,
		scope: AssignablePolicyScope,
		updatedBy: string | null,
		loginId?: string,
	): Promise<Pick<SharedPolicy, 'id' | 'name'>> {
		return await this.writer.commit(updatedBy, loginId, async (ctx) => {
			const policy = await this.assignmentRepository.findPolicyRef(policyId, ctx);
			if (!policy) throw new NotFoundError(`The execution limit policy ${policyId} does not exist`);
			if (policy.name === null) {
				throw new BadRequestError(
					`The execution limit policy ${policyId} holds the limits of one project. Give the scope a named policy.`,
				);
			}
			const before = await this.assignmentRepository.findScopePolicyId(scope, ctx);
			await this.assignmentRepository.replaceScopeAssignment(policy.id, scope, ctx);

			return {
				result: { id: policy.id, name: policy.name },
				changes: diffScopeAssignment(scope, before, policy.id),
			};
		});
	}

	async getScopePolicy(
		scope: AssignablePolicyScope,
	): Promise<Pick<SharedPolicy, 'id' | 'name'> | null> {
		const policyId = await this.assignmentRepository.findScopePolicyId(scope, {});
		if (policyId === null) return null;

		const policy = await this.policyRepository.findSharedPolicy(policyId, {});
		return policy && { id: policy.id, name: policy.name };
	}

	async unassignPolicyFromScope(
		scope: AssignablePolicyScope,
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.writer.commit(updatedBy, loginId, async (ctx) => {
			const before = await this.assignmentRepository.findScopePolicyId(scope, ctx);
			await this.assignmentRepository.deleteScopeAssignment(scope, ctx);

			return { result: undefined, changes: diffScopeAssignment(scope, before, null) };
		});
	}

	/**
	 * Deletes the project-specific limits of a deleted project in the transaction of the delete.
	 * The database deletes its assignments with the project. Call the returned function after
	 * that transaction commits.
	 */
	async removePolicyOfDeletedProject(
		projectId: string,
		updatedBy: string | null,
		loginId: string | undefined,
		ctx: OperationContext,
	): Promise<() => Promise<void>> {
		// Most projects have no policy, so their delete does not take the settings lock. A
		// concurrent policy write can leave an unassigned project-specific policy, and the
		// deleted project can stay in the snapshot until the next reload. The audit then has no
		// removal row for that write. Do not lock the project row here: a policy write locks the
		// settings row first, so the two orders can deadlock.
		const rows = await this.assignmentRepository.findAssignmentsOfProjects([projectId], ctx);
		if (rows.length === 0) return async () => {};

		const { announce } = await this.writer.writeIn(ctx, updatedBy, loginId, async (ctx) => {
			// Read again under the settings lock: the read above took none.
			const assigned = await this.assignmentRepository.findAssignmentsOfProjects([projectId], ctx);
			await this.assignmentRepository.removeProjectSpecificLimits([projectId], ctx);

			return { result: undefined, changes: diffProjectAssignments(assigned, []) };
		});

		return announce;
	}

	async assignPolicyToNewProject(projectId: string): Promise<void> {
		if ((await this.assignmentRepository.findScopePolicyId('newProjects', {})) === null) return;

		await this.writer.commit(null, undefined, async (ctx) => {
			const policyId = await this.assignmentRepository.findScopePolicyId('newProjects', ctx);
			if (policyId === null) return { result: undefined, changes: [] };

			return await this.auditProjects([projectId], ctx, async () => {
				await this.assignmentRepository.assignSharedPolicyToProjects(policyId, [projectId], ctx);
			});
		});
	}

	// Compares the assignments of the projects before and after the write. The settings lock of
	// the writer holds, so no other write changes them in between.
	private async auditProjects<T>(
		projectIds: string[],
		ctx: OperationContext,
		write: () => Promise<T>,
	): Promise<{ result: T; changes: ExecutionLimitChange[] }> {
		const before = await this.assignmentRepository.findAssignmentsOfProjects(projectIds, ctx);
		const result = await write();
		const after = await this.assignmentRepository.findAssignmentsOfProjects(projectIds, ctx);

		return { result, changes: diffProjectAssignments(before, after) };
	}

	// Use the returned id: Postgres accepts a uuid in any case and returns it in lower case.
	private async getPolicyOrFail(policyId: string, ctx: OperationContext): Promise<SharedPolicy> {
		const policy = await this.policyRepository.findSharedPolicy(policyId, ctx);
		if (!policy) throw new NotFoundError(`The execution limit policy ${policyId} does not exist`);

		return policy;
	}

	private async rejectUnlessTeamProjects(projectIds: string[]): Promise<void> {
		const projects = await this.projectRepository.findTypesByIds(projectIds);
		const existingIds = new Set(projects.map(({ id }) => id));
		const missing = projectIds.filter((id) => !existingIds.has(id));
		if (missing.length > 0) {
			throw new NotFoundError(`These projects do not exist: ${missing.join(', ')}`);
		}
		const notTeamIds = projects.filter(({ type }) => type !== 'team').map(({ id }) => id);
		if (notTeamIds.length > 0) {
			throw new BadRequestError(
				`Only a team project can have an execution limit policy: ${notTeamIds.join(', ')}`,
			);
		}
	}

	// The project check runs before the transaction, so a delete can land in between.
	// The policy is read under the settings lock, so only the project key can fail.
	private async notFoundIfProjectWasDeleted<T>(write: () => Promise<T>): Promise<T> {
		try {
			return await write();
		} catch (error) {
			if (isForeignKeyConstraintError(error)) {
				throw new NotFoundError('A project to give the policy to does not exist');
			}
			throw error;
		}
	}
}
