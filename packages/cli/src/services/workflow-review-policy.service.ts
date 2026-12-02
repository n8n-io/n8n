import { type WorkflowReviewsPolicy, workflowReviewsPolicySchema } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { SettingsRepository, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { jsonParse } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import { WORKFLOW_REVIEW_POLICY_SETTINGS_KEY } from '@/constants/workflow-reviews';

const DEFAULT_POLICY = { enabled: false };

/** `null` when a stored value exists but cannot be decoded as a policy. */
function parsePolicy(value: string): WorkflowReviewsPolicy | null {
	try {
		const parsed = workflowReviewsPolicySchema.safeParse(jsonParse(value));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

export type WorkflowReviewPolicyState =
	| { unreadable: false; policy: WorkflowReviewsPolicy }
	| { unreadable: true; policy: null };

@Service()
export class WorkflowReviewPolicyService {
	/** The last stored value a read failure was logged for, so one broken row is not logged per call. */
	private warnedUnreadableValue: string | null = null;

	constructor(
		private readonly settingsRepository: SettingsRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly logger: Logger,
	) {}

	/**
	 * The stored policy and whether it could be decoded. A missing row is the documented
	 * default (`enabled: false`); a row that exists but cannot be read is not the default.
	 */
	async getState(): Promise<WorkflowReviewPolicyState> {
		const row = await this.settingsRepository.findByKey(WORKFLOW_REVIEW_POLICY_SETTINGS_KEY);
		if (!row) {
			return { unreadable: false, policy: DEFAULT_POLICY };
		}

		const policy = parsePolicy(row.value);
		if (policy === null) {
			if (this.warnedUnreadableValue !== row.value) {
				this.warnedUnreadableValue = row.value;
				this.logger.warn(
					'The stored workflow review policy could not be parsed; the publish gate will fail closed until it is repaired',
				);
			}
			return { unreadable: true, policy: null };
		}

		return { unreadable: false, policy };
	}

	async get(): Promise<WorkflowReviewsPolicy> {
		const state = await this.getState();
		return state.unreadable ? DEFAULT_POLICY : state.policy;
	}

	async set(enabled: boolean): Promise<WorkflowReviewsPolicy> {
		return (await this.update({ enabled })).after;
	}

	/**
	 * The read, the merge and the write run under one row lock, so parallel updates keep each
	 * other's keys. `before` comes from the same lock, so callers can compare the two safely.
	 */
	async update(
		patch: Partial<WorkflowReviewsPolicy>,
	): Promise<{ before: WorkflowReviewsPolicy; after: WorkflowReviewsPolicy }> {
		const definedChanges = Object.fromEntries(
			Object.entries(patch).filter(([, value]) => value !== undefined),
		);

		return await this.transactionRunner.run({}, async (ctx) => {
			const row = await this.settingsRepository.getOrCreateWithWriteLock(
				WORKFLOW_REVIEW_POLICY_SETTINGS_KEY,
				JSON.stringify(DEFAULT_POLICY),
				true,
				ctx,
			);

			const before = parsePolicy(row.value) ?? DEFAULT_POLICY;
			const parsed = workflowReviewsPolicySchema.safeParse({ ...before, ...definedChanges });
			if (!parsed.success) {
				throw new UserError('Invalid workflow reviews settings');
			}

			await this.settingsRepository.upsertByKey(
				WORKFLOW_REVIEW_POLICY_SETTINGS_KEY,
				JSON.stringify(parsed.data),
				true,
				ctx,
			);

			return { before, after: parsed.data };
		});
	}
}
