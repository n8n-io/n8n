import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, nextTick, ref } from 'vue';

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

const mocks = vi.hoisted(() => ({
	loadWorkflows: vi.fn(async () => true),
	createSampleSubworkflowInProject: vi.fn(),
	showError: vi.fn(),
	resolve: vi.fn(),
}));

vi.mock('../composables/useAgentToolCatalog', () => ({
	useAgentToolCatalog: () => ({
		availableWorkflows: workflows,
		projectWorkflows: allProjectWorkflows,
		loadWorkflows: mocks.loadWorkflows,
	}),
}));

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

/** Same text N8nCombobox2 gives Reka: the label, or textValue, plus keywords. */
function filterText(item: Record<string, unknown>): string {
	const label = typeof item.label === 'string' ? item.label : '';
	const textValue = typeof item.textValue === 'string' ? item.textValue : label;
	const keywords = Array.isArray(item.keywords)
		? item.keywords.filter((keyword): keyword is string => typeof keyword === 'string')
		: [];
	return [textValue, ...keywords].join(' ');
}

function nativeItemsSelect(name: string, searchable = false) {
	return defineComponent({
		name,
		props: {
			modelValue: { type: [String, Number, Array], default: undefined },
			items: { type: Array, default: () => [] },
			disabled: { type: Boolean, default: false },
			open: { type: Boolean, default: false },
			loading: { type: Boolean, default: false },
			ignoreFilter: { type: Boolean, default: false },
		},
		inheritAttrs: false,
		emits: ['update:modelValue', 'update:open', 'update:searchTerm'],
		data() {
			return { search: '', userTyped: false };
		},
		computed: {
			selectableItems(): Array<{ value: string; label?: string }> {
				return (this.items as Array<Record<string, unknown>>).filter(
					(item) =>
						item.type !== 'separator' &&
						typeof item.onSelect !== 'function' &&
						this.itemVisible(item),
				) as Array<{ value: string; label?: string }>;
			},
			actionItems(): Array<{
				value: string;
				label?: string;
				disabled?: boolean;
				onSelect?: (event: Event) => void;
			}> {
				return (this.items as Array<Record<string, unknown>>).filter(
					(item) => typeof item.onSelect === 'function' && this.itemVisible(item),
				) as Array<{
					value: string;
					label?: string;
					disabled?: boolean;
					onSelect?: (event: Event) => void;
				}>;
			},
		},
		template: `<div>
			<input
				v-if="${searchable}"
				data-testid="agent-workflow-picker-search"
				:value="search"
				@input="onSearch"
			/>
			<select ref="select" v-bind="$attrs" :disabled="disabled" @change="onChange">
				<option v-for="item in selectableItems" :key="String(item.value)" :value="item.value">{{ item.label }}</option>
			</select>
			<button
				v-for="item in actionItems"
				:key="String(item.value)"
				type="button"
				:disabled="item.disabled"
				@click="onAction(item, $event)"
			><slot name="item-label" :item="item">{{ item.label }}</slot></button>
		</div>`,
		watch: {
			modelValue: {
				handler(value: unknown) {
					this.applySelection(value);
					this.applyDisplayValue();
				},
				flush: 'post',
			},
			items: {
				handler() {
					this.applySelection(this.modelValue);
					this.applyDisplayValue();
				},
				flush: 'post',
			},
		},
		mounted() {
			this.applySelection(this.modelValue);
			this.applyDisplayValue();
		},
		methods: {
			applySelection(value: unknown) {
				const select = this.$refs.select as HTMLSelectElement;
				for (const option of Array.from(select.options)) {
					option.selected = option.value === String(value);
				}
			},
			onChange(event: Event) {
				this.$emit('update:modelValue', (event.target as HTMLSelectElement).value);
			},
			onAction(item: { onSelect?: (event: Event) => void }, event: Event) {
				item.onSelect?.(event);
			},
			onSearch(event: Event) {
				this.userTyped = true;
				this.search = (event.target as HTMLInputElement).value;
				this.$emit('update:searchTerm', this.search);
			},
			// A fresh field shows the selected label. Typed text stays until the field remounts.
			applyDisplayValue() {
				if (!searchable || this.userTyped) return;
				const selected = (this.selectableItems as Array<{ value: string; label?: string }>).find(
					(item) => String(item.value) === String(this.modelValue),
				);
				this.search = selected?.label ?? '';
			},
			// N8nCombobox2 hides every item whose label and keywords miss the query.
			// ignore-filter is the only way an action stays visible.
			itemVisible(item: Record<string, unknown>) {
				if (!searchable || this.ignoreFilter || this.search.trim() === '') return true;
				return filterText(item).toLowerCase().includes(this.search.trim().toLowerCase());
			},
		},
	});
}

vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	return {
		...actual,
		N8nSelect2: nativeItemsSelect('N8nSelect2'),
		N8nCombobox2: nativeItemsSelect('N8nCombobox2', true),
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

/** The create action's label. The combobox item cannot carry the analytics attributes. */
function createAction(wrapper: ReturnType<typeof mountPicker>) {
	const label = wrapper.get('[data-testid="agent-workflow-picker-create"]');
	const button = label.element.closest('button');
	if (!(button instanceof HTMLButtonElement)) {
		throw new Error('Create action label is not inside a button');
	}
	return { label, button };
}

function optionValues(wrapper: ReturnType<typeof mountPicker>, testId: string) {
	return Array.from(
		(wrapper.get(`[data-testid="${testId}"]`).element as HTMLSelectElement).options,
	).map((option) => option.value);
}

async function searchWorkflows(wrapper: ReturnType<typeof mountPicker>, query: string) {
	await wrapper.get('[data-testid="agent-workflow-picker-search"]').setValue(query);
	wrapper.getComponent({ name: 'N8nCombobox2' }).vm.$emit('update:open', true);
	await nextTick();
}

describe('AgentWorkflowPicker', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		canCreate.value = true;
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

			const { label } = createAction(wrapper);
			expect(label.attributes('data-attr')).toBe('agent-workflow-picker-create');
			await label.trigger('click');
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

			await createAction(wrapper).label.trigger('click');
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

			await createAction(wrapper).label.trigger('click');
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

			await createAction(wrapper).label.trigger('click');
			await flushPromises();
			// Create remounts the field, so the button from before the click is gone.
			const creating = createAction(wrapper);
			expect(creating.button.disabled).toBe(true);

			await creating.label.trigger('click');
			expect(mocks.createSampleSubworkflowInProject).toHaveBeenCalledTimes(1);

			resolveCreate({ id: 'wf-new' });
			await flushPromises();
			expect(creating.button.disabled).toBe(false);
			open.mockRestore();
		});

		it.each([
			['invoice', []],
			['sync', ['wf-1']],
		] as const)(
			'keeps Create workflow available when the search is %s',
			async (query, workflowIds) => {
				const wrapper = mountPicker();

				await searchWorkflows(wrapper, query);

				expect(wrapper.get('[data-testid="agent-workflow-picker-create"]').text()).toBe(
					'generic.create.workflow',
				);
				expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual(workflowIds);
			},
		);

		it('shows the new workflow name instead of the search text after Create workflow', async () => {
			const previousWorkflows = [...workflows.value];
			mocks.createSampleSubworkflowInProject.mockResolvedValue({ id: 'wf-new' });
			mocks.loadWorkflows.mockImplementation(async () => {
				workflows.value = [
					{
						id: 'wf-new',
						name: 'My workflow',
						description: '',
						updatedAt: '2026-12-16T12:00:00Z',
					},
					...previousWorkflows,
				];
			});
			const open = vi.spyOn(window, 'open').mockReturnValue(null);
			const wrapper = mountPicker();
			await flushPromises();

			try {
				await searchWorkflows(wrapper, 'invoice');
				await createAction(wrapper).label.trigger('click');
				await flushPromises();
				await wrapper.setProps({ modelValue: 'wf-new' });
				await nextTick();

				expect(
					(wrapper.get('[data-testid="agent-workflow-picker-search"]').element as HTMLInputElement)
						.value,
				).toBe('My workflow');

				wrapper.getComponent({ name: 'N8nCombobox2' }).vm.$emit('update:open', true);
				await nextTick();
				expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual([
					'wf-new',
					'wf-1',
					'wf-2',
				]);
			} finally {
				workflows.value = previousWorkflows;
				mocks.loadWorkflows.mockReset();
				mocks.loadWorkflows.mockResolvedValue(true);
				open.mockRestore();
			}
		});

		it('shows every workflow when the menu opens on the selected name', async () => {
			const wrapper = mountPicker('wf-1');

			await searchWorkflows(wrapper, 'Sync customers');

			expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual(['wf-1', 'wf-2']);
			expect(wrapper.get('[data-testid="agent-workflow-picker-create"]').text()).toBe(
				'generic.create.workflow',
			);
		});
	});

	it('lists the project workflows, newest first, and emits the selected id', async () => {
		const wrapper = mountPicker();

		const target = wrapper.get('[data-testid="agent-workflow-picker-target"]');
		expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual(['wf-1', 'wf-2']);

		await target.setValue('wf-2');

		expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['wf-2']);
	});

	it('keeps a saved value that the loaded list no longer holds visible', async () => {
		const wrapper = mountPicker('wf-gone');

		// The unknown id renders as its own option so an edit keeps its target.
		expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual([
			'wf-gone',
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

		expect(optionValues(wrapper, 'agent-workflow-picker-target')).toEqual(['wf-1', 'wf-2']);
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
});
