import { AGENTS_MODEL_COMPARISON_FLAG } from '@n8n/api-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentsModelComparisonFlag } from './useAgentsModelComparisonFlag';

const state = { value: undefined as boolean | string | undefined };
const isFeatureEnabled = vi.fn(() => state.value);

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({ isFeatureEnabled }),
}));

describe('useAgentsModelComparisonFlag', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.value = undefined;
	});

	it.each([
		{ flag: true, enabled: true },
		{ flag: false, enabled: false },
		{ flag: undefined, enabled: false },
		{ flag: 'variant', enabled: false },
	])('returns $enabled when the flag is $flag', ({ flag, enabled }) => {
		state.value = flag;

		expect(useAgentsModelComparisonFlag().value).toBe(enabled);
		expect(isFeatureEnabled).toHaveBeenCalledWith(AGENTS_MODEL_COMPARISON_FLAG);
	});
});
