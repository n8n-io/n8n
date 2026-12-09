import { AGENTS_MODEL_COMPARISON_FLAG } from '@n8n/api-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	isAgentsModelComparisonFlagEnabledOnceEvaluated,
	useAgentsModelComparisonFlag,
} from './useAgentsModelComparisonFlag';

const state = { value: undefined as boolean | string | undefined };
const isFeatureEnabled = vi.fn(() => state.value);
const waitForFeatureFlagsWithTimeout = vi.fn(async () => await Promise.resolve(null));

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({ isFeatureEnabled }),
	waitForFeatureFlagsWithTimeout: async (...args: unknown[]) =>
		await waitForFeatureFlagsWithTimeout(...(args as [])),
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

	it('waits for a pending flag evaluation before it answers', async () => {
		state.value = true;

		expect(await isAgentsModelComparisonFlagEnabledOnceEvaluated()).toBe(true);
		expect(waitForFeatureFlagsWithTimeout).toHaveBeenCalledTimes(1);
	});

	it('fails closed when the flag is off after the wait', async () => {
		state.value = false;

		expect(await isAgentsModelComparisonFlagEnabledOnceEvaluated()).toBe(false);
	});
});
