import { defineComponent } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { N8nInputNumber, N8nSlider, N8nSwitch } from '@n8n/design-system';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentBudgetMonthlyModal from '../components/AgentBudgetMonthlyModal.vue';
import AgentBudgetSessionModal from '../components/AgentBudgetSessionModal.vue';
import type { AgentJsonConfig } from '../types';

const settingsStoreState = { isCloudDeployment: false };

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => settingsStoreState,
}));

// Every requested workflow exists unarchived unless a test says otherwise.
const searchWorkflowsMock = vi.fn(async ({ ids }: { ids?: string[] }) =>
	(ids ?? []).map((id) => ({ id })),
);

vi.mock('@/app/stores/workflowsList.store', () => ({
	useWorkflowsListStore: () => ({ searchWorkflows: searchWorkflowsMock }),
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
		searchWorkflowsMock.mockClear();
	});

	function mountModal() {
		return mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: config(), projectId: 'project-1' },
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
			props: { open: true, config: savedConfig, projectId: 'project-1' },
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
			props: { open: true, config: saved, projectId: 'project-1' },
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
			props: { open: true, config: withoutSessionCap, projectId: 'project-1' },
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
			props: { open: true, config: config(), disabled: true, projectId: 'project-1' },
			global: { stubs: { AgentModal: AgentModalStub } },
		});

		expect(wrapper.getComponent(N8nInputNumber).props('disabled')).toBe(true);
		expect(wrapper.getComponent(N8nSwitch).props('disabled')).toBe(true);
		expect(wrapper.getComponent(N8nSlider).props('disabled')).toBe(true);
		expect(
			wrapper.get('[data-testid="agent-budget-monthly-save"]').attributes('disabled'),
		).toBeDefined();
	});

	const SelectStub = defineComponent({
		name: 'Select',
		props: {
			modelValue: { type: String, default: undefined },
			placeholder: { type: String, default: '' },
			disabled: Boolean,
		},
		emits: ['update:modelValue'],
		template: '<div><slot /></div>',
	});

	const OptionStub = defineComponent({
		name: 'Option',
		props: { value: String, label: String },
		template: '<span>{{ label }}</span>',
	});

	const selectStubs = {
		AgentModal: AgentModalStub,
		Select: SelectStub,
		N8nSelect: SelectStub,
		Option: OptionStub,
		N8nOption: OptionStub,
	};

	function workflowSelect(wrapper: ReturnType<typeof mount>) {
		return wrapper
			.findAllComponents(SelectStub)
			.find((select) => select.attributes('data-testid') === 'agent-budget-alert-workflow');
	}

	function mountWithReview(props: Record<string, unknown> = {}) {
		return mount(AgentBudgetMonthlyModal, {
			props: { open: true, config: config(), projectId: 'project-1', ...props },
			global: { stubs: selectStubs },
		});
	}

	it('requires a workflow, then saves the selected workflow id', async () => {
		const wrapper = mountWithReview({
			approvalConfigurations: [
				{ id: 'rev-1', name: 'Budget alert to Slack', method: 'workflow', workflowId: 'wf-1' },
				{
					id: 'ch-1',
					name: 'Slack channel',
					method: 'channel',
					channel: 'slack',
					credentialId: 'c',
					recipient: { kind: 'channel', id: 'C1' },
				},
			],
		});
		const workflow = workflowSelect(wrapper);
		expect(workflow?.props('placeholder')).toBe('agents.builder.budget.alert.review.choose');
		expect(wrapper.text()).toContain('Budget alert to Slack');
		expect(wrapper.text()).not.toContain('Slack channel');
		expect(wrapper.find('[data-testid="agent-budget-alert-destination"]').exists()).toBe(false);

		const saveButton = wrapper.get('[data-testid="agent-budget-monthly-save"]');
		await saveButton.trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();
		expect(wrapper.get('[data-testid="agent-budget-alert-review-error"]').text()).toContain(
			'agents.builder.budget.alert.review.required',
		);

		workflow?.vm.$emit('update:modelValue', 'rev-1');
		await wrapper.vm.$nextTick();
		expect(wrapper.find('[data-testid="agent-budget-alert-review-error"]').exists()).toBe(false);
		await saveButton.trigger('click');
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

	it('selects a saved workflow in the workflow select', () => {
		const withReview = config();
		withReview.config!.guardrails!.budget!.alertConfigurationId = 'wf-1';
		const wrapper = mountWithReview({ config: withReview });
		expect(workflowSelect(wrapper)?.props('modelValue')).toBe('wf-1');
		expect(wrapper.get('[data-testid="agent-budget-alert-review"]').text()).toContain(
			'agents.builder.budget.alert.review.label',
		);
	});

	it('lists one option per workflow when several configurations point at it', async () => {
		const wrapper = mountWithReview({
			approvalConfigurations: [
				{ id: 'rev-1', name: 'First alert', method: 'workflow', workflowId: 'wf-1' },
				{ id: 'rev-2', name: 'Duplicate alert', method: 'workflow', workflowId: 'wf-1' },
				{ id: 'rev-3', name: 'Other alert', method: 'workflow', workflowId: 'wf-2' },
			],
		});
		await flushPromises();
		const labels = wrapper.findAllComponents(OptionStub).map((option) => option.text());
		expect(labels).toEqual(['First alert', 'Other alert']);
	});

	it('hides archived or deleted workflows once the check lands', async () => {
		searchWorkflowsMock.mockResolvedValueOnce([{ id: 'wf-1' }]);
		const wrapper = mountWithReview({
			approvalConfigurations: [
				{ id: 'rev-1', name: 'Live alert', method: 'workflow', workflowId: 'wf-1' },
				{ id: 'rev-2', name: 'Archived alert', method: 'workflow', workflowId: 'wf-2' },
			],
		});
		await flushPromises();
		expect(searchWorkflowsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: 'project-1',
				ids: ['wf-1', 'wf-2'],
				isArchived: false,
			}),
		);
		expect(wrapper.text()).toContain('Live alert');
		expect(wrapper.text()).not.toContain('Archived alert');
	});

	it('keeps the saved configuration visible under its name when its workflow is gone', async () => {
		searchWorkflowsMock.mockResolvedValueOnce([{ id: 'wf-2' }]);
		const withReview = config();
		withReview.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
		const wrapper = mountWithReview({
			config: withReview,
			approvalConfigurations: [
				{ id: 'rev-1', name: 'Saved alert', method: 'workflow', workflowId: 'wf-1' },
				{ id: 'rev-2', name: 'Live alert', method: 'workflow', workflowId: 'wf-2' },
				{ id: 'rev-3', name: 'Dead alert', method: 'workflow', workflowId: 'wf-3' },
			],
		});
		await flushPromises();
		const labels = wrapper.findAllComponents(OptionStub).map((option) => option.text());
		expect(labels).toEqual(['Saved alert', 'Live alert']);
		expect(workflowSelect(wrapper)?.props('modelValue')).toBe('rev-1');
	});

	describe('on Cloud deployments', () => {
		beforeEach(() => {
			settingsStoreState.isCloudDeployment = true;
		});

		function mountCloud(props: Record<string, unknown> = {}) {
			return mount(AgentBudgetMonthlyModal, {
				props: { open: true, config: config(), projectId: 'project-1', ...props },
				global: { stubs: selectStubs },
			});
		}

		function destinationSelect(wrapper: ReturnType<typeof mount>) {
			return wrapper
				.findAllComponents(SelectStub)
				.find((select) => select.attributes('data-testid') === 'agent-budget-alert-destination');
		}

		it('keeps the alert switch and offers Email or Workflow', () => {
			const wrapper = mountCloud();
			expect(wrapper.getComponent(N8nSwitch).props('modelValue')).toBe(true);
			const destination = destinationSelect(wrapper);
			expect(destination?.props('modelValue')).toBe('email');
			expect(wrapper.text()).toContain('agents.builder.budget.alert.option.email');
			expect(wrapper.text()).toContain('agents.builder.budget.alert.option.workflow');
			expect(workflowSelect(wrapper)).toBeUndefined();
		});

		it('lists workflow reviews and not channel reviews', async () => {
			const wrapper = mountCloud({
				approvalConfigurations: [
					{ id: 'rev-1', name: 'Budget alert to Slack', method: 'workflow', workflowId: 'wf-1' },
					{
						id: 'ch-1',
						name: 'Slack channel',
						method: 'channel',
						channel: 'slack',
						credentialId: 'c',
						recipient: { kind: 'channel', id: 'C1' },
					},
				],
			});
			destinationSelect(wrapper)?.vm.$emit('update:modelValue', 'workflow');
			await wrapper.vm.$nextTick();
			const workflow = workflowSelect(wrapper);
			expect(workflow?.props('placeholder')).toBe('agents.builder.budget.alert.review.choose');
			expect(wrapper.text()).toContain('Budget alert to Slack');
			expect(wrapper.text()).not.toContain('Slack channel');
			expect(wrapper.get('[data-testid="agent-budget-alert-review"]').text()).toContain(
				'agents.builder.budget.alert.option.workflow',
			);
		});

		it('hydrates the switch off without a percent and Workflow when a review is saved', () => {
			const offConfig = config();
			delete offConfig.config!.guardrails!.budget!.alertThresholdPercent;
			const offWrapper = mountCloud({ config: offConfig });
			expect(offWrapper.getComponent(N8nSwitch).props('modelValue')).toBe(false);
			expect(offWrapper.findComponent(N8nSlider).exists()).toBe(false);
			expect(destinationSelect(offWrapper)).toBeUndefined();

			const workflowConfig = config();
			workflowConfig.config!.guardrails!.budget!.alertConfigurationId = 'rev-1';
			const workflowWrapper = mountCloud({ config: workflowConfig });
			expect(workflowWrapper.getComponent(N8nSwitch).props('modelValue')).toBe(true);
			expect(destinationSelect(workflowWrapper)?.props('modelValue')).toBe('workflow');
			expect(workflowSelect(workflowWrapper)?.props('modelValue')).toBe('rev-1');
		});

		it('shows the workflow select only for Workflow and hides it when the switch is off', async () => {
			const wrapper = mountCloud();
			expect(wrapper.findComponent(N8nSlider).exists()).toBe(true);
			expect(workflowSelect(wrapper)).toBeUndefined();

			destinationSelect(wrapper)?.vm.$emit('update:modelValue', 'workflow');
			await wrapper.vm.$nextTick();
			expect(workflowSelect(wrapper)?.props('placeholder')).toBe(
				'agents.builder.budget.alert.review.choose',
			);

			wrapper.getComponent(N8nSwitch).vm.$emit('update:modelValue', false);
			await wrapper.vm.$nextTick();
			expect(wrapper.findComponent(N8nSlider).exists()).toBe(false);
			expect(destinationSelect(wrapper)).toBeUndefined();
			expect(workflowSelect(wrapper)).toBeUndefined();
		});

		it('validates on submit when Workflow is selected without a workflow', async () => {
			const wrapper = mountCloud();
			destinationSelect(wrapper)?.vm.$emit('update:modelValue', 'workflow');
			await wrapper.vm.$nextTick();

			const saveButton = wrapper.get('[data-testid="agent-budget-monthly-save"]');
			expect(saveButton.attributes('disabled')).toBeUndefined();
			await saveButton.trigger('click');

			expect(wrapper.emitted('save')).toBeUndefined();
			const error = wrapper.get('[data-testid="agent-budget-alert-review-error"]');
			expect(error.text()).toContain('agents.builder.budget.alert.review.required');
			expect(error.attributes('role')).toBeUndefined();
			const workflow = workflowSelect(wrapper);
			expect(workflow?.attributes('aria-invalid')).toBe('true');
			expect(workflow?.attributes('aria-describedby')).toBe(error.attributes('id'));

			workflowSelect(wrapper)?.vm.$emit('update:modelValue', 'rev-1');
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
			destinationSelect(emailWrapper)?.vm.$emit('update:modelValue', 'email');
			await emailWrapper.get('[data-testid="agent-budget-monthly-save"]').trigger('click');
			const emailSaved = emailWrapper.emitted('save')?.[0]?.[0] as Partial<AgentJsonConfig>;
			expect(emailSaved.config?.guardrails?.budget?.alertThresholdPercent).toBe(80);
			expect(emailSaved.config?.guardrails?.budget?.alertConfigurationId).toBeUndefined();

			const workflowWrapper = mountCloud();
			destinationSelect(workflowWrapper)?.vm.$emit('update:modelValue', 'workflow');
			await workflowWrapper.vm.$nextTick();
			workflowSelect(workflowWrapper)?.vm.$emit('update:modelValue', 'rev-1');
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
