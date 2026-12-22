import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import type { RouteRecordSingleView } from 'vue-router';

const inboxView = {
	component: async () => await import('./views/InboxView.vue'),

	async beforeEnter() {
		const { useSettingsStore } = await import('@n8n/stores/settings.store');

		const { SHOW_INBOX_FINDINGS_PREVIEW } = await import('./findings/inboxFindings');

		return (
			useSettingsStore().settings.inbox?.enabled === true || SHOW_INBOX_FINDINGS_PREVIEW || '/'
		);
	},

	meta: { layout: 'default', middleware: ['authenticated', 'custom'] },
} satisfies Pick<RouteRecordSingleView, 'component' | 'beforeEnter' | 'meta'>;

export const InboxModule = defineFrontendModule({
	id: 'inbox',
	name: 'Inbox',
	description: 'Workflow reviews, promotion reviews, and saved Assistant results.',
	icon: 'inbox',
	routes: [
		// Keep legacy /reviews links working after the move to Inbox.
		{
			path: '/reviews/:reviewRequestId?',
			redirect: (to) => {
				const reviewId = to.params.reviewRequestId;

				if (typeof reviewId === 'string' && reviewId) {
					return {
						name: 'WorkflowReviewRequestsView',
						params: { reviewId },
						query: to.query,
					};
				}

				return { name: 'Inbox', query: to.query };
			},
		},
		{
			...inboxView,
			path: '/inbox',
			name: 'Inbox',
		},
		{
			...inboxView,
			path: '/inbox/reviews/:reviewId',
			name: 'WorkflowReviewRequestsView',
		},
		{
			...inboxView,
			path: '/inbox/assistant-results/:resultId',
			name: 'InboxAssistantResult',
		},
		{
			...inboxView,
			path: '/inbox/promotion-reviews/:reviewId',
			name: 'InboxPromotionReview',
		},
	],
});
