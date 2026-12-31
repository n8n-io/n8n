import { AGENT_SAFE_TESTING_FLAG } from '@n8n/api-types';
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { useAgentSafeTestingFlag } from '../composables/useAgentSafeTestingFlag';

const flagState = ref<boolean | string | undefined>(undefined);
const getVariant = vi.fn((flag: string) =>
	flag === AGENT_SAFE_TESTING_FLAG ? flagState.value : undefined,
);

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({ getVariant }),
}));

describe('useAgentSafeTestingFlag', () => {
	it('follows the flag, and is on only for boolean true or the test variant', () => {
		const enabled = useAgentSafeTestingFlag();

		for (const [value, expected] of [
			['test', true],
			['control', false],
			[true, true],
			[false, false],
			[undefined, false],
		] as const) {
			flagState.value = value;
			expect(enabled.value).toBe(expected);
		}
	});
});
