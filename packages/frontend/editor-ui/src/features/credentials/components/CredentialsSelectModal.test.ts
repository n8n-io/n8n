/* eslint-disable import-x/no-extraneous-dependencies -- test-only pattern */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { nextTick } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { ICredentialType } from 'n8n-workflow';
import type * as typeAvailabilityPolicies from '@n8n/frontend-module-type-availability-policies';
import {
	mockRestrictedCredentialTypes,
	mockRestrictedNodeTypes,
} from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';

import { mockedStore } from '@/__tests__/utils';
import { useUIStore } from '@/app/stores/ui.store';
import { useCredentialsStore } from '../credentials.store';
import CredentialsSelectModal from './CredentialsSelectModal.vue';

const selectBlur = vi.hoisted(() => vi.fn());
const selectFocus = vi.hoisted(() => vi.fn());

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key} ${Object.values(options.interpolate).join('|')}` : key,
	}),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));

vi.mock('@/app/stores/workflowDocument.store', () => ({
	injectWorkflowDocumentStore: () => ({ value: { workflowId: '' } }),
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiCredentialHelp', () => ({
	useInstanceAiCredentialHelp: () => () => undefined,
}));

vi.mock('@n8n/design-system', async () => {
	const { defineComponent } = await import('vue');

	const slot = defineComponent({ template: '<div><slot /></div>' });

	return {
		N8nDialog: slot,
		N8nDialogBody: slot,
		N8nDialogDescription: slot,
		N8nDialogFooter: slot,
		N8nDialogHeader: slot,
		N8nDialogTitle: slot,
		N8nSpinner: defineComponent({ template: '<div />' }),
		N8nButton: defineComponent({
			name: 'N8nButton',
			props: { label: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
			emits: ['click'],
			template: '<button :disabled="disabled" @click="$emit(\'click\')">{{ label }}</button>',
		}),
		N8nIcon: defineComponent({ template: '<i />' }),
		N8nText: defineComponent({ template: '<span><slot /></span>' }),
	};
});

vi.mock('@n8n/design-system/legacy', async () => {
	const { defineComponent } = await import('vue');

	return {
		N8nSelect: defineComponent({
			name: 'N8nSelect',
			props: {
				modelValue: { type: String, default: '' },
				filterMethod: { type: Function, default: undefined },
				noDataText: { type: String, default: undefined },
			},
			emits: ['update:modelValue', 'visible-change'],
			setup(_, { expose }) {
				expose({ blur: selectBlur, focus: selectFocus });
			},
			template: '<div><slot /><slot name="footer" /></div>',
		}),
		N8nOption: defineComponent({
			props: {
				value: { type: String, required: true },
				label: { type: String, required: true },
				disabled: { type: Boolean, default: false },
			},
			template: `
				<div
					class="el-select-dropdown__item"
					:data-name="value"
					:data-disabled="disabled"
				><slot /></div>
			`,
		}),
	};
});

// The popover and the dialog have their own tests; here they only record what they receive.
vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => ({
	...(await importOriginal<typeof typeAvailabilityPolicies>()),
	RestrictedNodePopover: {
		name: 'RestrictedNodePopover',
		props: ['nodeTypeName', 'restriction', 'kind', 'scopeLabel', 'description', 'anchor'],
		emits: ['contactAdmin'],
		template:
			'<button data-test-id="restricted-marker" @click="$emit(\'contactAdmin\', restriction?.scope ?? \'instance\')" />',
	},
	ContactAdminModal: {
		name: 'ContactAdminModal',
		props: ['open', 'typeName', 'kind', 'audience'],
		emits: ['update:open'],
		template: '<div v-if="open" data-test-id="contact-admin-modal">{{ typeName }}</div>',
	},
}));

const types = [
	{ name: 'airtableApi', displayName: 'Airtable', properties: [] },
	{
		name: 'mailjetEmailApi',
		displayName: 'Mailjet Email',
		properties: [],
		supportedNodes: ['n8n-nodes-base.mailjet'],
	},
	{ name: 'slackApi', displayName: 'Slack', properties: [] },
	{ name: 'zoomApi', displayName: 'Zoom', properties: [] },
] satisfies ICredentialType[];

function mountModal(credentialTypes: ICredentialType[] = types) {
	useCredentialsStore().setCredentialTypes(credentialTypes);
	return mount(CredentialsSelectModal);
}

async function mountLoaded(credentialTypes: ICredentialType[] = types) {
	const wrapper = mountModal(credentialTypes);
	await flushPromises();
	return wrapper;
}

function names(wrapper: ReturnType<typeof mountModal>) {
	return wrapper
		.findAll('[data-test-id="new-credential-type-select-option"]')
		.map((o) => o.attributes('data-name'));
}

function option(wrapper: ReturnType<typeof mountModal>, name: string) {
	return wrapper.find(`[data-test-id="new-credential-type-select-option"][data-name="${name}"]`);
}

async function openList(wrapper: ReturnType<typeof mountModal>) {
	wrapper.findComponent({ name: 'N8nSelect' }).vm.$emit('visible-change', true);
	await nextTick();
}

async function select(wrapper: ReturnType<typeof mountModal>, name: string) {
	wrapper.findComponent({ name: 'N8nSelect' }).vm.$emit('update:modelValue', name);
	await nextTick();
}

async function search(wrapper: ReturnType<typeof mountModal>, query: string) {
	const filterMethod = wrapper.findComponent({ name: 'N8nSelect' }).props('filterMethod') as
		| ((query: string) => void)
		| undefined;
	expect(filterMethod).toBeTypeOf('function');
	filterMethod?.(query);
	await nextTick();
}

function hiddenTypesNotice(wrapper: ReturnType<typeof mountModal>) {
	return wrapper.find('[data-test-id="new-credential-type-hidden-notice"]');
}

function continueButton(wrapper: ReturnType<typeof mountModal>) {
	return wrapper.findComponent({ name: 'N8nButton' });
}

describe('CredentialsSelectModal — restricted credential types', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ createSpy: vi.fn, stubActions: false }));
		selectBlur.mockClear();
		selectFocus.mockClear();
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.fetchCredentialTypes = vi.fn().mockResolvedValue(undefined);
		mockRestrictedCredentialTypes({});
		mockRestrictedNodeTypes({});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('keeps the list hidden while the project policy loads', async () => {
		const policies = mockedStore(useTypeAvailabilityPoliciesStore);
		policies.isLoading = true;

		const wrapper = await mountLoaded();
		expect(names(wrapper)).toEqual([]);

		policies.isLoading = false;
		await flushPromises();
		expect(names(wrapper)).toContain('slackApi');
	});

	it('focuses the search once the project policy loads', async () => {
		vi.useFakeTimers();
		const policies = mockedStore(useTypeAvailabilityPoliciesStore);
		policies.isLoading = true;

		await mountLoaded();
		vi.runAllTimers();
		expect(selectFocus).not.toHaveBeenCalled();

		policies.isLoading = false;
		await flushPromises();
		vi.runAllTimers();
		expect(selectFocus).toHaveBeenCalled();
	});

	it('does not change the project the policy store holds', async () => {
		const policies = mockedStore(useTypeAvailabilityPoliciesStore);

		const wrapper = await mountLoaded();
		wrapper.unmount();

		expect(policies.fetchForProject).not.toHaveBeenCalled();
	});

	it('lists only usable types until a search, then blocked types, then types whose nodes are blocked', async () => {
		mockRestrictedCredentialTypes({ airtableApi: 'instance' });
		mockRestrictedNodeTypes({ 'n8n-nodes-base.mailjet': 'instance' });
		const wrapper = await mountLoaded();

		expect(names(wrapper)).toEqual(['slackApi', 'zoomApi']);
		expect(hiddenTypesNotice(wrapper).text()).toBe('credentialSelectModal.hiddenRestrictedTypes 2');

		await search(wrapper, 'a');
		expect(names(wrapper)).toEqual(['slackApi', 'airtableApi', 'mailjetEmailApi']);
		expect(option(wrapper, 'airtableApi').attributes('data-disabled')).toBe('true');
		expect(option(wrapper, 'mailjetEmailApi').attributes('data-disabled')).toBe('false');
		expect(option(wrapper, 'slackApi').attributes('data-disabled')).toBe('false');
	});

	it('keeps the focus in the search input on a press on a blocked type only', async () => {
		mockRestrictedCredentialTypes({ airtableApi: 'instance' });
		mockRestrictedNodeTypes({ 'n8n-nodes-base.mailjet': 'instance' });
		const wrapper = await mountLoaded();
		await search(wrapper, 'a');

		const blocked = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		option(wrapper, 'airtableApi').element.dispatchEvent(blocked);
		const nodesBlocked = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		option(wrapper, 'mailjetEmailApi').element.dispatchEvent(nodesBlocked);

		expect(blocked.defaultPrevented).toBe(true);
		expect(nodesBlocked.defaultPrevented).toBe(false);
	});

	it('ignores a blocked type that the select still reports, and lets a type with blocked nodes through', async () => {
		mockRestrictedCredentialTypes({ airtableApi: 'instance' });
		mockRestrictedNodeTypes({ 'n8n-nodes-base.mailjet': 'instance' });
		const wrapper = await mountLoaded();

		await select(wrapper, 'airtableApi');
		expect(continueButton(wrapper).props('disabled')).toBe(true);

		await select(wrapper, 'mailjetEmailApi');
		expect(continueButton(wrapper).props('disabled')).toBe(false);

		continueButton(wrapper).vm.$emit('click');
		expect(useUIStore().openNewCredential).toHaveBeenCalledWith(
			'mailjetEmailApi',
			false,
			false,
			undefined,
			undefined,
			undefined,
			undefined,
			expect.any(Object),
		);
	});

	it('explains a blocked type with its scope and a credential popover', async () => {
		mockRestrictedCredentialTypes({ airtableApi: 'project' });
		const wrapper = await mountLoaded();
		await openList(wrapper);
		await search(wrapper, 'air');

		expect(option(wrapper, 'airtableApi').text()).toContain(
			'typeAvailabilityPolicies.restrictedNode.scope.project',
		);
		const popover = option(wrapper, 'airtableApi').findComponent({ name: 'RestrictedNodePopover' });
		expect(popover.props()).toMatchObject({
			nodeTypeName: 'Airtable',
			kind: 'credential',
			restriction: { name: 'airtableApi', scope: 'project' },
			scopeLabel: undefined,
			description: undefined,
		});
	});

	it('explains a type whose nodes are blocked, naming the nodes, and asks their admin', async () => {
		mockRestrictedNodeTypes({ 'n8n-nodes-base.mailjet': 'instance' });
		const wrapper = await mountLoaded();
		await openList(wrapper);
		await search(wrapper, 'mail');

		expect(option(wrapper, 'mailjetEmailApi').text()).toContain(
			'typeAvailabilityPolicies.restrictedCredentialType.nodesRestricted.scope',
		);
		const popover = option(wrapper, 'mailjetEmailApi').findComponent({
			name: 'RestrictedNodePopover',
		});
		expect(popover.props()).toMatchObject({
			nodeTypeName: 'Mailjet Email',
			kind: 'node',
			restriction: { name: 'n8n-nodes-base.mailjet', scope: 'instance' },
			scopeLabel: 'typeAvailabilityPolicies.restrictedCredentialType.nodesRestricted.scope',
			description:
				'typeAvailabilityPolicies.restrictedCredentialType.nodesRestricted.description n8n-nodes-base.mailjet',
		});

		await popover.find('button').trigger('click');
		await flushPromises();

		expect(selectBlur).toHaveBeenCalled();
		const dialog = wrapper.findComponent({ name: 'ContactAdminModal' });
		expect(dialog.props()).toMatchObject({
			open: true,
			kind: 'node',
			typeName: 'n8n-nodes-base.mailjet',
			audience: 'instance',
		});
	});

	it('keeps a selected type whose nodes are blocked in the list after the search clears, and leaves it out of the count', async () => {
		mockRestrictedCredentialTypes({ airtableApi: 'instance' });
		mockRestrictedNodeTypes({ 'n8n-nodes-base.mailjet': 'instance' });
		const wrapper = await mountLoaded();

		await search(wrapper, 'mail');
		await select(wrapper, 'mailjetEmailApi');
		await search(wrapper, '');

		expect(names(wrapper)).toEqual(['slackApi', 'zoomApi', 'mailjetEmailApi']);
		expect(hiddenTypesNotice(wrapper).text()).toBe('credentialSelectModal.hiddenRestrictedTypes 1');
	});

	it('shows no hidden-types line when no type is restricted', async () => {
		const wrapper = await mountLoaded();

		expect(names(wrapper)).toEqual(['airtableApi', 'mailjetEmailApi', 'slackApi', 'zoomApi']);
		expect(hiddenTypesNotice(wrapper).exists()).toBe(false);
	});

	it('says that no type is available when every type is restricted, and only without a search', async () => {
		mockRestrictedCredentialTypes({
			airtableApi: 'instance',
			slackApi: 'instance',
			zoomApi: 'instance',
		});
		mockRestrictedNodeTypes({ 'n8n-nodes-base.mailjet': 'instance' });
		const wrapper = await mountLoaded();
		const typeSelect = () => wrapper.findComponent({ name: 'N8nSelect' });

		expect(names(wrapper)).toEqual([]);
		expect(typeSelect().props('noDataText')).toBe('credentialSelectModal.noAvailableTypes');

		await search(wrapper, 'xyz');
		expect(typeSelect().props('noDataText')).toBeUndefined();
	});

	it('shows the default list and the line again when the search is cleared', async () => {
		mockRestrictedCredentialTypes({ airtableApi: 'instance' });
		const wrapper = await mountLoaded();

		await search(wrapper, 'air');
		expect(names(wrapper)).toEqual(['airtableApi']);
		expect(hiddenTypesNotice(wrapper).exists()).toBe(false);

		await search(wrapper, '  ');
		expect(names(wrapper)).toEqual(['mailjetEmailApi', 'slackApi', 'zoomApi']);
		expect(hiddenTypesNotice(wrapper).exists()).toBe(true);
	});
});

describe('CredentialsSelectModal — search', () => {
	const searchTypes = [
		{ name: 'lineNotifyOAuth2Api', displayName: 'Line Notify OAuth2 API', properties: [] },
		{ name: 'nocoDb', displayName: 'NocoDB', properties: [] },
		{ name: 'notionApi', displayName: 'Notion API', properties: [] },
		{ name: 'serviceNowOAuth2Api', displayName: 'ServiceNow OAuth2 API', properties: [] },
		{ name: 'slackApi', displayName: 'Slack', properties: [] },
		{ name: 'snowflake', displayName: 'Snowflake', properties: [] },
	] satisfies ICredentialType[];

	beforeEach(() => {
		setActivePinia(createTestingPinia({ createSpy: vi.fn, stubActions: false }));
		selectBlur.mockClear();
		selectFocus.mockClear();
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.fetchCredentialTypes = vi.fn().mockResolvedValue(undefined);
		mockRestrictedCredentialTypes({});
		mockRestrictedNodeTypes({});
	});

	it('filters options by query and restores the full list when cleared', async () => {
		const wrapper = await mountLoaded(searchTypes);

		expect(names(wrapper)).toEqual([
			'lineNotifyOAuth2Api',
			'nocoDb',
			'notionApi',
			'serviceNowOAuth2Api',
			'slackApi',
			'snowflake',
		]);

		await search(wrapper, 'Notion');
		expect(names(wrapper)).toEqual(['notionApi']);

		await search(wrapper, '');
		expect(names(wrapper)).toEqual([
			'lineNotifyOAuth2Api',
			'nocoDb',
			'notionApi',
			'serviceNowOAuth2Api',
			'slackApi',
			'snowflake',
		]);
	});

	// Regression test for IAM-2011: prefix matches must appear before substring matches.
	it('lists credential types that start with the query ahead of substring matches', async () => {
		const wrapper = await mountLoaded(searchTypes);

		await search(wrapper, 'NO');

		expect(names(wrapper)).toEqual([
			'nocoDb',
			'notionApi',
			'lineNotifyOAuth2Api',
			'serviceNowOAuth2Api',
			'snowflake',
		]);
	});

	it('keeps multi-word substring matches available below prefix matches', async () => {
		const wrapper = await mountLoaded([
			{ name: 'googleSheetsOAuth2Api', displayName: 'Google Sheets OAuth2 API', properties: [] },
			{ name: 'sheetDbApi', displayName: 'SheetDB API', properties: [] },
			{ name: 'smartsheetApi', displayName: 'Smartsheet API', properties: [] },
		]);

		await search(wrapper, 'Sheets');
		expect(names(wrapper)).toEqual(['googleSheetsOAuth2Api']);

		await search(wrapper, 'Sheet');
		expect(names(wrapper)).toEqual(['sheetDbApi', 'googleSheetsOAuth2Api', 'smartsheetApi']);
	});

	it('ignores surrounding whitespace in the search query', async () => {
		const wrapper = await mountLoaded(searchTypes);

		await search(wrapper, '  no  ');
		expect(names(wrapper)).toEqual([
			'nocoDb',
			'notionApi',
			'lineNotifyOAuth2Api',
			'serviceNowOAuth2Api',
			'snowflake',
		]);

		await search(wrapper, '   ');
		expect(names(wrapper)).toEqual([
			'lineNotifyOAuth2Api',
			'nocoDb',
			'notionApi',
			'serviceNowOAuth2Api',
			'slackApi',
			'snowflake',
		]);
	});

	it('clears the search query and restores the full list when the dropdown closes', async () => {
		const wrapper = await mountLoaded(searchTypes);

		await search(wrapper, 'Notion');
		expect(names(wrapper)).toEqual(['notionApi']);

		wrapper.findComponent({ name: 'N8nSelect' }).vm.$emit('visible-change', false);
		await nextTick();

		expect(names(wrapper)).toEqual([
			'lineNotifyOAuth2Api',
			'nocoDb',
			'notionApi',
			'serviceNowOAuth2Api',
			'slackApi',
			'snowflake',
		]);
	});

	it('ranks prefix matches within each usability group so restricted types stay below usable ones', async () => {
		const mixedTypes = [
			...searchTypes,
			{
				name: 'mailjetNotifyApi',
				displayName: 'Mailjet Notify',
				properties: [],
				supportedNodes: ['n8n-nodes-base.mailjet'],
			},
			{
				name: 'nodeBlockedNotionApi',
				displayName: 'Notion Blocked Nodes',
				properties: [],
				supportedNodes: ['n8n-nodes-base.mailjet'],
			},
		] satisfies ICredentialType[];

		mockRestrictedCredentialTypes({ nocoDb: 'instance', serviceNowOAuth2Api: 'instance' });
		mockRestrictedNodeTypes({ 'n8n-nodes-base.mailjet': 'instance' });
		const wrapper = await mountLoaded(mixedTypes);

		await search(wrapper, 'NO');

		expect(names(wrapper)).toEqual([
			// Usable: prefix first, then substring (A–Z)
			'notionApi',
			'lineNotifyOAuth2Api',
			'snowflake',
			// Blocked: prefix first, then substring (A–Z)
			'nocoDb',
			'serviceNowOAuth2Api',
			// Nodes blocked: prefix first, then substring (A–Z)
			'nodeBlockedNotionApi',
			'mailjetNotifyApi',
		]);
	});
});
