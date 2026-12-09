import { AGENTS_N8N_CHAT_FLAG } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { createPinia, setActivePinia } from 'pinia';

import { usePostHog } from '@/app/stores/posthog.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import {
	useAgentsN8nChatAvailable,
	useAgentsN8nChatEntry,
} from '../composables/useAgentsN8nChatAvailable';
import { useAgentsN8nChatFlag, useAgentsN8nChatVariant } from '../composables/useAgentsN8nChatFlag';

describe('useAgentsN8nChatFlag', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
	});

	it.each([
		['variant', true],
		['variant-b', true],
		['control', false],
		[true, false],
		[false, false],
		[undefined, false],
	])('returns %s → %s', (value, expected) => {
		const posthog = usePostHog();
		posthog.overrides = value === undefined ? {} : { [AGENTS_N8N_CHAT_FLAG]: { value } };
		expect(useAgentsN8nChatFlag().value).toBe(expected);
	});

	it('turns the flag off while the agents module is inactive', () => {
		useSettingsStore().settings.activeModules = [];
		usePostHog().overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-a' } };
		expect(useAgentsN8nChatFlag().value).toBe(false);
	});

	it('turns the flag off while Agents is turned off in the settings', () => {
		useSettingsStore().moduleSettings = {
			agents: { enabled: false, modules: [], knowledgeBaseEnabled: false, proxyEnabled: false },
		};
		usePostHog().overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-a' } };
		expect(useAgentsN8nChatFlag().value).toBe(false);
	});
});

describe('useAgentsN8nChatVariant', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
	});

	it.each([
		['variant-a', true],
		['variant-b', false],
		['control', false],
		[undefined, false],
	])('for %s, isVariantA=%s', (value, expected) => {
		const posthog = usePostHog();
		posthog.overrides = value === undefined ? {} : { [AGENTS_N8N_CHAT_FLAG]: { value } };
		expect(useAgentsN8nChatVariant().isVariantA.value).toBe(expected);
	});

	it('turns variant A off while the agents module is inactive', () => {
		useSettingsStore().settings.activeModules = [];
		usePostHog().overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-a' } };
		expect(useAgentsN8nChatVariant().isVariantA.value).toBe(false);
	});

	it('turns variant A off while Agents is turned off in the settings', () => {
		useSettingsStore().moduleSettings = {
			agents: { enabled: false, modules: [], knowledgeBaseEnabled: false, proxyEnabled: false },
		};
		usePostHog().overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-a' } };
		expect(useAgentsN8nChatVariant().isVariantA.value).toBe(false);
	});
});

describe('useAgentsN8nChatAvailable', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
	});

	function enableFlag() {
		usePostHog().overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-a' } };
	}

	function signIn(globalScopes: string[]) {
		const usersStore = useUsersStore();
		usersStore.addUsers([{ id: 'user-1', globalScopes } as never]);
		usersStore.currentUserId = 'user-1';
	}

	it('stays off while the flag is off, even with execute access', () => {
		signIn(['agent:execute']);
		expect(useAgentsN8nChatAvailable().value).toBe(false);
	});

	it('stays off while the user cannot execute an agent', () => {
		enableFlag();
		signIn(['agent:update']);
		expect(useAgentsN8nChatAvailable().value).toBe(false);
	});

	it('turns on for global execute access', () => {
		enableFlag();
		signIn(['agent:execute']);
		expect(useAgentsN8nChatAvailable().value).toBe(true);
		expect(useAgentsN8nChatEntry().value).toBe(true);
	});

	it('keeps agent threads out of Chat in variant C, and keeps the New chat entry', () => {
		usePostHog().overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-c' } };
		signIn(['agent:execute']);
		expect(useAgentsN8nChatAvailable().value).toBe(false);
		expect(useAgentsN8nChatEntry().value).toBe(true);
	});

	it('turns on when one project grants execute access', () => {
		enableFlag();
		signIn([]);
		useProjectsStore().myProjects = [{ scopes: ['agent:execute'] } as never];
		expect(useAgentsN8nChatAvailable().value).toBe(true);
	});
});
