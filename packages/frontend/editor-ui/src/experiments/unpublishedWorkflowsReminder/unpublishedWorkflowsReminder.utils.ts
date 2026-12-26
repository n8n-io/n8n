// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type {
	UnpublishedWorkflowsReminderCandidate,
	UnpublishedWorkflowsReminderWorkflowStatus,
} from '@n8n/api-types';
import type { IconName } from '@n8n/design-system';
import type { BaseTextKey } from '@n8n/i18n';

import {
	UNPUBLISHED_WORKFLOWS_REMINDER_IDLE_MINUTES,
	UNPUBLISHED_WORKFLOWS_REMINDER_MAX_ROWS,
} from './constants';

const MINUTE_MS = 60 * 1000;
const DEFAULT_IDLE_MS = UNPUBLISHED_WORKFLOWS_REMINDER_IDLE_MINUTES * MINUTE_MS;

/** Closest to live first, failed runs last. */
const STATUS_ORDER: Record<UnpublishedWorkflowsReminderWorkflowStatus, number> = {
	ready: 0,
	needsTest: 1,
	manualOnly: 2,
	failed: 3,
};

/**
 * The workflows that the modal shows, at most {@link UNPUBLISHED_WORKFLOWS_REMINDER_MAX_ROWS}:
 * ready to publish, then not fully tested, then runs only on Execute, then failed runs last.
 * Within a status, the server order stays: the most recently tested first.
 * Control computes the same rows for its exposure event, so the arms compare by status.
 */
export function selectUnpublishedWorkflowsReminderWorkflows(
	candidates: UnpublishedWorkflowsReminderCandidate[],
): UnpublishedWorkflowsReminderCandidate[] {
	return [...candidates]
		.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status])
		.slice(0, UNPUBLISHED_WORKFLOWS_REMINDER_MAX_ROWS);
}

/** Why the reminder counts the current moment as a later session than the signup session. */
export type UnpublishedWorkflowsReminderReturn = {
	trigger: 'idle_return' | 'new_browser';
	/** Minutes since the last activity in this browser. `null` for a new browser. */
	idleMinutes: number | null;
};

/**
 * Second-session rule. A later session starts with the first activity after
 * {@link UNPUBLISHED_WORKFLOWS_REMINDER_IDLE_MINUTES} idle minutes in this browser. A browser without a stored
 * activity is a new browser: it counts when the account is at least as old as the idle time,
 * so the signup session does not count.
 */
export function detectUnpublishedWorkflowsReminderReturn({
	lastActiveAt,
	userCreatedAt,
	now,
	idleMs: IDLE_MS = DEFAULT_IDLE_MS,
}: {
	lastActiveAt: number | undefined;
	userCreatedAt: string | undefined;
	now: number;
	/** For manual testing only. */
	idleMs?: number;
}): UnpublishedWorkflowsReminderReturn | null {
	if (lastActiveAt !== undefined) {
		const idleMs = now - lastActiveAt;
		return idleMs >= IDLE_MS
			? { trigger: 'idle_return', idleMinutes: Math.floor(idleMs / MINUTE_MS) }
			: null;
	}
	const createdAt = Date.parse(userCreatedAt ?? '');
	if (Number.isNaN(createdAt)) return null;
	return now - createdAt >= IDLE_MS ? { trigger: 'new_browser', idleMinutes: null } : null;
}

/**
 * `true` when a workflow was saved in the last idle minutes. In a new browser this means
 * that the user still works in another browser, so it is not a new session.
 */
export function hasRecentSave(
	candidates: UnpublishedWorkflowsReminderCandidate[],
	now: number,
	idleMs = DEFAULT_IDLE_MS,
): boolean {
	return candidates.some((workflow) => now - Date.parse(workflow.updatedAt) < idleMs);
}

export const UNPUBLISHED_WORKFLOWS_REMINDER_STATUS_KEYS = {
	ready: 'experiments.unpublishedWorkflowsReminder.status.ready',
	needsTest: 'experiments.unpublishedWorkflowsReminder.status.needsTest',
	manualOnly: 'experiments.unpublishedWorkflowsReminder.status.manualOnly',
	failed: 'experiments.unpublishedWorkflowsReminder.status.failed',
} as const satisfies Record<UnpublishedWorkflowsReminderWorkflowStatus, BaseTextKey>;

/** The message that the Assistant receives. Ready workflows go to the publish modal instead. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_PROMPT_KEYS = {
	needsTest: 'experiments.unpublishedWorkflowsReminder.prompt.needsTest',
	manualOnly: 'experiments.unpublishedWorkflowsReminder.prompt.manualOnly',
	failed: 'experiments.unpublishedWorkflowsReminder.prompt.failed',
} as const satisfies Record<
	Exclude<UnpublishedWorkflowsReminderWorkflowStatus, 'ready'>,
	BaseTextKey
>;

/** The row action. It says what happens next. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_CTA_KEYS = {
	ready: 'experiments.unpublishedWorkflowsReminder.cta.ready',
	needsTest: 'experiments.unpublishedWorkflowsReminder.cta.needsTest',
	manualOnly: 'experiments.unpublishedWorkflowsReminder.cta.manualOnly',
	failed: 'experiments.unpublishedWorkflowsReminder.cta.failed',
} as const satisfies Record<UnpublishedWorkflowsReminderWorkflowStatus, BaseTextKey>;

/** The icon in the row tile: the workflow icon, play (runs only on Execute), or a failed run. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_STATUS_ICONS = {
	ready: 'workflow',
	needsTest: 'workflow',
	manualOnly: 'play',
	failed: 'circle-x',
} as const satisfies Record<UnpublishedWorkflowsReminderWorkflowStatus, IconName>;
// EOF Experiment cleanup
