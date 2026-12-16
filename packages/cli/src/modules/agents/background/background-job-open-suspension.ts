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

/**
 * The deadline of a user action, or of an approval that has one, for example a credential card
 * whose captured secrets close with the browser session.
 */
export function getSuspensionDeadline(payload: unknown): string | undefined {
	if (isUserActionSuspendPayload(payload)) return payload.expiresAt;
	if (isApprovalSuspendPayload(payload) && typeof payload.expiresAt === 'string') {
		return payload.expiresAt;
	}
	return undefined;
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
