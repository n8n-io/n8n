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

export async function claimOnboardingBuild(context: IRestApiContext, id: string): Promise<string> {
	const result = await claimOnboardingPrompt(context, claimFor(id));
	if (
		!result ||
		typeof result !== 'object' ||
		!('prompt' in result) ||
		typeof result.prompt !== 'string' ||
		!result.prompt.trim() ||
		result.prompt.length > EXTENDED_PROMPT_MAX_LENGTH ||
		!('intent' in result) ||
		result.intent !== 'draft'
	) {
		throw new Error('Invalid onboarding prompt response');
	}
	return result.prompt;
}

// EOF Experiment cleanup
