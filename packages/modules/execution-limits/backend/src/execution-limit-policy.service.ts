import type { OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, NotFoundError } from '@n8n/errors';
import { v7 as uuidv7 } from 'uuid';

import { rejectAboveInstanceLimit, toValidPolicyInput } from './execution-limit-policy-input';
import { ExecutionLimitPolicyRepository } from './execution-limit-policy.repository';
import { diffSharedPolicy, isSamePolicy, toPolicyValues } from './execution-limit-rules';
import { ExecutionLimitWriter } from './execution-limit.writer';
import type {
	ExecutionLimits,
	LimitPolicySaved,
	LimitWriteActor,
	Page,
	PageRequest,
	SharedPolicyInput,
	SharedPolicyRequest,
	SharedPolicyWithProjectCount,
} from './execution-limits.types';

/** Reads, makes, changes, duplicates and deletes the shared policies. */
@Service()
export class ExecutionLimitPolicyService {
	constructor(
		private readonly writer: ExecutionLimitWriter,
		private readonly policyRepository: ExecutionLimitPolicyRepository,
	) {}

	async listPolicies(page: PageRequest): Promise<Page<SharedPolicyWithProjectCount>> {
		return await this.policyRepository.findSharedPoliciesWithProjectCount(page, {});
	}

	async getPolicy(policyId: string): Promise<SharedPolicyWithProjectCount> {
		return await this.getPolicyOrFail(policyId, {});
	}

	/** The maximum cannot be above the instance limit. The name must be free. */
	async createPolicy(
		values: SharedPolicyRequest,
		actor: LimitWriteActor,
	): Promise<SharedPolicyWithProjectCount> {
		const validValues = toValidPolicyInput(values);

		return await this.writer.commit(actor, async (ctx, instance) => {
			const policy = await this.insertPolicy(validValues, instance, ctx);

			return {
				result: policy,
				changes: diffSharedPolicy(policy.id, null, toPolicyValues(policy)),
				report: savedReport('created', policy),
			};
		});
	}

	/**
	 * Changes the given values of a shared policy. A new period or maximum reaches every project
	 * of the policy. A rename is accepted when the maximum is already above the instance limit.
	 */
	async updatePolicy(
		policyId: string,
		changes: Partial<SharedPolicyRequest>,
		actor: LimitWriteActor,
	): Promise<SharedPolicyWithProjectCount> {
		return await this.writer.commit(actor, async (ctx, instance) => {
			const current = await this.getPolicyOrFail(policyId, ctx);
			const next = toValidPolicyInput({
				name: changes.name ?? current.name,
				description: changes.description === undefined ? current.description : changes.description,
				periodUnit: changes.periodUnit ?? current.periodUnit,
				maxExecutions:
					changes.maxExecutions === undefined ? current.maxExecutions : changes.maxExecutions,
			});

			if (next.name !== current.name) await this.rejectUsedName(next.name, ctx);
			rejectAboveInstanceLimit(next, instance, current);

			if (!isSamePolicy(current, next)) {
				await this.policyRepository.updateSharedPolicy(current.id, next, ctx);
			}

			const policy = {
				id: current.id,
				...next,
				projectCount: current.projectCount,
				scopes: current.scopes,
			};

			return {
				result: policy,
				changes: diffSharedPolicy(current.id, toPolicyValues(current), next),
				report: savedReport('updated', policy),
			};
		});
	}

	/**
	 * Makes a policy with the same description, period and maximum and a new name. It has no
	 * projects.
	 */
	async duplicatePolicy(
		policyId: string,
		name: string,
		actor: LimitWriteActor,
	): Promise<SharedPolicyWithProjectCount> {
		return await this.writer.commit(actor, async (ctx, instance) => {
			const { description, periodUnit, maxExecutions } = await this.getPolicyOrFail(policyId, ctx);
			const values = toValidPolicyInput({ name, description, periodUnit, maxExecutions });
			const policy = await this.insertPolicy(values, instance, ctx);

			return {
				result: policy,
				changes: diffSharedPolicy(policy.id, null, toPolicyValues(policy)),
				report: savedReport('duplicated', policy),
			};
		});
	}

	/** A policy that a project or a scope uses cannot be deleted, so no limit goes away silently. */
	async deletePolicy(policyId: string, actor: LimitWriteActor): Promise<void> {
		await this.writer.commit(actor, async (ctx) => {
			const policy = await this.getPolicyOrFail(policyId, ctx);
			await this.rejectUsedPolicy(policy.id, ctx);
			await this.policyRepository.deleteSharedPolicies([policy.id], ctx);

			return {
				result: undefined,
				changes: diffSharedPolicy(policy.id, toPolicyValues(policy), null),
				report: savedReport('deleted', policy),
			};
		});
	}

	private async insertPolicy(
		values: SharedPolicyInput,
		instance: ExecutionLimits | null,
		ctx: OperationContext,
	): Promise<SharedPolicyWithProjectCount> {
		await this.rejectUsedName(values.name, ctx);
		rejectAboveInstanceLimit(values, instance);

		const policy = { id: uuidv7(), ...values };
		await this.policyRepository.insertSharedPolicy(policy, ctx);

		return { ...policy, projectCount: 0, scopes: [] };
	}

	// Use the returned id: Postgres accepts a uuid in any case and returns it in lower case.
	private async getPolicyOrFail(
		policyId: string,
		ctx: OperationContext,
	): Promise<SharedPolicyWithProjectCount> {
		const policy = await this.policyRepository.findSharedPolicyWithProjectCount(policyId, ctx);
		if (!policy) throw new NotFoundError(`The execution limit policy ${policyId} does not exist`);

		return policy;
	}

	// Each write holds the write lock, so no other write can assign the policy after this.
	private async rejectUsedPolicy(policyId: string, ctx: OperationContext): Promise<void> {
		const { projects, scopes } = await this.policyRepository.countPolicyUses(policyId, ctx);
		if (projects === 0 && scopes === 0) return;

		throw new ConflictError(
			`The execution limit policy ${policyId} is used by ${projects} project(s) and ${scopes} scope(s). Remove it from them first.`,
		);
	}

	// Each write holds the write lock, so no other write can take the name after this.
	private async rejectUsedName(name: string, ctx: OperationContext): Promise<void> {
		if (await this.policyRepository.isPolicyNameUsed(name, ctx)) {
			throw new ConflictError(`An execution limit policy with the name "${name}" already exists`);
		}
	}
}

function savedReport(
	action: LimitPolicySaved['action'],
	{ id, periodUnit, maxExecutions, projectCount }: SharedPolicyWithProjectCount,
): LimitPolicySaved {
	return {
		kind: 'policySaved',
		action,
		policyScope: 'shared',
		policyId: id,
		periodUnit,
		maxExecutions,
		projectCount,
	};
}
