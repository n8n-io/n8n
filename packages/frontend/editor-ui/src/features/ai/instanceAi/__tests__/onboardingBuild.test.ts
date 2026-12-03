// Experiment cleanup (162_onboarding_builds_prompt)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXTENDED_PROMPT_MAX_LENGTH } from '@n8n/api-types';
import { claimOnboardingPrompt } from '@n8n/rest-api-client/api/cloudPlans';
import { claimOnboardingBuild } from '@/features/ai/instanceAi/onboardingBuild';
import { getOnboardingBuildId } from '@/features/ai/instanceAi/onboardingHandoff';

vi.mock('@n8n/rest-api-client/api/cloudPlans', () => ({ claimOnboardingPrompt: vi.fn() }));

const context = { baseUrl: '/rest', pushRef: 'test-push-ref' };
const id = '20000000-0000-4000-8000-000000000000';
const other = '30000000-0000-4000-8000-000000000000';

afterEach(() => {
	vi.clearAllMocks();
	sessionStorage.clear();
	localStorage.clear();
});

describe('Cloud onboarding draft', () => {
	it('only recognizes an opaque UUIDv4 in the dedicated fragment', () => {
		expect(getOnboardingBuildId(`#onboardingBuild=${id}`)).toBe(id);
		expect(getOnboardingBuildId(`#onboardingDraft=${id}`)).toBeUndefined();
		for (const hash of [
			undefined,
			'',
			'#onboardingBuild=Build%20my%20workflow',
			`#onboardingBuild=${id.replace('-4000-', '-5000-')}`,
			`#onboardingBuild=${id}&prompt=untrusted`,
			`?onboardingBuild=${id}`,
		]) {
			expect(getOnboardingBuildId(hash)).toBeUndefined();
		}
	});

	it('retries the same owner claim after a lost response and never writes the prompt to storage', async () => {
		const request = vi.mocked(claimOnboardingPrompt);
		request
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValue({ prompt: 'Build my workflow', intent: 'draft' });
		await expect(claimOnboardingBuild(context, id)).rejects.toThrow('offline');
		expect(await claimOnboardingBuild(context, id)).toBe('Build my workflow');
		const [, firstClaim] = request.mock.calls[0];
		expect(firstClaim).toEqual({ id, claimId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
		expect(request.mock.calls[1]).toEqual([context, firstClaim]);
		expect(sessionStorage.length).toBe(1);
		expect(sessionStorage.key(0)).toBe('n8n.cloud.onboardingBuild');
		expect(sessionStorage.getItem('n8n.cloud.onboardingBuild')).toBe(`${id}/${firstClaim.claimId}`);
		expect(localStorage.length).toBe(0);
		await claimOnboardingBuild(context, other);
		expect(request.mock.calls[2][1].claimId).not.toBe(firstClaim.claimId);
	});

	it.each([
		{},
		'Plan this',
		{ prompt: 'Plan this' },
		{ prompt: 'Plan this', intent: 'build' },
		{ prompt: '   ', intent: 'draft' },
		{ prompt: 'x'.repeat(EXTENDED_PROMPT_MAX_LENGTH + 1), intent: 'draft' },
		{ prompt: 'Plan this', intent: 'other' },
	])('rejects an invalid claim response', async (response) => {
		vi.mocked(claimOnboardingPrompt).mockResolvedValue(response);
		await expect(claimOnboardingBuild(context, id)).rejects.toThrow('Invalid onboarding prompt');
	});

	it('accepts drafts up to the composer limit', async () => {
		const prompt = 'x'.repeat(EXTENDED_PROMPT_MAX_LENGTH);
		vi.mocked(claimOnboardingPrompt).mockResolvedValue({ prompt, intent: 'draft' });
		expect(await claimOnboardingBuild(context, id)).toBe(prompt);
	});
});
// EOF Experiment cleanup
