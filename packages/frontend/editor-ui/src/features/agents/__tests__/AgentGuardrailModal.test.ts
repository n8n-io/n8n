import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { N8nDropdownMenu } from '@n8n/design-system';
import type { Component } from 'vue';
import type { AgentHitlConfiguration, AgentToolGuardrailConfig } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import type { AgentHitlContext } from '../components/agent-hitl.types';
import type { ApprovalDestination } from '../utils/approvalDestination';

import AgentGuardrailModal from '../components/AgentGuardrailModal.vue';
import type { AgentJsonToolRef } from '../types';
import { type GuardrailRunEvent, type UnifiedGuardrail } from '../utils/guardrails';

const trackMock = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string) =>
			({
				'agents.builder.guardrails.name.placeholder': 'Finance data check',
				'agents.builder.guardrails.type.label': 'Guardrail type',
				'agents.builder.guardrails.keywords.label': 'Keywords',
				'agents.builder.guardrails.keywords.placeholder': 'Type a keyword and press Enter',
				'agents.builder.guardrails.pii.all': 'All entities',
				'agents.builder.guardrails.pii.entities': 'Entities to detect',
				'agents.builder.guardrails.response.label': 'When it triggers',
				'agents.builder.guardrails.response.block': 'Block execution',
				'agents.builder.guardrails.response.redact': 'Redact the match',
				'agents.builder.guardrails.response.review': 'Send to review',
				'agents.builder.guardrails.approval.configuration.label': 'Human approval destination',
				'agents.builder.guardrails.tools.all': 'Run on all tools',
				'agents.builder.guardrails.tools.none': 'Add tools to the agent first.',
				'agents.builder.guardrails.remove': 'Remove guardrail',
				'agents.builder.guardrails.create': 'Create',
				'generic.save': 'Save',
				'agents.builder.guardrails.stage.model.before': 'Before model call',
				'agents.builder.guardrails.stage.model.after': 'After model call',
				'agents.builder.guardrails.stage.model.both': 'Before and after model call',
				'agents.builder.guardrails.target.label': 'Runs around',
				'agents.builder.guardrails.target.tool': 'Tool calls',
				'agents.builder.guardrails.target.model': 'The model call',
			})[key] ?? key,
	}),
}));

// The dialog shell is covered elsewhere; the stub keeps the body and footer slots visible.
vi.mock('../components/modals/AgentModal.vue', () => ({
	default: {
		name: 'AgentModal',
		props: {
			open: { type: Boolean, default: false },
			title: { type: String, default: '' },
			titlePlaceholder: { type: String, default: '' },
			editableTitle: { type: Boolean, default: false },
			disabled: { type: Boolean, default: false },
		},
		emits: ['update:open', 'update:title'],
		template:
			'<div v-if="open" v-bind="$attrs"><input v-if="editableTitle" data-testid="agent-guardrail-name-input" :value="title" @input="$emit(\'update:title\', $event.target.value)" /><slot /><slot name="footerLeft" /><slot name="footerActions" /></div>',
	},
}));

// The workflow picker is covered by its own suite; the stub keeps this suite off the workflow stores.
vi.mock('../components/AgentWorkflowPicker.vue', () => ({
	default: {
		name: 'AgentWorkflowPicker',
		props: { modelValue: { type: String, default: '' }, projectId: String, disabled: Boolean },
		emits: ['update:modelValue', 'created'],
		// The modal's data-testid falls through onto the stub's root input.
		template:
			'<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
	},
}));

const menuDestination = vi.hoisted((): { value: ApprovalDestination } => ({
	value: { method: 'workflow', workflowId: 'wf-9', name: 'Security review' },
}));
vi.mock('../components/AgentApprovalDestinationMenu.vue', () => ({
	default: {
		name: 'AgentApprovalDestinationMenu',
		props: { context: Object, projectId: String, disabled: Boolean, label: String },
		emits: ['select', 'attach'],
		computed: {
			destination() {
				return menuDestination.value;
			},
		},
		template: '<button type="button" v-bind="$attrs" @click="$emit(\'select\', destination)" />',
	},
}));

vi.mock('@n8n/design-system/legacy', async (importOriginal) => {
	const { defineComponent } = await import('vue');
	const actual = await importOriginal<typeof import('@n8n/design-system/legacy')>();
	return {
		...actual,
		N8nSelect: defineComponent({
			name: 'N8nSelect',
			props: {
				modelValue: { type: [String, Number, Array], default: undefined },
				disabled: { type: Boolean, default: false },
				multiple: { type: Boolean, default: false },
			},
			emits: ['update:modelValue'],
			template:
				'<select v-bind="$attrs" :multiple="multiple" :disabled="disabled" @change="onChange"><slot /></select>',
			watch: {
				modelValue: {
					handler(value: unknown) {
						this.applySelection(value);
					},
					flush: 'post',
				},
			},
			mounted() {
				this.applySelection(this.modelValue);
			},
			methods: {
				applySelection(value: unknown) {
					const select = this.$el as HTMLSelectElement;
					for (const option of Array.from(select.options)) {
						option.selected = this.multiple
							? Array.isArray(value) && value.includes(option.value)
							: option.value === String(value);
					}
				},
				onChange(event: Event) {
					const select = event.target as HTMLSelectElement;
					if (this.multiple) {
						this.$emit(
							'update:modelValue',
							Array.from(select.selectedOptions).map((option) => option.value),
						);
					} else {
						this.$emit('update:modelValue', select.value);
					}
				},
			},
		}),
		N8nOption: {
			name: 'N8nOption',
			props: ['value', 'label'],
			template: '<option :value="value">{{ label }}</option>',
		},
	};
});

