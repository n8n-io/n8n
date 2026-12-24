import type { IDataObject } from 'n8n-workflow';
import { isRecord } from '@n8n/utils/is-record';

const TRIAL_REQUEST_COST_LIMIT_CODE = 'trial_request_cost_limit';
// Some node error wrappers drop the gateway error code, but all keep the gateway message.
const TRIAL_REQUEST_COST_LIMIT_MESSAGE = 'over your Gateway credits limit';

/** Whether the gateway rejected a trial request because its estimated cost is over the limit. */
export function isGatewayTrialRequestCostLimitError(error: {
	description?: string | null;
	context?: IDataObject;
	messages?: string[];
}): boolean {
	const data = error.context?.data;
	if (isRecord(data) && isRecord(data.error) && data.error.code === TRIAL_REQUEST_COST_LIMIT_CODE) {
		return true;
	}

	const messages = Array.isArray(error.messages) ? error.messages : [];
	return [error.description, ...messages].some(
		(text) => typeof text === 'string' && text.includes(TRIAL_REQUEST_COST_LIMIT_MESSAGE),
	);
}
