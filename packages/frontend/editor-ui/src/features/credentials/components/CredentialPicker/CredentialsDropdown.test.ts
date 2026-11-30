import { N8nSelect } from '@n8n/design-system';
import { createTestingPinia } from '@pinia/testing';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';

import CredentialsDropdown from './CredentialsDropdown.vue';

const MANAGED_OPTION = {
	value: 'managed',
	label: 'Gateway credits',
	pill: { text: '100', type: 'default' as const },
};

const CREDENTIAL_OPTION = {
	id: 'cred-1',
	name: 'My OpenAI',
	typeDisplayName: 'OpenAI',
};

const managedTestId = `node-credentials-select-item-${MANAGED_OPTION.value}`;

function renderComponent() {
	return mount(CredentialsDropdown, {
		global: { plugins: [createTestingPinia()] },
		props: {
			credentialOptions: [CREDENTIAL_OPTION],
			selectedCredentialId: null,
			permissions: { create: true },
			managedOption: MANAGED_OPTION,
		},
	});
}

describe('CredentialsDropdown', () => {
	it('resets the filter when the dropdown closes so the managed row shows on reopen', async () => {
		const wrapper = renderComponent();
		const select = wrapper.findComponent(N8nSelect);

		// Managed row is visible with no filter.
		expect(wrapper.find(`[data-test-id="${managedTestId}"]`).exists()).toBe(true);

		// A non-matching filter hides the managed row.
		const filterMethod = select.props('filterMethod') as (query: string) => void;
		filterMethod('zzz');
		await nextTick();
		expect(wrapper.find(`[data-test-id="${managedTestId}"]`).exists()).toBe(false);

		// Closing the dropdown must clear the leftover filter.
		select.vm.$emit('visible-change', false);
		await nextTick();
		expect(wrapper.find(`[data-test-id="${managedTestId}"]`).exists()).toBe(true);
	});

	it('reserves room for the key icon only while a credential is selected', async () => {
		const wrapper = renderComponent();
		const select = wrapper.findComponent(N8nSelect);
		const hasIconClass = () => select.classes().some((c) => c.includes('selectWithIcon'));
		expect(hasIconClass()).toBe(false);

		await wrapper.setProps({ selectedCredentialId: CREDENTIAL_OPTION.id });
		expect(hasIconClass()).toBe(true);

		await wrapper.setProps({ selectedCredentialId: null });
		expect(hasIconClass()).toBe(false);
	});

	it('ranks name prefix matches ahead of project prefix matches and substring matches', async () => {
		const wrapper = mount(CredentialsDropdown, {
			global: { plugins: [createTestingPinia()] },
			props: {
				credentialOptions: [
					{ id: 'line-notify', name: 'Line Notify', typeDisplayName: 'Line' },
					{
						id: 'project-notion',
						name: 'Shared API',
						typeDisplayName: 'API',
						homeProject: { id: 'p1', name: 'Notion Team', type: 'team', icon: null },
					},
					{ id: 'noco', name: 'NocoDB', typeDisplayName: 'NocoDB' },
					{ id: 'notion', name: 'Notion Prod', typeDisplayName: 'Notion' },
					{ id: 'slack', name: 'Slack', typeDisplayName: 'Slack' },
				],
				selectedCredentialId: null,
				permissions: { create: true },
			},
		});

		const select = wrapper.findComponent(N8nSelect);
		const filterMethod = select.props('filterMethod') as (query: string) => void;
		filterMethod('NO');
		await nextTick();

		const renderedIds = wrapper
			.findAll('[data-test-id^="node-credentials-select-item-"]')
			.map((el) => el.attributes('data-test-id'))
			.filter((id) => id !== 'node-credentials-select-item-new');

		expect(renderedIds).toEqual([
			'node-credentials-select-item-noco',
			'node-credentials-select-item-notion',
			'node-credentials-select-item-project-notion',
			'node-credentials-select-item-line-notify',
		]);
	});
});