vi.mock('@n8n/design-system', async (importOriginal) => {
	const { defineComponent } = await import('vue');
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	return {
		...actual,
		N8nInputNumber: defineComponent({
			name: 'N8nInputNumber',
			props: [
				'modelValue',
				'disabled',
				'min',
				'max',
				'step',
				'precision',
				'controls',
				'placeholder',
			],
			emits: ['update:modelValue'],
			template:
				'<input v-bind="$attrs" :value="modelValue" :disabled="disabled" :placeholder="placeholder" @input="onInput($event)" />',
			methods: {
				onInput(event: Event) {
					const raw = (event.target as HTMLInputElement).value;
					this.$emit('update:modelValue', raw === '' ? null : Number(raw));
				},
			},
		}),
		N8nInput: {
			name: 'N8nInput',
			props: ['modelValue', 'type', 'rows', 'placeholder', 'disabled'],
			emits: ['update:modelValue'],
			template:
				'<textarea v-bind="$attrs" :value="modelValue" :rows="rows || 2" :placeholder="placeholder" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" />',
		},
		N8nSwitch: {
			name: 'N8nSwitch',
			props: ['modelValue', 'disabled', 'size'],
			emits: ['update:modelValue'],
			template:
				'<button type="button" :disabled="disabled" :data-checked="modelValue" @click="$emit(\'update:modelValue\', !modelValue)" />',
		},
		N8nSelect2: defineComponent({
			name: 'N8nSelect2',
			props: {
				modelValue: { type: [String, Number, Array], default: undefined },
				items: { type: Array, default: () => [] },
				disabled: { type: Boolean, default: false },
				multiple: { type: Boolean, default: false },
			},
			emits: ['update:modelValue'],
			template:
				'<select v-bind="$attrs" :multiple="multiple" :disabled="disabled" @change="onChange"><option v-for="item in items" :key="String(item.value)" :value="item.value">{{ item.label }}</option></select>',
			watch: {
				modelValue: {
					handler(value: unknown) {
						this.applySelection(value);
					},
					flush: 'post',
				},
				items: {
					handler() {
						this.applySelection(this.modelValue);
					},
					flush: 'post',
				},
			},
			mounted() {
				this.applySelection(this.modelValue);
			},
			methods: {
				applySelection(value: unknown) {
					const select = this.$el as HTMLSelectElement;
					for (const option of Array.from(select.options)) {
						option.selected = this.multiple
							? Array.isArray(value) && value.map(String).includes(option.value)
							: option.value === String(value);
					}
				},
				onChange(event: Event) {
					const select = event.target as HTMLSelectElement;
					if (this.multiple) {
						this.$emit(
							'update:modelValue',
							Array.from(select.selectedOptions).map((option) => option.value),
						);
					} else {
						this.$emit('update:modelValue', select.value);
					}
				},
			},
		}),
		N8nCheckbox: defineComponent({
			name: 'N8nCheckbox',
			props: {
				modelValue: { type: Boolean, default: false },
				label: { type: String, default: '' },
				disabled: { type: Boolean, default: false },
			},
			emits: ['update:modelValue'],
			template:
				'<label v-bind="$attrs"><input type="checkbox" :checked="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.checked)" />{{ label }}</label>',
		}),
	};
});

function agentTools(): AgentJsonToolRef[] {
	return [
		{ type: 'node', name: 'HTTP Request' },
		{ type: 'workflow', workflow: 'Sync customers', workflowId: 'wf-1' },
		{ type: 'workflow', workflow: 'Legacy workflow' },
	] as AgentJsonToolRef[];
}

const KEYWORDS_ENTRY = {
	kind: 'keywords',
	id: 'block_secrets',
	name: 'Block secrets',
	response: 'block',
	keywords: ['secret'],
	events: ['beforeTool', 'afterTool'],
} satisfies UnifiedGuardrail;

function mountModal(
	overrides: Partial<{
		open: boolean;
		guardrail: UnifiedGuardrail | null;
		kind: AgentToolGuardrailConfig['kind'];
		tools: AgentJsonToolRef[];
		approvalConfigurations: AgentHitlConfiguration[];
		approvalContext: AgentHitlContext;
		existingIds: string[];
		agentId: string;
		disabled: boolean;
	}> = {},
) {
	return mount(AgentGuardrailModal, {
		props: {
			open: true,
			guardrail: null,
			kind: 'keywords',
			tools: agentTools(),
			...overrides,
		},
	});
}

