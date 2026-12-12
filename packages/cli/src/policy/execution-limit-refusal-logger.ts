import { POLICY_VIOLATION_KIND, type PolicyViolation } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';

import { PolicyViolationError } from './policy-violation.error';

export type RefusedTriggerKind = 'schedule' | 'poll';

export type LogExecutionLimitRefusalContext = {
	triggerKind: RefusedTriggerKind;
	workflowId: string;
	projectId?: string | null;
	nodeId?: string;
	nodeName?: string;
	pollIsBounded?: boolean;
};

type ExecutionLimitRefusalDetails = {
	triggerKind: RefusedTriggerKind;
	workflowId: string;
	projectId: string | null;
	scope: string | null;
	resetsAt: string | null;
	nodeId?: string;
	nodeName?: string;
	pollIsBounded?: boolean;
};

type ThrottleGroup = {
	count: number;
	last: ExecutionLimitRefusalDetails | null;
	timer: NodeJS.Timeout;
};

export const EXECUTION_LIMIT_REFUSAL_LOG_WINDOW_MS = Time.minutes.toMilliseconds;
export const MAX_EXECUTION_LIMIT_REFUSAL_GROUPS = 10_000;

function extractExecutionLimitViolations(error: unknown): PolicyViolation[] {
	if (!(error instanceof PolicyViolationError)) return [];

	return error.violations.filter(
		(violation) => violation.kind === POLICY_VIOLATION_KIND.executionLimit,
	);
}

function resolveScope(violations: PolicyViolation[]): string | null {
	const scopes = [
		...new Set(
			violations
				.map((violation) => violation.scope)
				.filter((scope): scope is string => scope !== undefined),
		),
	];

	return scopes.length > 0 ? scopes.join(', ') : null;
}

function resolveResetTime(violations: PolicyViolation[]): string | null {
	let latestTimestamp = -Infinity;
	let latestIso: string | null = null;

	for (const violation of violations) {
		if (violation.resetsAt === undefined) continue;
		const timestamp = Date.parse(violation.resetsAt);
		if (!Number.isNaN(timestamp) && timestamp > latestTimestamp) {
			latestTimestamp = timestamp;
			latestIso = new Date(timestamp).toISOString();
		}
	}

	return latestIso;
}

function formatMessage(details: ExecutionLimitRefusalDetails, summaryCount: number | null): string {
	// Include key fields in the message because the default console text format prints the message only.
	const fields = `workflowId=${details.workflowId}, projectId=${details.projectId ?? 'unknown'}, scope=${details.scope ?? 'unknown'}, resetsAt=${details.resetsAt ?? 'unknown'}`;

	if (summaryCount === null) {
		return details.triggerKind === 'schedule'
			? `Execution limit skipped a schedule run (${fields})`
			: `Execution limit refused a poll (${fields})`;
	}

	if (details.triggerKind === 'schedule') {
		const noun = summaryCount === 1 ? 'schedule run' : 'schedule runs';
		return `Execution limit skipped ${summaryCount} more ${noun} in the last minute (${fields})`;
	}

	const noun = summaryCount === 1 ? 'poll' : 'polls';
	return `Execution limit refused ${summaryCount} more ${noun} in the last minute (${fields})`;
}

/**
 * Logs schedule and poll runs that an execution limit refuses, throttled per workflow and
 * trigger kind so frequent schedules or polls do not flood the log.
 */
@Service()
export class ExecutionLimitRefusalLogger {
	private readonly logger: Logger;

	private readonly groups = new Map<string, ThrottleGroup>();

	private closed = false;

	constructor(logger: Logger) {
		this.logger = logger.scoped('policy');
	}

	/**
	 * Writes a `warn` line when `error` is an execution-limit refusal and returns `true`.
	 * Returns `false` without logging for other errors.
	 *
	 * The first refusal in a one-minute window logs immediately. Later refusals for the same
	 * workflow and trigger kind are counted and logged in one summary line when the window ends.
	 */
	logIfExecutionLimitRefusal(error: unknown, context: LogExecutionLimitRefusalContext): boolean {
		const violations = extractExecutionLimitViolations(error);
		if (violations.length === 0) return false;

		const contextProjectId =
			context.projectId !== undefined && context.projectId !== null && context.projectId.length > 0
				? context.projectId
				: null;
		const violationProjectId =
			violations.find(
				(violation) => violation.projectId !== undefined && violation.projectId.length > 0,
			)?.projectId ?? null;
		const details: ExecutionLimitRefusalDetails = {
			triggerKind: context.triggerKind,
			workflowId: context.workflowId,
			projectId: contextProjectId ?? violationProjectId,
			scope: resolveScope(violations),
			resetsAt: resolveResetTime(violations),
			nodeId: context.nodeId,
			nodeName: context.nodeName,
			pollIsBounded: context.pollIsBounded,
		};

		const key = `${details.triggerKind}:${details.workflowId}`;
		const existing = this.groups.get(key);
		if (existing) {
			existing.count += 1;
			existing.last = details;
			return true;
		}

		if (this.closed || this.groups.size >= MAX_EXECUTION_LIMIT_REFUSAL_GROUPS) {
			this.writeLog(details, null);
			return true;
		}

		const timer = setTimeout(() => this.flushGroup(key), EXECUTION_LIMIT_REFUSAL_LOG_WINDOW_MS);
		timer.unref();
		this.groups.set(key, { count: 0, last: null, timer });
		this.writeLog(details, null);
		return true;
	}

	@OnShutdown()
	flush(): void {
		this.closed = true;
		for (const key of [...this.groups.keys()]) {
			this.flushGroup(key);
		}
	}

	private flushGroup(key: string): void {
		const group = this.groups.get(key);
		if (!group) return;

		this.groups.delete(key);
		clearTimeout(group.timer);

		if (group.last !== null) {
			this.writeLog(group.last, group.count);
		}
	}

	private writeLog(details: ExecutionLimitRefusalDetails, summaryCount: number | null): void {
		this.logger.warn(formatMessage(details, summaryCount), {
			triggerKind: details.triggerKind,
			workflowId: details.workflowId,
			projectId: details.projectId,
			scope: details.scope,
			resetsAt: details.resetsAt,
			skippedCount: summaryCount ?? 1,
			...(details.nodeId !== undefined && { nodeId: details.nodeId }),
			...(details.nodeName !== undefined && { nodeName: details.nodeName }),
			...(details.pollIsBounded !== undefined && { pollIsBounded: details.pollIsBounded }),
		});
	}
}
