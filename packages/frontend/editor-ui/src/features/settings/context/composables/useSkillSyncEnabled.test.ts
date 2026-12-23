import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSkillSyncEnabled } from './useSkillSyncEnabled';

const moduleSettings: { skills?: { skillSyncEnabled: boolean; skillSyncManagedByEnv: boolean } } =
	{};

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({ moduleSettings }),
}));

describe('useSkillSyncEnabled', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		moduleSettings.skills = undefined;
	});

	it.each([
		{ switchOn: true, enabled: true },
		{ switchOn: false, enabled: false },
		{ switchOn: undefined, enabled: false },
	])('is $enabled when the switch is $switchOn', ({ switchOn, enabled }) => {
		moduleSettings.skills =
			switchOn === undefined
				? undefined
				: { skillSyncEnabled: switchOn, skillSyncManagedByEnv: false };

		expect(useSkillSyncEnabled().value).toBe(enabled);
	});
});
