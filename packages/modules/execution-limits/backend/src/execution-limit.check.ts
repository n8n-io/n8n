import {
	POLICY_VIOLATION_KIND,
	type PolicyViolation,
	type ResolvedProjectLimit,
} from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { countsTowardExecutionLimit } from '@n8n/backend-services';
import type {
	ExecutionAdmissionContext,
	PolicyCheckResult,
	RegisteredPolicyCheck,
} from '@n8n/decorators';
import { PolicyCheck } from '@n8n/decorators';

import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type { ExecutionLimits } from './execution-limits.types';
import { ExecutionUsageService } from './execution-usage.service';
import type { CachedUsageScope } from './execution-usage';

export const EXECUTION_LIMIT_CHECK_ID = 'execution-limit';

type LimitWithPolicy = ExecutionLimits & Partial<Pick<ResolvedProjectLimit, 'policy'>>;

const UNKNOWN_USAGE_ALLOWS_BETWEEN_LOGS = 100;

const RESET_FORMAT = new Intl.DateTimeFormat('en-GB', {
	dateStyle: 'long',
	timeStyle: 'short',
	timeZone: 'UTC',
});

/**
 * Refuses a run that counts toward an execution limit when its project or the instance has
 * reached the limit. Reads memory only. When it cannot decide, it allows the run and logs.
 * It checks the licence on each call, because the licence can change while n8n runs.
 */
@PolicyCheck()
export class ExecutionLimitPolicyCheck implements RegisteredPolicyCheck {
	readonly id = EXECUTION_LIMIT_CHECK_ID;

	private unknownUsageAllows = 0;

	constructor(
		private readonly snapshot: ExecutionLimitsSnapshot,
		private readonly usageService: ExecutionUsageService,
		private readonly licenseState: LicenseState,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('policy');
	}

	// No `await` in the body: the result settles in the same tick, before any deadline.
	async onExecutionAdmission(context: ExecutionAdmissionContext): Promise<PolicyCheckResult> {
		try {
			return { violations: this.violationsFor(context) };
		} catch (error) {
			this.logger.error('Execution limit check failed, so the run is allowed', {
				error,
				workflowId: context.artifact.id,
				projectId: context.projectId,
			});
			return { violations: [] };
		}
	}

	private violationsFor(context: ExecutionAdmissionContext): PolicyViolation[] {
		if (!this.countsTowardLimit(context)) return [];

		const { projectId, projectType } = context;
		const limits = this.snapshot.read(projectId, projectType);
		if (!limits) {
			this.logUnknownUsage('The execution limits are not loaded', context);
			return [];
		}

		const violations = [
			projectId === null
				? null
				: this.violationOf({ type: 'project', projectId, projectType }, limits.project, context),
			this.violationOf({ type: 'instance' }, limits.instance, context),
		];

		return violations.filter((violation) => violation !== null);
	}

	private countsTowardLimit({ artifact, mode, source }: ExecutionAdmissionContext): boolean {
		if (!this.licenseState.isExecutionLimitsLicensed()) return false;
		if (artifact.kind !== 'workflow') return false;

		return countsTowardExecutionLimit({
			entityType: 'workflow',
			mode,
			source: source ?? 'none',
			event: 'started',
			outcome: 'none',
		});
	}

	private violationOf(
		scope: CachedUsageScope,
		limit: LimitWithPolicy | null,
		context: ExecutionAdmissionContext,
	): PolicyViolation | null {
		if (!limit || limit.maxExecutions === null) return null;

		const usage = this.usageService.getCachedUsage(scope);
		if (!usage) {
			this.logUnknownUsage(`The ${scope.type} execution usage is not loaded`, context);
			return null;
		}
		if (usage.executions < limit.maxExecutions) return null;

		const resetsAt = usage.period.resetsAt.toISOString();

		return {
			kind: POLICY_VIOLATION_KIND.executionLimit,
			checkId: this.id,
			message: `The execution limit of this ${scope.type} is reached (${usage.executions} of ${limit.maxExecutions}). It resets on ${RESET_FORMAT.format(usage.period.resetsAt)} UTC.`,
			scope: scope.type,
			...(context.projectId === null ? {} : { projectId: context.projectId }),
			limit: limit.maxExecutions,
			usage: usage.executions,
			resetsAt,
			...(limit.policy && { policyId: limit.policy.id, policyName: limit.policy.name }),
		};
	}

	// A cold or failing cache would otherwise log at every run start.
	private logUnknownUsage(message: string, context: ExecutionAdmissionContext): void {
		if (this.unknownUsageAllows++ % UNKNOWN_USAGE_ALLOWS_BETWEEN_LOGS !== 0) return;

		this.logger.warn(`${message}, so the run is allowed`, {
			workflowId: context.artifact.id,
			projectId: context.projectId,
		});
	}
}
