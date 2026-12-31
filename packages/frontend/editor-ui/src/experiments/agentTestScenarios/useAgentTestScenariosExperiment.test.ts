import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	AGENT_SAFE_TESTING_EXPERIMENT,
	AGENT_TEST_SCENARIOS_EXPERIMENT,
} from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

import { useAgentTestScenariosExperiment } from './useAgentTestScenariosExperiment';

describe('useAgentTestScenariosExperiment', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ createSpy: vi.fn }));
	});

	function enrol(safeTestingValue?: string | boolean) {
		const posthog = usePostHog();
		vi.mocked(posthog.isVariantEnabled).mockImplementation(
			(flag, variant) =>
				flag === AGENT_TEST_SCENARIOS_EXPERIMENT.name &&
				variant === AGENT_TEST_SCENARIOS_EXPERIMENT.variant,
		);
		vi.mocked(posthog.getVariant).mockImplementation((flag) =>
			flag === AGENT_SAFE_TESTING_EXPERIMENT.name ? safeTestingValue : undefined,
		);
		return posthog;
	}

	it('enables and shows when enrolled in variant and safe testing is off', () => {
		const posthog = enrol();

		const { isEnabled, shouldShow } = useAgentTestScenariosExperiment();

		expect(isEnabled.value).toBe(true);
		expect(shouldShow.value).toBe(true);
		expect(posthog.isVariantEnabled).toHaveBeenCalledWith(
			AGENT_TEST_SCENARIOS_EXPERIMENT.name,
			AGENT_TEST_SCENARIOS_EXPERIMENT.variant,
		);
	});

	it('keeps enrollment false and hides when in control or disabled', () => {
		const posthog = usePostHog();
		vi.mocked(posthog.isVariantEnabled).mockReturnValue(false);

		const { isEnabled, shouldShow } = useAgentTestScenariosExperiment();

		expect(isEnabled.value).toBe(false);
		expect(shouldShow.value).toBe(false);
	});

	it.each([AGENT_SAFE_TESTING_EXPERIMENT.test, true])(
		'hides when 140_agent_safe_testing is %j',
		(value) => {
			enrol(value);

			const { isEnabled, shouldShow } = useAgentTestScenariosExperiment();

			expect(isEnabled.value).toBe(true);
			expect(shouldShow.value).toBe(false);
		},
	);

	it.each([AGENT_SAFE_TESTING_EXPERIMENT.control, false])(
		'shows when 140_agent_safe_testing is %j',
		(value) => {
			enrol(value);

			const { isEnabled, shouldShow } = useAgentTestScenariosExperiment();

			expect(isEnabled.value).toBe(true);
			expect(shouldShow.value).toBe(true);
		},
	);
});
