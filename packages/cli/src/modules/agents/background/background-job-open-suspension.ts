import { isoDateTime } from '@n8n/api-types';
import { z } from 'zod';

import {
	isApprovalSuspendPayload,
	isUserActionSuspendPayload,
} from '../integrations/agent-chat-suspension-cards';

/** What a suspended background job waits for: an answer on an approval, or an action that only the user can do. */
export type BackgroundJobOpenSuspensionKind = 'approval' | 'userAction';

export function getOpenSuspensionKind(
	payload: unknown,
): BackgroundJobOpenSuspensionKind | undefined {
	if (isApprovalSuspendPayload(payload)) return 'approval';
	if (isUserActionSuspendPayload(payload)) return 'userAction';
	return undefined;
}

/** A deadline in a suspend payload, checked as the user action schema checks it. */
const suspensionDeadlineSchema = z.object({ expiresAt: isoDateTime() });

/**
 * The deadline of a user action, or of an approval that has one, for example a credential card
 * whose captured secrets close with the browser session. A deadline that is not an ISO date
 * counts as no deadline.
 */
export function getSuspensionDeadline(payload: unknown): Date | undefined {
	if (getOpenSuspensionKind(payload) === undefined) return undefined;
	const parsed = suspensionDeadlineSchema.safeParse(payload);
	return parsed.success ? new Date(parsed.data.expiresAt) : undefined;
}

// A user action is not an approval, so its messages name the task. An approval, or a job
// whose kind is not known, keeps the approval message.

export function noLongerAvailableMessage(
	kind: BackgroundJobOpenSuspensionKind | undefined,
): string {
	return kind === 'userAction'
		? 'This background task is no longer available'
		: 'This background approval is no longer available';
}

export function couldNotResumeMessage(kind: BackgroundJobOpenSuspensionKind | undefined): string {
	return kind === 'userAction'
		? 'This background task could not be resumed'
		: 'This background approval could not be resumed';
}

export function expiredMessage(kind: BackgroundJobOpenSuspensionKind | undefined): string {
	return kind === 'userAction' ? 'User action expired' : 'Approval expired';
}
