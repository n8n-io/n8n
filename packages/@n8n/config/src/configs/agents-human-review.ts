import type { AgentsConfig } from './agents.config';

type HumanReviewFlagResolver = () => Promise<unknown>;

let humanReviewFlagResolver: HumanReviewFlagResolver | undefined;

/** Register the instance-flag check. Pass `undefined` to clear it. */
export function setHumanReviewFlagResolver(resolver: HumanReviewFlagResolver | undefined): void {
	humanReviewFlagResolver = resolver;
}

/**
 * Human review is on when the env modules include approval, or when the
 * registered instance flag resolver returns true.
 * A missing resolver or a thrown resolver leaves the feature off.
 */
export async function isHumanReviewEnabled(config: AgentsConfig): Promise<boolean> {
	if (config.humanReviewEnabled) return true;
	if (!humanReviewFlagResolver) return false;
	try {
		return (await humanReviewFlagResolver()) === true;
	} catch {
		return false;
	}
}
