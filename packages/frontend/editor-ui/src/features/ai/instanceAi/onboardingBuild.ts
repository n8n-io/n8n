// Experiment cleanup (162_onboarding_builds_prompt)
import { useStorage } from '@n8n/composables/useStorage';
import { effectScope, nextTick } from 'vue';
import { post } from '@n8n/rest-api-client';
import { v4 as uuidv4, validate as isUuid } from 'uuid';

const SESSION_KEY = 'n8n.cloud.onboardingBuild';
const RECEIPT_KEY = 'n8n.cloud.onboardingBuild.sent';
// Cloud expires a handoff after ten minutes. Keep a receipt for a little longer.
const RECEIPT_TTL = 15 * 60_000;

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

export async function claimOnboardingBuild(
	baseUrl: string,
	id: string,
): Promise<{ prompt: string; intent?: 'draft' }> {
	const { claimId } = claimFor(id);
	const result: unknown = await post(baseUrl, '/cloud/proxy/onboarding-prompt/claim', {
		id,
		claimId,
	});
	if (
		!result ||
		typeof result !== 'object' ||
		!('prompt' in result) ||
		typeof result.prompt !== 'string' ||
		!result.prompt.trim() ||
		result.prompt.length > 16000 ||
		('intent' in result && result.intent !== 'draft')
	) {
		throw new Error('Invalid onboarding prompt response');
	}
	return 'intent' in result
		? { prompt: result.prompt, intent: 'draft' }
		: { prompt: result.prompt };
}

/** A duplicated tab can inherit session storage. Both tabs must honor the same send receipt. */
export async function reserveOnboardingBuildSend(id: string): Promise<boolean> {
	const scope = effectScope();
	try {
		return await navigator.locks.request(RECEIPT_KEY, async () => {
			const now = Date.now();
			const receipt = scope.run(() => useStorage(RECEIPT_KEY));
			if (!receipt) return false;
			const saved: unknown = JSON.parse(receipt.value ?? '{}');
			const live = Object.fromEntries(
				Object.entries(saved && typeof saved === 'object' ? saved : {}).filter(
					([, expiry]) => typeof expiry === 'number' && expiry > now,
				),
			);
			if (live[id]) return false;
			live[id] = now + RECEIPT_TTL;
			const encoded = JSON.stringify(live);
			receipt.value = encoded;
			// useStorage flushes changes asynchronously and can recover from failed writes in memory.
			// Read it back under the same lock before allowing any tab to send.
			await nextTick();
			return scope.run(() => useStorage(RECEIPT_KEY))?.value === encoded;
		});
	} catch {
		// Without a shared receipt, leave the prompt in the composer for manual submission.
		return false;
	} finally {
		scope.stop();
	}
}
// EOF Experiment cleanup
