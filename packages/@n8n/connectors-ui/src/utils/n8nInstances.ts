import type { N8nInstanceDto } from '@n8n/connectors-manifest';

import { ApiError, instancesApi } from '@/api';

/** The server answers 409 when the sign-in to an n8n instance expired or was revoked. */
export function needsReconnect(error: unknown): boolean {
	return error instanceof ApiError && error.status === 409;
}

/** Sends the browser to n8n to sign in again. n8n sends it back to `returnPath`. */
export async function reconnectInstance(instance: N8nInstanceDto, returnPath: string) {
	const { authorizationUrl } = await instancesApi.startOAuth({
		url: instance.url,
		instanceId: instance.id,
		returnPath,
	});
	window.location.assign(authorizationUrl);
}
