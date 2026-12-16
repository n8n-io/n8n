import { defineComponent } from 'vue';
import { mount } from '@vue/test-utils';
import { N8nInputNumber, N8nSlider, N8nSwitch } from '@n8n/design-system';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentBudgetMonthlyModal from '../components/AgentBudgetMonthlyModal.vue';
import AgentBudgetSessionModal from '../components/AgentBudgetSessionModal.vue';
import type { AgentJsonConfig } from '../types';

const settingsStoreState = { isCloudDeployment: false };

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => settingsStoreState,
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string | number> }) => {
			if (key === 'agents.builder.budget.alert.percent') {
				return `${options?.interpolate?.percent}% of budget`;
			}
			return key;
		},
	}),
}));

const AgentModalStub = defineComponent({
	name: 'AgentModal',
	props: { open: Boolean, title: String, size: String },
	emits: ['update:open'],
	template: `<section v-if="open"><slot /><slot name="footerActions" /></section>`,
});

function config(): AgentJsonConfig {
	return {
		name: 'Agent',
		model: 'openai/gpt-4o-mini',
		instructions: 'You are a test agent',
		config: {
			reasoning: 'low',
			guardrails: {
				budget: {
					enabled: true,
					monthlyBudgetUsd: 200,
					sessionCostCapUsd: 5,
					alertThresholdPercent: 80,
				},
			},
		},
	};
}

