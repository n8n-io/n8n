import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';

import { limitRawBodySize } from '@/middlewares/body-parser';

/** Largest chat platform webhook body that n8n reads. Platform events are far smaller. */
export const MAX_PLATFORM_WEBHOOK_BODY_BYTES = 512 * 1024;

/**
 * Stop reading a chat platform webhook body at `MAX_PLATFORM_WEBHOOK_BODY_BYTES`.
 * The route is public, so without this a caller could make n8n read up to the
 * global payload limit before the handler checks the platform signature.
 */
export function limitPlatformWebhookBodySize() {
	const restPrefix = `/${Container.get(GlobalConfig).endpoints.rest}/projects/`;
	limitRawBodySize(
		(path) => isPlatformWebhookPath(path, restPrefix),
		MAX_PLATFORM_WEBHOOK_BODY_BYTES,
	);
}

/**
 * Matches `/<rest>/projects/:projectId/agents/v2/:agentId/webhooks/:platform`.
 * Express matches routes without regard to case, so this does too.
 */
export function isPlatformWebhookPath(path: string, restPrefix: string) {
	const lowerPath = path.toLowerCase();
	const lowerPrefix = restPrefix.toLowerCase();
	if (!lowerPath.startsWith(lowerPrefix)) return false;
	const parts = lowerPath.slice(lowerPrefix.length).replace(/\/$/, '').split('/');
	return (
		parts.length === 6 &&
		parts[1] === 'agents' &&
		parts[2] === 'v2' &&
		parts[4] === 'webhooks' &&
		parts.every((part) => part.length > 0)
	);
}
