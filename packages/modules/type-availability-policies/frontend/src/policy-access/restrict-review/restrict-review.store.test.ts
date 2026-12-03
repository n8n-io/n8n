import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useRestrictReviewStore, type ReviewUsageSource } from './restrict-review.store';
import { useInstancePolicyStore } from '../../instance-policy/instance-policy.store';

const mocks = vi.hoisted(() => ({
	fetchNodeTypeUsage: vi.fn(),
	fetchCredentialTypeUsage: vi.fn(),
}));

vi.mock('../../type-availability-policies.api', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...mocks,
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost', pushRef: 'test' } }),
}));

const NOTION = 'n8n-nodes-base.notion';
const SLACK = 'n8n-nodes-base.slack';
const IN_USE = { uses: 3, workflows: 2, activeWorkflows: 0, projects: 1 };

/** The instance counts, as the instance page gives them to a review. */
function instanceUsage(): ReviewUsageSource {
	const instancePolicy = useInstancePolicyStore();
	return { loadUsage: instancePolicy.loadUsage, usageOf: instancePolicy.usageOf };
}

/** Restricts two types in use, so that the Slack review waits for the Notion one. */
function restrictNotionThenSlack() {
	mocks.fetchNodeTypeUsage.mockResolvedValue({ [NOTION]: IN_USE, [SLACK]: IN_USE });
	const review = useRestrictReviewStore();
	const notion = review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion');
	const slack = review.reviewChange(instanceUsage(), 'node', SLACK, 'deny', 'Slack');
	return { review, notion, slack };
}

