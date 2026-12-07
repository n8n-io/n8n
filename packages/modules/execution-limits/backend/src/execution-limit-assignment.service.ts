import { isForeignKeyConstraintError, ProjectRepository, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import { rejectAboveInstanceLimit, toValidLimits } from './execution-limit-policy-input';
import { ExecutionLimitPolicyRepository } from './execution-limit-policy.repository';
import { ExecutionLimitWriter, policySavedReport, unaudited } from './execution-limit.writer';
import type {
	AssignablePolicyScope,
	ExecutionLimits,
	LimitPolicySaved,
	LimitWriteActor,
	Page,
	PageRequest,
	ProjectOfPolicy,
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
		actor: LimitWriteActor,
	): Promise<void> {
		const projectIds = [...new Set(requestedProjectIds)];
		await this.rejectUnlessTeamProjects(projectIds);

		await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.writer.commit(actor, async (ctx) => {
					const storedId = await this.getPolicyIdOrFail(policyId, ctx);
					await this.assignmentRepository.assignSharedPolicyToProjects(storedId, projectIds, ctx);

					return unaudited(undefined, {
						kind: 'assignmentsUpdated',
						action: 'assigned',
						target: 'projects',
						policyId: storedId,
						projectCount: projectIds.length,
					});
				}),
		);
	}

	async listProjectsOfPolicy(policyId: string, page: PageRequest): Promise<Page<ProjectOfPolicy>> {
		const storedId = await this.getPolicyIdOrFail(policyId, {});

		return await this.assignmentRepository.findProjectsOfPolicy(storedId, page, {});
	}

	/**
	 * Removes this shared policy only. Projects with a different policy keep it.
	 * Each id must be a team project, as for an assignment.
	 */
	async unassignPolicyFromProjects(
		policyId: string,
		requestedProjectIds: string[],
		actor: LimitWriteActor,
	): Promise<void> {
		const projectIds = [...new Set(requestedProjectIds)];
		if (projectIds.length === 0) return;
		await this.rejectUnlessTeamProjects(projectIds);

		await this.writer.commit(actor, async (ctx) => {
			const storedId = await this.getPolicyIdOrFail(policyId, ctx);
			await this.assignmentRepository.unassignSharedPolicyFromProjects(storedId, projectIds, ctx);

			return unaudited(undefined, {
				kind: 'assignmentsUpdated',
				action: 'unassigned',
				target: 'projects',
				policyId: storedId,
				projectCount: projectIds.length,
			});
		});
	}

	/**
	 * Sets the project-specific limits of a team project. They replace the shared policy that
	 * the project has. Changed limits cannot be above the instance limit.
	 */
	async setProjectSpecificLimits(
		projectId: string,
		limits: ExecutionLimits,
		actor: LimitWriteActor,
	): Promise<ExecutionLimits> {
		const validLimits = toValidLimits(limits);
		await this.rejectUnlessTeamProjects([projectId]);

		return await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.writer.commit(actor, async (ctx, settings) => {
					const current = await this.assignmentRepository.findProjectSpecificLimits(projectId, ctx);
					rejectAboveInstanceLimit(validLimits, settings, current);
					await this.assignmentRepository.setProjectSpecificLimits(projectId, validLimits, ctx);

					return unaudited(
						validLimits,
						ownLimitsReport(current ? 'updated' : 'created', validLimits),
					);
				}),
		);
	}

	/** Deletes the project-specific limits of a project. A shared policy of the project stays. */
	async removeProjectSpecificLimits(projectId: string, actor: LimitWriteActor): Promise<void> {
		await this.writer.commit(actor, async (ctx) => {
			const current = await this.assignmentRepository.findProjectSpecificLimits(projectId, ctx);
			if (!current) return unaudited(undefined);

			await this.assignmentRepository.removeProjectSpecificLimits([projectId], ctx);

			return unaudited(undefined, ownLimitsReport('deleted', current));
		});
	}

	/** New team projects then get this shared policy. Existing projects keep their policy. */
	async assignPolicyToScope(
		policyId: string,
		scope: AssignablePolicyScope,
		actor: LimitWriteActor,
	): Promise<void> {
		await this.writer.commit(actor, async (ctx) => {
			const storedId = await this.getPolicyIdOrFail(policyId, ctx);
			await this.assignmentRepository.replaceScopeAssignment(storedId, scope, ctx);

			return unaudited(undefined, {
				kind: 'assignmentsUpdated',
				action: 'assigned',
				target: scope,
				policyId: storedId,
				projectCount: null,
			});
		});
	}

	async unassignPolicyFromScope(
		scope: AssignablePolicyScope,
		actor: LimitWriteActor,
	): Promise<void> {
		await this.writer.commit(actor, async (ctx) => {
			const policyId = await this.assignmentRepository.findScopePolicyId(scope, ctx);
			if (policyId === null) return unaudited(undefined);

			await this.assignmentRepository.deleteScopeAssignment(scope, ctx);

			return unaudited(undefined, {
				kind: 'assignmentsUpdated',
				action: 'unassigned',
				target: scope,
				policyId,
				projectCount: null,
			});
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
		// deleted project can stay in the snapshot until the next reload.
		const rows = await this.assignmentRepository.findAssignmentsOfProjects([projectId], ctx);
		if (rows.length === 0) return async () => {};

		const { announce } = await this.writer.writeIn(
			ctx,
			{ userId: updatedBy, loginId },
			async (ctx) => {
				await this.assignmentRepository.removeProjectSpecificLimits([projectId], ctx);

				return { result: undefined, changes: [] };
			},
		);

		return announce;
	}

	async assignPolicyToNewProject(projectId: string): Promise<void> {
		if ((await this.assignmentRepository.findScopePolicyId('newProjects', {})) === null) return;

		await this.writer.commitAsSystem({ userId: null }, async (ctx) => {
			const policyId = await this.assignmentRepository.findScopePolicyId('newProjects', ctx);
			if (policyId !== null) {
				await this.assignmentRepository.assignSharedPolicyToProjects(policyId, [projectId], ctx);
			}

			return { result: undefined, changes: [] };
		});
	}

	// Use the returned id: Postgres accepts a uuid in any case and returns it in lower case.
	private async getPolicyIdOrFail(policyId: string, ctx: OperationContext): Promise<string> {
		const policy = await this.policyRepository.findSharedPolicy(policyId, ctx);
		if (!policy) throw new NotFoundError(`The execution limit policy ${policyId} does not exist`);

		return policy.id;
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

function ownLimitsReport(
	action: LimitPolicySaved['action'],
	{ periodUnit, maxExecutions }: ExecutionLimits,
): LimitPolicySaved {
	return policySavedReport(action, 'project', {
		policyId: null,
		periodUnit,
		maxExecutions,
		projectCount: action === 'deleted' ? 0 : 1,
	});
}
