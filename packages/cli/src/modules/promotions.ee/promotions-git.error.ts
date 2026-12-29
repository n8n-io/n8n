import { BadRequestError } from '@n8n/errors';

/** A Git call to the remote failed. The message never carries Git output. */
export class PromotionGitError extends BadRequestError {}

/** The Git host refused a push, for example to a protected branch. */
export class PromotionPushRejectedError extends PromotionGitError {}

/**
 * A local step of a Git operation failed, such as a local Git command or a file write.
 * It answers like a bad request, but it is not the user's fault.
 */
export class PromotionLocalGitError extends BadRequestError {}

/** The remote does not hold the branch that the operation reads. */
export class PromotionRemoteBranchMissingError extends BadRequestError {
	constructor(branchName: string) {
		super(
			`Remote branch does not exist: ${branchName}. Create the branch in the repository first, then try again.`,
		);
	}
}
