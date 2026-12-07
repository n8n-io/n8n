import {
	createBudgetGuardrail,
	type BudgetGuardrailOptions,
	type ExecutionOptions,
	type GuardrailsOptions,
	type ModelGuardrail,
	type RunOptions,
	type SpendEntry,
	type SpendLedger,
	type SpendTotal,
} from '@n8n/agents';
import {
	isAgentBudgetNoticeCode,
	type AgentBudgetNotice,
	type BudgetGuardrailConfig,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';
import { createHash } from 'node:crypto';

import { AgentBudgetAlertService } from './agent-budget-alert.service';
import { isAppVisitorMemoryResourceId } from './utils/agent-memory-scope';
import { classifyGatewayError } from './utils/gateway-error-classifier';
import {
	AgentBudgetSpendRepository,
	previousTotalUsd,
} from './repositories/agent-budget-spend.repository';

/**
 * Ledger key of the session cap. It is the root thread id, except for an app
 * visitor: a visitor can start a new thread at any time, so the cap covers all
 * of the visitor's threads with the agent for one UTC day.
 * The visitor part is hashed, so the key fits the 128-character ledger column
 * for every agent id length that the agents table allows.
 */
export function budgetSessionKey(
	scope: { agentId: string; threadId: string; resourceId?: string },
	now: Date = new Date(),
): string {
	if (!isAppVisitorMemoryResourceId(scope.resourceId)) return scope.threadId;
	const visitor = createHash('sha256').update(scope.resourceId).digest('base64url');
	return `${scope.agentId}:app-visitor:${visitor}:${now.toISOString().slice(0, 10)}`;
}

/** Past this many buffered calls the oldest drops, so a long outage cannot grow memory. */
const PENDING_CALLS_CAP = 10_000;

/**
 * Budget spend shared by every main. Reads and writes the database rows.
 * A database error does not stop a turn: the spend is buffered in memory and
 * retried on the next ledger call. Buffered spend is lost on a process crash,
 * and an alert crossing during an outage can go unnoticed.
 */
@Service()
export class AgentSpendLedger implements SpendLedger {
	/** Calls not yet recorded, in arrival order. */
	private readonly pending = new Map<string, SpendEntry[]>();

	constructor(
		private readonly budgetSpendRepository: AgentBudgetSpendRepository,
		private readonly logger: Logger,
	) {}

	async add(callId: string, entries: SpendEntry[]): Promise<SpendTotal[]> {
		await this.flushPending();
		try {
			return await this.budgetSpendRepository.applySpend(callId, entries, {});
		} catch (error) {
			this.logger.warn('Failed to record budget spend; buffered the call for a later retry', {
				callId,
				error: error instanceof Error ? error.message : String(error),
			});
			this.buffer(callId, entries);
			return this.bufferedTotals(entries);
		}
	}

	async read(key: string): Promise<number> {
		await this.flushPending();
		try {
			const stored = await this.budgetSpendRepository.readTotal(key, {});
			return stored + this.bufferedTotalFor(key);
		} catch (error) {
			this.logger.warn('Failed to read budget spend; using the buffered totals', {
				key,
				error: error instanceof Error ? error.message : String(error),
			});
			return this.bufferedTotalFor(key);
		}
	}

	/**
	 * Replays buffered calls in arrival order. `applySpend` is idempotent on
	 * `callId`, so a retry after an ambiguous failure cannot add spend twice.
	 * Stops at the first failure: the database is still down.
	 */
	private async flushPending(): Promise<void> {
		for (const [callId, entries] of this.pending) {
			try {
				await this.budgetSpendRepository.applySpend(callId, entries, {});
			} catch {
				return;
			}
			this.pending.delete(callId);
		}
	}

	private buffer(callId: string, entries: SpendEntry[]): void {
		if (this.pending.size >= PENDING_CALLS_CAP && !this.pending.has(callId)) {
			const oldest = this.pending.keys().next().value;
			if (oldest !== undefined) {
				this.pending.delete(oldest);
				this.logger.warn('Budget spend buffer is full; dropped the oldest buffered call', {
					callId: oldest,
				});
			}
		}
		this.pending.set(callId, entries);
	}

	/** Totals from the buffer alone. The database share is unknown during an outage. */
	private bufferedTotals(entries: SpendEntry[]): SpendTotal[] {
		return entries.map((entry) => {
			const totalUsd = this.bufferedTotalFor(entry.key);
			return { key: entry.key, totalUsd, previousUsd: previousTotalUsd(totalUsd, entry.usd) };
		});
	}

	private bufferedTotalFor(key: string): number {
		let totalUsd = 0;
		for (const entries of this.pending.values()) {
			for (const entry of entries) {
				if (entry.key === key) totalUsd += entry.usd;
			}
		}
		return totalUsd;
	}
}

export interface BudgetAttachInput {
	ledger?: SpendLedger;
	budget?: BudgetGuardrailConfig;
	sessionId?: string;
	agentId?: string;
	/**
	 * Set when the run's model credential is the Gateway credits marker: the
	 * gateway 402 classifier attaches, so a depleted wallet ends the run with
	 * `budget.credits`. Own-key runs never attach it — a provider's own 402
	 * must keep its provider error, not the n8n Gateway wallet stop.
	 */
	modelCredentialGatewayManaged?: boolean;
	/**
	 * Saved agent to email when the month total crosses the alert.
	 * A workflow run sets this to the agent the node targets. Inline workflow
	 * runs have no saved agent, so they leave it unset.
	 */
	alertAgentId?: string;
	/** Session cap from the root agent. Used only when `useRootSessionCap` is set. */
	rootSessionCapUsd?: number;
	/**
	 * Child runs take the session cap from the root agent and the monthly
	 * budget from `budget` when that guardrail is on.
	 */
	useRootSessionCap?: boolean;
	/** Preview chat shows the approaching card. Cloud also emails the project owner. */
	onNotice?: (notice: AgentBudgetNotice) => void;
}

interface ResolvedBudgetLimits {
	sessionId?: string;
	agentId?: string;
	sessionCostCapUsd?: number;
	monthlyBudgetUsd?: number;
	alertThresholdPercent?: number;
}

function positiveUsd(value: number | undefined): number | undefined {
	if (value === undefined || !Number.isFinite(value) || value <= 0) return undefined;
	return value;
}

function resolveBudgetLimits(input: BudgetAttachInput): ResolvedBudgetLimits | undefined {
	if (input.useRootSessionCap) {
		const childOn = input.budget?.enabled === true;
		const sessionCostCapUsd = positiveUsd(input.rootSessionCapUsd);
		const monthlyBudgetUsd = childOn ? positiveUsd(input.budget?.monthlyBudgetUsd) : undefined;
		if (sessionCostCapUsd === undefined && monthlyBudgetUsd === undefined) return undefined;
		return {
			sessionId: input.sessionId,
			agentId: input.agentId,
			sessionCostCapUsd,
			monthlyBudgetUsd,
			alertThresholdPercent:
				monthlyBudgetUsd !== undefined && childOn ? input.budget?.alertThresholdPercent : undefined,
		};
	}

	if (input.budget?.enabled !== true) return undefined;
	const sessionCostCapUsd = positiveUsd(input.budget.sessionCostCapUsd);
	const monthlyBudgetUsd = positiveUsd(input.budget.monthlyBudgetUsd);
	if (sessionCostCapUsd === undefined && monthlyBudgetUsd === undefined) return undefined;
	return {
		sessionId: input.sessionId,
		agentId: input.agentId,
		sessionCostCapUsd,
		monthlyBudgetUsd,
		alertThresholdPercent:
			monthlyBudgetUsd !== undefined ? input.budget.alertThresholdPercent : undefined,
	};
}

/**
 * Builds the notice callback.
 * The guardrail calls it once, when the month total crosses the alert line.
 * A later request in the same month does not cross that line again.
 */
function monthlyAlertNotice(
	input: BudgetAttachInput,
	alertThresholdPercent: number | undefined,
): BudgetAttachInput['onNotice'] | undefined {
	const previewNotice = input.onNotice;
	const emailAgentId = alertEmailAgentId(input);
	if (alertThresholdPercent === undefined || emailAgentId === undefined) return previewNotice;
	const alertService = resolveAlertService();
	if (!alertService) return previewNotice;
	return (notice) => {
		previewNotice?.(notice);
		alertService.notifyMonthlyThreshold({
			agentId: emailAgentId,
			alertThresholdPercent,
		});
	};
}

/**
 * The saved agent the email names. A workflow run of a saved agent passes that
 * id in `alertAgentId`. An inline workflow run only has a telemetry id, so it
 * sends no email.
 */
function alertEmailAgentId(input: BudgetAttachInput): string | undefined {
	if (hasId(input.alertAgentId)) return input.alertAgentId;
	if (!hasId(input.agentId) || input.agentId.startsWith('inline:')) return undefined;
	return input.agentId;
}

function resolveAlertService(): AgentBudgetAlertService | undefined {
	try {
		return Container.get(AgentBudgetAlertService);
	} catch {
		try {
			Container.get(Logger).debug(
				'Agent budget alert emails are unavailable: the service is not registered',
			);
		} catch {
			// No logger either. Stay quiet.
		}
		return undefined;
	}
}
function hasId(value: string | undefined): value is string {
	return value !== undefined && value.length > 0;
}

/**
 * Adapts the budget notice callback to the SDK's guardrail notice sink, so a
 * delegated run can forward it to its own children. Drops non-budget codes.
 */
function toGuardrailNoticeSink(input: BudgetAttachInput): GuardrailsOptions['onNotice'] {
	if (!input.onNotice) return undefined;
	return (notice) => {
		if (!isAgentBudgetNoticeCode(notice.code)) return;
		input.onNotice?.({
			code: notice.code,
			...(notice.agentId !== undefined ? { agentId: notice.agentId } : {}),
		});
	};
}

/**
 * Appends hooks and the notice sink to the run's guardrail options, preserving
 * the existing agent and thread scope. An input sink wins over a stored one.
 */
export function attachGuardrails<T extends RunOptions & ExecutionOptions>(
	options: T,
	hooks: GuardrailsOptions['hooks'],
	onNotice: GuardrailsOptions['onNotice'],
): T {
	const existing = options.guardrails;
	const notice = onNotice ?? existing?.onNotice;
	return {
		...options,
		guardrails: {
			hooks: [...(existing?.hooks ?? []), ...hooks],
			...(existing?.agentId !== undefined ? { agentId: existing.agentId } : {}),
			...(existing?.threadId !== undefined ? { threadId: existing.threadId } : {}),
			...(notice !== undefined ? { onNotice: notice } : {}),
		},
	};
}

/**
 * The ledger target for this run, or undefined when no cap is on. Tool
 * guardrail model calls write to the same target as the budget hook.
 */
export function budgetChargeOptions(input: BudgetAttachInput): BudgetGuardrailOptions | undefined {
	const limits = resolveBudgetLimits(input);
	if (!limits) return undefined;
	const ledger = input.ledger ?? Container.get(AgentSpendLedger);
	const onNotice = monthlyAlertNotice(input, limits.alertThresholdPercent);
	return {
		ledger,
		...limits,
		...(onNotice ? { onNotice } : {}),
	};
}

/**
 * Appends the budget hook when a bucket is on. For a Gateway credits model it
 * also attaches the 402 classifier: a depleted wallet ends the run with
 * `budget.credits` from the gateway's own rejection, so no wallet read runs
 * before a model call. Own-key runs get no classifier — a provider's own 402
 * keeps its provider error.
 */
export function withBudgetGuardrail<T extends RunOptions & ExecutionOptions>(
	options: T,
	input: BudgetAttachInput,
): T {
	const charge = budgetChargeOptions(input);
	const sink = toGuardrailNoticeSink(input);

	const hooks: ModelGuardrail[] = [];
	if (charge) hooks.push(createBudgetGuardrail(charge));
	const withHooks =
		hooks.length === 0
			? sink
				? attachGuardrails(options, [], sink)
				: options
			: attachGuardrails(options, hooks, sink);
	if (!input.modelCredentialGatewayManaged || withHooks.classifyModelError) return withHooks;
	return { ...withHooks, classifyModelError: classifyGatewayError };
}
