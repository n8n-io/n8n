const POLICY_REFUSAL_CODE = 'policy_refusal';
const POLICY_REFUSAL_STATUSES = new Set([403, 429, 503]);

export class PolicyRefusalError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PolicyRefusalError';
	}
}

export function extractPolicyRefusalMessage(status: number, data: unknown): string | undefined {
	if (!POLICY_REFUSAL_STATUSES.has(status)) {
		return undefined;
	}

	if (typeof data !== 'object' || data === null) {
		return undefined;
	}

	if (!('meta' in data) || !('message' in data)) {
		return undefined;
	}

	const { meta, message } = data;
	if (
		typeof meta === 'object' &&
		meta !== null &&
		'code' in meta &&
		meta.code === POLICY_REFUSAL_CODE &&
		typeof message === 'string' &&
		message.length > 0
	) {
		return message;
	}

	return undefined;
}
