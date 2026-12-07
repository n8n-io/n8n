// Experiment cleanup (162_onboarding_builds_prompt)
import { post } from '../../utils';
import { claimOnboardingPrompt } from '../cloudPlans';

vi.mock('../../utils', () => ({ post: vi.fn() }));

it.each([true, false])(
	'claims the Cloud onboarding prompt with auto-submit support %s',
	async (supportsAutoSubmit) => {
		const context = { baseUrl: '/rest', pushRef: 'test-push-ref' };
		const claim = { id: 'handoff-id', claimId: 'claim-id', supportsAutoSubmit };
		const draft = { prompt: 'Build my workflow', intent: 'draft' };
		vi.mocked(post).mockResolvedValue(draft);

		await expect(claimOnboardingPrompt(context, claim)).resolves.toEqual(draft);
		expect(post).toHaveBeenLastCalledWith(
			context.baseUrl,
			'/cloud/proxy/onboarding-prompt/claim',
			claim,
		);
	},
);
// EOF Experiment cleanup
