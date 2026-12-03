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
import {
	ExecutionLimitPolicyRepository,
	type PolicyAssignmentRow,
} from './execution-limit-policy.repository';
import {
	findDuplicateProjectIds,
	diffProjectLimits,
	findProjectLimitsAboveInstanceLimit,
	diffLimitSettings,
	findRemovedAssignments,
	isAboveInstanceLimit,
	isDefaultProjectLimitAboveInstanceLimit,
	isSamePolicy,
} from './execution-limit-rules';
import { ExecutionLimitSettingsStore } from './execution-limit-settings.store';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type { ExecutionUsage } from './execution-usage';
import { ExecutionUsageService } from './execution-usage.service';
import type {
	ApplicableLimits,
	AssignablePolicyScope,
	ExecutionLimitChange,
	ExecutionLimits,
	ProjectLimit,
	RecordedExecutionLimitChange,
	SharedPolicy,
	SharedPolicyInput,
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

// Policy writes add no audit row on purpose. A follow-up change adds their audit, once the
// audit table can hold policy changes.
function unaudited<T>(result: T): { result: T; changes: ExecutionLimitChange[] } {
	return { result, changes: [] };
}

function toValidLimits({ periodUnit, maxExecutions }: ExecutionLimits): ExecutionLimits {
	if (!executionLimitPeriodUnitSchema.safeParse(periodUnit).success) {
		throw new BadRequestError('The period of the policy is not valid');
	}
	if (!executionLimitMaxExecutionsSchema.nullable().safeParse(maxExecutions).success) {
		throw new BadRequestError('The maximum of the policy is out of range');
	}

	return { periodUnit, maxExecutions };
}

function toValidPolicyInput(values: SharedPolicyInput): SharedPolicyInput {
	const name = values.name.trim();
	if (name.length === 0 || name.length > POLICY_NAME_MAX_LENGTH) {
		throw new BadRequestError(
			`The policy name must have from 1 to ${POLICY_NAME_MAX_LENGTH} characters`,
		);
	}

	return { name, ...toValidLimits(values) };
}

/** Checks changed limits only, so stored limits stay valid after the instance limit is lowered. */
function rejectAboveInstanceLimit(
	next: ExecutionLimits,
	settings: ExecutionLimitSettings,
	current?: ExecutionLimits,
): void {
	if (current?.periodUnit === next.periodUnit && current.maxExecutions === next.maxExecutions) {
		return;
	}
	if (isAboveInstanceLimit(next, settings)) {
		throw new BadRequestError(
			`The policy allows ${next.maxExecutions} executions each ${next.periodUnit}. This is above the instance limit of ${settings.instanceMaxExecutions} each ${settings.periodUnit}`,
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
		private readonly usageService: ExecutionUsageService,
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
	 * The usage of the current period against the instance limit. Reads the database, so not
	 * for an execution start. The period unit comes from here only.
	 */
	async getInstanceUsage(): Promise<{ usage: ExecutionUsage; maxExecutions: number | null }> {
		const { periodUnit, instanceMaxExecutions } = await this.getSettings();
		const usage = await this.usageService.getUsage({
			scope: { type: 'instance' },
			period: periodUnit,
		});

		return { usage, maxExecutions: instanceMaxExecutions };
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
		values: SharedPolicyInput,
		updatedBy: string | null,
		loginId?: string,
	): Promise<SharedPolicy> {
		const validValues = toValidPolicyInput(values);

		return await this.commit(updatedBy, loginId, async (ctx, settings) => {
			return unaudited(await this.insertSharedPolicy(validValues, settings, ctx));
		});
	}

	/**
	 * Changes the given values of a named policy. A new period or maximum reaches every project
	 * of the policy. A rename is accepted when the maximum is already above the instance limit.
	 */
	async updatePolicy(
		policyId: string,
		changes: Partial<SharedPolicyInput>,
		updatedBy: string | null,
		loginId?: string,
	): Promise<SharedPolicy> {
		return await this.commit(updatedBy, loginId, async (ctx, settings) => {
			const current = await this.getSharedPolicyOrFail(policyId, ctx);
			const next = toValidPolicyInput({
				name: changes.name ?? current.name,
				periodUnit: changes.periodUnit ?? current.periodUnit,
				maxExecutions:
					changes.maxExecutions === undefined ? current.maxExecutions : changes.maxExecutions,
			});

			if (next.name !== current.name) await this.rejectUsedName(next.name, ctx);
			rejectAboveInstanceLimit(next, settings, current);

			if (!isSamePolicy(current, next)) {
				await this.policyRepository.updatePolicy(policyId, next, ctx);
			}

			return unaudited({ id: current.id, ...next });
		});
	}

	/** Makes a policy with the same period and maximum and a new name. It has no assignments. */
	async duplicatePolicy(
		policyId: string,
		name: string,
		updatedBy: string | null,
		loginId?: string,
	): Promise<SharedPolicy> {
		return await this.commit(updatedBy, loginId, async (ctx, settings) => {
			const { periodUnit, maxExecutions } = await this.getSharedPolicyOrFail(policyId, ctx);
			const values = toValidPolicyInput({ name, periodUnit, maxExecutions });

			return unaudited(await this.insertSharedPolicy(values, settings, ctx));
		});
	}

	/** The projects and the scopes of the policy then have no policy. */
	async deletePolicy(policyId: string, updatedBy: string | null, loginId?: string): Promise<void> {
		await this.commit(updatedBy, loginId, async (ctx) => {
			await this.getSharedPolicyOrFail(policyId, ctx);
			await this.policyRepository.deletePolicies([policyId], ctx);

			return unaudited(undefined);
		});
	}

	/**
	 * Gives the named policy to each team project. It replaces the policy that a project has,
	 * and deletes the project-specific limits of a project.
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
					const { id: storedId, ...policyValues } = await this.getSharedPolicyOrFail(policyId, ctx);
					const before = await this.policyRepository.findAssignmentsOfProjects(projectIds, ctx);
					await this.policyRepository.replaceAssignmentsOfProjects(storedId, projectIds, ctx);
					const after = projectIds.map((projectId) => ({
						projectId,
						policyId: storedId,
						...policyValues,
					}));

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
			const { id: storedId } = await this.getSharedPolicyOrFail(policyId, ctx);
			const before = await this.policyRepository.findAssignmentsOfProjects(projectIds, ctx);
			const after = before.filter((assignment) => assignment.policyId !== storedId);
			if (after.length === before.length) return unaudited(undefined);

			const projectsWithPolicy = before
				.filter((assignment) => assignment.policyId === storedId)
				.map((assignment) => assignment.projectId);
			await this.policyRepository.deleteAssignmentsOfPolicy(storedId, projectsWithPolicy, ctx);

			return await this.finishProjectPolicyChange(before, after, ctx);
		});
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
	): Promise<ExecutionLimits> {
		const validLimits = toValidLimits(limits);
		await this.rejectUnlessTeamProjects([projectId]);

		return await this.notFoundIfProjectWasDeleted(
			async () =>
				await this.commit(updatedBy, loginId, async (ctx, settings) => {
					const before = await this.policyRepository.findAssignmentsOfProjects([projectId], ctx);
					const current = before.find(({ name }) => name === null);
					rejectAboveInstanceLimit(validLimits, settings, current);

					const rowValues = { name: null, ...validLimits };
					const policyId = current?.policyId ?? uuidv7();
					if (!current) {
						await this.policyRepository.insertPolicy({ id: policyId, ...rowValues }, ctx);
					} else if (!isSamePolicy(current, rowValues)) {
						await this.policyRepository.updatePolicy(policyId, rowValues, ctx);
					}
					await this.policyRepository.replaceAssignmentsOfProjects(policyId, [projectId], ctx);

					const after = [{ projectId, policyId, ...rowValues }];
					await this.finishProjectPolicyChange(before, after, ctx);

					return unaudited(validLimits);
				}),
		);
	}

	/** Deletes the project-specific limits of a project. A shared policy of the project stays. */
	async removeProjectSpecificLimits(
		projectId: string,
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.commit(updatedBy, loginId, async (ctx) => {
			const before = await this.policyRepository.findAssignmentsOfProjects([projectId], ctx);
			const sharedAssignments = before.filter(({ name }) => name !== null);

			return await this.finishProjectPolicyChange(before, sharedAssignments, ctx);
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
			await this.getSharedPolicyOrFail(policyId, ctx);
			await this.policyRepository.replaceScopeAssignment(policyId, scope, ctx);

			return unaudited(undefined);
		});
	}

	async unassignPolicyFromScope(
		scope: AssignablePolicyScope,
		updatedBy: string | null,
		loginId?: string,
	): Promise<void> {
		await this.commit(updatedBy, loginId, async (ctx) => {
			await this.policyRepository.deleteScopeAssignment(scope, ctx);

			return unaudited(undefined);
		});
	}

	// A policy with no name has one assignment, so it is deleted when its project loses it.
	private async finishProjectPolicyChange(
		before: PolicyAssignmentRow[],
		after: PolicyAssignmentRow[],
		ctx: OperationContext,
	): Promise<{ result: undefined; changes: ExecutionLimitChange[] }> {
		const removedProjectSpecific = findRemovedAssignments(before, after).filter(
			({ name }) => name === null,
		);
		await this.policyRepository.deletePolicies(
			removedProjectSpecific.map(({ policyId }) => policyId),
			ctx,
		);

		return unaudited(undefined);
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

	private async insertSharedPolicy(
		values: SharedPolicyInput,
		settings: ExecutionLimitSettings,
		ctx: OperationContext,
	): Promise<SharedPolicy> {
		await this.rejectUsedName(values.name, ctx);
		rejectAboveInstanceLimit(values, settings);

		const policy = { id: uuidv7(), ...values };
		await this.policyRepository.insertPolicy(policy, ctx);

		return policy;
	}

	/**
	 * Project-specific limits are not a shared policy, so they cannot be changed or assigned
	 * here. Use the returned id: Postgres accepts a uuid in any case and returns lower case.
	 */
	private async getSharedPolicyOrFail(
		policyId: string,
		ctx: OperationContext,
	): Promise<SharedPolicy> {
		const policy = await this.policyRepository.findPolicy(policyId, ctx);
		if (!policy || policy.name === null) {
			throw new NotFoundError(`The execution limit policy ${policyId} does not exist`);
		}

		return { ...policy, name: policy.name };
	}

	// Each write holds the settings lock, so no other write can take the name after this.
	private async rejectUsedName(name: string, ctx: OperationContext): Promise<void> {
		if (await this.policyRepository.isPolicyNameUsed(name, ctx)) {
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
		for (const change of recorded) {
			this.eventService.emit('execution-limit-updated', change);
		}
		await this.snapshot.refreshAfterWrite();
	}
}