function saveButton(wrapper: ReturnType<typeof mountModal>) {
	return wrapper.find('[data-testid="agent-guardrail-save"]');
}

function selectSingle(wrapper: ReturnType<typeof mountModal>, testId: string, value: string) {
	return wrapper.find(`[data-testid="${testId}"]`).setValue(value);
}

/** Picks a guardrail kind from the type dropdown menu, as a menu select does. */
async function pickKind(wrapper: ReturnType<typeof mountModal>, kind: string) {
	// N8nDropdownMenu is generic, so `findComponent` cannot infer its type on its own.
	const menu = wrapper.findComponent(N8nDropdownMenu as Component);
	expect(menu.exists()).toBe(true);
	menu.vm.$emit('select', kind);
	await wrapper.vm.$nextTick();
}

function selectMultiple(wrapper: ReturnType<typeof mountModal>, testId: string, values: string[]) {
	const select = wrapper.find(`[data-testid="${testId}"]`);
	const element = select.element as HTMLSelectElement;
	for (const option of Array.from(element.options)) {
		option.selected = values.includes(option.value);
	}
	return select.trigger('change');
}

function savedPayload(wrapper: ReturnType<typeof mountModal>): UnifiedGuardrail {
	const payload = wrapper.emitted('save')?.[0]?.[0] as UnifiedGuardrail | undefined;
	if (!payload) throw new Error('expected a save');
	return payload;
}

function savedConfig(wrapper: ReturnType<typeof mountModal>): UnifiedGuardrail {
	return savedPayload(wrapper);
}

async function setEvent(
	wrapper: ReturnType<typeof mountModal>,
	id: GuardrailRunEvent,
	checked: boolean,
) {
	const input = wrapper.get<HTMLInputElement>(`[data-testid="agent-guardrail-event-${id}"] input`);
	input.element.checked = checked;
	await input.trigger('change');
}

beforeEach(() => {
	vi.clearAllMocks();
	menuDestination.value = { method: 'workflow', workflowId: 'wf-9', name: 'Security review' };
});

