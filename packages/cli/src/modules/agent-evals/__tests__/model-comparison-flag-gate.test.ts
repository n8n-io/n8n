import { AGENTS_MODEL_COMPARISON_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { ModelComparisonFlagGate } from '../model-comparison-flag-gate';

describe('ModelComparisonFlagGate', () => {
	const user = mock<User>({ id: 'user-1' });
	const postHogClient = mock<PostHogClient>();
	const gate = () => new ModelComparisonFlagGate(postHogClient);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('is enabled when the flag of the user is true, and lets the request through', async () => {
		postHogClient.getFeatureFlags.mockResolvedValue({ [AGENTS_MODEL_COMPARISON_FLAG]: true });

		expect(await gate().isEnabled(user)).toBe(true);
		await expect(gate().assertEnabled(user)).resolves.toBeUndefined();
		expect(postHogClient.getFeatureFlags).toHaveBeenCalledWith(user);
	});

	it.each([
		['false', { [AGENTS_MODEL_COMPARISON_FLAG]: false }],
		['a variant', { [AGENTS_MODEL_COMPARISON_FLAG]: 'variant' }],
		['missing', {}],
		['without flags', undefined],
	])('is disabled and answers 404 when the flag is %s', async (_name, flags) => {
		postHogClient.getFeatureFlags.mockResolvedValue(flags as never);

		expect(await gate().isEnabled(user)).toBe(false);
		await expect(gate().assertEnabled(user)).rejects.toThrow(NotFoundError);
	});
});
