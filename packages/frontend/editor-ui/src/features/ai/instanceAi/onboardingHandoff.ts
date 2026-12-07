// Experiment cleanup (162_onboarding_builds_prompt)
import { validate as isUuid, version } from 'uuid';

export function getOnboardingBuildId(hash: string | undefined): string | undefined {
	const id = /^#onboardingBuild=([\w-]+)$/.exec(hash ?? '')?.[1];
	return id && isUuid(id) && version(id) === 4 ? id : undefined;
}
// EOF Experiment cleanup