describe('AgentBudgetMonthlyModal', () => {
	beforeEach(() => {
		settingsStoreState.isCloudDeployment = false;
	});

	function mountModal() {
		return mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: config() },
			global: { stubs: { AgentModal: AgentModalStub } },
		});
	}

	it('uses a slider that moves in steps of 10', () => {
		const wrapper = mountModal();
		const slider = wrapper.getComponent(N8nSlider);
		expect(slider.props('minValue')).toBe(10);
		expect(slider.props('maxValue')).toBe(100);
		expect(slider.props('step')).toBe(10);
		expect(slider.props('showStepMarkers')).toBe(true);
	});

	it('saves the numeric percent from the shared slider', async () => {
		const wrapper = mountModal();
		wrapper.getComponent(N8nSlider).vm.$emit('update:modelValue', [60]);
		await wrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget?.alertThresholdPercent).toBe(60);
	});

	it('snaps a saved percent to the nearest step of 10', () => {
		const saved = config();
		saved.config!.guardrails!.budget!.alertThresholdPercent = 74;
		const wrapper = mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: saved },
			global: { stubs: { AgentModal: AgentModalStub } },
		});
		expect(wrapper.getComponent(N8nSlider).props('modelValue')).toEqual([70]);
	});

	it('drops a monthly budget of 0 and its alert', async () => {
		const wrapper = mountModal();
		wrapper.getComponent(N8nInputNumber).vm.$emit('update:modelValue', 0);
		await wrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget).toEqual({
			enabled: true,
			sessionCostCapUsd: 5,
		});
	});

	it('turns the guardrail off when the only remaining amount is cleared', async () => {
		const withoutSessionCap = config();
		delete withoutSessionCap.config?.guardrails?.budget?.sessionCostCapUsd;
		const wrapper = mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: withoutSessionCap },
			global: { stubs: { AgentModal: AgentModalStub } },
		});
		wrapper.getComponent(N8nInputNumber).vm.$emit('update:modelValue', undefined);
		await wrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget).toEqual({ enabled: false });
	});

	it('omits the percent when the alert switch is off', async () => {
		const wrapper = mountModal();
		const toggle = wrapper.getComponent(N8nSwitch);
		toggle.vm.$emit('update:modelValue', false);
		await wrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.reasoning).toBe('low');
		expect(saved.config?.guardrails?.budget).toEqual({
			enabled: true,
			monthlyBudgetUsd: 200,
			sessionCostCapUsd: 5,
		});
		expect(saved.config?.guardrails?.budget?.alertThresholdPercent).toBeUndefined();
	});

	it('disables the amount, the alert controls, and Save while editing is locked', () => {
		const wrapper = mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: config(), disabled: true },
			global: { stubs: { AgentModal: AgentModalStub } },
		});

		expect(wrapper.getComponent(N8nInputNumber).props('disabled')).toBe(true);
		expect(wrapper.getComponent(N8nSwitch).props('disabled')).toBe(true);
		expect(wrapper.getComponent(N8nSlider).props('disabled')).toBe(true);
		expect(
			wrapper.get('[data-testid="agent-budget-monthly-save"]').attributes('disabled'),
		).toBeDefined();
	});

	const N8nSelectStub = defineComponent({
		name: 'N8nSelect',
		props: {
			modelValue: { type: String, default: '' },
			disabled: Boolean,
			placeholder: String,
			clearable: Boolean,
		},
		emits: ['update:modelValue'],
		template: '<select data-testid="agent-budget-alert-configuration"><slot /></select>',
	});

	const N8nOptionStub = defineComponent({
		name: 'N8nOption',
		props: {
			value: { type: String, default: '' },
			label: { type: String, default: '' },
		},
		template: '<option :value="value">{{ label }}</option>',
	});

	const N8nSegmentControlStub = defineComponent({
		name: 'N8nSegmentControl',
		props: {
			modelValue: { type: String, default: '' },
			options: { type: Array, default: () => [] },
			disabled: Boolean,
			size: { type: String, default: 'default' },
		},
		emits: ['update:modelValue'],
		template: '<div data-testid="agent-budget-alert-mode" />',
	});

	function mountWithReview(props: Record<string, unknown> = {}) {
		return mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: config(), ...props },
			global: {
				stubs: {
					AgentModal: AgentModalStub,
					// Legacy N8nSelect/N8nOption SFCs have inferred names `Select` and `Option`.
					Select: N8nSelectStub,
					N8nSelect: N8nSelectStub,
					Option: N8nOptionStub,
					N8nOption: N8nOptionStub,
					AgentApprovalDestinationMenu: true,
				},
			},
		});
	}

	it('writes the selected review id into the budget config on save', async () => {
		const wrapper = mountWithReview({
			approvalConfigurations: [
				{ id: 'rev-1', name: 'Review', method: 'workflow', workflowId: 'wf-1' },
			],
		});
		wrapper.getComponent(N8nSelectStub).vm.$emit('update:modelValue', 'rev-1');
		await wrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget?.alertConfigurationId).toBe('rev-1');
	});

	it('drops the review ref when the alert switch is turned off', async () => {
		const withReview = config();
		withReview.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
		const wrapper = mountWithReview({ config: withReview });
		wrapper.getComponent(N8nSwitch).vm.$emit('update:modelValue', false);
		await wrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget?.alertThresholdPercent).toBeUndefined();
		expect(saved.config?.guardrails?.budget?.alertConfigurationId).toBeUndefined();
	});

	it('offers workflow configurations only, filtering out channel destinations', () => {
		const wrapper = mountWithReview({
			approvalConfigurations: [
				{ id: 'wf-1', name: 'Workflow review', method: 'workflow', workflowId: 'wf-1' },
				{
					id: 'ch-1',
					name: 'Slack',
					method: 'channel',
					channel: 'slack',
					credentialId: 'c',
					recipient: { kind: 'channel', id: 'C1' },
				},
			],
		});
		const options = wrapper.findAllComponents(N8nOptionStub);
		expect(wrapper.find('[data-testid="agent-budget-alert-configuration"]').exists()).toBe(true);
		// The "none" hint only renders when there are no workflow options.
		expect(wrapper.text()).not.toContain('agents.builder.budget.alert.review.none');
		expect(options.length).toBe(1);
	});

	it('loads the saved alertConfigurationId into the select', () => {
		const withReview = config();
		withReview.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
		const wrapper = mountWithReview({
			config: withReview,
			approvalConfigurations: [
				{ id: 'rev-1', name: 'Review', method: 'workflow', workflowId: 'wf-1' },
			],
		});
		expect(wrapper.getComponent(N8nSelectStub).props('modelValue')).toBe('rev-1');
	});

	it('drops the review ref when the select is cleared but keeps the alert on', async () => {
		const withReview = config();
		withReview.config!.guardrails!.budget!.alertThresholdPercent = 80;
		withReview.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
		const wrapper = mountWithReview({
			config: withReview,
			approvalConfigurations: [
				{ id: 'rev-1', name: 'Review', method: 'workflow', workflowId: 'wf-1' },
			],
		});
		// Email-only is a valid destination, so the select is clearable.
		expect(wrapper.getComponent(N8nSelectStub).props('clearable')).toBe(true);
		wrapper.getComponent(N8nSelectStub).vm.$emit('update:modelValue', null);
		await wrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget?.alertThresholdPercent).toBe(80);
		expect(saved.config?.guardrails?.budget?.alertConfigurationId).toBeUndefined();
	});

	describe('on Cloud deployments', () => {
		beforeEach(() => {
			settingsStoreState.isCloudDeployment = true;
		});

		const AgentApprovalDestinationMenuStub = defineComponent({
			name: 'AgentApprovalDestinationMenu',
			props: {
				context: Object,
				projectId: String,
				disabled: Boolean,
				workflowOnly: Boolean,
				label: String,
			},
			emits: ['select'],
			template: '<button data-testid="agent-budget-alert-configuration-add" />',
		});

		function mountCloud(props: Record<string, unknown> = {}) {
			return mount(AgentBudgetMonthlyModal, {
				props: {
					open: true,
					config: config(),
					approvalConfigurations: [
						{ id: 'rev-1', name: 'Review', method: 'workflow', workflowId: 'wf-1' },
					],
					approvalContext: { getConfig: () => null, saveConfiguration: vi.fn() },
					projectId: 'project-1',
					...props,
				},
				global: {
					stubs: {
						AgentModal: AgentModalStub,
						SegmentControl: N8nSegmentControlStub,
						N8nSegmentControl: N8nSegmentControlStub,
						Select: N8nSelectStub,
						N8nSelect: N8nSelectStub,
						Option: N8nOptionStub,
						N8nOption: N8nOptionStub,
						AgentApprovalDestinationMenu: AgentApprovalDestinationMenuStub,
					},
				},
			});
		}

		it('renders a segment control with None, Email, and Custom instead of a switch', () => {
			const wrapper = mountCloud();
			expect(wrapper.findComponent(N8nSwitch).exists()).toBe(false);
			const segment = wrapper.getComponent(N8nSegmentControlStub);
			expect(segment.props('options')).toEqual([
				{ value: 'none', label: 'agents.builder.budget.alert.option.none' },
				{ value: 'email', label: 'agents.builder.budget.alert.option.email' },
				{ value: 'custom', label: 'agents.builder.budget.alert.option.custom', disabled: false },
			]);
			expect(segment.props('modelValue')).toBe('email');
		});

		it('disables Custom when no review can be picked or added and shows the empty hint if opened in Custom', () => {
			const withReview = config();
			withReview.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
			const wrapper = mountCloud({
				config: withReview,
				approvalConfigurations: [],
				approvalContext: undefined,
			});
			expect(wrapper.getComponent(N8nSegmentControlStub).props('options')).toEqual([
				{ value: 'none', label: 'agents.builder.budget.alert.option.none' },
				{ value: 'email', label: 'agents.builder.budget.alert.option.email' },
				{ value: 'custom', label: 'agents.builder.budget.alert.option.custom', disabled: true },
			]);
			expect(wrapper.text()).toContain('agents.builder.budget.alert.review.none');
		});

		it('hydrates None when alertThresholdPercent is unset and Custom when alertConfigurationId is set', () => {
			const noneConfig = config();
			delete noneConfig.config!.guardrails!.budget!.alertThresholdPercent;
			const noneWrapper = mountCloud({ config: noneConfig });
			expect(noneWrapper.getComponent(N8nSegmentControlStub).props('modelValue')).toBe('none');
			expect(noneWrapper.findComponent(N8nSlider).exists()).toBe(false);

			const customConfig = config();
			customConfig.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
			const customWrapper = mountCloud({ config: customConfig });
			expect(customWrapper.getComponent(N8nSegmentControlStub).props('modelValue')).toBe('custom');
			expect(customWrapper.findComponent(N8nSelectStub).exists()).toBe(true);
			expect(customWrapper.findComponent(AgentApprovalDestinationMenuStub).exists()).toBe(true);
		});

		it('shows the review select and destination menu only when Custom is selected', async () => {
			const wrapper = mountCloud();
			// Starts on Email: slider visible, review controls hidden.
			expect(wrapper.findComponent(N8nSlider).exists()).toBe(true);
			expect(wrapper.findComponent(N8nSelectStub).exists()).toBe(false);
			expect(wrapper.findComponent(AgentApprovalDestinationMenuStub).exists()).toBe(false);

			// Switch to Custom: review controls appear and select is not clearable.
			wrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'custom');
			await wrapper.vm.$nextTick();
			expect(wrapper.findComponent(N8nSelectStub).exists()).toBe(true);
			expect(wrapper.getComponent(N8nSelectStub).props('clearable')).toBe(false);
			expect(wrapper.findComponent(AgentApprovalDestinationMenuStub).exists()).toBe(true);

			// Switch to None: slider and review controls hide.
			wrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'none');
			await wrapper.vm.$nextTick();
			expect(wrapper.findComponent(N8nSlider).exists()).toBe(false);
			expect(wrapper.findComponent(N8nSelectStub).exists()).toBe(false);
		});

		it('validates on submit when Custom is selected without a review configuration', async () => {
			const wrapper = mountCloud();
			wrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'custom');
			await wrapper.vm.$nextTick();

			// Save remains enabled and validates on submit with an inline error.
			const saveButton = wrapper.get('[data-testid="agent-budget-monthly-save"]');
			expect(saveButton.attributes('disabled')).toBeUndefined();
			await saveButton.trigger('click');

			expect(wrapper.emitted('save')).toBeUndefined();
			const error = wrapper.get('[data-testid="agent-budget-alert-review-error"]');
			expect(error.text()).toContain('agents.builder.budget.alert.review.required');
			const select = wrapper.get('[data-testid="agent-budget-alert-configuration"]');
			expect(select.attributes('aria-invalid')).toBe('true');
			expect(select.attributes('aria-describedby')).toBe(error.attributes('id'));

			// Picking a review clears the error and allows saving.
			wrapper.getComponent(N8nSelectStub).vm.$emit('update:modelValue', 'rev-1');
			await wrapper.vm.$nextTick();
			expect(wrapper.find('[data-testid="agent-budget-alert-review-error"]').exists()).toBe(false);
			await saveButton.trigger('click');
			expect(wrapper.emitted('save')).toHaveLength(1);
		});

		it('saves None, Email, and Custom payloads accurately', async () => {
			// None omits both alertThresholdPercent and alertConfigurationId.
			const withReview = config();
			withReview.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
			const noneWrapper = mountCloud({ config: withReview });
			noneWrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'none');
			await noneWrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');
			const noneSaved = noneWrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
			expect(noneSaved.config?.guardrails?.budget?.alertThresholdPercent).toBeUndefined();
			expect(noneSaved.config?.guardrails?.budget?.alertConfigurationId).toBeUndefined();

			// Email keeps alertThresholdPercent and drops alertConfigurationId.
			const emailWrapper = mountCloud({ config: withReview });
			emailWrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'email');
			await emailWrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');
			const emailSaved = emailWrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
			expect(emailSaved.config?.guardrails?.budget?.alertThresholdPercent).toBe(80);
			expect(emailSaved.config?.guardrails?.budget?.alertConfigurationId).toBeUndefined();

			// Custom saves both alertThresholdPercent and alertConfigurationId.
			const customWrapper = mountCloud();
			customWrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'custom');
			await customWrapper.vm.$nextTick();
			customWrapper.getComponent(N8nSelectStub).vm.$emit('update:modelValue', 'rev-1');
			await customWrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');
			const customSaved = customWrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
			expect(customSaved.config?.guardrails?.budget?.alertThresholdPercent).toBe(80);
			expect(customSaved.config?.guardrails?.budget?.alertConfigurationId).toBe('rev-1');
		});
	});
});

