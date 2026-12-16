import { N8nDialog } from '@n8n/design-system';
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h, inject, Teleport } from 'vue';
import { ParameterInputModalContextKey } from '@/app/constants/injectionKeys';

import AgentModal from '../components/modals/AgentModal.vue';
import AgentModalMultiStep from '../components/modals/AgentModalMultiStep.vue';

vi.mock('@n8n/design-system', async () => {
	const { defineComponent, nextTick, onMounted, ref } = await import('vue');
	// The design system re-exports this primitive. Use that component so a nested
	// dialog still pauses focus.
	const { FocusScope } = await import('@n8n/design-system/components/FocusScope');
	return {
		N8nDialog: defineComponent({
			props: {
				open: Boolean,
				size: String,
				containerClass: String,
				trapFocus: Boolean,
				disableOutsidePointerEvents: Boolean,
				showCloseButton: {
					type: Boolean,
					default: true,
				},
			},
			emits: ['update:open', 'escapeKeyDown', 'interactOutside', 'openAutoFocus'],
			setup(_, { emit }) {
				const dialog = ref<HTMLElement>();
				const escapePrevented = ref(false);
				onMounted(() => {
					const event = new Event('open-auto-focus', { cancelable: true });
					emit('openAutoFocus', event);
					if (!event.defaultPrevented) {
						void nextTick(() =>
							dialog.value?.querySelector<HTMLElement>('button:not([disabled])')?.focus(),
						);
					}
				});
				function pressEscape() {
					const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
					emit('escapeKeyDown', event);
					escapePrevented.value = event.defaultPrevented;
				}
				return { dialog, escapePrevented, pressEscape };
			},
			template: `
				<section
					ref="dialog"
					v-if="open"
					role="dialog"
					:class="containerClass"
					:data-size="size"
					:data-trap-focus="trapFocus"
					:data-disable-outside-pointer-events="disableOutsidePointerEvents"
					:data-escape-prevented="escapePrevented"
				>
					<slot />
					<button
						v-if="showCloseButton"
						data-testid="dialog-close-button"
						@click="$emit('update:open', false)"
					/>
					<button data-test-id="dialog-escape" @click="pressEscape" />
					<button data-test-id="dialog-dismiss" @click="$emit('update:open', false)" />
				</section>
			`,
		}),
		N8nDialogHeader: defineComponent({ template: '<header><slot /></header>' }),
		N8nDialogBody: defineComponent({ template: '<div><slot /></div>' }),
		N8nDialogFooter: defineComponent({ template: '<footer><slot /></footer>' }),
		N8nDialogTitle: defineComponent({ template: '<div><slot /></div>' }),
		N8nButton: defineComponent({
			props: ['disabled'],
			emits: ['click'],
			template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
		}),
		N8nInlineTextEdit: defineComponent({
			props: ['modelValue', 'disabled'],
			emits: ['update:modelValue'],
			template: `
				<input
					data-test-id="agent-modal-title-input"
					:value="modelValue"
					:disabled="disabled"
					@input="$emit('update:modelValue', $event.target.value)"
				/>
			`,
		}),
		FocusScope,
		N8nIcon: defineComponent({ template: '<i />' }),
		N8nIconButton: defineComponent({
			inheritAttrs: false,
			props: ['disabled', 'icon'],
			emits: ['click'],
			template:
				'<button v-bind="$attrs" :data-icon="icon" :disabled="disabled" @click="$emit(\'click\')" />',
		}),
		N8nText: defineComponent({ template: '<span v-bind="$attrs"><slot /></span>' }),
	};
});

function mountModal(
	props: Partial<InstanceType<typeof AgentModal>['$props']> = {},
	slots: Record<string, string> = { default: '<input data-test-id="first-body-field" />' },
) {
	return mount(AgentModal, {
		attachTo: document.body,
		props: {
			open: true,
			title: 'Tool settings',
			...props,
		},
		slots,
	});
}

