import { OperationalError } from '@n8n/errors';

import type { ApprovalJudgeFailure } from '../approval-review/approval-judge';

/** Thrown when the judge of Auto approval mode gives no verdict. Carries the classified cause. */
export class ApprovalJudgeError extends OperationalError {
	constructor(
		message: string,
		readonly failure: ApprovalJudgeFailure,
	) {
		super(message, { level: 'warning' });
	}
}
