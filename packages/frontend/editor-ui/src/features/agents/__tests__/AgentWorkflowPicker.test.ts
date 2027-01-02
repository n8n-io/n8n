import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';

const workflows = ref([
	{ id: 'wf-1', name: 'Sync customers', description: '', updatedAt: '2026-11-20T10:00:00Z' },
	{ id: 'wf-2', name: 'Old report', description: 'Weekly', updatedAt: '2026-10-01T10:00:00Z' },
]);

/** Every project workflow the catalog loaded: includes non-tool-callable ones. */
const allProjectWorkflows = ref([
	...workflows.value,
	{
		id: 'wf-decision',
		name: 'Approve expenses',
		description: '',
		updatedAt: '2026-11-25T10:00:00Z',
		isArchived: false,
		nodes: [
			{
				id: 'dt1',
				name: 'Request from agent',
				type: 'n8n-nodes-base.agentDecisionTrigger',
				disabled: false,
			},
		],
	},
	{
		id: 'wf-archived-decision',
		name: 'Old approvals',
		description: '',
		updatedAt: '2026-11-01T10:00:00Z',
		isArchived: true,
		nodes: [
			{
				id: 'dt2',
				name: 'Request from agent',
				type: 'n8n-nodes-base.agentDecisionTrigger',
				disabled: false,
			},
		],
	},
]);

const canCreate = ref(true);

/** Callable workflows owned by other projects, as the catalog endpoint returns them. */
const foreignWorkflow = {
	id: 'wf-foreign',
	name: 'Foreign callable',
	description: '',
	updatedAt: '2026-11-22T10:00:00Z',
	homeProject: { id: 'project-2', name: 'Other project' },
};
const crossProjectWorkflows = ref<Array<typeof foreignWorkflow>>([foreignWorkflow]);

const mocks = vi.hoisted(() => ({
	loadWorkflows: vi.fn(async () => true),
	createSampleSubworkflowInProject: vi.fn(),
	showError: vi.fn(),
	resolve: vi.fn(),
}));

vi.mock('../composables/useAgentToolCatalog', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../composables/useAgentToolCatalog')>();
	return {
		...actual,
		useAgentToolCatalog: () => ({
			availableWorkflows: workflows,
			availableCrossProjectWorkflows: crossProjectWorkflows,
			projectWorkflows: allProjectWorkflows,
			loadWorkflows: mocks.loadWorkflows,
		}),
	};
});

vi.mock('../composables/useCanCreateAgentWorkflow', () => ({
	useCanCreateAgentWorkflow: () => canCreate,
}));

vi.mock('@/app/utils/sampleSubworkflow', () => ({
	createSampleSubworkflowInProject: mocks.createSampleSubworkflowInProject,
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError }),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ resolve: mocks.resolve }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('@n8n/design-system/legacy', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system/legacy')>();
	return {
		...actual,
		N8nSelect: defineComponent({
			name: 'N8nSelect',
			props: {
				modelValue: { type: [String, Number, Array], default: undefined },
				disabled: { type: Boolean, default: false },
				loading: { type: Boolean, default: false },
				filterable: { type: Boolean, default: false },
			},
			inheritAttrs: false,
			emits: ['update:modelValue'],
			template:
				'<div><select ref="select" v-bind="$attrs" :disabled="disabled" @change="onChange"><slot /></select><slot name="footer" /></div>',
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
				blur() {},
				applySelection(value: unknown) {
					const select = this.$refs.select as HTMLSelectElement;
					for (const option of Array.from(select.options)) {
						option.selected = option.value === String(value);
					}
				},
				onChange(event: Event) {
					this.$emit('update:modelValue', (event.target as HTMLSelectElement).value);
				},
			},
		}),
		N8nOption: {
			name: 'N8nOption',
			props: ['value', 'label'],
			template: '<option :value="value">{{ label ?? value }}<slot /></option>',
		},
	};
});

vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	return {
		...actual,
		N8nInput: {
			name: 'N8nInput',
			props: ['modelValue', 'disabled', 'placeholder'],
			emits: ['update:modelValue'],
			template:
				'<input v-bind="$attrs" :value="modelValue" :disabled="disabled" :placeholder="placeholder" @input="$emit(\'update:modelValue\', $event.target.value)" @blur="$emit(\'blur\')" @keyup.enter="$emit(\'keyup-enter\')" />',
		},
		N8nText: {
			name: 'N8nText',
			props: ['size', 'bold', 'color'],
			template: '<span v-bind="$attrs"><slot /></span>',
		},
		N8nIconButton: {
			name: 'N8nIconButton',
			props: ['icon', 'variant', 'size', 'disabled', 'title', 'ariaLabel'],
			template: '<button v-bind="$attrs" type="button" :disabled="disabled" />',
		},
	};
});

