import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { describe, it, expect, vi } from 'vitest';
import type { AgentApproval } from '@n8n/api-types';

import AgentApprovalSelector, {
	type ApprovalEntryOption,
} from '../components/AgentApprovalSelector.vue';

vi.mock('@n8n/i18n', () => {
	const i18n = { baseText: (key: string) => key };
	return { useI18n: () => i18n, i18n, i18nInstance: { install: vi.fn() } };
});

vi.mock('@n8n/design-system', async () => {
	const { defineComponent } = await import('vue');

	function itemSelect(name: string) {
		return defineComponent({
			name,
			props: {
				modelValue: { type: [String, Number, Array], default: undefined },
				items: { type: Array, default: () => [] },
				multiple: { type: Boolean, default: false },
			},
			emits: ['update:modelValue'],
			setup(props, { emit, attrs }) {
				function pick(value: string) {
					if (!props.multiple) {
						emit('update:modelValue', value);
						return;
					}
					const current = Array.isArray(props.modelValue) ? props.modelValue : [];
					emit('update:modelValue', [...current, value]);
				}
				return { pick, attrs };
			},
			template: `
				<div :data-testid="attrs['data-test-id']">
					<button
						v-for="item in items"
						:key="item.value"
						type="button"
						:data-value="item.value"
						@click="pick(item.value)"
					>
						{{ item.label }}
					</button>
				</div>
			`,
		});
	}

	return {
		N8nText: { template: '<span><slot /></span>' },
		N8nSelect2: itemSelect('N8nSelect2'),
		N8nCombobox: itemSelect('N8nCombobox'),
	};
});

const OPTIONS: ApprovalEntryOption[] = [
	{ label: 'Send a DM', value: 'send_dm' },
	{ label: 'Send to a channel', value: 'send_channel_message' },
];

function renderComponent({
	modelValue,
	options = OPTIONS,
	selectionOnly = false,
}: {
	modelValue?: AgentApproval;
	options?: ApprovalEntryOption[];
	selectionOnly?: boolean;
} = {}) {
	return mount(AgentApprovalSelector, {
		props: {
			modelValue,
			options,
			label: 'label',
			hint: 'hint',
			placeholder: 'placeholder',
			testIdPrefix: 'approval',
			selectionOnly,
		},
	});
}

function pickMode(wrapper: ReturnType<typeof renderComponent>, mode: string) {
	return wrapper.find(`[data-testid="approval-mode"] [data-value="${mode}"]`).trigger('click');
}

