import { KNOWLEDGE_COLLECTIONS_FLAG, type FrontendModuleSettings } from '@n8n/api-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCollectionsAvailability, useIsCollectionsEnabled } from './useCollectionsAvailability';

const flagValues = vi.hoisted(() => new Map<string, boolean>());
const activeModules = vi.hoisted(() => new Set<string>());
const settingsState = vi.hoisted(() => ({ moduleSettings: {} as FrontendModuleSettings }));

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({ isFeatureEnabled: (flag: string) => flagValues.get(flag) === true }),
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({
		isModuleActive: (name: string) => activeModules.has(name),
		moduleSettings: settingsState.moduleSettings,
		// Same rule as the real store.
		get isAgentsEnabled() {
			return activeModules.has('agents') && settingsState.moduleSettings.agents?.enabled !== false;
		},
	}),
}));

const limits = { maxFileSizeBytes: 1, maxFilesPerUpload: 1, maxTotalSizeBytes: 1 };

function turnAgentsOff() {
	settingsState.moduleSettings = {
		...settingsState.moduleSettings,
		agents: { enabled: false } as FrontendModuleSettings['agents'],
	};
}

describe('useIsCollectionsEnabled', () => {
	beforeEach(() => {
		flagValues.clear();
		activeModules.clear();
		activeModules.add('agents');
		settingsState.moduleSettings = { knowledge: { limits, collectionsSwitchEnabled: true } };
	});

	it('is on with the flag on and the knowledge module active', () => {
		flagValues.set(KNOWLEDGE_COLLECTIONS_FLAG, true);
		activeModules.add('knowledge');

		expect(useIsCollectionsEnabled().value).toBe(true);
	});

	it('is off by default', () => {
		activeModules.add('knowledge');

		expect(useIsCollectionsEnabled().value).toBe(false);
	});

	it('is on with the operator override and the flag off', () => {
		activeModules.add('knowledge');
		settingsState.moduleSettings = {
			knowledge: { limits, collectionsEnabled: true, collectionsSwitchEnabled: true },
		};

		expect(useIsCollectionsEnabled().value).toBe(true);
	});

	it('is off while the knowledge module is off', () => {
		flagValues.set(KNOWLEDGE_COLLECTIONS_FLAG, true);
		settingsState.moduleSettings = { knowledge: { limits, collectionsEnabled: true } };

		expect(useIsCollectionsEnabled().value).toBe(false);
	});

	it('is off while an admin has Agents off', () => {
		flagValues.set(KNOWLEDGE_COLLECTIONS_FLAG, true);
		activeModules.add('knowledge');
		turnAgentsOff();

		expect(useIsCollectionsEnabled().value).toBe(false);
	});
});

describe('useCollectionsAvailability', () => {
	beforeEach(() => {
		flagValues.clear();
		activeModules.clear();
		activeModules.add('knowledge');
		activeModules.add('agents');
		settingsState.moduleSettings = { knowledge: { limits, collectionsSwitchEnabled: true } };
		flagValues.set(KNOWLEDGE_COLLECTIONS_FLAG, true);
	});

	it('is enabled with the flag, both modules and Agents on', () => {
		expect(useCollectionsAvailability().value).toBe('enabled');
	});

	it('is agentsOff while an admin has Agents off', () => {
		turnAgentsOff();

		expect(useCollectionsAvailability().value).toBe('agentsOff');
	});

	it('is switchOff while an admin has the collections switch off', () => {
		settingsState.moduleSettings = { knowledge: { limits, collectionsSwitchEnabled: false } };

		expect(useCollectionsAvailability().value).toBe('switchOff');
	});

	it('is agentsOff while Agents and the collections switch are both off', () => {
		settingsState.moduleSettings = { knowledge: { limits, collectionsSwitchEnabled: false } };
		turnAgentsOff();

		expect(useCollectionsAvailability().value).toBe('agentsOff');
	});

	it('is unavailable while the agents module is off, whatever the switch says', () => {
		activeModules.delete('agents');

		expect(useCollectionsAvailability().value).toBe('unavailable');
	});

	it('is unavailable with Agents off and the flag off, so the row stays hidden', () => {
		flagValues.clear();
		turnAgentsOff();

		expect(useCollectionsAvailability().value).toBe('unavailable');
	});
});
