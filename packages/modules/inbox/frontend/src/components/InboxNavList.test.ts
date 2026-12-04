import type { InboxWorkflowReviewItem } from '@n8n/api-types';
import { createComponentRenderer, mockedStore } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';

import { WORKFLOW_REVIEW_REQUESTS_VIEW } from '../reviews/constants';
import { useInboxStore } from '../inbox.store';
import InboxNavList from './InboxNavList.vue';

const push = vi.fn();
const replace = vi.fn();
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	// The panel shows the list on a page outside the Inbox.
	useRoute: () => ({ name: 'workflows', params: {}, query: {} }),
	useRouter: () => ({ push, replace }),
}));

const item: InboxWorkflowReviewItem = {
	type: 'workflow_review',
	id: 'review',
	state: 'closed',
	decision: 'approved',
	projectId: 'project',
	title: 'Review my workflow',
	workflowName: 'My workflow',
} as InboxWorkflowReviewItem;

const renderComponent = createComponentRenderer(InboxNavList, {
	global: {
		stubs: {
			InboxList: {
				emits: ['select'],
				// The list's own test id falls through to this button.
				template: '<button @click="$emit(\'select\', item)" />',
				setup: () => ({ item }),
			},
		},
	},
});

describe('InboxNavList', () => {
	beforeEach(() => {
		createTestingPinia();
		push.mockClear();
	});

	it('keeps the Closed tab when it opens a closed row from outside the Inbox', async () => {
		const store = mockedStore(useInboxStore);
		store.activeTab = 'closed';
		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('inbox-nav-list'));

		expect(push).toHaveBeenCalledWith({
			name: WORKFLOW_REVIEW_REQUESTS_VIEW,
			params: { reviewId: 'review' },
			query: { state: 'closed' },
		});
	});

	it('opens a row of the Open tab without a state', async () => {
		const store = mockedStore(useInboxStore);
		store.activeTab = 'open';
		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('inbox-nav-list'));

		expect(push).toHaveBeenCalledWith({
			name: WORKFLOW_REVIEW_REQUESTS_VIEW,
			params: { reviewId: 'review' },
			query: {},
		});
	});
});
