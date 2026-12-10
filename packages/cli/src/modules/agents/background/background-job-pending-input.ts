import {
	isApprovalSuspendPayload,
	isUserActionSuspendPayload,
} from '../integrations/agent-chat-suspension-cards';

/** What a suspended background job waits for: an answer on an approval, or an action that only the user can do. */
export type BackgroundJobPendingInputKind = 'approval' | 'userAction';

export function getPendingInputKind(payload: unknown): BackgroundJobPendingInputKind | undefined {
	if (isApprovalSuspendPayload(payload)) return 'approval';
	if (isUserActionSuspendPayload(payload)) return 'userAction';
	return undefined;
}

// A user action is not an approval, so its messages name the task. An approval, or a job
// whose kind is not known, keeps the approval message.

export function noLongerAvailableMessage(kind: BackgroundJobPendingInputKind | undefined): string {
	return kind === 'userAction'
		? 'This background task is no longer available'
		: 'This background approval is no longer available';
}

export function couldNotResumeMessage(kind: BackgroundJobPendingInputKind | undefined): string {
	return kind === 'userAction'
		? 'This background task could not be resumed'
		: 'This background approval could not be resumed';
}