describe('AgentApprovalSelector', () => {
	it('reports no approval and a valid state for the disabled mode', async () => {
		const wrapper = renderComponent({ modelValue: { mode: 'global' } });

		await pickMode(wrapper, 'disabled');

		expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([undefined]);
		expect(wrapper.emitted('update:valid')?.at(-1)).toEqual([true]);
	});

	it('reports the selected mode as invalid until something is selected', async () => {
		const wrapper = renderComponent();

		await pickMode(wrapper, 'selected');
		expect(wrapper.emitted('update:valid')?.at(-1)).toEqual([false]);

		await wrapper.find('[data-testid="approval-tools"] [data-value="send_dm"]').trigger('click');

		expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
			{ mode: 'selected', tools: ['send_dm'] },
		]);
		expect(wrapper.emitted('update:valid')?.at(-1)).toEqual([true]);
	});

	it('announces the mode so a caller can load its entries lazily', async () => {
		const wrapper = renderComponent();

		await pickMode(wrapper, 'selected');

		expect(wrapper.emitted('update:mode')?.at(-1)).toEqual(['selected']);
	});

	it('hides the entry list unless the mode needs one', async () => {
		const wrapper = renderComponent();

		expect(wrapper.find('[data-testid="approval-tools"]').exists()).toBe(false);

		await pickMode(wrapper, 'global');
		expect(wrapper.find('[data-testid="approval-tools"]').exists()).toBe(false);

		await pickMode(wrapper, 'selected');
		expect(wrapper.find('[data-testid="approval-tools"]').exists()).toBe(true);
	});

	it('drops selections the caller stops offering', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'selected', tools: ['send_dm', 'send_channel_message'] },
		});

		await wrapper.setProps({ options: [OPTIONS[0]] });
		await nextTick();

		expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
			{ mode: 'selected', tools: ['send_dm'] },
		]);
	});

	it('prunes stale entries that are absent from the options at mount', () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'selected', tools: ['send_dm', 'gone'] },
			options: OPTIONS,
		});

		expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
			{ mode: 'selected', tools: ['send_dm'] },
		]);
	});

	it('keeps a saved selection while the entries have not arrived yet', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'selected', tools: ['send_dm'] },
			options: [],
		});

		await wrapper.setProps({ options: [] });
		await nextTick();

		expect(wrapper.emitted('update:modelValue')).toBeUndefined();
	});

	it('shows the caller’s error only while the mode needs entries', async () => {
		const wrapper = renderComponent();

		await wrapper.setProps({ error: 'Could not load' });
		expect(wrapper.text()).not.toContain('Could not load');

		await pickMode(wrapper, 'selected');
		expect(wrapper.text()).toContain('Could not load');
	});

	it('shows all saved global actions without changing the approval', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'global' },
			selectionOnly: true,
			options: [],
		});

		await wrapper.setProps({ options: OPTIONS });

		expect(wrapper.find('[data-testid="approval-mode"]').exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'N8nCombobox' }).props('modelValue')).toEqual([
			'send_dm',
			'send_channel_message',
		]);
		expect(wrapper.emitted('update:modelValue')).toBeUndefined();
	});

	it('ignores a typed name that is not an offered tool', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'selected', tools: ['send_dm'] },
		});

		wrapper
			.findComponent({ name: 'N8nCombobox' })
			.vm.$emit('update:modelValue', ['send_dm', 'foo']);
		await nextTick();

		expect(wrapper.findComponent({ name: 'N8nCombobox' }).props('modelValue')).toEqual(['send_dm']);
		expect(wrapper.emitted('update:modelValue')).toBeUndefined();
	});

	it('keeps a saved tool when a typed name arrives before the entries', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'selected', tools: ['send_dm'] },
			options: [],
		});

		wrapper
			.findComponent({ name: 'N8nCombobox' })
			.vm.$emit('update:modelValue', ['send_dm', 'foo']);
		await nextTick();

		expect(wrapper.findComponent({ name: 'N8nCombobox' }).props('modelValue')).toEqual(['send_dm']);
		expect(wrapper.emitted('update:modelValue')).toBeUndefined();
	});

	it('does not keep a typed name while the entries have not arrived', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'selected', tools: ['send_dm'] },
			options: [],
		});

		wrapper.findComponent({ name: 'N8nCombobox' }).vm.$emit('update:modelValue', ['foo']);
		await nextTick();

		expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([{ mode: 'selected', tools: [] }]);
		expect(wrapper.emitted('update:valid')?.at(-1)).toEqual([false]);
	});

	it.each([
		{
			label: 'the actions are shown',
			options: OPTIONS,
			typed: ['send_dm', 'send_channel_message', 'foo'],
		},
		{
			label: 'the actions have not loaded',
			options: [] as ApprovalEntryOption[],
			typed: ['foo'],
		},
	])(
		'keeps a global approval when typed text is not an action and $label',
		async ({ options, typed }) => {
			const wrapper = renderComponent({
				modelValue: { mode: 'global' },
				selectionOnly: true,
				options,
			});

			wrapper.findComponent({ name: 'N8nCombobox' }).vm.$emit('update:modelValue', typed);
			await nextTick();

			expect(wrapper.emitted('update:modelValue')).toBeUndefined();
			expect(wrapper.emitted('update:valid')).toEqual([[true]]);
		},
	);

	it('keeps a global approval when a typed tag is moved to the end', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'global' },
			selectionOnly: true,
		});

		wrapper
			.findComponent({ name: 'N8nCombobox' })
			.vm.$emit('update:modelValue', ['send_channel_message', 'send_dm']);
		await nextTick();

		expect(wrapper.emitted('update:modelValue')).toBeUndefined();
		expect(wrapper.emitted('update:valid')).toEqual([[true]]);
	});

	it('lets the entry picker narrow a saved global approval', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'global' },
			selectionOnly: true,
		});

		wrapper.findComponent({ name: 'N8nCombobox' }).vm.$emit('update:modelValue', ['send_dm']);
		await nextTick();

		expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
			{ mode: 'selected', tools: ['send_dm'] },
		]);
	});

	it('reports a cleared selection as invalid when there is no mode picker', async () => {
		const wrapper = renderComponent({
			modelValue: { mode: 'global' },
			selectionOnly: true,
		});

		wrapper.findComponent({ name: 'N8nCombobox' }).vm.$emit('update:modelValue', []);
		await nextTick();

		expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([{ mode: 'selected', tools: [] }]);
		expect(wrapper.emitted('update:valid')?.at(-1)).toEqual([false]);
	});
});
