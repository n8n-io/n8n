import { WORKFLOWS_IN_SKILLS_ENABLED_VARIANT, WORKFLOWS_IN_SKILLS_FLAG } from '@n8n/api-types';
import { Service } from '@n8n/di';

import { CliFeatureFlagService } from '@/services/feature-flag.service';

import { SkillsGate } from './skills-gate';

@Service()
export class WorkflowsInSkillsFlagGate {
	constructor(
		private readonly skillsGate: SkillsGate,
		private readonly featureFlags: CliFeatureFlagService,
	) {}

	async isEnabled(): Promise<boolean> {
		return (
			this.skillsGate.isEnabled &&
			(await this.featureFlags.getValue<boolean | string>(WORKFLOWS_IN_SKILLS_FLAG)) ===
				WORKFLOWS_IN_SKILLS_ENABLED_VARIANT
		);
	}
}
