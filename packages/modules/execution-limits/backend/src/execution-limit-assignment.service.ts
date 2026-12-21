import type { PutProjectExecutionLimitDto, ResolvedProjectLimit } from '@n8n/api-types';
import { isForeignKeyConstraintError, ProjectRepository, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import {
	ExecutionLimitAssignmentRepository,
	type PolicyAssignmentRow,
} from './execution-limit-assignment.repository';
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
	ExecutionLimitAuditEntry,
	ExecutionLimits,
	LimitPolicySaved,
	LimitWriteActor,
	LimitWriteReport,
	Page,
	PageRequest,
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
		actor: LimitWriteActor,
	): Promise<SharedPolicy> {
		const projectIds = [...new Set(requestedProjectIds)];
		await this.rejectUnlessTeamProjects(projectIds);

		return await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.writer.commit(actor, async (ctx) => {
					const policy = await this.getPolicyOrFail(policyId, ctx);
					const { result: replaced, changes } = await this.auditProjects(
						projectIds,
						ctx,
						async () =>
							await this.assignmentRepository.assignSharedPolicyToProjects(
								policy.id,
								projectIds,
								ctx,
							),
					);

					return {
						result: policy,
						changes,
						report: [
							{
								kind: 'assignmentsUpdated',
								action: 'assigned',
								target: 'projects',
								policyId: policy.id,
								projectCount: projectIds.length,
							},
							...replacedSourceReports(replaced),
						],
					};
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
		actor: LimitWriteActor,
	): Promise<void> {
		const projectIds = [...new Set(requestedProjectIds)];
		if (projectIds.length === 0) return;
		await this.rejectUnlessTeamProjects(projectIds);

		await this.writer.commit(actor, async (ctx) => {
			const { id: storedId } = await this.getPolicyOrFail(policyId, ctx);
			const { changes } = await this.auditProjects(projectIds, ctx, async () => {
				await this.assignmentRepository.unassignSharedPolicyFromProjects(storedId, projectIds, ctx);
			});

			return {
				result: undefined,
				changes,
				report: {
					kind: 'assignmentsUpdated',
					action: 'unassigned',
					target: 'projects',
					policyId: storedId,
					projectCount: projectIds.length,
				},
			};
		});
	}

	/** Gives a team project a shared policy or project-specific limits, replacing what it had. */
	async setProjectLimit(
		projectId: string,
		write: PutProjectExecutionLimitDto,
		actor: LimitWriteActor,
	): Promise<ResolvedProjectLimit> {
		if (write.source === 'project') {
			return await this.setProjectSpecificLimits(projectId, write, actor);
		}

		const { id, name, periodUnit, maxExecutions } = await this.assignPolicyToProjects(
			write.policyId,
			[projectId],
			actor,
		);
		return { periodUnit, maxExecutions, policy: { id, name } };
	}

	/**
	 * Sets the project-specific limits of a team project. They replace the shared policy that
	 * the project has. Changed limits cannot be above the instance limit.
	 */
	async setProjectSpecificLimits(
		projectId: string,
		limits: ExecutionLimits,
		actor: LimitWriteActor,
	): Promise<ResolvedProjectLimit> {
		const validLimits = toValidLimits(limits);
		await this.rejectUnlessTeamProjects([projectId]);

		return await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.writer.commit(actor, async (ctx, instance) => {
					const current = await this.assignmentRepository.findProjectSpecificLimits(projectId, ctx);
					rejectAboveInstanceLimit(validLimits, instance, current);
					const {
						result: policyId,
						before,
						changes,
					} = await this.auditProjects(
						[projectId],
						ctx,
						async () =>
							await this.assignmentRepository.setProjectSpecificLimits(projectId, validLimits, ctx),
					);

					return {
						result: { ...validLimits, policy: { id: policyId, name: null } },
						changes,
						report: [
							ownLimitsReport(current ? 'updated' : 'created', validLimits),
							...replacedSourceReports(before.filter(({ name }) => name !== null)),
						],
					};
				}),
		);
	}

	/**
	 * The limit of a project, read from the database. A personal project takes the
	 * `personalProjects` scope policy. A team project takes its stricter policy. `null` means
	 * no limit. An unknown project is not found.
	 */
	async getProjectLimits(projectId: string): Promise<ResolvedProjectLimit | null> {
		const [project] = await this.projectRepository.findTypesByIds([projectId]);
		if (!project) throw new NotFoundError(`These projects do not exist: ${projectId}`);

		if (project.type === 'personal') {
			const row = await this.assignmentRepository.findScopePolicy('personalProjects', {});
			return row ? toProjectLimits(row) : null;
		}

		const [limits] = await this.findLimitsOfProjects([projectId]);
		return limits;
	}

	/**
	 * The limit of each project, in the order of `projectIds`, from the same rule as the limit
	 * check. `null` means that the project has no limit. Does not check the project type.
	 */
	async findLimitsOfProjects(projectIds: string[]): Promise<Array<ResolvedProjectLimit | null>> {
		const rows = await this.assignmentRepository.findAssignmentsOfProjects(projectIds, {});
		const { byProject } = resolveProjectPolicies(rows);

		return projectIds.map((projectId) => {
			const row = byProject.get(projectId);
			return row ? toProjectLimits(row) : null;
		});
	}

	/** Removes the shared policy or the project-specific limits of a team project. */
	async removeProjectLimits(projectId: string, actor: LimitWriteActor): Promise<void> {
		await this.rejectUnlessTeamProjects([projectId]);
		// A project with no limit skips the write lock and the reload of every process.
		// A write that races this read is safe: the last write wins.
		const rows = await this.assignmentRepository.findAssignmentsOfProjects([projectId], {});
		if (rows.length === 0) return;

		await this.writer.commit(actor, async (ctx) => {
			const { before, changes } = await this.auditProjects([projectId], ctx, async () => {
				await this.assignmentRepository.removeAllAssignmentsOfProject(projectId, ctx);
			});

			return { result: undefined, changes, report: removedLimitsReport(before) };
		});
	}

	/**
	 * `newProjects`: new team projects get this policy, and existing projects keep theirs.
	 * `personalProjects`: every personal project takes this policy, at the next reload.
	 */
	async assignPolicyToScope(
		policyId: string,
		scope: AssignablePolicyScope,
		actor: LimitWriteActor,
	): Promise<SharedPolicy> {
		return await this.writer.commit(actor, async (ctx) => {
			const policy = await this.assignmentRepository.findPolicyRef(policyId, ctx);
			if (!policy) throw new NotFoundError(`The execution limit policy ${policyId} does not exist`);
			if (policy.name === null) {
				throw new BadRequestError(
					`The execution limit policy ${policyId} holds the limits of one project. Give the scope a named policy.`,
				);
			}
			const { changes } = await this.auditScope(scope, ctx, async () => {
				await this.assignmentRepository.replaceScopeAssignment(policy.id, scope, ctx);
			});

			return {
				result: {
					id: policy.id,
					name: policy.name,
					description: policy.description,
					periodUnit: policy.periodUnit,
					maxExecutions: policy.maxExecutions,
				},
				changes,
				report: {
					kind: 'assignmentsUpdated',
					action: 'assigned',
					target: scope,
					policyId: policy.id,
					projectCount: null,
				},
			};
		});
	}

	async getScopePolicy(scope: AssignablePolicyScope): Promise<SharedPolicy | null> {
		const policy = await this.assignmentRepository.findScopePolicy(scope, {});
		if (!policy?.name) return null;

		const { policyId, name, description, periodUnit, maxExecutions } = policy;

		return { id: policyId, name, description, periodUnit, maxExecutions };
	}

	async unassignPolicyFromScope(
		scope: AssignablePolicyScope,
		actor: LimitWriteActor,
	): Promise<void> {
		await this.writer.commit(actor, async (ctx) => {
			const policyId = await this.assignmentRepository.findScopePolicyId(scope, ctx);
			if (policyId === null) return { result: undefined, changes: [] };

			const { changes } = await this.auditScope(scope, ctx, async () => {
				await this.assignmentRepository.deleteScopeAssignment(scope, ctx);
			});

			return {
				result: undefined,
				changes,
				report: {
					kind: 'assignmentsUpdated',
					action: 'unassigned',
					target: scope,
					policyId,
					projectCount: null,
				},
			};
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
		// Most projects have no policy, so their delete does not take the write lock. A
		// concurrent policy write can leave an unassigned project-specific policy, and the
		// deleted project can stay in the snapshot until the next reload.
		const rows = await this.assignmentRepository.findAssignmentsOfProjects([projectId], ctx);
		if (rows.length === 0) return async () => {};

		const { announce } = await this.writer.writeIn(
			ctx,
			{ userId: updatedBy, loginId },
			async (ctx) => {
				const assigned = await this.assignmentRepository.findAssignmentsOfProjects(
					[projectId],
					ctx,
				);
				await this.assignmentRepository.removeProjectSpecificLimits([projectId], ctx);

				// The shared assignments still exist here, and the delete of the project removes them next.
				return { result: undefined, changes: diffProjectAssignments(assigned, []) };
			},
		);

		return announce;
	}

	async assignPolicyToNewProject(projectId: string): Promise<void> {
		if ((await this.assignmentRepository.findScopePolicyId('newProjects', {})) === null) return;

		await this.writer.commitAsSystem({ userId: null }, async (ctx) => {
			const policyId = await this.assignmentRepository.findScopePolicyId('newProjects', ctx);
			if (policyId === null) return { result: undefined, changes: [] };

			const { changes } = await this.auditProjects([projectId], ctx, async () => {
				await this.assignmentRepository.assignSharedPolicyToProjects(policyId, [projectId], ctx);
			});

			return { result: undefined, changes };
		});
	}

	// Each write holds the write lock, so no other write changes the assignments in between.
	private async auditProjects<T>(
		projectIds: string[],
		ctx: OperationContext,
		write: () => Promise<T>,
	): Promise<{
		result: T;
		before: PolicyAssignmentRow[];
		changes: ExecutionLimitAuditEntry[];
	}> {
		const before = await this.assignmentRepository.findAssignmentsOfProjects(projectIds, ctx);
		const result = await write();
		const after = await this.assignmentRepository.findAssignmentsOfProjects(projectIds, ctx);

		return { result, before, changes: diffProjectAssignments(before, after) };
	}

	private async auditScope<T>(
		scope: AssignablePolicyScope,
		ctx: OperationContext,
		write: () => Promise<T>,
	): Promise<{ result: T; changes: ExecutionLimitAuditEntry[] }> {
		const before = await this.assignmentRepository.findScopePolicy(scope, ctx);
		const result = await write();
		const after = await this.assignmentRepository.findScopePolicy(scope, ctx);

		return { result, changes: diffScopeAssignment(scope, before, after) };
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
				`Only a team project can have its own execution limit policy: ${notTeamIds.join(', ')}`,
			);
		}
	}

	// The project check runs before the transaction, so a delete can land in between.
	// The policy is read under the write lock, so only the project key can fail.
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
	return {
		kind: 'policySaved',
		action,
		policyScope: 'project',
		policyId: null,
		periodUnit,
		maxExecutions,
		projectCount: action === 'deleted' ? 0 : 1,
	};
}

/** One report for each source that an assignment replaced, so the data does not show it as active. */
function replacedSourceReports(rows: PolicyAssignmentRow[]): LimitWriteReport[] {
	const reports: LimitWriteReport[] = [];
	const sharedCounts = new Map<string, number>();
	for (const row of rows) {
		if (row.name === null) {
			reports.push(ownLimitsReport('deleted', row));
		} else {
			sharedCounts.set(row.policyId, (sharedCounts.get(row.policyId) ?? 0) + 1);
		}
	}
	for (const [policyId, projectCount] of sharedCounts) {
		reports.push({
			kind: 'assignmentsUpdated',
			action: 'unassigned',
			target: 'projects',
			policyId,
			projectCount,
		});
	}

	return reports;
}

function removedLimitsReport(rows: PolicyAssignmentRow[]): LimitWriteReport | undefined {
	const own = rows.find(({ name }) => name === null);
	if (own) return ownLimitsReport('deleted', own);

	const shared = rows[0];
	if (!shared) return undefined;

	return {
		kind: 'assignmentsUpdated',
		action: 'unassigned',
		target: 'projects',
		policyId: shared.policyId,
		projectCount: 1,
	};
}
