import {
	getRecommendedSkillsTreatment,
	RECOMMENDED_SKILLS_FLAG,
	SKILLS_DISCOVER_ENABLED_VARIANT,
	SKILLS_DISCOVER_FLAG,
} from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

@Service()
export class SkillsExperimentGate {
	constructor(private readonly postHog: PostHogClient) {}

	async getRecommendationTreatment(user: User) {
		const flags = await this.postHog.getFeatureFlags(user);
		return getRecommendedSkillsTreatment(flags?.[RECOMMENDED_SKILLS_FLAG]);
	}

	async isDiscoveryEnabled(user: User): Promise<boolean> {
		const flags = await this.postHog.getFeatureFlags(user);
		return flags?.[SKILLS_DISCOVER_FLAG] === SKILLS_DISCOVER_ENABLED_VARIANT;
	}
}