import { VIEWS } from '@n8n/frontend-constants/views';
import { SAMPLE_SUBWORKFLOW_TRIGGER_ID } from '@/app/constants/samples';
import AgentWorkflowPicker from '../components/AgentWorkflowPicker.vue';

function mountPicker(modelValue = '', forGuardrailCheck = false) {
	return mount(AgentWorkflowPicker, {
		props: { modelValue, projectId: 'project-1', forGuardrailCheck },
		attachTo: document.body,
	});
}

function optionValues(wrapper: ReturnType<typeof mountPicker>, testId: string) {
	return Array.from(
		(wrapper.get(`[data-testid="${testId}"]`).element as HTMLSelectElement).options,
	).map((option) => option.value);
}

describe('AgentWorkflowPicker', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		canCreate.value = true;
		crossProjectWorkflows.value = [foreignWorkflow];
		mocks.resolve.mockReturnValue({ href: '/workflow/wf-new' });
	});

	describe('create workflow action', () => {
		it('hides the action when the user cannot create workflows', () => {
			canCreate.value = false;
			const wrapper = mountPicker();

			expect(wrapper.find('[data-testid="agent-workflow-picker-create"]').exists()).toBe(false);
		});

		it('creates a sample workflow, selects it and opens it in a new tab', async () => {
			mocks.createSampleSubworkflowInProject.mockResolvedValue({ id: 'wf-new' });
			// The tab opens during the click, before the create request resolves.
			const tab = { location: { href: '' }, opener: {}, close: vi.fn() };
			const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
			const wrapper = mountPicker();

			await wrapper.get('[data-testid="agent-workflow-picker-create"]').trigger('click');
			expect(open).toHaveBeenCalledWith('', '_blank');
			await flushPromises();

			expect(mocks.createSampleSubworkflowInProject).toHaveBeenCalledWith('project-1');
			expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['wf-new']);
			expect(wrapper.emitted('created')?.[0]).toEqual(['wf-new']);
			expect(mocks.resolve).toHaveBeenCalledWith({
				name: VIEWS.WORKFLOW,
				params: { workflowId: 'wf-new', nodeId: SAMPLE_SUBWORKFLOW_TRIGGER_ID },
			});
			expect(tab.location.href).toBe('/workflow/wf-new');
			expect(tab.opener).toBeNull();
			expect(tab.close).not.toHaveBeenCalled();
			expect(open).toHaveBeenCalledTimes(1);
			// Initial load plus the reload that lists the new workflow.
			expect(mocks.loadWorkflows).toHaveBeenCalledTimes(2);
			open.mockRestore();
		});

		it('opens the workflow in a new tab when the browser blocked the reserved tab', async () => {
			mocks.createSampleSubworkflowInProject.mockResolvedValue({ id: 'wf-new' });
			const open = vi.spyOn(window, 'open').mockReturnValue(null);
			const wrapper = mountPicker();

			await wrapper.get('[data-testid="agent-workflow-picker-create"]').trigger('click');
			await flushPromises();

			expect(open).toHaveBeenNthCalledWith(1, '', '_blank');
			expect(open).toHaveBeenNthCalledWith(2, '/workflow/wf-new', '_blank');
			open.mockRestore();
		});

		it('shows an error, closes the reserved tab and keeps the selection when creation fails', async () => {
			mocks.createSampleSubworkflowInProject.mockRejectedValue(new Error('boom'));
			const tab = { location: { href: '' }, opener: {}, close: vi.fn() };
			const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
			const wrapper = mountPicker();

			await wrapper.get('[data-testid="agent-workflow-picker-create"]').trigger('click');
			await flushPromises();

			expect(mocks.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.tools.workflow.createFailed.title',
				{ message: 'agents.tools.workflow.createFailed.message' },
			);
			expect(wrapper.emitted('update:modelValue')).toBeUndefined();
			expect(wrapper.emitted('created')).toBeUndefined();
			expect(tab.close).toHaveBeenCalledTimes(1);
			expect(tab.location.href).toBe('');
			expect(open).toHaveBeenCalledTimes(1);
			open.mockRestore();
		});

		it('disables the action while the workflow is created', async () => {
			let resolveCreate: (value: { id: string }) => void = () => {};
			mocks.createSampleSubworkflowInProject.mockReturnValue(
				new Promise((resolve) => {
					resolveCreate = resolve;
				}),
			);
			const open = vi.spyOn(window, 'open').mockReturnValue(null);
			const wrapper = mountPicker();
			const create = wrapper.get('[data-testid="agent-workflow-picker-create"]');

			await create.trigger('click');
			await flushPromises();
			expect(create.attributes('disabled')).toBeDefined();

			await create.trigger('click');
			expect(mocks.createSampleSubworkflowInProject).toHaveBeenCalledTimes(1);

			resolveCreate({ id: 'wf-new' });
			await flushPromises();
			expect(create.attributes('disabled')).toBeUndefined();
			open.mockRestore();
		});
	});

	it('lists the project workflows, newest first, and emits the selected id', async () => {
		const wrapper = mountPicker();

		const target = wrapper.get('[data-testid="agent-workflow-picker-target"]');
		expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual([
			'wf-foreign',
			'wf-1',
			'wf-2',
		]);

		await target.setValue('wf-2');

		expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['wf-2']);
	});

	it('keeps a saved value that the loaded list no longer holds visible', async () => {
		const wrapper = mountPicker('wf-gone');

		// The unknown id renders as its own option so an edit keeps its target.
		expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual([
			'wf-gone',
			'wf-foreign',
			'wf-1',
			'wf-2',
		]);
		expect(
			(wrapper.get('[data-testid="agent-workflow-picker-target"]').element as HTMLSelectElement)
				.selectedOptions[0]?.value,
		).toBe('wf-gone');
	});

	it('resolves a known id in id mode and refuses an unknown one', async () => {
		const wrapper = mountPicker();

		await wrapper.get('[data-testid="agent-workflow-picker-mode"]').setValue('id');

		const idInput = wrapper.get('[data-testid="agent-workflow-picker-target-id"]');
		await idInput.setValue('wf-1');
		await idInput.trigger('keyup', { key: 'Enter' });

		expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['wf-1']);
		expect(wrapper.find('[data-testid="agent-workflow-picker-unresolvable"]').exists()).toBe(false);

		await idInput.setValue('wf-nope');
		await idInput.trigger('keyup', { key: 'Enter' });

		expect(wrapper.emitted('update:modelValue')).toHaveLength(1);
		expect(wrapper.find('[data-testid="agent-workflow-picker-unresolvable"]').exists()).toBe(true);
	});

	it('offers decision-trigger workflows for a guardrail check, skipping archived ones', async () => {
		const wrapper = mountPicker('', true);

		const optionIds = optionValues(wrapper, 'agent-workflow-picker-target');
		// The decision workflow joins the callable ones; the archived one stays out.
		expect(optionIds).toContain('wf-decision');
		expect(optionIds).not.toContain('wf-archived-decision');
		expect(optionIds).toContain('wf-1');

		await wrapper.get('[data-testid="agent-workflow-picker-target"]').setValue('wf-decision');
		expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['wf-decision']);
	});

	it('keeps decision-trigger workflows out of the tool list', () => {
		const wrapper = mountPicker();

		expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual([
			'wf-foreign',
			'wf-1',
			'wf-2',
		]);
	});

	it('resolves a decision-trigger id in check mode id entry', async () => {
		const wrapper = mountPicker('', true);

		await wrapper.get('[data-testid="agent-workflow-picker-mode"]').setValue('id');
		const idInput = wrapper.get('[data-testid="agent-workflow-picker-target-id"]');
		await idInput.setValue('wf-decision');
		await idInput.trigger('keyup', { key: 'Enter' });

		expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['wf-decision']);
		expect(wrapper.find('[data-testid="agent-workflow-picker-unresolvable"]').exists()).toBe(false);
	});

	describe('cross-project workflows', () => {
		it('offers callable workflows from other projects with the owning project named', () => {
			const wrapper = mountPicker();

			expect(mocks.loadWorkflows).toHaveBeenCalledWith('project-1', true);

			const optionIds = optionValues(wrapper, 'agent-workflow-picker-target');
			expect(optionIds).toContain('wf-foreign');
			// Newest first: the foreign workflow (11-22) sorts ahead of wf-1 (11-20).
			expect(optionIds.indexOf('wf-foreign')).toBeLessThan(optionIds.indexOf('wf-1'));
			expect(wrapper.text()).toContain('Other project');
		});

		it('lists a workflow shared with the project and callable by any project only once', () => {
			crossProjectWorkflows.value = [{ ...foreignWorkflow, id: 'wf-1' }];
			const wrapper = mountPicker();

			expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual(['wf-1', 'wf-2']);
		});

		it('keeps cross-project workflows out of the guardrail check picker', () => {
			const wrapper = mountPicker('', true);

			expect(mocks.loadWorkflows).toHaveBeenCalledWith('project-1', false);
			expect(optionValues(wrapper, 'agent-workflow-picker-target')).not.toContain('wf-foreign');
		});
	});
});