describe('AgentGuardrailModal', () => {
	it('validates on submit instead of disabling save, and keeps the form open on failure', async () => {
		const wrapper = mountModal();

		// Save stays enabled; a submit with no keywords saves nothing and
		// names the problem.
		await saveButton(wrapper).trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();

		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('internal');
		await keywordInput.trigger('keydown.enter');

		// The keyword chip shows its text, not just its remove button.
		expect(wrapper.get('[data-testid="agent-guardrail-keywords-tag"]').text()).toContain(
			'internal',
		);
		await saveButton(wrapper).trigger('click');
		expect(wrapper.emitted('save')).toHaveLength(1);
	});

	it('creates a keywords guardrail with all tools and no tools field', async () => {
		const wrapper = mountModal();

		await wrapper.find('[data-testid="agent-guardrail-name-input"]').setValue('Block secrets');
		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('secret');
		await keywordInput.trigger('keydown.enter');
		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper);
		expect(saved).toEqual({
			kind: 'keywords',
			id: 'block_secrets',
			name: 'Block secrets',
			keywords: ['secret'],
			events: ['before', 'after', 'beforeTool', 'afterTool'],
		});
		// "All tools" persists no tools field. The kept defaults persist no stage or response.
		expect('tools' in saved).toBe(false);
		expect('stage' in saved).toBe(false);
		expect('response' in saved).toBe(false);
		expect(wrapper.emitted('update:open')?.[0]).toEqual([false]);
	});

	it('creates a keywords guardrail with an unnamed kind-based id', async () => {
		const wrapper = mountModal();

		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('secret');
		await keywordInput.trigger('keydown.enter');
		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper);
		expect(saved.id).toMatch(/^keywords_[a-z0-9]+$/);
		expect('name' in saved).toBe(false);
	});

	it('suffices a slug that another guardrail already uses', async () => {
		const wrapper = mountModal({ existingIds: ['block_secrets'] });

		await wrapper.find('[data-testid="agent-guardrail-name-input"]').setValue('Block secrets');
		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('secret');
		await keywordInput.trigger('keydown.enter');
		await saveButton(wrapper).trigger('click');

		// A create cannot duplicate an existing id: the slug picks up a counter.
		expect(savedConfig(wrapper).id).toBe('block_secrets-2');
	});

	it('writes typed tool refs for selected tools and fails a submit until one is picked', async () => {
		const wrapper = mountModal();

		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('secret');
		await keywordInput.trigger('keydown.enter');

		// "All tools" starts on; turning the switch off narrows the scope.
		await wrapper.get('[data-testid="agent-guardrail-tools-all"]').trigger('click');
		await saveButton(wrapper).trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();
		expect(wrapper.text()).toContain('agents.builder.guardrails.validation.tools');

		// The picker lists node and workflow tools with a stable id; the legacy
		// workflow without one is skipped.
		const picker = wrapper.find('[data-testid="agent-guardrail-tools-picker"]');
		const optionValues = Array.from((picker.element as HTMLSelectElement).options).map(
			(option) => option.value,
		);
		expect(optionValues).toEqual(['node:HTTP Request', 'workflow:wf-1']);

		await selectMultiple(wrapper, 'agent-guardrail-tools-picker', [
			'node:HTTP Request',
			'workflow:wf-1',
		]);

		await saveButton(wrapper).trigger('click');

		const saved = savedPayload(wrapper);
		expect(saved.tools).toEqual([
			{ type: 'node', name: 'HTTP Request' },
			{ type: 'workflow', workflowId: 'wf-1' },
		]);
	});

	it('requires entities once the PII "all" switch is turned off, and writes them on save', async () => {
		const wrapper = mountModal({ kind: 'pii' });

		// The switch starts on: every entity is covered. Toggling it off narrows the scope.
		await wrapper.get('[data-testid="agent-guardrail-pii-all"]').trigger('click');
		await saveButton(wrapper).trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();
		expect(wrapper.text()).toContain('agents.builder.guardrails.validation.entities');

		await selectMultiple(wrapper, 'agent-guardrail-pii-entities', ['EMAIL_ADDRESS', 'US_SSN']);

		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper);
		expect(saved).toMatchObject({
			kind: 'pii',
			type: 'selected',
			entities: ['EMAIL_ADDRESS', 'US_SSN'],
		});
	});

	it('writes type all for PII without an entities field', async () => {
		const wrapper = mountModal({ kind: 'pii' });

		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper);
		expect(saved).toMatchObject({ kind: 'pii', type: 'all' });
		expect('entities' in saved).toBe(false);
	});

	it('writes prompt and threshold for model kinds after a kind switch', async () => {
		const wrapper = mountModal();

		await pickKind(wrapper, 'jailbreak');
		await wrapper
			.find('[data-testid="agent-guardrail-prompt"]')
			.setValue('Detect prompt injection');
		await wrapper.find('[data-testid="agent-guardrail-threshold"]').setValue('0.8');
		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper);
		expect(saved).toMatchObject({
			kind: 'jailbreak',
			id: expect.stringMatching(/^jailbreak_[a-z0-9]+$/),
			prompt: 'Detect prompt injection',
			threshold: 0.8,
		});
	});

	it('persists the urls defaults and the runtime toggles', async () => {
		const wrapper = mountModal({ kind: 'urls' });

		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper) as Extract<UnifiedGuardrail, { kind: 'urls' }>;
		expect(saved).toMatchObject({ kind: 'urls', blockUserinfo: true, allowSubdomains: false });
		expect('allowedUrls' in saved).toBe(false);
		expect(saved.allowedSchemes).toEqual(['https']);
	});

	it('resets the kind options and presets the new kind response on a switch', async () => {
		const wrapper = mountModal({ kind: 'urls' });

		await wrapper.find('[data-testid="agent-guardrail-block-userinfo"]').trigger('click');
		await pickKind(wrapper, 'secretKeys');
		// The permissiveness picker is a segment control; its options carry
		// radio-button-<value> ids.
		await wrapper.get('[data-test-id="radio-button-strict"]').trigger('click');
		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper);
		expect(saved).toMatchObject({ kind: 'secretKeys', permissiveness: 'strict' });
		// The new kind's default response is not written.
		expect('response' in saved).toBe(false);
		expect('blockUserinfo' in saved).toBe(false);
	});

	it('preserves the id, name, and options when saving an unchanged edit', async () => {
		const wrapper = mountModal({ guardrail: KEYWORDS_ENTRY });

		await saveButton(wrapper).trigger('click');

		expect(savedConfig(wrapper)).toEqual(KEYWORDS_ENTRY);
	});

	it('preserves the saved events on an unchanged edit, and resets them on a kind switch', async () => {
		const staged: UnifiedGuardrail = { ...KEYWORDS_ENTRY, events: ['beforeTool'] };

		const edit = mountModal({ guardrail: staged });
		await saveButton(edit).trigger('click');
		expect(savedConfig(edit)).toEqual(staged);

		// A kind switch keeps the kind's default tool events: before and after
		// the tool call, for every kind now.
		const switched = mountModal({ guardrail: staged });
		await pickKind(switched, 'secretKeys');
		await saveButton(switched).trigger('click');
		const afterSwitch = savedConfig(switched);
		expect(afterSwitch.kind).toBe('secretKeys');
		expect('stage' in afterSwitch).toBe(false);
		expect(afterSwitch.events).toEqual(['beforeTool', 'afterTool']);
	});

	it('keeps the id while a rename changes only the name', async () => {
		const wrapper = mountModal({ guardrail: KEYWORDS_ENTRY });

		await wrapper.find('[data-testid="agent-guardrail-name-input"]').setValue('Renamed');
		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper);
		expect(saved.id).toBe('block_secrets');
		expect(saved.name).toBe('Renamed');
	});

	it('emits remove only from the edit footer', async () => {
		const createWrapper = mountModal();
		expect(createWrapper.find('[data-testid="agent-guardrail-remove"]').exists()).toBe(false);

		const editWrapper = mountModal({ guardrail: KEYWORDS_ENTRY });
		await editWrapper.find('[data-testid="agent-guardrail-remove"]').trigger('click');

		expect(editWrapper.emitted('remove')).toHaveLength(1);
		expect(editWrapper.emitted('update:open')?.[0]).toEqual([false]);
		expect(editWrapper.emitted('save')).toBeUndefined();
	});

	it('loads the saved entry into the form on open', async () => {
		const wrapper = mountModal({ open: false, guardrail: KEYWORDS_ENTRY });

		const select = wrapper.find('[data-testid="agent-guardrail-type"]');
		// The modal is closed, so the stub renders nothing yet.
		expect(select.exists()).toBe(false);

		await wrapper.setProps({ open: true });

		expect(wrapper.find('[data-testid="agent-guardrail-type"]').exists()).toBe(true);
		const responseSelect = wrapper.find('[data-testid="agent-guardrail-response"]');
		expect(
			Array.from((responseSelect.element as HTMLSelectElement).options).find(
				(option) => option.selected,
			)?.value,
		).toBe('block');
	});

	it('disables every control and both footer actions for a read-only builder', async () => {
		const wrapper = mountModal({ guardrail: KEYWORDS_ENTRY, disabled: true });

		expect(
			wrapper.find('[data-testid="agent-guardrail-type"]').attributes('disabled'),
		).toBeDefined();
		expect(saveButton(wrapper).attributes('disabled')).toBeDefined();
		expect(
			wrapper.find('[data-testid="agent-guardrail-remove"]').attributes('disabled'),
		).toBeDefined();

		await saveButton(wrapper).trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();
	});

	it('always shows the native-tools callout below the tool selection', () => {
		const wrapper = mountModal();

		const callout = wrapper.find('[data-testid="agent-guardrail-tools-callout"]');
		expect(callout.exists()).toBe(true);
		expect(callout.text()).toContain('agents.builder.guardrails.tools.callout');
		// Below the tool selection, inside the trigger group.
		const toolsRadio = wrapper.get('[data-testid="agent-guardrail-tools-all"]');
		expect(
			toolsRadio.element.compareDocumentPosition(callout.element) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it('offers only the responses the kind allows: model kinds never redact', () => {
		const wrapper = mountModal({ kind: 'jailbreak' });
		const options = Array.from(
			(wrapper.get('[data-testid="agent-guardrail-response"]').element as HTMLSelectElement)
				.options,
		).map((option) => option.value);
		expect(options).toEqual(['block', 'approval']);
	});

	it('presets the kind default response: pii redacts, keywords block', () => {
		const selected = (wrapper: ReturnType<typeof mountModal>) =>
			Array.from(
				(wrapper.get('[data-testid="agent-guardrail-response"]').element as HTMLSelectElement)
					.options,
			).find((option) => option.selected)?.value;

		expect(selected(mountModal({ kind: 'pii' }))).toBe('redact');
		expect(selected(mountModal({ kind: 'keywords' }))).toBe('block');
		expect(selected(mountModal({ kind: 'jailbreak' }))).toBe('block');
	});

	it('requires a approval destination for the approval response and writes it', async () => {
		const wrapper = mountModal({ kind: 'keywords' });
		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('secret');
		await keywordInput.trigger('keydown.enter');
		await selectSingle(wrapper, 'agent-guardrail-response', 'approval');

		// No configurations exist: the empty-state hint shows and a submit fails.
		expect(wrapper.find('[data-testid="agent-guardrail-approval-configuration"]').exists()).toBe(
			false,
		);
		await saveButton(wrapper).trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();
		expect(wrapper.text()).toContain('agents.builder.guardrails.validation.approvalTarget');

		await wrapper.setProps({
			approvalConfigurations: [
				{ id: 'config-1', name: 'Security review', method: 'workflow', workflowId: 'wf-9' },
			],
		});
		await selectSingle(wrapper, 'agent-guardrail-approval-configuration', 'config-1');
		await saveButton(wrapper).trigger('click');

		expect(savedConfig(wrapper)).toMatchObject({
			kind: 'keywords',
			keywords: ['secret'],
			response: 'approval',
			approvalConfigurationId: 'config-1',
		});
	});

	it('adds a reviewer from the empty picker and selects it for the guardrail', async () => {
		const saveConfiguration = vi.fn();
		const approvalContext: AgentHitlContext = {
			getConfig: () => null,
			saveConfiguration,
		};
		const wrapper = mountModal({ kind: 'keywords', approvalContext });
		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('secret');
		await keywordInput.trigger('keydown.enter');
		await selectSingle(wrapper, 'agent-guardrail-response', 'approval');

		// The empty state offers the add affordance; the select is absent.
		expect(wrapper.find('[data-testid="agent-guardrail-approval-configuration"]').exists()).toBe(
			false,
		);
		await wrapper
			.get('[data-testid="agent-guardrail-approval-configuration-add"]')
			.trigger('click');

		// The picked destination is saved with a new id and selected for the guardrail.
		expect(saveConfiguration).toHaveBeenCalledTimes(1);
		const configuration = saveConfiguration.mock.calls[0]?.[0] as AgentHitlConfiguration;
		expect(configuration).toMatchObject({
			method: 'workflow',
			workflowId: 'wf-9',
			name: 'Security review',
		});
		expect(configuration.id.length).toBeGreaterThan(0);

		// The configuration list derives from the agent config, so it re-renders.
		await wrapper.setProps({ approvalConfigurations: [configuration] });
		await saveButton(wrapper).trigger('click');

		expect(savedConfig(wrapper)).toMatchObject({
			kind: 'keywords',
			keywords: ['secret'],
			response: 'approval',
			approvalConfigurationId: configuration.id,
		});
	});

	it('ignores a channel destination: a guardrail review routes to workflows only', async () => {
		const saveConfiguration = vi.fn();
		const approvalContext: AgentHitlContext = {
			getConfig: () => null,
			saveConfiguration,
		};
		menuDestination.value = {
			method: 'channel',
			channel: 'slack',
			credentialId: 'cred-1',
			recipient: { kind: 'user', id: 'U1', name: '@reviewer' },
			name: '@reviewer',
		};
		const wrapper = mountModal({ kind: 'keywords', approvalContext });
		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('secret');
		await keywordInput.trigger('keydown.enter');
		await selectSingle(wrapper, 'agent-guardrail-response', 'approval');

		await wrapper
			.get('[data-testid="agent-guardrail-approval-configuration-add"]')
			.trigger('click');

		// A channel destination can neither block, redact, nor notify, so the
		// guardrail never saves or selects one.
		expect(saveConfiguration).not.toHaveBeenCalled();
	});

	it('keeps the plain hint without a review context', async () => {
		const wrapper = mountModal({ kind: 'keywords' });
		const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
		await keywordInput.setValue('secret');
		await keywordInput.trigger('keydown.enter');
		await selectSingle(wrapper, 'agent-guardrail-response', 'approval');

		expect(
			wrapper.find('[data-testid="agent-guardrail-approval-configuration-add"]').exists(),
		).toBe(false);
		expect(wrapper.text()).toContain('agents.builder.guardrails.approval.configuration.none');
	});

	it('requires a check workflow for the workflow kind and writes its id', async () => {
		const wrapper = mountModal({ kind: 'workflow' });

		await saveButton(wrapper).trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();
		expect(wrapper.text()).toContain('agents.builder.guardrails.validation.checkWorkflow');

		await wrapper.find('[data-testid="agent-guardrail-check-workflow"]').setValue('wf-7');
		await saveButton(wrapper).trigger('click');

		const saved = savedConfig(wrapper);
		expect(saved).toMatchObject({ kind: 'workflow', workflowId: 'wf-7' });
		expect('response' in saved).toBe(false);
	});

	describe('where it runs', () => {
		const ALL_KINDS: Array<AgentToolGuardrailConfig['kind']> = [
			'keywords',
			'pii',
			'secretKeys',
			'urls',
			'jailbreak',
			'nsfw',
			'topicalAlignment',
			'workflow',
		];

		function checkedEvents(wrapper: ReturnType<typeof mountModal>): string[] {
			return wrapper
				.findAll('[data-testid^="agent-guardrail-event-"] input')
				.filter((input) => (input.element as HTMLInputElement).checked)
				.map((input) => input.element.closest('label')?.getAttribute('data-testid') ?? '')
				.map((testId) => testId.replace('agent-guardrail-event-', ''));
		}

		function visibleEvents(wrapper: ReturnType<typeof mountModal>): string[] {
			return wrapper
				.findAll('[data-testid^="agent-guardrail-event-"]')
				.map((node) => node.attributes('data-testid')?.replace('agent-guardrail-event-', '') ?? '');
		}

		it.each(ALL_KINDS)('offers the tools switch for %s', (kind) => {
			const wrapper = mountModal({ kind });

			expect(wrapper.find('[data-testid="agent-guardrail-tools-all"]').exists()).toBe(true);
			expect(wrapper.find('[data-testid="agent-guardrail-tools-picker"]').exists()).toBe(false);
		});

		it('labels the picker choice as workflow and node tools', async () => {
			const wrapper = mountModal();

			await wrapper.get('[data-testid="agent-guardrail-tools-all"]').trigger('click');

			expect(wrapper.text()).toContain('agents.builder.guardrails.tools.selectedHint');
			expect(wrapper.find('[data-testid="agent-guardrail-tools-picker"]').exists()).toBe(true);
		});

		it.each([
			[
				'keywords',
				['before', 'after', 'beforeTool', 'afterTool'],
				['before', 'after', 'beforeTool', 'afterTool'],
			],
			[
				'pii',
				['before', 'after', 'beforeTool', 'afterTool'],
				['before', 'after', 'beforeTool', 'afterTool'],
			],
			[
				'jailbreak',
				['before', 'after', 'beforeTool', 'afterTool'],
				['before', 'after', 'beforeTool', 'afterTool'],
			],
			[
				'workflow',
				['before', 'after', 'beforeTool', 'afterTool'],
				['before', 'after', 'beforeTool', 'afterTool'],
			],
		] as const)(
			'checks both model events and the default tool events for %s',
			(kind, checked, visible) => {
				const wrapper = mountModal({ kind });

				expect(visibleEvents(wrapper)).toEqual([...visible]);
				expect(checkedEvents(wrapper)).toEqual([...checked]);
			},
		);

		it('saves the tool result event when only afterTool is checked', async () => {
			const wrapper = mountModal({
				guardrail: {
					kind: 'workflow',
					id: 'check',
					workflowId: 'wf-1',
					events: ['beforeTool', 'afterTool', 'before', 'after'],
				},
			});

			await setEvent(wrapper, 'beforeTool', false);
			await setEvent(wrapper, 'afterTool', true);
			await saveButton(wrapper).trigger('click');

			expect(savedConfig(wrapper).events).toEqual(
				expect.arrayContaining(['afterTool', 'before', 'after']),
			);
			expect(savedConfig(wrapper).events).not.toContain('beforeTool');
		});

		it('saves both tool events for a workflow guardrail', async () => {
			const wrapper = mountModal({
				guardrail: {
					kind: 'workflow',
					id: 'check',
					workflowId: 'wf-1',
					events: ['afterTool', 'before', 'after'],
				},
			});

			await setEvent(wrapper, 'beforeTool', true);
			await saveButton(wrapper).trigger('click');

			expect(savedConfig(wrapper).events).toEqual(
				expect.arrayContaining(['beforeTool', 'afterTool', 'before', 'after']),
			);
		});

		it('writes the events the builder picks', async () => {
			const wrapper = mountModal();

			const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
			await keywordInput.setValue('secret');
			await keywordInput.trigger('keydown.enter');
			await setEvent(wrapper, 'beforeTool', false);
			await saveButton(wrapper).trigger('click');

			expect(savedConfig(wrapper).events).toEqual(
				expect.arrayContaining(['afterTool', 'before', 'after']),
			);
			expect(savedConfig(wrapper).events).not.toContain('beforeTool');
		});

		it('writes all four events after the builder returns to the default', async () => {
			const wrapper = mountModal({ kind: 'pii' });

			await setEvent(wrapper, 'afterTool', false);
			await setEvent(wrapper, 'beforeTool', false);
			await setEvent(wrapper, 'afterTool', true);
			await setEvent(wrapper, 'beforeTool', true);
			await saveButton(wrapper).trigger('click');

			expect(savedConfig(wrapper).events).toEqual(
				expect.arrayContaining(['before', 'after', 'beforeTool', 'afterTool']),
			);
		});

		it('writes a changed response and keeps a stored one', async () => {
			const changed = mountModal({ kind: 'pii' });
			await selectSingle(changed, 'agent-guardrail-response', 'block');
			await saveButton(changed).trigger('click');
			expect(savedConfig(changed)).toMatchObject({ kind: 'pii', response: 'block' });

			const stored = mountModal({ guardrail: KEYWORDS_ENTRY });
			await saveButton(stored).trigger('click');
			expect(savedConfig(stored)).toMatchObject({ response: 'block' });
		});

		it('keeps explicit events on an unchanged older config', async () => {
			const wrapper = mountModal({ guardrail: { ...KEYWORDS_ENTRY, events: ['beforeTool'] } });

			await saveButton(wrapper).trigger('click');

			expect(savedConfig(wrapper)).toEqual({ ...KEYWORDS_ENTRY, events: ['beforeTool'] });
		});

		it('blocks a save until at least one event is checked', async () => {
			const wrapper = mountModal({
				guardrail: {
					kind: 'workflow',
					id: 'check',
					workflowId: 'wf-1',
					events: ['beforeTool'],
				},
			});

			await setEvent(wrapper, 'beforeTool', false);
			await saveButton(wrapper).trigger('click');

			expect(wrapper.emitted('save')).toBeUndefined();
			expect(wrapper.text()).toContain('agents.builder.guardrails.events.hint');
		});

		it('blocks a save for a response that the kind does not allow', async () => {
			const wrapper = mountModal({
				guardrail: {
					...KEYWORDS_ENTRY,
					response: 'unknown',
				} as unknown as UnifiedGuardrail,
			});

			await saveButton(wrapper).trigger('click');

			expect(wrapper.emitted('save')).toBeUndefined();
			expect(wrapper.text()).toContain('agents.builder.guardrails.validation.response');
		});
	});

	it('tracks a check workflow that the user creates from the picker', async () => {
		trackMock.mockClear();
		const wrapper = mountModal({ kind: 'workflow', agentId: 'agent-1' });

		wrapper.findComponent({ name: 'AgentWorkflowPicker' }).vm.$emit('created', 'wf-new');

		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_CREATED_GUARDRAIL_CHECK_WORKFLOW,
			{ workflow_id: 'wf-new', agent_id: 'agent-1' },
		);
	});

	describe('model events', () => {
		it('hides the tools switch until a tool event is checked', async () => {
			const wrapper = mountModal({ kind: 'keywords' });

			expect(wrapper.find('[data-testid="agent-guardrail-tools-all"]').exists()).toBe(true);

			await setEvent(wrapper, 'beforeTool', false);
			await setEvent(wrapper, 'afterTool', false);

			expect(wrapper.find('[data-testid="agent-guardrail-tools-all"]').exists()).toBe(false);
			expect(wrapper.find('[data-testid="agent-guardrail-tools-picker"]').exists()).toBe(false);
			expect(wrapper.find('[data-testid="agent-guardrail-tools-callout"]').exists()).toBe(false);

			await setEvent(wrapper, 'beforeTool', true);

			expect(wrapper.find('[data-testid="agent-guardrail-tools-all"]').exists()).toBe(true);
			expect(wrapper.find('[data-testid="agent-guardrail-tools-callout"]').exists()).toBe(true);
		});

		it('hides the tools switch when editing a model-only guardrail', () => {
			const wrapper = mountModal({
				guardrail: {
					kind: 'keywords',
					id: 'model-secrets',
					keywords: ['secret'],
					events: ['before', 'after'],
				},
			});

			expect(wrapper.find('[data-testid="agent-guardrail-tools-all"]').exists()).toBe(false);
			expect(wrapper.find('[data-testid="agent-guardrail-tools-callout"]').exists()).toBe(false);
			expect(
				(
					wrapper.get('[data-testid="agent-guardrail-event-before"] input')
						.element as HTMLInputElement
				).checked,
			).toBe(true);
			expect(
				(
					wrapper.get('[data-testid="agent-guardrail-event-after"] input')
						.element as HTMLInputElement
				).checked,
			).toBe(true);
		});

		it('saves a model-only guardrail without a tools field', async () => {
			const wrapper = mountModal({ kind: 'keywords' });

			const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
			await keywordInput.setValue('secret');
			await keywordInput.trigger('keydown.enter');
			await setEvent(wrapper, 'beforeTool', false);
			await setEvent(wrapper, 'afterTool', false);
			await setEvent(wrapper, 'before', true);
			await setEvent(wrapper, 'after', true);
			await saveButton(wrapper).trigger('click');

			const saved = savedConfig(wrapper);
			expect(saved.events).toEqual(expect.arrayContaining(['before', 'after']));
			expect(saved.events).not.toContain('beforeTool');
			expect(saved.events).not.toContain('afterTool');
			expect('tools' in saved).toBe(false);
			expect(saved.id).toMatch(/^keywords_[a-z0-9]+$/);
		});

		it('saves a model-only guardrail with a single before event', async () => {
			const wrapper = mountModal({ kind: 'keywords' });

			const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
			await keywordInput.setValue('secret');
			await keywordInput.trigger('keydown.enter');
			await setEvent(wrapper, 'beforeTool', false);
			await setEvent(wrapper, 'afterTool', false);
			await setEvent(wrapper, 'before', true);
			await setEvent(wrapper, 'after', false);
			await saveButton(wrapper).trigger('click');

			const saved = savedConfig(wrapper);
			expect(saved.events).toEqual(['before']);
		});

		it('saves a paired guardrail with tool and model events from one save', async () => {
			const wrapper = mountModal({ existingIds: ['keywords'] });

			const keywordInput = wrapper.find('[data-testid="agent-guardrail-keywords"]');
			await keywordInput.setValue('secret');
			await keywordInput.trigger('keydown.enter');
			await setEvent(wrapper, 'before', true);
			await setEvent(wrapper, 'after', true);
			await saveButton(wrapper).trigger('click');

			const saved = savedConfig(wrapper);
			// One id, one entry covering both tool and model events.
			expect(saved.id).toMatch(/^keywords_[a-z0-9]+$/);
			expect(saved.events).toEqual(
				expect.arrayContaining(['before', 'after', 'beforeTool', 'afterTool']),
			);
			expect('stage' in saved).toBe(false);
			expect('tools' in saved).toBe(false);
			expect(wrapper.emitted('save')).toHaveLength(1);
		});

		it('blocks a save when every event is cleared', async () => {
			const wrapper = mountModal();

			await setEvent(wrapper, 'beforeTool', false);
			await setEvent(wrapper, 'afterTool', false);
			await saveButton(wrapper).trigger('click');

			expect(wrapper.emitted('save')).toBeUndefined();
			expect(wrapper.text()).toContain('agents.builder.guardrails.events.hint');
		});
	});
});
