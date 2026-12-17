import { UserError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { errorChain } from '@n8n/utils/errors/error-chain';

import { isPolicyRefusal } from '@/policy/policy-violation.error';
import { isTransientActivationError } from '@/workflows/triggers/trigger-activation-retry';

/** A failure that only a user change can fix, for every failed trigger, so automatic retries never run it again. */
export function isPermanentFailure(error: Error): boolean {
	return error instanceof AggregateError
		? error.errors.every((triggerError) => isPermanentFailure(ensureError(triggerError)))
		: errorChain(error).some(
				(level) =>
					level instanceof UserError ||
					isPolicyRefusal(level) ||
					(level instanceof Error && !isTransientActivationError(level)),
			);
}
