// Experiment cleanup (162_onboarding_builds_prompt)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXTENDED_PROMPT_MAX_LENGTH } from '@n8n/api-types';
import { post } from '@n8n/rest-api-client';
import { claimOnboardingBuild } from '@/features/ai/instanceAi/onboardingBuild';
import { getOnboardingBuildId } from '@/features/ai/instanceAi/onboardingHandoff';

vi.mock('@n8n/rest-api-client', () => ({ post: vi.fn() }));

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
		vi.mocked(post)
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValue({ prompt: 'Build my workflow', intent: 'draft' });
		await expect(claimOnboardingBuild('/rest', id)).rejects.toThrow('offline');
		expect(await claimOnboardingBuild('/rest', id)).toBe('Build my workflow');
		const first = vi.mocked(post).mock.calls[0];
		expect(first).toEqual([
			'/rest',
			'/cloud/proxy/onboarding-prompt/claim',
			{ id, claimId: expect.stringMatching(/^[a-f0-9-]{36}$/) },
		]);
		expect(vi.mocked(post).mock.calls[1]).toEqual(first);
		expect(sessionStorage.length).toBe(1);
		expect(sessionStorage.key(0)).toBe('n8n.cloud.onboardingBuild');
		expect(sessionStorage.getItem('n8n.cloud.onboardingBuild')).toBe(`${id}/${first[2]?.claimId}`);
		expect(localStorage.length).toBe(0);
		await claimOnboardingBuild('/rest', other);
		expect(vi.mocked(post).mock.calls[2][2]?.claimId).not.toBe(first[2]?.claimId);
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
		vi.mocked(post).mockResolvedValue(response);
		await expect(claimOnboardingBuild('/rest', id)).rejects.toThrow('Invalid onboarding prompt');
	});

	it('accepts drafts up to the composer limit', async () => {
		const prompt = 'x'.repeat(EXTENDED_PROMPT_MAX_LENGTH);
		vi.mocked(post).mockResolvedValue({ prompt, intent: 'draft' });
		expect(await claimOnboardingBuild('/rest', id)).toBe(prompt);
	});
});
// EOF Experiment cleanup
