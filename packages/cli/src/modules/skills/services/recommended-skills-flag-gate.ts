import {
	getRecommendedSkillsTreatment,
	RECOMMENDED_SKILLS_FLAG,
	RECOMMENDED_SKILLS_VARIANTS,
} from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

@Service()
export class RecommendedSkillsFlagGate {
	constructor(private readonly postHog: PostHogClient) {}

	async getTreatment(user: User) {
		const flags = await this.postHog.getFeatureFlags(user);
		return getRecommendedSkillsTreatment(flags?.[RECOMMENDED_SKILLS_FLAG]);
	}

	async isDiscoveryEnabled(user: User): Promise<boolean> {
		return (await this.getTreatment(user)) === RECOMMENDED_SKILLS_VARIANTS.discovery;
	}
}