describe('AgentModal', () => {
	it('uses the large agent size and infers footer visibility from its slots', () => {
		const withoutFooter = mountModal();
		expect(withoutFooter.get('[role="dialog"]').attributes('data-size')).toBe('2xlarge');
		expect(withoutFooter.text()).toContain('Tool settings');
		expect(withoutFooter.find('footer').exists()).toBe(false);
		withoutFooter.unmount();

		const withFooter = mountModal({}, { footerActions: '<button>Save</button>' });
		expect(withFooter.get('footer').text()).toContain('Save');
		withFooter.unmount();

		const hiddenFooter = mountModal(
			{ showFooter: false },
			{ footerActions: '<button>Save</button>' },
		);
		expect(hiddenFooter.find('footer').exists()).toBe(false);
	});

	it('passes the close focus event of the dialog to the caller', () => {
		const wrapper = mountModal();
		const event = new Event('close-auto-focus', { cancelable: true });

		wrapper.findComponent(N8nDialog).vm.$emit('closeAutoFocus', event);

		expect(wrapper.emitted('closeAutoFocus')).toEqual([[event]]);
	});

	it('renders a title suffix and a custom Cancel label', () => {
		const wrapper = mountModal(
			{ cancelLabel: 'Close' },
			{
				titleSuffix: '<button data-test-id="title-menu">More</button>',
				footerActions: '<button>Save</button>',
			},
		);

		expect(wrapper.find('[data-test-id="title-menu"]').exists()).toBe(true);
		expect(wrapper.findAll('footer button').map((button) => button.text())).toContain('Close');
		wrapper.unmount();
	});

	it('renders a side panel beside the body only when one is given', () => {
		const withPanel = mountModal(
			{},
			{ default: '<p>Form</p>', sidePanel: '<p data-test-id="versions">Versions</p>' },
		);
		expect(
			withPanel.find('[data-testid="agent-modal-side-panel"] [data-test-id="versions"]').exists(),
		).toBe(true);
		withPanel.unmount();

		const withoutPanel = mountModal({}, { default: '<p>Form</p>' });
		expect(withoutPanel.find('[data-testid="agent-modal-side-panel"]').exists()).toBe(false);
		withoutPanel.unmount();
	});

	it('gives the dialog a fixed size when asked', () => {
		const fixed = mountModal({ fixedSize: true });
		expect(
			fixed
				.get('[role="dialog"]')
				.classes()
				.some((name) => /dialogFixed/.test(name)),
		).toBe(true);
		fixed.unmount();

		const sized = mountModal();
		expect(
			sized
				.get('[role="dialog"]')
				.classes()
				.some((name) => /dialogFixed/.test(name)),
		).toBe(false);
		sized.unmount();
	});

	it('draws the divider over each column of a fixed dialog, in warning color when asked', () => {
		const wrapper = mountModal(
			{ fixedSize: true, headerDivider: true, headerDividerTone: 'warning' },
			{ default: '<p>Form</p>', sidePanel: '<p>Versions</p>' },
		);
		const split = wrapper.find('[class*="splitDivided"]');

		expect(split.exists()).toBe(true);
		expect(split.classes().some((name) => /dividerWarning/.test(name))).toBe(true);
		expect(
			wrapper
				.get('header')
				.classes()
				.some((name) => /headerDivider/.test(name)),
		).toBe(false);
		wrapper.unmount();
	});

	it('names the cancel button Cancel by default', () => {
		const wrapper = mountModal({}, { footerActions: '<button>Save</button>' });

		expect(wrapper.findAll('footer button').map((button) => button.text())).toContain('Cancel');
		wrapper.unmount();
	});

	it('preserves inferred footer visibility through the multi-step shell', () => {
		const wrapper = mount(AgentModalMultiStep, {
			props: {
				open: true,
				step: 'configure',
				title: 'Configure tool',
			},
			slots: {
				footerActions: '<button>Save</button>',
			},
		});

		expect(wrapper.get('footer').text()).toContain('Save');
	});

	it.each(['select', 'list'])('keeps the outer modal body fixed for the %s picker step', (step) => {
		const wrapper = mount(AgentModalMultiStep, {
			props: {
				open: true,
				step,
				title: 'Add asset',
			},
		});

		expect(wrapper.getComponent(AgentModal).props('bodyScrollable')).toBe(false);
	});

	it('keeps the outer modal body scrollable for configuration steps', () => {
		const wrapper = mount(AgentModalMultiStep, {
			props: {
				open: true,
				step: 'configure',
				title: 'Configure asset',
			},
		});

		expect(wrapper.getComponent(AgentModal).props('bodyScrollable')).toBe(true);
	});

	it('keeps the body height content-driven unless stable height is requested', () => {
		const body = (wrapper: ReturnType<typeof mountModal>) =>
			wrapper.get('[data-testid="agent-modal-body"]').classes().join(' ');

		const compact = mountModal();
		expect(body(compact)).not.toContain('bodyStableHeight');
		compact.unmount();

		const stable = mountModal({ stableHeight: true });
		expect(body(stable)).toContain('bodyStableHeight');
	});

	it('forwards stable height through the multi-step shell', () => {
		const wrapper = mount(AgentModalMultiStep, {
			props: { open: true, step: 'configure', title: 'Configure asset', stableHeight: true },
		});

		expect(wrapper.getComponent(AgentModal).props('stableHeight')).toBe(true);
	});

	it('edits the title and focuses the first body field', async () => {
		const wrapper = mountModal({ editableTitle: true });
		await flushPromises();

		const title = wrapper.get<HTMLInputElement>('[data-test-id="agent-modal-title-input"]');
		await title.setValue('Slack messages');

		expect(wrapper.emitted('update:title')).toEqual([['Slack messages']]);
		expect(document.activeElement).toBe(wrapper.get('[data-test-id="first-body-field"]').element);
	});

	it('focuses a marked container instead of the field inside it', async () => {
		const wrapper = mountModal(
			{},
			{
				default:
					'<div data-test-id="marked" tabindex="-1" data-agent-modal-autofocus><input /></div>',
			},
		);
		await flushPromises();

		expect(document.activeElement).toBe(wrapper.get('[data-test-id="marked"]').element);
	});

	it('uses the dialog fallback focus when the body has no interactive control', async () => {
		const wrapper = mountModal(
			{ editableTitle: true },
			{ default: '<span>Delete this agent?</span>' },
		);
		await flushPromises();

		expect(document.activeElement).toBe(wrapper.get('[data-testid="dialog-close-button"]').element);
		expect(document.activeElement).not.toBe(
			wrapper.get('[data-test-id="agent-modal-title-input"]').element,
		);
	});

	it('blocks parent dismissal while a nested credential dialog is open', async () => {
		const wrapper = mountModal({ trapFocus: false, showBack: true });

		await wrapper.get('[data-test-id="dialog-escape"]').trigger('click');
		await wrapper.get('[data-test-id="dialog-dismiss"]').trigger('click');

		expect(wrapper.get('[role="dialog"]').attributes('data-escape-prevented')).toBe('true');
		expect(wrapper.get('[data-testid="agent-modal-back"]').attributes('disabled')).toBeDefined();
		expect(wrapper.find('[data-testid="dialog-close-button"]').exists()).toBe(false);
		expect(wrapper.emitted('update:open')).toBeUndefined();
		wrapper.unmount();
	});

	it('releases and restores focus and dismissal for a nested parameter editor', async () => {
		const editor = defineComponent({
			setup() {
				const context = inject(ParameterInputModalContextKey)!;
				return () => [
					h(
						'button',
						{
							'data-test-id': 'open-editor',
							onClick: () => context.openDialogs.value.add('expression'),
						},
						'Open editor',
					),
					h(
						Teleport,
						{ to: document.body },
						h('input', {
							'data-test-id': 'parameter-editor-input',
							onKeydown: () => context.openDialogs.value.delete('expression'),
						}),
					),
				];
			},
		});
		const wrapper = mount(AgentModal, {
			attachTo: document.body,
			props: { open: true, title: 'Tool settings' },
			slots: { default: () => h(editor) },
		});
		const dialog = wrapper.get('[role="dialog"]');
		const opener = wrapper.get<HTMLButtonElement>('[data-test-id="open-editor"]');
		const editorInput = document.querySelector<HTMLInputElement>(
			'[data-test-id="parameter-editor-input"]',
		)!;
		opener.element.focus();
		await opener.trigger('click');
		await flushPromises();
		expect(dialog.attributes('data-trap-focus')).toBe('false');
		expect(dialog.attributes('data-disable-outside-pointer-events')).toBe('false');
		expect(document.activeElement).toBe(opener.element);
		editorInput.focus();
		expect(document.activeElement).toBe(editorInput);
		await wrapper.get('[data-test-id="dialog-escape"]').trigger('click');
		await wrapper.get('[data-test-id="dialog-dismiss"]').trigger('click');
		expect(dialog.attributes('data-escape-prevented')).toBe('true');
		expect(wrapper.emitted('update:open')).toBeUndefined();

		const escape = new KeyboardEvent('keydown', {
			key: 'Escape',
			bubbles: true,
			cancelable: true,
		});
		editorInput.dispatchEvent(escape);
		wrapper.getComponent(N8nDialog).vm.$emit('escapeKeyDown', escape);
		await flushPromises();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(escape.defaultPrevented).toBe(true);
		expect(wrapper.emitted('update:open')).toBeUndefined();
		expect(dialog.attributes('data-trap-focus')).toBe('true');
		expect(dialog.attributes('data-disable-outside-pointer-events')).toBe('true');
		expect(document.activeElement).toBe(editorInput);
		await wrapper.get('[data-test-id="dialog-dismiss"]').trigger('click');
		expect(wrapper.emitted('update:open')).toEqual([[false]]);
		wrapper.unmount();
	});

	it('emits Back and Close when the modal is idle', async () => {
		const wrapper = mountModal({ showBack: true });

		await wrapper.get('[data-testid="agent-modal-back"]').trigger('click');
		await wrapper.get('[data-testid="dialog-close-button"]').trigger('click');

		expect(wrapper.emitted('back')).toHaveLength(1);
		expect(wrapper.emitted('update:open')).toEqual([[false]]);
	});

	it('keeps Back disabled and hides Close while busy', async () => {
		const wrapper = mountModal({ showBack: true, busy: true });

		expect(wrapper.get('[data-testid="agent-modal-back"]').attributes('disabled')).toBeDefined();
		expect(wrapper.find('[data-testid="dialog-close-button"]').exists()).toBe(false);
		await wrapper.get('[data-test-id="dialog-dismiss"]').trigger('click');

		expect(wrapper.emitted('back')).toBeUndefined();
		expect(wrapper.emitted('update:open')).toBeUndefined();
	});
});
