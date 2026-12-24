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
		await expect(claimOnboardingBuild(context, id, false)).rejects.toThrow('offline');
		expect(await claimOnboardingBuild(context, id, false)).toEqual({
			prompt: 'Build my workflow',
			intent: 'draft',
		});
		const [, firstClaim] = request.mock.calls[0];
		expect(firstClaim).toEqual({
			id,
			claimId: expect.stringMatching(/^[a-f0-9-]{36}$/),
			supportsAutoSubmit: false,
		});
		expect(request.mock.calls[1]).toEqual([context, firstClaim]);
		expect(sessionStorage.length).toBe(1);
		expect(sessionStorage.key(0)).toBe('n8n.cloud.onboardingBuild');
		expect(sessionStorage.getItem('n8n.cloud.onboardingBuild')).toBe(`${id}/${firstClaim.claimId}`);
		expect(localStorage.length).toBe(0);
		await claimOnboardingBuild(context, other, true);
		expect(request.mock.calls[2][1].supportsAutoSubmit).toBe(true);
		expect(request.mock.calls[2][1].claimId).not.toBe(firstClaim.claimId);
	});

	it.each([
		{},
		'Plan this',
		{ prompt: 'Plan this' },
		{ prompt: '   ', intent: 'draft' },
		{ prompt: 'x'.repeat(EXTENDED_PROMPT_MAX_LENGTH + 1), intent: 'draft' },
		{ prompt: '   ', intent: 'build' },
		{ prompt: 'x'.repeat(EXTENDED_PROMPT_MAX_LENGTH + 1), intent: 'build' },
		{ prompt: 'Plan this', intent: 'other' },
	])('rejects an invalid claim response', async (response) => {
		vi.mocked(claimOnboardingPrompt).mockResolvedValue(response);
		await expect(claimOnboardingBuild(context, id, true)).rejects.toThrow(
			'Invalid onboarding prompt',
		);
	});

	it.each(['build', 'draft'])(
		'preserves the Cloud intent %s for a valid prompt',
		async (intent) => {
			const response = { prompt: 'x'.repeat(EXTENDED_PROMPT_MAX_LENGTH), intent };
			vi.mocked(claimOnboardingPrompt).mockResolvedValue(response);
			expect(await claimOnboardingBuild(context, id, true)).toEqual(response);
		},
	);

	it('recognizes a build already claimed from another page without requiring a prompt', async () => {
		vi.mocked(claimOnboardingPrompt).mockResolvedValue({ intent: 'already-claimed' });
		expect(await claimOnboardingBuild(context, id, true)).toEqual({ intent: 'already-claimed' });
	});
});
// EOF Experiment cleanup
