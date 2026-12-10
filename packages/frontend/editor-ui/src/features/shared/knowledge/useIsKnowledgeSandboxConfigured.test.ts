import type { FrontendModuleSettings } from '@n8n/api-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useIsKnowledgeSandboxConfigured } from './useIsKnowledgeSandboxConfigured';

const settingsState = vi.hoisted(() => ({ moduleSettings: {} as FrontendModuleSettings }));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({ moduleSettings: settingsState.moduleSettings }),
}));

const limits = { maxFileSizeBytes: 1, maxFilesPerUpload: 1, maxTotalSizeBytes: 1 };

describe('useIsKnowledgeSandboxConfigured', () => {
	beforeEach(() => {
		settingsState.moduleSettings = {};
	});

	it.each([
		{ sandboxConfigured: true, expected: true },
		{ sandboxConfigured: false, expected: false },
	])(
		'is $expected when the backend reports $sandboxConfigured',
		({ sandboxConfigured, expected }) => {
			settingsState.moduleSettings = { knowledge: { limits, sandboxConfigured } };

			expect(useIsKnowledgeSandboxConfigured().value).toBe(expected);
		},
	);

	it('is false without knowledge module settings', () => {
		expect(useIsKnowledgeSandboxConfigured().value).toBe(false);
	});
});
