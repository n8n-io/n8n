import type { PromotionDirection } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';
import { ref } from 'vue';

import { usePromotionAppliedState } from './usePromotionAppliedState';

function setup({
	direction = 'apply',
	isInstance = false,
}: { direction?: PromotionDirection; isInstance?: boolean } = {}) {
	const commitSha = ref<string | null>('c1');
	const state = usePromotionAppliedState({
		direction: ref(direction),
		isInstance: ref(isInstance),
		commitSha,
	});
	return { ...state, commitSha };
}

describe('usePromotionAppliedState', () => {
	it('should show the empty state when no binding was created', () => {
		const { isApplied, emptyState } = setup();

		expect(isApplied.value).toBe(false);
		expect(emptyState.value).toEqual({
			heading: 'Nothing to apply',
			description: 'Refresh if the project or the branch has changed.',
			testId: 'promotion-preview-empty',
		});
	});

	it('should say the project Apply is done with the count of created bindings', () => {
		const { isApplied, emptyState, recordBinding } = setup();

		recordBinding();
		recordBinding();

		expect(isApplied.value).toBe(true);
		expect(emptyState.value).toEqual({
			heading: 'Applied',
			description: 'You added 2 missing items, and this project now matches the branch.',
			testId: 'promotion-preview-applied',
		});
	});

	it('should name the instance on a whole-instance Apply', () => {
		const { emptyState, recordBinding } = setup({ isInstance: true });

		recordBinding();

		expect(emptyState.value.description).toBe(
			'You added 1 missing item, and this instance now matches the branch.',
		);
	});

	it('should not say a Promote is done', () => {
		const { isApplied, emptyState, recordBinding } = setup({ direction: 'promote' });

		recordBinding();

		expect(isApplied.value).toBe(false);
		expect(emptyState.value.heading).toBe('Nothing to promote');
	});

	it('should drop the count when the branch commit changes', () => {
		const { isApplied, commitSha, recordBinding } = setup();

		recordBinding();
		commitSha.value = 'c2';

		expect(isApplied.value).toBe(false);
	});

	it('should start a new count for a binding on a newer commit', () => {
		const { emptyState, commitSha, recordBinding } = setup();

		recordBinding();
		recordBinding();
		commitSha.value = 'c2';
		recordBinding();

		expect(emptyState.value.description).toBe(
			'You added 1 missing item, and this project now matches the branch.',
		);
	});

	it('should forget the count on reset', () => {
		const { isApplied, recordBinding, reset } = setup();

		recordBinding();
		reset();

		expect(isApplied.value).toBe(false);
	});
});
