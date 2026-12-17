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
		const savedConfig = config();
		savedConfig.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
		const wrapper = mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: savedConfig },
			global: { stubs: { AgentModal: AgentModalStub } },
		});
		wrapper.getComponent(N8nSlider).vm.$emit('update:modelValue', [60]);
		await wrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');

		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget?.alertThresholdPercent).toBe(60);
		expect(saved.config?.guardrails?.budget?.alertConfigurationId).toBe('rev-1');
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
		expect(wrapper.find('[data-testid="agent-budget-alert-destination"]').exists()).toBe(false);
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

	const RouteSelectStub = defineComponent({
		name: 'AgentApprovalRouteSelect',
		props: {
			modelValue: { type: Object, default: undefined },
			context: Object,
			projectId: String,
			disabled: Boolean,
			label: String,
			addLabel: String,
			subtitle: String,
		},
		emits: ['update:modelValue'],
		template: '<div data-testid="agent-approval-route" />',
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
		template: '<div data-testid="agent-budget-alert-destination" />',
	});

	const reviewContext = { getConfig: () => null, saveConfiguration: vi.fn() };

	function mountWithReview(props: Record<string, unknown> = {}) {
		return mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: config(), ...props },
			global: {
				stubs: {
					AgentModal: AgentModalStub,
					AgentApprovalRouteSelect: RouteSelectStub,
				},
			},
		});
	}

	it('requires a review, then saves only the latest review id', async () => {
		const wrapper = mountWithReview({
			approvalContext: reviewContext,
			projectId: 'project-1',
		});
		const saveButton = wrapper.get('[data-testid="agent-budget-monthly-save"]');
		await saveButton.trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();
		expect(wrapper.get('[data-testid="agent-budget-alert-review-error"]').text()).toContain(
			'agents.builder.budget.alert.review.required',
		);

		wrapper.getComponent(RouteSelectStub).vm.$emit('update:modelValue', {
			type: 'configuration',
			configurationIds: ['rev-1', 'rev-2'],
		});
		await wrapper.vm.$nextTick();
		expect(wrapper.getComponent(RouteSelectStub).props('modelValue')).toEqual({
			type: 'configuration',
			configurationIds: ['rev-2'],
		});
		expect(wrapper.find('[data-testid="agent-budget-alert-review-error"]').exists()).toBe(false);

		await saveButton.trigger('click');
		const saved = wrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
		expect(saved.config?.guardrails?.budget?.alertConfigurationId).toBe('rev-2');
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

	it('passes a saved review to the route select as one id', () => {
		const withReview = config();
		withReview.config!.guardrails!.budget!.alertConfigurationId = 'wf-1';
		const wrapper = mountWithReview({
			config: withReview,
			approvalContext: reviewContext,
			projectId: 'project-1',
		});
		expect(wrapper.getComponent(RouteSelectStub).props('modelValue')).toEqual({
			type: 'configuration',
			configurationIds: ['wf-1'],
		});
		expect(wrapper.getComponent(RouteSelectStub).props('label')).toBe(
			'agents.builder.budget.alert.review.label',
		);
		expect(wrapper.getComponent(RouteSelectStub).props('addLabel')).toBe(
			'agents.builder.budget.alert.review.choose',
		);
		expect(wrapper.getComponent(RouteSelectStub).props('subtitle')).toBe(
			'agents.builder.budget.alert.review.subtitle',
		);
	});

	describe('on Cloud deployments', () => {
		beforeEach(() => {
			settingsStoreState.isCloudDeployment = true;
		});

		function mountCloud(props: Record<string, unknown> = {}) {
			return mount(AgentBudgetMonthlyModal, {
				props: {
					open: true,
					config: config(),
					approvalContext: reviewContext,
					projectId: 'project-1',
					...props,
				},
				global: {
					stubs: {
						AgentModal: AgentModalStub,
						SegmentControl: N8nSegmentControlStub,
						N8nSegmentControl: N8nSegmentControlStub,
						AgentApprovalRouteSelect: RouteSelectStub,
					},
				},
			});
		}

		it('keeps the alert switch and offers Email or Workflow', () => {
			const wrapper = mountCloud();
			expect(wrapper.getComponent(N8nSwitch).props('modelValue')).toBe(true);
			const segment = wrapper.getComponent(N8nSegmentControlStub);
			expect(segment.props('options')).toEqual([
				{ value: 'email', label: 'agents.builder.budget.alert.option.email' },
				{ value: 'workflow', label: 'agents.builder.budget.alert.option.workflow' },
			]);
			expect(segment.props('modelValue')).toBe('email');
			expect(wrapper.findComponent(RouteSelectStub).exists()).toBe(false);
		});

		it('shows the empty hint instead of the route select when no review can be picked', async () => {
			const wrapper = mountCloud({ approvalContext: undefined, projectId: undefined });
			wrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'workflow');
			await wrapper.vm.$nextTick();
			expect(wrapper.findComponent(RouteSelectStub).exists()).toBe(false);
			expect(wrapper.text()).toContain('agents.builder.budget.alert.review.none');
		});

		it('hydrates the switch off without a percent and Workflow when a review is saved', () => {
			const offConfig = config();
			delete offConfig.config!.guardrails!.budget!.alertThresholdPercent;
			const offWrapper = mountCloud({ config: offConfig });
			expect(offWrapper.getComponent(N8nSwitch).props('modelValue')).toBe(false);
			expect(offWrapper.findComponent(N8nSlider).exists()).toBe(false);
			expect(offWrapper.findComponent(N8nSegmentControlStub).exists()).toBe(false);

			const workflowConfig = config();
			workflowConfig.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
			const workflowWrapper = mountCloud({ config: workflowConfig });
			expect(workflowWrapper.getComponent(N8nSwitch).props('modelValue')).toBe(true);
			expect(workflowWrapper.getComponent(N8nSegmentControlStub).props('modelValue')).toBe(
				'workflow',
			);
			expect(workflowWrapper.getComponent(RouteSelectStub).props('modelValue')).toEqual({
				type: 'configuration',
				configurationIds: ['rev-1'],
			});
		});

		it('shows the route select only for Workflow and hides it when the switch is off', async () => {
			const wrapper = mountCloud();
			expect(wrapper.findComponent(N8nSlider).exists()).toBe(true);
			expect(wrapper.findComponent(RouteSelectStub).exists()).toBe(false);

			wrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'workflow');
			await wrapper.vm.$nextTick();
			expect(wrapper.findComponent(RouteSelectStub).exists()).toBe(true);

			wrapper.getComponent(N8nSwitch).vm.$emit('update:modelValue', false);
			await wrapper.vm.$nextTick();
			expect(wrapper.findComponent(N8nSlider).exists()).toBe(false);
			expect(wrapper.findComponent(N8nSegmentControlStub).exists()).toBe(false);
			expect(wrapper.findComponent(RouteSelectStub).exists()).toBe(false);
		});

		it('validates on submit when Workflow is selected without a review', async () => {
			const wrapper = mountCloud();
			wrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'workflow');
			await wrapper.vm.$nextTick();

			const saveButton = wrapper.get('[data-testid="agent-budget-monthly-save"]');
			expect(saveButton.attributes('disabled')).toBeUndefined();
			await saveButton.trigger('click');

			expect(wrapper.emitted('save')).toBeUndefined();
			const error = wrapper.get('[data-testid="agent-budget-alert-review-error"]');
			expect(error.text()).toContain('agents.builder.budget.alert.review.required');
			const review = wrapper.get('[data-testid="agent-budget-alert-review"]');
			expect(review.attributes('aria-invalid')).toBe('true');
			expect(review.attributes('aria-describedby')).toBe(error.attributes('id'));

			wrapper.getComponent(RouteSelectStub).vm.$emit('update:modelValue', {
				type: 'configuration',
				configurationIds: ['rev-1'],
			});
			await wrapper.vm.$nextTick();
			expect(wrapper.find('[data-testid="agent-budget-alert-review-error"]').exists()).toBe(false);
			await saveButton.trigger('click');
			expect(wrapper.emitted('save')).toHaveLength(1);
		});

		it('saves an off switch, Email, and Workflow payloads', async () => {
			const withReview = config();
			withReview.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
			const offWrapper = mountCloud({ config: withReview });
			offWrapper.getComponent(N8nSwitch).vm.$emit('update:modelValue', false);
			await offWrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');
			const offSaved = offWrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
			expect(offSaved.config?.guardrails?.budget?.alertThresholdPercent).toBeUndefined();
			expect(offSaved.config?.guardrails?.budget?.alertConfigurationId).toBeUndefined();

			const emailWrapper = mountCloud({ config: withReview });
			emailWrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'email');
			await emailWrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');
			const emailSaved = emailWrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
			expect(emailSaved.config?.guardrails?.budget?.alertThresholdPercent).toBe(80);
			expect(emailSaved.config?.guardrails?.budget?.alertConfigurationId).toBeUndefined();

			const workflowWrapper = mountCloud();
			workflowWrapper.getComponent(N8nSegmentControlStub).vm.$emit('update:modelValue', 'workflow');
			await workflowWrapper.vm.$nextTick();
			workflowWrapper.getComponent(RouteSelectStub).vm.$emit('update:modelValue', {
				type: 'configuration',
				configurationIds: ['rev-1'],
			});
			await workflowWrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');
			const workflowSaved = workflowWrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
			expect(workflowSaved.config?.guardrails?.budget?.alertThresholdPercent).toBe(80);
			expect(workflowSaved.config?.guardrails?.budget?.alertConfigurationId).toBe('rev-1');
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