describe('AgentBudgetSessionModal', () => {
	function mountModal() {
		return mount(AgentBudgetSessionModal, {
			props: { open: true, config: config() },
			global: { stubs: { AgentModal: AgentModalStub } },
		});
	}

	it('removes the cap when the amount is cleared', async () => {
		const wrapper = mountModal();
		wrapper.getComponent(N8nInputNumber).vm.$emit('update:modelValue', undefined);
		await wrapper.get('[data-testid="agent-budget-session-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget).toEqual({
			enabled: true,
			monthlyBudgetUsd: 200,
			alertThresholdPercent: 80,
		});
		expect(saved.config?.guardrails?.budget?.sessionCostCapUsd).toBeUndefined();
	});

	it('drops a cap of 0', async () => {
		const wrapper = mountModal();
		wrapper.getComponent(N8nInputNumber).vm.$emit('update:modelValue', 0);
		await wrapper.get('[data-testid="agent-budget-session-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget?.sessionCostCapUsd).toBeUndefined();
		expect(saved.config?.guardrails?.budget?.monthlyBudgetUsd).toBe(200);
		expect(saved.config?.guardrails?.budget?.enabled).toBe(true);
	});

	it('disables the amount and Save while editing is locked', () => {
		const wrapper = mount(AgentBudgetSessionModal, {
			props: { open: true, config: config(), disabled: true },
			global: { stubs: { AgentModal: AgentModalStub } },
		});

		expect(wrapper.getComponent(N8nInputNumber).props('disabled')).toBe(true);
		expect(
			wrapper.get('[data-testid="agent-budget-session-save"]').attributes('disabled'),
		).toBeDefined();
	});
});