describe('useRestrictReviewStore', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.fetchNodeTypeUsage.mockResolvedValue({ [NOTION]: IN_USE });
		mocks.fetchCredentialTypeUsage.mockResolvedValue({});
	});

	it('applies with no review to restrict a type that no workflow uses', async () => {
		await useInstancePolicyStore().loadUsage('credential');
		const review = useRestrictReviewStore();

		await expect(
			review.reviewChange(instanceUsage(), 'credential', 'notionApi', 'deny', 'Notion API'),
		).resolves.toBe(true);
		expect(review.request).toBeNull();
	});

	it('reads the usage again before it restricts, so a type that is now in use opens a review', async () => {
		mocks.fetchNodeTypeUsage.mockResolvedValueOnce({});
		await useInstancePolicyStore().loadUsage('node');
		const review = useRestrictReviewStore();

		const confirmed = review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion');
		await vi.waitFor(() => expect(review.request?.usage).toEqual(IN_USE));
		expect(mocks.fetchNodeTypeUsage).toHaveBeenCalledTimes(2);

		review.resolve(false);
		await expect(confirmed).resolves.toBe(false);
	});

	it('applies at once to allow a type or open it to projects', async () => {
		await useInstancePolicyStore().loadUsage('node');
		const review = useRestrictReviewStore();

		expect(review.reviewChange(instanceUsage(), 'node', NOTION, 'allow', 'Notion')).toBe(true);
		expect(review.reviewChange(instanceUsage(), 'node', NOTION, 'delegate', 'Notion')).toBe(true);
		expect(review.request).toBeNull();
	});

	it('loads the counts, then opens a review with the usage of a type in use', async () => {
		const review = useRestrictReviewStore();

		const confirmed = review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion');
		await vi.waitFor(() =>
			expect(review.request).toEqual({
				kind: 'node',
				name: NOTION,
				label: 'Notion',
				usage: IN_USE,
			}),
		);
		expect(mocks.fetchNodeTypeUsage).toHaveBeenCalledTimes(1);

		review.resolve(true);
		await expect(confirmed).resolves.toBe(true);
		expect(review.request).toBeNull();
	});

	it('reads the counts of the given source, such as one project', async () => {
		const projectCounts = { uses: 1, workflows: 1, activeWorkflows: 1, projects: 1 };
		const project: ReviewUsageSource = {
			loadUsage: vi.fn(async () => {}),
			usageOf: (_kind, name) => (name === NOTION ? projectCounts : null),
		};
		const review = useRestrictReviewStore();

		const confirmed = review.reviewChange(project, 'node', NOTION, 'deny', 'Notion');
		await vi.waitFor(() => expect(review.request?.usage).toEqual(projectCounts));
		expect(project.loadUsage).toHaveBeenCalledWith('node');
		expect(mocks.fetchNodeTypeUsage).not.toHaveBeenCalled();

		review.resolve(false);
		await expect(confirmed).resolves.toBe(false);
	});

	it('applies with no review when the counts show no usage', async () => {
		mocks.fetchNodeTypeUsage.mockResolvedValue({});
		const review = useRestrictReviewStore();

		await expect(
			review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion'),
		).resolves.toBe(true);
		expect(review.request).toBeNull();
	});

	it('opens a review with unknown usage when the counts do not load', async () => {
		mocks.fetchNodeTypeUsage.mockRejectedValue(new Error('boom'));
		const review = useRestrictReviewStore();

		const confirmed = review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion');
		await vi.waitFor(() => expect(review.request?.usage).toBeNull());

		review.resolve(false);
		await expect(confirmed).resolves.toBe(false);
	});

	it('opens a review with unknown usage when the counts loaded before but do not load again', async () => {
		mocks.fetchNodeTypeUsage.mockResolvedValueOnce({});
		await useInstancePolicyStore().loadUsage('node');
		mocks.fetchNodeTypeUsage.mockRejectedValue(new Error('boom'));
		const review = useRestrictReviewStore();

		const confirmed = review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion');
		await vi.waitFor(() => expect(review.request?.usage).toBeNull());

		review.resolve(false);
		await expect(confirmed).resolves.toBe(false);
	});

	it('drops a review that still loads its counts when a later change of the type starts', async () => {
		const counts = createDeferredPromise<Record<string, typeof IN_USE>>();
		mocks.fetchNodeTypeUsage.mockReturnValue(counts.promise);
		const review = useRestrictReviewStore();

		const restrict = review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion');
		expect(review.reviewChange(instanceUsage(), 'node', NOTION, 'allow', 'Notion')).toBe(true);
		counts.resolve({ [NOTION]: IN_USE });

		await expect(restrict).resolves.toBe(false);
		expect(review.request).toBeNull();
	});

	it('shows a second review only after the admin answers the first one', async () => {
		const { review, notion, slack } = restrictNotionThenSlack();
		expect(review.isChecking('node', NOTION)).toBe(true);
		await vi.waitFor(() => expect(review.request?.label).toBe('Notion'));
		// The open review no longer checks, and the one that waits for its turn still does.
		expect(review.isChecking('node', NOTION)).toBe(false);
		expect(review.isChecking('node', SLACK)).toBe(true);

		review.resolve(true);
		await expect(notion).resolves.toBe(true);
		await vi.waitFor(() => expect(review.request?.label).toBe('Slack'));
		expect(review.isChecking('node', SLACK)).toBe(false);

		review.resolve(false);
		await expect(slack).resolves.toBe(false);
		expect(review.request).toBeNull();
	});

	it('drops a review that waits for its turn when a later change of its type starts', async () => {
		const { review, notion, slack } = restrictNotionThenSlack();
		await vi.waitFor(() => expect(review.request?.label).toBe('Notion'));
		expect(review.reviewChange(instanceUsage(), 'node', SLACK, 'allow', 'Slack')).toBe(true);

		review.resolve(true);
		await expect(notion).resolves.toBe(true);
		await expect(slack).resolves.toBe(false);
		expect(review.request).toBeNull();
	});

	it('drops each waiting review when all reviews are cancelled', async () => {
		const { review, notion, slack } = restrictNotionThenSlack();
		await vi.waitFor(() => expect(review.request?.label).toBe('Notion'));
		review.cancelAll();
		expect(review.isChecking('node', SLACK)).toBe(false);

		await expect(notion).resolves.toBe(false);
		await expect(slack).resolves.toBe(false);
		expect(review.request).toBeNull();
	});

	it('opens no review that was still loading its counts when all reviews are cancelled', async () => {
		const counts = createDeferredPromise<Record<string, typeof IN_USE>>();
		mocks.fetchNodeTypeUsage.mockReturnValue(counts.promise);
		const review = useRestrictReviewStore();

		const confirmed = review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion');
		review.cancelAll();
		counts.resolve({ [NOTION]: IN_USE });

		await expect(confirmed).resolves.toBe(false);
		expect(review.request).toBeNull();
	});

	it('cancels the open review when all reviews are cancelled', async () => {
		await useInstancePolicyStore().loadUsage('node');
		const review = useRestrictReviewStore();

		const confirmed = review.reviewChange(instanceUsage(), 'node', NOTION, 'deny', 'Notion');
		await vi.waitFor(() => expect(review.request).not.toBeNull());
		review.cancelAll();

		await expect(confirmed).resolves.toBe(false);
		expect(review.request).toBeNull();
	});

	describe('bulk restriction', () => {
		const GITHUB = 'n8n-nodes-base.github';
		const types = [
			{ name: NOTION, label: 'Notion' },
			{ name: SLACK, label: 'Slack' },
			{ name: GITHUB, label: 'GitHub' },
		];

		it('applies with no review when no selected type is in use', async () => {
			mocks.fetchNodeTypeUsage.mockResolvedValue({
				[NOTION]: { ...IN_USE, uses: 0 },
				[SLACK]: { ...IN_USE, uses: 0 },
				[GITHUB]: { ...IN_USE, uses: 0 },
			});
			const review = useRestrictReviewStore();

			await expect(review.reviewBulkRestrict(instanceUsage(), 'node', types)).resolves.toBe(true);
			expect(review.bulkRequest).toBeNull();
		});

		it('opens one review that lists only the types in use', async () => {
			mocks.fetchNodeTypeUsage.mockResolvedValue({
				[NOTION]: IN_USE,
				[SLACK]: { ...IN_USE, uses: 0 },
			});
			const review = useRestrictReviewStore();

			const confirmed = review.reviewBulkRestrict(instanceUsage(), 'node', types);
			await vi.waitFor(() =>
				expect(review.bulkRequest).toEqual({
					kind: 'node',
					total: 3,
					items: [{ name: NOTION, label: 'Notion', usage: IN_USE }],
				}),
			);
			expect(review.request).toBeNull();

			review.resolve(true);
			await expect(confirmed).resolves.toBe(true);
			expect(review.bulkRequest).toBeNull();
		});

		it('lists every type when the counts do not load, because each may be in use', async () => {
			mocks.fetchNodeTypeUsage.mockRejectedValue(new Error('offline'));
			const review = useRestrictReviewStore();

			const confirmed = review.reviewBulkRestrict(instanceUsage(), 'node', types);
			await vi.waitFor(() =>
				expect(review.bulkRequest?.items).toEqual(types.map((type) => ({ ...type, usage: null }))),
			);

			review.resolve(false);
			await expect(confirmed).resolves.toBe(false);
		});

		it('marks each selected type as checking while the counts load', async () => {
			const counts = createDeferredPromise<Record<string, typeof IN_USE>>();
			mocks.fetchNodeTypeUsage.mockReturnValue(counts.promise);
			const review = useRestrictReviewStore();

			const confirmed = review.reviewBulkRestrict(instanceUsage(), 'node', types);
			expect(types.every(({ name }) => review.isChecking('node', name))).toBe(true);

			counts.resolve({});
			await expect(confirmed).resolves.toBe(true);
			expect(types.some(({ name }) => review.isChecking('node', name))).toBe(false);
		});

		it('resolves false when the admin changes one of the types while the counts load', async () => {
			const counts = createDeferredPromise<Record<string, typeof IN_USE>>();
			mocks.fetchNodeTypeUsage.mockReturnValue(counts.promise);
			const review = useRestrictReviewStore();

			const confirmed = review.reviewBulkRestrict(instanceUsage(), 'node', types);
			void review.reviewChange(instanceUsage(), 'node', SLACK, 'allow', 'Slack');
			counts.resolve({ [NOTION]: IN_USE });

			await expect(confirmed).resolves.toBe(false);
			expect(review.bulkRequest).toBeNull();
		});

		it('cancels the open bulk review when all reviews are cancelled', async () => {
			const review = useRestrictReviewStore();

			const confirmed = review.reviewBulkRestrict(instanceUsage(), 'node', types);
			await vi.waitFor(() => expect(review.bulkRequest).not.toBeNull());
			review.cancelAll();

			await expect(confirmed).resolves.toBe(false);
			expect(review.bulkRequest).toBeNull();
		});
	});
});
