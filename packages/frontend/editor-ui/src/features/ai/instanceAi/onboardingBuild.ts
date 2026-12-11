// Experiment cleanup (162_onboarding_builds_prompt)
import { EXTENDED_PROMPT_MAX_LENGTH } from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { claimOnboardingPrompt } from '@n8n/rest-api-client/api/cloudPlans';
import { v4 as uuidv4, validate as isUuid } from 'uuid';

const SESSION_KEY = 'n8n.cloud.onboardingBuild';

type Claim = {
	id: string;
	claimId: string;
};

/** Store only the two opaque IDs. Cloud binds the claim to the owner and instance. */
let inMemoryClaim: Claim | undefined;

function claimFor(id: string): Claim {
	if (id !== inMemoryClaim?.id) inMemoryClaim = { id, claimId: uuidv4() };
	try {
		const [previousId, claimId] = (sessionStorage.getItem(SESSION_KEY) ?? '').split('/');
		if (id === previousId && claimId && isUuid(claimId)) {
			inMemoryClaim = { id, claimId };
		} else {
			sessionStorage.setItem(SESSION_KEY, `${id}/${inMemoryClaim.claimId}`);
		}
	} catch {
		// The current tab can still recover the prompt if browser storage is unavailable.
	}
	return inMemoryClaim;
}

type OnboardingBuild =
	| { intent: 'draft' | 'build'; prompt: string }
	| { intent: 'already-claimed' };

export async function claimOnboardingBuild(
	context: IRestApiContext,
	id: string,
	supportsAutoSubmit: boolean,
): Promise<OnboardingBuild> {
	const result = await claimOnboardingPrompt(context, { ...claimFor(id), supportsAutoSubmit });
	if (!result || typeof result !== 'object' || !('intent' in result)) {
		throw new Error('Invalid onboarding prompt response');
	}
	if (result.intent === 'already-claimed') return { intent: result.intent };
	if (
		(result.intent === 'draft' || result.intent === 'build') &&
		'prompt' in result &&
		typeof result.prompt === 'string' &&
		result.prompt.trim() &&
		result.prompt.length <= EXTENDED_PROMPT_MAX_LENGTH
	) {
		return { intent: result.intent, prompt: result.prompt };
	}
	throw new Error('Invalid onboarding prompt response');
}

// EOF Experiment cleanup
