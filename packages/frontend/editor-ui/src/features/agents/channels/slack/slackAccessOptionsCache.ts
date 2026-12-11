import type { AgentHitlOption } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { reactive } from 'vue';
import type { RouteLocationNormalized, Router } from 'vue-router';
import { getAgentSlackAccessOptions } from '../../composables/useAgentApi';
import { AGENT_VIEW, AGENTS_LIST_VIEW, PROJECT_AGENTS } from '../../constants';

export type SlackAccessRecipient = AgentHitlOption & { kind: 'channel' | 'user' };

interface SlackAccessOptions {
	recipients: Map<string, SlackAccessRecipient>;
	cursor?: string;
	hasMore: boolean;
	loaded: boolean;
	loading: boolean;
	failure?: 'loadFailed' | 'rateLimited';
}

const caches = new WeakMap<Router, Map<string, SlackAccessOptions>>();

function getCache(router: Router) {
	const existing = caches.get(router);
	if (existing) return existing;

	const cache = new Map<string, SlackAccessOptions>();
	caches.set(router, cache);
	// Keep the cache after the modal unmounts, but not after leaving Agents.
	const unregister = router.afterEach((to, from, failure) => {
		if (failure || !isAgentsRoute(from) || isAgentsRoute(to)) return;
		caches.delete(router);
		unregister();
	});
	return cache;
}

export function getSlackAccessOptions(
	router: Router,
	projectId: string,
	agentId: string,
	credentialId: string,
) {
	const cache = getCache(router);
	const key = JSON.stringify([projectId, agentId, credentialId]);
	let entry = cache.get(key);
	if (!entry) {
		entry = reactive<SlackAccessOptions>({
			recipients: new Map(),
			hasMore: true,
			loaded: false,
			loading: false,
		});
		cache.set(key, entry);
	}
	return entry;
}

export async function loadSlackAccessOptions(
	entry: SlackAccessOptions,
	api: Parameters<typeof getAgentSlackAccessOptions>[0],
	projectId: string,
	agentId: string,
	credentialId: string,
) {
	if (entry.loading || !entry.hasMore) return;
	entry.loading = true;
	entry.failure = undefined;
	try {
		const result = await getAgentSlackAccessOptions(api, projectId, agentId, {
			credentialId,
			query: '',
			cursor: entry.cursor,
		});
		for (const row of result.options) {
			if (row.kind) entry.recipients.set(`${row.kind}:${row.id}`, { ...row, kind: row.kind });
		}
		entry.hasMore = !!result.nextCursor && result.nextCursor !== entry.cursor;
		entry.cursor = result.nextCursor;
		entry.loaded = true;
	} catch (error) {
		// Resume from the start on Retry if Slack no longer accepts the cursor.
		if (error instanceof ResponseError && error.meta?.slackCursorExpired === true) {
			entry.cursor = undefined;
		}
		entry.failure =
			error instanceof ResponseError && error.httpStatusCode === 429 ? 'rateLimited' : 'loadFailed';
	} finally {
		entry.loading = false;
	}
}

function isAgentsRoute(route: RouteLocationNormalized) {
	return route.matched.some(
		({ name }) => name === AGENT_VIEW || name === AGENTS_LIST_VIEW || name === PROJECT_AGENTS,
	);
}
