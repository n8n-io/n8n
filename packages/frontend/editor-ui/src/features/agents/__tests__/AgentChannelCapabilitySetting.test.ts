import { mount } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';

import AgentChannelCapabilitySetting from '../components/AgentChannelCapabilitySetting.vue';

vi.mock('@n8n/i18n', () => {
	const i18n = { baseText: (key: string) => key };
	return { useI18n: () => i18n, i18n, i18nInstance: { install: vi.fn() } };
});

vi.mock('@n8n/design-system', async () => {
	const { defineComponent } = await import('vue');
	return {
		N8nText: { template: '<span><slot /></span>' },
		N8nSwitch: defineComponent({
			props: { modelValue: { type: Boolean, default: false } },
			emits: ['update:modelValue'],
			template: `<button
				type="button"
				:data-testid="$attrs['data-test-id']"
				@click="$emit('update:modelValue', !modelValue)"
			/>`,
		}),
		N8nCheckbox: defineComponent({
			props: { modelValue: { type: Boolean, default: false } },
			emits: ['update:modelValue'],
			template: `<button
				type="button"
				:data-testid="$attrs['data-test-id']"
				:data-checked="String(modelValue)"
				@click="$emit('update:modelValue', !modelValue)"
			><slot name="label" /></button>`,
		}),
	};
});

vi.mock('../components/AgentFormSettingRow.vue', () => ({
	default: { template: '<div><slot /></div>' },
}));

const capabilities = ['search_users', 'send_dm', 'send_channel_message'];

function lastEmit(wrapper: ReturnType<typeof mount>, event: string) {
	const calls = wrapper.emitted(event);
	return calls?.[calls.length - 1]?.[0];
}

describe('AgentChannelCapabilitySetting', () => {
	it('allows every capability when the restriction is turned on', async () => {
		const wrapper = mount(AgentChannelCapabilitySetting, {
			props: { capabilities, modelValue: undefined },
		});

		await wrapper.get('[data-testid="agent-channel-capabilities-toggle"]').trigger('click');

		expect(lastEmit(wrapper, 'update:modelValue')).toEqual(capabilities);
	});

	it('allows every capability again when the restriction is turned off', async () => {
		const wrapper = mount(AgentChannelCapabilitySetting, {
			props: { capabilities, modelValue: ['send_dm'] },
		});

		await wrapper.get('[data-testid="agent-channel-capabilities-toggle"]').trigger('click');

		expect(lastEmit(wrapper, 'update:modelValue')).toBeUndefined();
	});

	it('withholds a capability when its box is unchecked, keeping platform order', async () => {
		const wrapper = mount(AgentChannelCapabilitySetting, {
			props: { capabilities, modelValue: [...capabilities] },
		});

		await wrapper.get('[data-testid="agent-channel-capability-send_dm"]').trigger('click');

		expect(lastEmit(wrapper, 'update:modelValue')).toEqual([
			'search_users',
			'send_channel_message',
		]);
	});

	it('reports invalid when the restriction allows nothing', async () => {
		const wrapper = mount(AgentChannelCapabilitySetting, {
			props: { capabilities, modelValue: ['send_dm'] },
		});

		expect(lastEmit(wrapper, 'update:valid')).toBe(true);

		await wrapper.get('[data-testid="agent-channel-capability-send_dm"]').trigger('click');
		await wrapper.setProps({ modelValue: [] });

		expect(lastEmit(wrapper, 'update:valid')).toBe(false);
	});
});
