import { createTestingPinia } from '@pinia/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { mockedStore } from '@/__tests__/utils';
import { AI_ACTIVITY_TRACE_V2_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

import { useActivityTraceV2Enabled } from './useActivityTraceV2Enabled';

describe('useActivityTraceV2Enabled', () => {
	beforeEach(() => {
		createTestingPinia();
	});

	it('is on for the variant', () => {
		mockedStore(usePostHog).getVariant.mockImplementation((name) =>
			name === AI_ACTIVITY_TRACE_V2_EXPERIMENT.name
				? AI_ACTIVITY_TRACE_V2_EXPERIMENT.variant
				: undefined,
		);

		expect(useActivityTraceV2Enabled().value).toBe(true);
	});

	it('is off for the control group', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue(AI_ACTIVITY_TRACE_V2_EXPERIMENT.control);

		expect(useActivityTraceV2Enabled().value).toBe(false);
	});
});
