// Experiment cleanup (162_onboarding_builds_prompt)
import { post } from '../../utils';
import { claimOnboardingPrompt } from '../cloudPlans';

vi.mock('../../utils', () => ({ post: vi.fn() }));

it('claims the Cloud onboarding prompt with the handoff ID and the claim ID', async () => {
	const context = { baseUrl: '/rest', pushRef: 'test-push-ref' };
	const claim = { id: 'handoff-id', claimId: 'claim-id' };
	const draft = { prompt: 'Build my workflow', intent: 'draft' };
	vi.mocked(post).mockResolvedValue(draft);

	await expect(claimOnboardingPrompt(context, claim)).resolves.toEqual(draft);
	expect(post).toHaveBeenCalledWith(context.baseUrl, '/cloud/proxy/onboarding-prompt/claim', claim);
});
// EOF Experiment cleanup
