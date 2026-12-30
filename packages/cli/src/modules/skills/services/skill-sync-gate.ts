import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';

import { SkillSyncSettingsService } from './skill-sync-settings.service';
import { SkillsGate } from './skills-gate';

/** Whether Skill Sync is on: skills are on and the admin Skill Sync switch is on. */
@Service()
export class SkillSyncGate {
	constructor(
		private readonly skillsGate: SkillsGate,
		private readonly skillSyncSettings: SkillSyncSettingsService,
	) {}

	get isEnabled(): boolean {
		return this.skillsGate.isEnabled && this.skillSyncSettings.isEnabled();
	}

	// 404, not 403: a surface behind a switch that is off looks unknown, not forbidden.
	assertEnabled(): void {
		if (!this.isEnabled) throw new NotFoundError('Not found');
	}
}
