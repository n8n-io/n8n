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
	diffNewProjectsPolicy,
	diffPolicy,
	diffProjectPolicies,
	isDefaultProjectLimitAboveInstanceLimit,
	resolveProjectPolicies,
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
	if (
		maxExecutions !== null &&
		!executionLimitMaxExecutionsSchema.safeParse(maxExecutions).success
	) {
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
	if (
		instanceMaxExecutions !== null &&
		maxExecutions !== null &&
		maxExecutions > instanceMaxExecutions
	) {
		throw new BadRequestError(
			`The maximum of the policy is above the instance limit of ${instanceMaxExecutions}`,
		);
	}
}

/** The audit rows for the own policies in `before` that a write deletes. */
function ownPolicyRemovals(before: ReadonlyMap<string, ProjectPolicy>): ExecutionLimitChange[] {
	return [...before.values()]
		.filter(({ name }) => name === null)
		.flatMap((own) => diffPolicy(own.policyId, own, null));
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
			await this.policyRepository.deletePolicies([policyId], ctx);

			return { result: undefined, changes: diffPolicy(policyId, current, null) };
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

		await this.mapDeletedProject(
			async () =>
				await this.commit(updatedBy, loginId, async (ctx) => {
					await this.getNamedPolicyOrFail(policyId, ctx);
					const before = await this.findPolicyOfProjects(projectIds, ctx);
					await this.policyRepository.replacePoliciesOfProjects(policyId, projectIds, ctx);
					await this.deleteOwnPolicies(before, ctx);

					return {
						result: undefined,
						changes: [
							...diffProjectPolicies(projectIds, before, policyId),
							...ownPolicyRemovals(before),
						],
					};
				}),
		);
	}

	/** Removes the policy or the own limits of the given projects. A project with none is ignored. */
	async unassignPolicyFromProjects(
		projectIds: string[],
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.commit(updatedBy, loginId, this.removePoliciesOf(projectIds));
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

		return await this.mapDeletedProject(
			async () =>
				await this.commit(updatedBy, loginId, async (ctx, settings) => {
					rejectAboveInstanceLimit(valid, settings);
					const before = await this.findPolicyOfProjects([projectId], ctx);
					const current = before.get(projectId);

					if (current?.name === null) {
						const next = { name: null, ...valid };
						await this.policyRepository.updatePolicy(current.policyId, next, ctx);

						return {
							result: { id: current.policyId, ...next },
							changes: diffPolicy(current.policyId, current, next),
						};
					}

					const policy: Policy = { id: uuidv7(), name: null, ...valid };
					await this.policyRepository.insertPolicy(policy, ctx);
					await this.policyRepository.replacePoliciesOfProjects(policy.id, [projectId], ctx);

					return {
						result: policy,
						changes: [
							...diffPolicy(policy.id, null, policy),
							...diffProjectPolicies([projectId], before, policy.id),
						],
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
			const before = await this.findPolicyOfProjects([projectId], ctx);
			if (before.get(projectId)?.name !== null) return { result: undefined, changes: [] };

			await this.deleteOwnPolicies(before, ctx);

			return {
				result: undefined,
				changes: [...diffProjectPolicies([projectId], before, null), ...ownPolicyRemovals(before)],
			};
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
			const oldPolicyId = await this.policyRepository.findScopePolicyId(scope, ctx);
			await this.policyRepository.replaceScopePolicy(policyId, scope, ctx);

			return { result: undefined, changes: diffNewProjectsPolicy(oldPolicyId, policyId) };
		});
	}

	async unassignPolicyFromScope(
		scope: AssignablePolicyScope,
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.commit(updatedBy, loginId, async (ctx) => {
			const oldPolicyId = await this.policyRepository.findScopePolicyId(scope, ctx);
			await this.policyRepository.deleteScopePolicy(scope, ctx);

			return { result: undefined, changes: diffNewProjectsPolicy(oldPolicyId, null) };
		});
	}

	private removePoliciesOf(projectIds: string[]): LimitWrite<undefined> {
		return async (ctx) => {
			const before = await this.findPolicyOfProjects(projectIds, ctx);
			await this.policyRepository.deletePoliciesOfProjects(projectIds, ctx);
			await this.deleteOwnPolicies(before, ctx);

			return {
				result: undefined,
				changes: [...diffProjectPolicies(projectIds, before, null), ...ownPolicyRemovals(before)],
			};
		};
	}

	private async findPolicyOfProjects(projectIds: string[], ctx: OperationContext) {
		const rows = await this.policyRepository.findProjectPolicies(ctx, projectIds);

		return resolveProjectPolicies(rows).byProject;
	}

	// An own policy has one assignment, so it is deleted when its project loses it.
	private async deleteOwnPolicies(
		before: ReadonlyMap<string, ProjectPolicy>,
		ctx: OperationContext,
	): Promise<void> {
		const ownPolicyIds = [...before.values()]
			.filter(({ name }) => name === null)
			.map(({ policyId }) => policyId);
		await this.policyRepository.deletePolicies(ownPolicyIds, ctx);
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

	// A project can be deleted after the check above.
	private async mapDeletedProject<T>(write: () => Promise<T>): Promise<T> {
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
