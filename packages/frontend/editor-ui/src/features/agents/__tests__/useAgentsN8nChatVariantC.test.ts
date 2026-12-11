import { AGENTS_N8N_CHAT_FLAG } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createPinia, setActivePinia } from 'pinia';

import { usePostHog } from '@/app/stores/posthog.store';
import {
	isAgentsN8nChatVariantCOnceEvaluated,
	n8nChatChannelLabelKey,
	n8nChatConnectLabelKey,
	n8nChatDescriptionKey,
	n8nChatOriginLabelKey,
	n8nChatRemoveLabelKey,
	useAgentsInChat,
	useAgentsN8nChatVariantC,
} from '../composables/useAgentsN8nChatVariantC';

function setVariant(value: string | boolean | undefined) {
	usePostHog().overrides = value === undefined ? {} : { [AGENTS_N8N_CHAT_FLAG]: { value } };
}

describe('useAgentsN8nChatVariantC', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
	});

	it.each([
		['variant-c', true],
		['variant-a', false],
		['variant-b', false],
		['control', false],
		[undefined, false],
	])('for %s, isVariantC=%s', (value, expected) => {
		setVariant(value);
		expect(useAgentsN8nChatVariantC().isVariantC.value).toBe(expected);
	});

	it('turns variant C off while the agents module is inactive', () => {
		useSettingsStore().settings.activeModules = [];
		setVariant('variant-c');
		expect(useAgentsN8nChatVariantC().isVariantC.value).toBe(false);
	});

	it('resolves the guard helper from the variant', async () => {
		setVariant('variant-c');
		await expect(isAgentsN8nChatVariantCOnceEvaluated()).resolves.toBe(true);
		setVariant('variant-a');
		await expect(isAgentsN8nChatVariantCOnceEvaluated()).resolves.toBe(false);
	});
});

describe('useAgentsInChat', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
	});

	it.each([
		['variant-a', true],
		['variant-b', true],
		['variant-c', false],
		['control', false],
		[undefined, false],
	])('for %s, agents in chat=%s', (value, expected) => {
		setVariant(value);
		expect(useAgentsInChat().value).toBe(expected);
	});

	it('keeps agents out of chat while the agents module is inactive', () => {
		useSettingsStore().settings.activeModules = [];
		setVariant('variant-a');
		expect(useAgentsInChat().value).toBe(false);
	});
});

describe('n8n Chat key helpers', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
	});

	it.each([
		[
			'variant-c',
			'agents.channels.n8nChat.labelVariantC',
			'generic.connect',
			'agents.chatChip.remove',
		],
		[
			'variant-a',
			'agents.channels.n8nChat.label',
			'agents.channels.n8nChat.makeAvailable',
			'generic.disconnect',
		],
	])('for %s picks the matching wording', (value, label, connect, remove) => {
		setVariant(value);
		expect(n8nChatChannelLabelKey()).toBe(label);
		expect(n8nChatConnectLabelKey()).toBe(connect);
		expect(n8nChatRemoveLabelKey()).toBe(remove);
	});

	it('follows the flag once it resolves', () => {
		setVariant(undefined);
		const before = n8nChatOriginLabelKey();
		setVariant('variant-c');

		expect(before).toBe('agentSessions.origin.n8nChat');
		expect(n8nChatOriginLabelKey()).toBe('agentSessions.origin.n8nChatVariantC');
		expect(n8nChatDescriptionKey()).toBe('agents.channels.n8nChat.descriptionVariantC');
	});
});
