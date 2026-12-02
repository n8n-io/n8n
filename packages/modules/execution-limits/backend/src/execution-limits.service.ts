import {
	executionLimitMaxExecutionsSchema,
	executionLimitPeriodUnitSchema,
	executionLimitSettingsSchema,
	type ExecutionLimitSettings,
} from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import {
	isForeignKeyConstraintError,
	ProjectRepository,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { v7 as uuidv7 } from 'uuid';

import { ExecutionLimitAuditRepository } from './execution-limit-audit.repository';
import { ExecutionLimitPolicyRepository } from './execution-limit-policy.repository';
import {
	findDuplicateProjectIds,
	diffProjectLimits,
	findProjectLimitsAboveInstanceLimit,
	diffLimitSettings,
	diffPolicy,
	diffProjectAssignments,
	diffScopeAssignments,
	findRemovedAssignments,
	isAboveInstanceLimit,
	isDefaultProjectLimitAboveInstanceLimit,
	projectAssignmentChange,
	scopeAssignmentChange,
} from './execution-limit-rules';
import { ExecutionLimitSettingsStore } from './execution-limit-settings.store';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type {
	ApplicableLimits,
	AssignablePolicyScope,
	ExecutionLimitChange,
	Policy,
	PolicyLimits,
	PolicyValues,
	ProjectLimit,
	ProjectPolicy,
	RecordedExecutionLimitChange,
} from './execution-limits.types';
import { ProjectExecutionLimitRepository } from './project-execution-limit.repository';

type LimitWrite<T> = (
	ctx: OperationContext,
	settings: ExecutionLimitSettings,
) => Promise<{ result: T; changes: ExecutionLimitChange[] }>;

function rejectIfAny(
	projectIds: string[],
	message: string,
	ErrorClass: typeof BadRequestError | typeof NotFoundError = BadRequestError,
): void {
	if (projectIds.length > 0) throw new ErrorClass(`${message}: ${projectIds.join(', ')}`);
}

const POLICY_NAME_MAX_LENGTH = 128;

type NamedPolicy = Policy & { name: string };

function toValidLimits({ periodUnit, maxExecutions }: PolicyLimits): PolicyLimits {
	if (!executionLimitPeriodUnitSchema.safeParse(periodUnit).success) {
		throw new BadRequestError('The period of the policy is not valid');
	}
	if (!executionLimitMaxExecutionsSchema.nullable().safeParse(maxExecutions).success) {
		throw new BadRequestError('The maximum of the policy is out of range');
	}

	return { periodUnit, maxExecutions };
}

function toValidPolicyValues(values: PolicyValues): PolicyValues {
	const name = values.name.trim();
	if (name.length === 0 || name.length > POLICY_NAME_MAX_LENGTH) {
		throw new BadRequestError(
			`The policy name must have from 1 to ${POLICY_NAME_MAX_LENGTH} characters`,
		);
	}

	return { name, ...toValidLimits(values) };
}

/** A maximum equal to the instance limit is allowed. A policy with no maximum is never above it. */
function rejectAboveInstanceLimit(
	{ maxExecutions }: PolicyLimits,
	{ instanceMaxExecutions }: ExecutionLimitSettings,
): void {
	if (isAboveInstanceLimit(maxExecutions, instanceMaxExecutions)) {
		throw new BadRequestError(
			`The maximum of the policy is above the instance limit of ${instanceMaxExecutions}`,
		);
	}
}

@Service()
export class ExecutionLimitsService {
	constructor(
		private readonly settingsStore: ExecutionLimitSettingsStore,
		private readonly projectLimitRepository: ProjectExecutionLimitRepository,
		private readonly policyRepository: ExecutionLimitPolicyRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly snapshot: ExecutionLimitsSnapshot,
		private readonly auditRepository: ExecutionLimitAuditRepository,
		private readonly eventService: EventService,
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
	 * Changes the given settings and keeps the others. A `null` maximum removes that limit.
	 * An instance limit below a project limit is accepted. The project limit stays as it is.
	 * The default limit for new projects cannot be above the instance limit.
	 */
	async updateSettings(
		changes: Partial<ExecutionLimitSettings>,
		updatedBy: string | null,
		loginId?: string,
	): Promise<ExecutionLimitSettings> {
		return await this.commit(updatedBy, loginId, async (ctx, current) => {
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

	/** The limits of the given projects, or of all projects. A project with no limit is left out. */
	async getProjectLimits(projectIds?: string[]): Promise<ProjectLimit[]> {
		return projectIds
			? await this.projectLimitRepository.findByProjectIds(projectIds, {})
			: await this.projectLimitRepository.findAll({});
	}

	/** Sets the limit of one or many projects. One limit that is not valid rejects all of them. */
	async setProjectLimits(
		limits: ProjectLimit[],
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		const projectIds = limits.map(({ projectId }) => projectId);
		rejectIfAny(findDuplicateProjectIds(limits), 'A project can have only one execution limit');
		rejectIfAny(
			limits
				.filter(
					({ maxExecutions }) =>
						!executionLimitMaxExecutionsSchema.safeParse(maxExecutions).success,
				)
				.map(({ projectId }) => projectId),
			'The execution limit of these projects is out of range',
		);
		const existing = new Set(
			(await this.projectRepository.findTypesByIds(projectIds)).map(({ id }) => id),
		);
		rejectIfAny(
			projectIds.filter((id) => !existing.has(id)),
			'These projects do not exist',
			NotFoundError,
		);

		try {
			await this.commit(updatedBy, loginId, async (ctx, { instanceMaxExecutions }) => {
				rejectIfAny(
					findProjectLimitsAboveInstanceLimit(limits, instanceMaxExecutions),
					`The execution limit of these projects is above the instance limit of ${instanceMaxExecutions}`,
				);

				const before = await this.projectLimitRepository.findByProjectIds(projectIds, ctx);
				await this.projectLimitRepository.upsertMany(limits, ctx);

				return {
					result: undefined,
					changes: diffProjectLimits(before, limits),
				};
			});
		} catch (error) {
			// A project that was deleted after the check above.
			if (isForeignKeyConstraintError(error)) {
				throw new NotFoundError('A project to limit does not exist');
			}
			throw error;
		}
	}

	async applyDefaultLimitToNewProject(projectId: string): Promise<void> {
		if ((await this.settingsStore.read({})).defaultProjectMaxExecutions === null) return;

		await this.commit(null, undefined, async (ctx, { defaultProjectMaxExecutions }) => {
			if (defaultProjectMaxExecutions === null) return { result: undefined, changes: [] };

			const limits = [{ projectId, maxExecutions: defaultProjectMaxExecutions }];
			const before = await this.projectLimitRepository.findByProjectIds([projectId], ctx);
			await this.projectLimitRepository.upsertMany(limits, ctx);

			return { result: undefined, changes: diffProjectLimits(before, limits) };
		});
	}

	/** Removes the limit of the given projects. A project with no limit is ignored. */
	async removeProjectLimits(
		projectIds: string[],
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.commit(updatedBy, loginId, this.deleteLimitsOf(projectIds));
	}

	async removeLimitOfDeletedProject(
		projectId: string,
		updatedBy: string | null,
		loginId: string | undefined,
		ctx: OperationContext,
	): Promise<() => Promise<void>> {
		const { recorded } = await this.recordIn(
			ctx,
			updatedBy,
			loginId,
			this.deleteLimitsOf([projectId]),
		);

		return async () => await this.announce(recorded);
	}

	private deleteLimitsOf(projectIds: string[]): LimitWrite<undefined> {
		return async (ctx) => {
			const before = await this.projectLimitRepository.findByProjectIds(projectIds, ctx);
			await this.projectLimitRepository.deleteByProjectIds(projectIds, ctx);

			return { result: undefined, changes: diffProjectLimits(before, []) };
		};
	}

	/** The maximum cannot be above the instance limit. The name must be free. */
	async createPolicy(
		values: PolicyValues,
		updatedBy: string | null,
		loginId?: string,
	): Promise<Policy> {
		const valid = toValidPolicyValues(values);

		return await this.commit(updatedBy, loginId, async (ctx, settings) => {
			const policy = await this.insertNamedPolicy(valid, settings, ctx);

			return { result: policy, changes: diffPolicy(policy.id, null, policy) };
		});
	}

	/**
	 * Changes the given values of a named policy. A new period or maximum reaches every project
	 * of the policy. A rename is accepted when the maximum is already above the instance limit.
	 */
	async updatePolicy(
		policyId: string,
		changes: Partial<PolicyValues>,
		updatedBy: string | null,
		loginId?: string,
	): Promise<Policy> {
		return await this.commit(updatedBy, loginId, async (ctx, settings) => {
			const current = await this.getNamedPolicyOrFail(policyId, ctx);
			const next = toValidPolicyValues({
				name: changes.name ?? current.name,
				periodUnit: changes.periodUnit ?? current.periodUnit,
				maxExecutions:
					changes.maxExecutions === undefined ? current.maxExecutions : changes.maxExecutions,
			});

			if (next.name !== current.name) await this.rejectUsedName(next.name, ctx);
			if (next.maxExecutions !== current.maxExecutions) {
				rejectAboveInstanceLimit(next, settings);
			}

			const recorded = diffPolicy(policyId, current, next);
			if (recorded.length > 0) await this.policyRepository.updatePolicy(policyId, next, ctx);

			return { result: { id: policyId, ...next }, changes: recorded };
		});
	}

	/** Makes a policy with the same period and maximum and a new name. It has no assignments. */
	async duplicatePolicy(
		policyId: string,
		name: string,
		updatedBy: string | null,
		loginId?: string,
	): Promise<Policy> {
		return await this.commit(updatedBy, loginId, async (ctx, settings) => {
			const { periodUnit, maxExecutions } = await this.getNamedPolicyOrFail(policyId, ctx);
			const policy = await this.insertNamedPolicy(
				toValidPolicyValues({ name, periodUnit, maxExecutions }),
				settings,
				ctx,
			);

			return { result: policy, changes: diffPolicy(policy.id, null, policy) };
		});
	}

	/** The projects and the scopes of the policy then have no policy. */
	async deletePolicy(policyId: string, updatedBy: string | null, loginId?: string): Promise<void> {
		await this.commit(updatedBy, loginId, async (ctx) => {
			const current = await this.getNamedPolicyOrFail(policyId, ctx);
			const projectIds = await this.policyRepository.findProjectIdsOfPolicy(policyId, ctx);
			const scopes = await this.policyRepository.findScopesOfPolicy(policyId, ctx);
			await this.policyRepository.deletePolicies([policyId], ctx);

			return {
				result: undefined,
				changes: [
					...projectIds.map((id) => projectAssignmentChange(id, policyId, 'removed')),
					...scopes.map((scope) => scopeAssignmentChange(scope, policyId, 'removed')),
					...diffPolicy(policyId, current, null),
				],
			};
		});
	}

	/**
	 * Gives the named policy to each team project. It replaces the policy that a project has,
	 * and deletes the own limits of a project.
	 */
	async assignPolicyToProjects(
		policyId: string,
		requestedProjectIds: string[],
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		const projectIds = [...new Set(requestedProjectIds)];
		await this.rejectUnlessTeamProjects(projectIds);

		await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.commit(updatedBy, loginId, async (ctx) => {
					const { id, ...values } = await this.getNamedPolicyOrFail(policyId, ctx);
					const before = await this.policyRepository.findProjectPolicies(ctx, projectIds);
					await this.policyRepository.replacePoliciesOfProjects(policyId, projectIds, ctx);
					const after = projectIds.map((projectId) => ({ projectId, policyId: id, ...values }));

					return await this.finishProjectPolicyChange(before, after, ctx);
				}),
		);
	}

	/** Removes this named policy only. Projects with a different policy keep it. */
	async unassignPolicyFromProjects(
		policyId: string,
		projectIds: string[],
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		if (projectIds.length === 0) return;

		await this.commit(updatedBy, loginId, async (ctx) => {
			const { id } = await this.getNamedPolicyOrFail(policyId, ctx);
			const before = await this.policyRepository.findProjectPolicies(ctx, projectIds);
			const after = before.filter((assignment) => assignment.policyId !== id);
			if (after.length === before.length) return { result: undefined, changes: [] };

			const holders = before.filter((a) => a.policyId === id).map((a) => a.projectId);
			await this.policyRepository.deletePolicyFromProjects(id, holders, ctx);

			return await this.finishProjectPolicyChange(before, after, ctx);
		});
	}

	/**
	 * Sets the own limits of a team project, with no named policy. It replaces the named policy
	 * that the project has. The maximum cannot be above the instance limit.
	 */
	async setOwnProjectLimits(
		projectId: string,
		limits: PolicyLimits,
		updatedBy: string | null,
		loginId?: string,
	): Promise<Policy> {
		const valid = toValidLimits(limits);
		await this.rejectUnlessTeamProjects([projectId]);

		return await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.commit(updatedBy, loginId, async (ctx, settings) => {
					rejectAboveInstanceLimit(valid, settings);
					const before = await this.policyRepository.findProjectPolicies(ctx, [projectId]);
					const own = before.find(({ name }) => name === null);
					const content = { name: null, ...valid };
					const policy: Policy = { id: own?.policyId ?? uuidv7(), ...content };
					const policyChanges = diffPolicy(policy.id, own ?? null, policy);

					if (own) {
						if (policyChanges.length > 0) {
							await this.policyRepository.updatePolicy(policy.id, content, ctx);
						}
					} else {
						await this.policyRepository.insertPolicy(policy, ctx);
					}
					if (!own || before.length > 1) {
						await this.policyRepository.replacePoliciesOfProjects(policy.id, [projectId], ctx);
					}

					const after = [{ projectId, policyId: policy.id, ...content }];
					const { changes } = await this.finishProjectPolicyChange(before, after, ctx);

					return {
						result: policy,
						changes: [...policyChanges, ...changes],
					};
				}),
		);
	}

	/** Deletes the own limits of a project. A named policy of the project stays. */
	async removeOwnProjectLimits(
		projectId: string,
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.commit(updatedBy, loginId, async (ctx) => {
			const before = await this.policyRepository.findProjectPolicies(ctx, [projectId]);
			const named = before.filter(({ name }) => name !== null);

			return await this.finishProjectPolicyChange(before, named, ctx);
		});
	}

	/** New team projects then get this named policy. Existing projects keep their policy. */
	async assignPolicyToScope(
		policyId: string,
		scope: AssignablePolicyScope,
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.commit(updatedBy, loginId, async (ctx) => {
			await this.getNamedPolicyOrFail(policyId, ctx);
			const before = await this.policyRepository.findPolicyIdsOfScope(scope, ctx);
			await this.policyRepository.replaceScopePolicy(policyId, scope, ctx);

			return { result: undefined, changes: diffScopeAssignments(scope, before, [policyId]) };
		});
	}

	async unassignPolicyFromScope(
		scope: AssignablePolicyScope,
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.commit(updatedBy, loginId, async (ctx) => {
			const before = await this.policyRepository.findPolicyIdsOfScope(scope, ctx);
			await this.policyRepository.deleteScopePolicy(scope, ctx);

			return { result: undefined, changes: diffScopeAssignments(scope, before, []) };
		});
	}

	// An own policy has one assignment, so it is deleted when its project loses it.
	private async finishProjectPolicyChange(
		before: ProjectPolicy[],
		after: ProjectPolicy[],
		ctx: OperationContext,
	): Promise<{ result: undefined; changes: ExecutionLimitChange[] }> {
		const removedOwnPolicies = findRemovedAssignments(before, after).filter(
			({ name }) => name === null,
		);
		await this.policyRepository.deletePolicies(
			removedOwnPolicies.map(({ policyId }) => policyId),
			ctx,
		);

		return {
			result: undefined,
			changes: [
				...diffProjectAssignments(before, after),
				...removedOwnPolicies.flatMap((own) => diffPolicy(own.policyId, own, null)),
			],
		};
	}

	private async rejectUnlessTeamProjects(projectIds: string[]): Promise<void> {
		const projects = await this.projectRepository.findTypesByIds(projectIds);
		const existing = new Set(projects.map(({ id }) => id));
		const missing = projectIds.filter((id) => !existing.has(id));
		if (missing.length > 0) {
			throw new NotFoundError(`These projects do not exist: ${missing.join(', ')}`);
		}
		const notTeam = projects.filter(({ type }) => type !== 'team').map(({ id }) => id);
		if (notTeam.length > 0) {
			throw new BadRequestError(
				`Only a team project can have an execution limit policy: ${notTeam.join(', ')}`,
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

	private async insertNamedPolicy(
		values: PolicyValues,
		settings: ExecutionLimitSettings,
		ctx: OperationContext,
	): Promise<NamedPolicy> {
		await this.rejectUsedName(values.name, ctx);
		rejectAboveInstanceLimit(values, settings);

		const policy = { id: uuidv7(), ...values };
		await this.policyRepository.insertPolicy(policy, ctx);

		return policy;
	}

	/** Own limits are not a named policy, so they cannot be changed or assigned here. */
	private async getNamedPolicyOrFail(
		policyId: string,
		ctx: OperationContext,
	): Promise<NamedPolicy> {
		const policy = await this.policyRepository.findPolicy(policyId, ctx);
		if (!policy || policy.name === null) {
			throw new NotFoundError(`The execution limit policy ${policyId} does not exist`);
		}

		return { ...policy, name: policy.name };
	}

	// Each write holds the settings lock, so no other write can take the name after this.
	private async rejectUsedName(name: string, ctx: OperationContext): Promise<void> {
		if (await this.policyRepository.findPolicyByName(name, ctx)) {
			throw new ConflictError(`An execution limit policy with the name "${name}" already exists`);
		}
	}

	private async commit<T>(
		updatedBy: string | null,
		loginId: string | undefined,
		write: LimitWrite<T>,
	): Promise<T> {
		const { result, recorded } = await this.transactionRunner.run(
			{},
			async (ctx) => await this.recordIn(ctx, updatedBy, loginId, write),
		);
		await this.announce(recorded);

		return result;
	}

	private async recordIn<T>(
		ctx: OperationContext,
		updatedBy: string | null,
		loginId: string | undefined,
		write: LimitWrite<T>,
	): Promise<{ result: T; recorded: RecordedExecutionLimitChange[] }> {
		const settings = await this.settingsStore.lockAndRead(ctx);
		const { result, changes } = await write(ctx, settings);
		const recorded: RecordedExecutionLimitChange[] = changes.map((change) => ({
			...change,
			updatedBy,
			loginId,
		}));
		await this.auditRepository.append(recorded, ctx);

		return { result, recorded };
	}

	/** Every write ends here after its transaction commits, so the limits in memory reload. */
	private async announce(recorded: RecordedExecutionLimitChange[]): Promise<void> {
		if (recorded.length === 0) return;

		for (const change of recorded) {
			this.eventService.emit('execution-limit-updated', change);
		}
		await this.snapshot.refreshAfterWrite();
	}
}
