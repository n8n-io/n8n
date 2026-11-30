import { SKILL_SYNC_FLAG } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import type { FeatureFlags } from 'n8n-workflow';

import { CliFeatureFlagService } from '@/services/feature-flag.service';

import { SkillSyncSettingsService } from './skill-sync-settings.service';
import { SkillsGate } from './skills-gate';

/**
 * Whether a user can use Skill Sync: skills are on, the admin switch is on, and the per-user
 * flag `SKILL_SYNC_FLAG` is on via {@link CliFeatureFlagService}.
 */
@Service()
export class SkillSyncFlagGate {
	constructor(
		private readonly skillsGate: SkillsGate,
		private readonly featureFlags: CliFeatureFlagService,
		private readonly skillSyncSettings: SkillSyncSettingsService,
	) {}

	async isEnabled(user: User): Promise<boolean> {
		if (!this.isAvailable) return false;
		const { featureFlags } = await this.featureFlags.resolveAll(user);
		return this.isEnabledForFlags(featureFlags);
	}

	isEnabledForFlags(flags: FeatureFlags | undefined): boolean {
		return flags?.[SKILL_SYNC_FLAG] === true && this.isAvailable;
	}

	/**
	 * The instance part of the gate: skills and the Skill Sync switch, without the flag of a
	 * user. For a caller that has no user, such as the MCP consent screen.
	 */
	get isAvailable(): boolean {
		return this.skillsGate.isEnabled && this.skillSyncSettings.isEnabled();
	}

	// 404, not 403: a surface behind a flag that is off looks unknown, not forbidden.
	async assertEnabled(user: User): Promise<void> {
		if (!(await this.isEnabled(user))) throw new NotFoundError('Not found');
	}
}
