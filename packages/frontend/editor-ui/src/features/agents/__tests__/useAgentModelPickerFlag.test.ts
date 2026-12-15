import { createPinia, setActivePinia } from 'pinia';

import { AGENT_MODEL_PICKER_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useAgentModelPickerFlag } from '@/features/agents/composables/useAgentModelPickerFlag';

describe('useAgentModelPickerFlag', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it.each([
		[true, true],
		[false, false],
		['variant', false],
		[undefined, false],
	])('returns %s → %s', (value, expected) => {
		usePostHog().overrides =
			value === undefined ? {} : { [AGENT_MODEL_PICKER_EXPERIMENT.name]: { value } };
		expect(useAgentModelPickerFlag().value).toBe(expected);
	});
});
