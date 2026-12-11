import type { InboxItem } from '@n8n/api-types';
import type { LocationQuery, RouteLocationNormalizedLoaded, RouteLocationRaw } from 'vue-router';

import {
	INBOX_ASSISTANT_RESULT_VIEW,
	INBOX_PROMOTION_REVIEW_VIEW,
	INBOX_VIEW,
	type InboxSelection,
} from './inbox.constants';
import { WORKFLOW_REVIEW_REQUESTS_VIEW } from './reviews/constants';

type InboxRoute = Pick<RouteLocationNormalizedLoaded, 'name' | 'params' | 'query'>;

function stringParam(value: LocationQuery[string]): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function isInboxRoute(route: Pick<InboxRoute, 'name'>): boolean {
	return (
		route.name === INBOX_VIEW ||
		route.name === WORKFLOW_REVIEW_REQUESTS_VIEW ||
		route.name === INBOX_ASSISTANT_RESULT_VIEW ||
		route.name === INBOX_PROMOTION_REVIEW_VIEW
	);
}

export function selectionFromRoute({ name, params, query }: InboxRoute): InboxSelection | null {
	if (name === WORKFLOW_REVIEW_REQUESTS_VIEW) {
		const id = stringParam(params.reviewId);
		return id ? { type: 'workflow_review', id } : null;
	}
	if (name === INBOX_PROMOTION_REVIEW_VIEW) {
		const id = stringParam(params.reviewId);
		return id ? { type: 'promotion_review', id } : null;
	}
	if (name !== INBOX_ASSISTANT_RESULT_VIEW) return null;
	const id = stringParam(params.resultId);
	if (!id) return null;
	const projectId = stringParam(query.projectId);
	const workflowId = stringParam(query.workflowId);
	if (projectId && workflowId) {
		return { type: 'self_healing_result', id, projectId, workflowId };
	}
	return null;
}

/** Links to a self-healing result. The Inbox selects it only when the query has both IDs. */
export function selfHealingResultLocation(
	target: { resultId: string; projectId: string; workflowId: string },
	query: LocationQuery = {},
): RouteLocationRaw {
	return {
		name: INBOX_ASSISTANT_RESULT_VIEW,
		params: { resultId: target.resultId },
		query: { ...query, projectId: target.projectId, workflowId: target.workflowId },
	};
}

export function inboxItemLocation(item: InboxItem, route?: InboxRoute): RouteLocationRaw {
	const next: LocationQuery = { ...route?.query };
	const selected = route ? selectionFromRoute(route) : null;
	if (selected?.type !== item.type || selected.id !== item.id) delete next.tab;
	delete next.projectId;
	delete next.workflowId;
	if (item.type === 'self_healing_result') {
		return selfHealingResultLocation(
			{ resultId: item.id, projectId: item.projectId, workflowId: item.workflowId },
			next,
		);
	}
	if (item.type === 'promotion_review') {
		return { name: INBOX_PROMOTION_REVIEW_VIEW, params: { reviewId: item.id }, query: next };
	}
	return { name: WORKFLOW_REVIEW_REQUESTS_VIEW, params: { reviewId: item.id }, query: next };
}
