import { ResponseError } from '@n8n/errors';

export const POLICY_REFUSAL_CODE = 'policy_refusal';

export class PolicyRefusalResponseError extends ResponseError {
	override readonly meta = { code: POLICY_REFUSAL_CODE };

	constructor(message: string, httpStatusCode: 403 | 429 | 503) {
		super(message, httpStatusCode);
		this.name = 'PolicyRefusalResponseError';
	}
}
