import { N8nCombobox2 } from '@n8n/design-system';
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
		const select = wrapper.findComponent(N8nCombobox2);

		select.vm.$emit('update:open', true);
		await nextTick();
		// Managed row is visible with no filter.
		expect(wrapper.find(`[data-test-id="${managedTestId}"]`).exists()).toBe(true);

		// A non-matching filter hides the managed row.
		select.vm.$emit('update:searchTerm', 'zzz');
		await nextTick();
		expect(wrapper.find(`[data-test-id="${managedTestId}"]`).exists()).toBe(false);

		// Closing the dropdown must clear the leftover filter.
		select.vm.$emit('update:open', false);
		await nextTick();
		select.vm.$emit('update:open', true);
		await nextTick();
		expect(wrapper.find(`[data-test-id="${managedTestId}"]`).exists()).toBe(true);
	});

	it('reserves room for the key icon only while a credential is selected', async () => {
		const wrapper = renderComponent();
		const hasIconClass = () => wrapper.find('[class*="selectWithIcon"]').exists();
		expect(hasIconClass()).toBe(false);

		await wrapper.setProps({ selectedCredentialId: CREDENTIAL_OPTION.id });
		expect(hasIconClass()).toBe(true);

		await wrapper.setProps({ selectedCredentialId: null });
		expect(hasIconClass()).toBe(false);
	});
});
