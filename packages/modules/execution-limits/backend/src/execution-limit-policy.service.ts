import type { ExecutionLimitSettings } from '@n8n/api-types';
import type { OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, NotFoundError } from '@n8n/errors';
import { v7 as uuidv7 } from 'uuid';

import { rejectAboveInstanceLimit, toValidPolicyInput } from './execution-limit-policy-input';
import { ExecutionLimitPolicyRepository } from './execution-limit-policy.repository';
import { isSamePolicy } from './execution-limit-rules';
import { ExecutionLimitWriter, unaudited } from './execution-limit.writer';
import type { SharedPolicy, SharedPolicyInput } from './execution-limits.types';

/** Makes, changes, duplicates and deletes the shared policies. */
@Service()
export class ExecutionLimitPolicyService {
	constructor(
		private readonly writer: ExecutionLimitWriter,
		private readonly policyRepository: ExecutionLimitPolicyRepository,
	) {}

	/** The maximum cannot be above the instance limit. The name must be free. */
	async createPolicy(
		values: SharedPolicyInput,
		updatedBy: string | null,
		loginId?: string,
	): Promise<SharedPolicy> {
		const validValues = toValidPolicyInput(values);

		return await this.writer.commit(updatedBy, loginId, async (ctx, settings) => {
			return unaudited(await this.insertPolicy(validValues, settings, ctx));
		});
	}

	/**
	 * Changes the given values of a shared policy. A new period or maximum reaches every project
	 * of the policy. A rename is accepted when the maximum is already above the instance limit.
	 */
	async updatePolicy(
		policyId: string,
		changes: Partial<SharedPolicyInput>,
		updatedBy: string | null,
		loginId?: string,
	): Promise<SharedPolicy> {
		return await this.writer.commit(updatedBy, loginId, async (ctx, settings) => {
			const current = await this.getPolicyOrFail(policyId, ctx);
			const next = toValidPolicyInput({
				name: changes.name ?? current.name,
				periodUnit: changes.periodUnit ?? current.periodUnit,
				maxExecutions:
					changes.maxExecutions === undefined ? current.maxExecutions : changes.maxExecutions,
			});

			if (next.name !== current.name) await this.rejectUsedName(next.name, ctx);
			rejectAboveInstanceLimit(next, settings, current);

			if (!isSamePolicy(current, next)) {
				await this.policyRepository.updateSharedPolicy(current.id, next, ctx);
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
		return await this.writer.commit(updatedBy, loginId, async (ctx, settings) => {
			const { periodUnit, maxExecutions } = await this.getPolicyOrFail(policyId, ctx);
			const values = toValidPolicyInput({ name, periodUnit, maxExecutions });

			return unaudited(await this.insertPolicy(values, settings, ctx));
		});
	}

	/** The projects and the scopes of the policy then have no policy. */
	async deletePolicy(policyId: string, updatedBy: string | null, loginId?: string): Promise<void> {
		await this.writer.commit(updatedBy, loginId, async (ctx) => {
			const { id } = await this.getPolicyOrFail(policyId, ctx);
			await this.policyRepository.deleteSharedPolicies([id], ctx);

			return unaudited(undefined);
		});
	}

	private async insertPolicy(
		values: SharedPolicyInput,
		settings: ExecutionLimitSettings,
		ctx: OperationContext,
	): Promise<SharedPolicy> {
		await this.rejectUsedName(values.name, ctx);
		rejectAboveInstanceLimit(values, settings);

		const policy = { id: uuidv7(), ...values };
		await this.policyRepository.insertSharedPolicy(policy, ctx);

		return policy;
	}

	// Use the returned id: Postgres accepts a uuid in any case and returns it in lower case.
	private async getPolicyOrFail(policyId: string, ctx: OperationContext): Promise<SharedPolicy> {
		const policy = await this.policyRepository.findSharedPolicy(policyId, ctx);
		if (!policy) throw new NotFoundError(`The execution limit policy ${policyId} does not exist`);

		return policy;
	}

	// Each write holds the settings lock, so no other write can take the name after this.
	private async rejectUsedName(name: string, ctx: OperationContext): Promise<void> {
		if (await this.policyRepository.isPolicyNameUsed(name, ctx)) {
			throw new ConflictError(`An execution limit policy with the name "${name}" already exists`);
		}
	}
}
