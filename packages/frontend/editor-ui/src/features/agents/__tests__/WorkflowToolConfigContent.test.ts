import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { defineComponent, h, nextTick, ref, shallowRef } from 'vue';
import { EditorView } from '@codemirror/view';
import { SUPPORTED_WORKFLOW_TOOL_TRIGGERS } from '@n8n/api-types';

import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import {
	agentsEventBus,
	WORKFLOW_PUBLISH_HELP_ACCEPTED_KEY,
	type AgentWorkflowPublishHelpRequest,
} from '@/features/agents/agents.eventBus';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import WorkflowToolConfigContent from '../components/WorkflowToolConfigContent.vue';
import WorkflowToolInputs from '../components/WorkflowToolInputs.vue';
import AgentToolConfigForm from '../components/AgentToolConfigForm.vue';
import type { WorkflowToolRef } from '../types';
import type { AgentHitlContext } from '../components/agent-hitl.types';

const { routeState, instanceAiReadyRef } = vi.hoisted(() => ({
	routeState: {
		name: '' as string,
		params: {} as Record<string, string>,
		query: {},
		meta: {},
	},
	instanceAiReadyRef: { value: false },
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => ({
		get value() {
			return instanceAiReadyRef.value;
		},
	}),
}));

vi.mock('vue-router', async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		useRoute: () => routeState,
		useRouter: () => ({
			resolve: ({ params }: { params: { workflowId: string } }) => ({
				href: `/workflow/${params.workflowId}`,
			}),
		}),
	};
});

vi.mock('@n8n/i18n', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/i18n')>();
	const i18n = Object.create(actual.i18n) as typeof actual.i18n;
	i18n.baseText = (key: string) => key;
	return { ...actual, useI18n: () => i18n, i18n };
});

// The select menu is unusable in jsdom, so the mode select and the workflow
// combobox are swapped for click-driven stubs. Every other design-system export stays real.
vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	const { defineComponent } = await import('vue');

	return {
		...actual,
		N8nSelect2: defineComponent({
			props: {
				modelValue: { type: String, default: '' },
				items: { type: Array, default: () => [] },
			},
			emits: ['update:modelValue'],
			setup(_props, { emit }) {
				function select(value: string) {
					emit('update:modelValue', value);
				}
				return { select };
			},
			template: `
				<div v-bind="$attrs">
					<button
						v-for="item in items"
						:key="item.value"
						type="button"
						:data-test-id="'workflow-option-' + item.value"
						@click="select(item.value)"
					>
						{{ item.label }}
					</button>
				</div>
			`,
		}),
		N8nCombobox: defineComponent({
			props: {
				modelValue: { type: String, default: '' },
				items: { type: Array, default: () => [] },
			},
			emits: ['update:modelValue'],
			setup(_props, { emit }) {
				function select(value: string) {
					emit('update:modelValue', value);
				}
				return { select };
			},
			template: `
				<div v-bind="$attrs">
					<button
						v-for="item in items"
						:key="item.value"
						type="button"
						:data-test-id="'workflow-option-' + item.value"
						@click="select(item.value)"
					>
						<slot name="item-label" :item="item">{{ item.label }}</slot>
					</button>
				</div>
			`,
		}),
	};
});

const TRIGGER_TYPE: string = SUPPORTED_WORKFLOW_TOOL_TRIGGERS[0];

const getCrossProjectCallableWorkflowsMock = vi.hoisted(() =>
	vi.fn<(context: unknown, projectId: string) => Promise<unknown[]>>(async () => []),
);
vi.mock('../attachableWorkflows.api', () => ({
	getCrossProjectCallableWorkflows: getCrossProjectCallableWorkflowsMock,
}));

function workflow(
	name: string,
	overrides: {
		id?: string;
		isArchived?: boolean;
		activeVersionId?: string | null;
		updatedAt?: string;
		description?: string;
	} = {},
) {
	return {
		id: overrides.id ?? name,
		name,
		description: overrides.description ?? '',
		isArchived: overrides.isArchived ?? false,
		activeVersionId: overrides.activeVersionId === undefined ? 'v-1' : overrides.activeVersionId,
		updatedAt: overrides.updatedAt ?? '2026-07-01T12:00:00.000Z',
		nodes: [{ type: TRIGGER_TYPE }] as Array<{
			type: string;
			typeVersion?: number;
			parameters?: Record<string, unknown>;
		}>,
	};
}

const renderComponent = createComponentRenderer(WorkflowToolConfigContent);

function renderForm(
	initialRef: WorkflowToolRef,
	approvalContext?: AgentHitlContext,
	withGuardrails = false,
) {
	const form = ref<InstanceType<typeof AgentToolConfigForm>>();
	const onConfirm = vi.fn();
	const render = createComponentRenderer(
		defineComponent({
			setup: () => () =>
				h('div', [
					h(AgentToolConfigForm, {
						ref: form,
						data: {
							toolRef: initialRef,
							onConfirm,
							...(approvalContext ? { projectId: 'project-1', approvalContext } : {}),
							...(withGuardrails && {
								onRemove: vi.fn(),
								guardrails: {
									getGuardrails: () => [],
									getTools: () => [],
									onUpdateGuardrails: vi.fn(),
								},
							}),
						},
					}),
					h('button', { onClick: () => form.value?.confirm() }, 'Save'),
				]),
		}),
	);
	return { ...render(), onConfirm, form };
}

function editExpression(field: HTMLElement, expression: string) {
	const content = field.querySelector<HTMLElement>('.cm-content')!;
	const editor = EditorView.findFromDOM(content)!;
	editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: expression } });
}

function createRef(overrides: Partial<WorkflowToolRef> = {}): WorkflowToolRef {
	return {
		type: 'workflow',
		workflow: 'Notify Sales',
		name: 'Notify Sales',
		description: 'Does something useful',
		...overrides,
	} as WorkflowToolRef;
}

function setProjectWorkflows(workflows: Array<ReturnType<typeof workflow>>) {
	mockedStore(useWorkflowsListStore).searchWorkflows = vi.fn().mockResolvedValue(workflows);
}

function lastEmit(emitted: (event: string) => unknown[] | undefined, event: string) {
	return (emitted(event) as unknown[][] | undefined)?.at(-1)?.[0];
}

describe('WorkflowToolConfigContent', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		routeState.name = '';
		routeState.params = {};
		instanceAiReadyRef.value = false;
		createTestingPinia({ stubActions: false });
		setProjectWorkflows([workflow('Notify Sales'), workflow('Invoice Sender')]);
		getCrossProjectCallableWorkflowsMock.mockResolvedValue([]);
	});

	it('does not render the warning notice banner and places Workflow before When to use this workflow', () => {
		const { queryByTestId, getByTestId } = renderComponent({ props: { initialRef: createRef() } });

		expect(queryByTestId('agent-workflow-tool-target-notice')).toBeNull();

		const target = getByTestId('agent-workflow-tool-target');
		const description = getByTestId('agent-workflow-tool-description');
		const advanced = getByTestId('agent-workflow-tool-advanced');

		expect(
			target.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			description.compareDocumentPosition(advanced) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it('keeps workflow Advanced in Parameters and puts approval below guardrails', async () => {
		mockedStore(useSettingsStore).isAgentModuleActive = vi.fn().mockReturnValue(true);
		const { getByTestId, getByRole, container } = renderForm(
			createRef({ requireApproval: true }),
			{ getConfig: () => null, saveConfiguration: vi.fn() },
			true,
		);
		const toggle = getByTestId('agent-tool-approval-toggle');
		const destination = container.querySelector<HTMLElement>(
			'[data-testid="agent-approval-route"]',
		)!;
		const advanced = getByTestId('agent-workflow-tool-advanced');
		const guardrails = container.querySelector('[data-testid="agent-tool-guardrails-section"]');

		expect(advanced).toBeVisible();
		expect(toggle).not.toBeVisible();
		expect(advanced).toHaveAttribute('aria-expanded', 'false');
		await fireEvent.click(advanced);
		expect(getByTestId('agent-workflow-tool-all-outputs')).toBeVisible();

		await fireEvent.keyDown(getByRole('tab', { name: 'agents.builder.guardrails.title' }), {
			key: 'Enter',
		});
		expect(advanced).not.toBeVisible();
		expect(guardrails).toBeVisible();
		expect(toggle).toBeVisible();
		expect(destination).toContainElement(toggle);
		expect(guardrails?.nextElementSibling).toContainElement(destination);

		await fireEvent.click(toggle);
		expect(container.querySelector('[data-testid="agent-review-add"]')).not.toBeInTheDocument();
		await fireEvent.keyDown(getByRole('tab', { name: 'nodeSettings.parameters' }), {
			key: 'Enter',
		});
		expect(getByTestId('agent-workflow-tool-all-outputs')).toBeVisible();
	});

	it('emits valid=true when target, name and description are set', () => {
		const { emitted } = renderComponent({ props: { initialRef: createRef() } });

		expect(lastEmit(emitted, 'update:valid')).toBe(true);
	});

	it('emits valid=false when the description is empty', () => {
		const { emitted } = renderComponent({
			props: { initialRef: createRef({ description: '' }) },
		});

		expect(lastEmit(emitted, 'update:valid')).toBe(false);
	});

	it.each(['', '   '])(
		'marks description %j invalid after Save and clears it after correction',
		async (description) => {
			const { getByTestId, getByRole, onConfirm } = renderForm(createRef({ description }));
			const field = getByTestId('agent-workflow-tool-description');

			expect(field).not.toHaveAttribute('aria-invalid', 'true');
			await fireEvent.click(getByRole('button', { name: 'Save' }));

			expect(field).toHaveAttribute('aria-invalid', 'true');
			expect(onConfirm).not.toHaveBeenCalled();

			await fireEvent.update(field, 'Send a notification');

			expect(field).toHaveAttribute('aria-invalid', 'false');
			await fireEvent.click(getByRole('button', { name: 'Save' }));
			expect(onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({ description: 'Send a notification' }),
			);
		},
	);

	it('emits valid=false for a whitespace-only description', () => {
		const { emitted } = renderComponent({
			props: { initialRef: createRef({ description: '   ' }) },
		});

		expect(lastEmit(emitted, 'update:valid')).toBe(false);
	});

	it('emits valid=false when the name is empty', () => {
		const { emitted } = renderComponent({
			props: { initialRef: createRef({ name: '', workflow: '' }) },
		});

		expect(lastEmit(emitted, 'update:valid')).toBe(false);
	});

	it('emits valid=false when the target workflow is empty', () => {
		const { emitted } = renderComponent({
			props: { initialRef: createRef({ workflow: '', name: 'Notify Sales' }) },
		});

		expect(lastEmit(emitted, 'update:valid')).toBe(false);
	});

	it('emits valid=true once an empty description is filled in', async () => {
		const { emitted, getByTestId } = renderComponent({
			props: { initialRef: createRef({ description: '' }) },
		});

		await fireEvent.update(getByTestId('agent-workflow-tool-description'), 'Now described');

		await waitFor(() => {
			expect(lastEmit(emitted, 'update:valid')).toBe(true);
		});
	});

	it('carries the tool name to the new target and clears the description', async () => {
		const { emitted, getByTestId } = renderComponent({
			props: { initialRef: createRef() },
		});

		await waitFor(() => getByTestId('workflow-option-Invoice Sender'));
		await fireEvent.click(getByTestId('workflow-option-Invoice Sender'));

		await waitFor(() => {
			expect(lastEmit(emitted, 'update:node-name')).toBe('Invoice Sender');
		});
		expect((getByTestId('agent-workflow-tool-description') as HTMLTextAreaElement).value).toBe('');
		expect(lastEmit(emitted, 'update:valid')).toBe(false);
	});

	it('keeps the description when the already-selected target is picked again', async () => {
		const { emitted, getByTestId, findByTestId } = renderComponent({
			props: { initialRef: createRef() },
		});

		await fireEvent.click(await findByTestId('workflow-option-Notify Sales'));

		expect((getByTestId('agent-workflow-tool-description') as HTMLTextAreaElement).value).toBe(
			'Does something useful',
		);
		expect(lastEmit(emitted, 'update:valid')).toBe(true);
	});

	it('keeps a customized tool name when the target changes', async () => {
		const { emitted, getByTestId } = renderComponent({
			props: { initialRef: createRef({ name: 'Ask CRM' }) },
		});

		await waitFor(() => getByTestId('workflow-option-Invoice Sender'));
		await fireEvent.click(getByTestId('workflow-option-Invoice Sender'));

		await waitFor(() => {
			expect(lastEmit(emitted, 'update:valid')).toBe(false);
		});
		expect(lastEmit(emitted, 'update:node-name')).toBe('Ask CRM');
	});

	it('warns when more than one project workflow shares the selected name', async () => {
		setProjectWorkflows([
			workflow('Notify Sales', { id: 'wf-1' }),
			workflow('Notify Sales', { id: 'wf-2' }),
		]);

		const { findByTestId } = renderComponent({ props: { initialRef: createRef() } });

		expect(await findByTestId('agent-workflow-tool-target-duplicate')).toBeTruthy();
	});

	it('resolves a legacy name-only reference to the project workflow when a foreign workflow shares the name', async () => {
		setProjectWorkflows([workflow('Notify Sales', { id: 'wf-1' })]);
		getCrossProjectCallableWorkflowsMock.mockResolvedValue([
			{
				...workflow('Notify Sales', { id: 'wf-foreign' }),
				homeProject: { id: 'project-2', name: 'Other project' },
			},
		]);

		const { findByTestId, queryByTestId, getByRole, onConfirm } = renderForm(createRef());

		// The backend resolves names in the agent's project only, so the foreign
		// same-named row is not a candidate: no duplicate warning, and the saved
		// reference points at the project workflow.
		await findByTestId('workflow-option-wf-1');
		expect(queryByTestId('agent-workflow-tool-target-duplicate')).toBeNull();
		expect(queryByTestId('agent-workflow-tool-target-missing')).toBeNull();

		await fireEvent.click(getByRole('button', { name: 'Save' }));

		expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ workflowId: 'wf-1' }));
	});

	it('treats a name-only reference as missing when only a foreign workflow has the name', async () => {
		setProjectWorkflows([workflow('Invoice Sender', { id: 'wf-2' })]);
		getCrossProjectCallableWorkflowsMock.mockResolvedValue([
			{
				...workflow('Notify Sales', { id: 'wf-foreign' }),
				homeProject: { id: 'project-2', name: 'Other project' },
			},
		]);

		const { findByTestId, getByRole, onConfirm } = renderForm(createRef());

		// The reference must not silently switch to the other project's
		// workflow: the target reads as missing until the user explicitly picks
		// the foreign row, which stores its id.
		expect(await findByTestId('agent-workflow-tool-target-missing')).toBeTruthy();

		await fireEvent.click(getByRole('button', { name: 'Save' }));

		const payload = onConfirm.mock.calls[0][0] as WorkflowToolRef;
		expect(payload.workflow).toBe('Notify Sales');
		expect(payload.workflowId).toBeUndefined();
	});

	it('shows the update time and description on every option', async () => {
		setProjectWorkflows([
			workflow('Notify Sales', {
				id: 'wf-1',
				updatedAt: '2026-07-20T12:00:00.000Z',
				description: 'Pings the sales channel',
			}),
		]);

		const { findByTestId } = renderComponent({ props: { initialRef: createRef() } });

		const option = await findByTestId('workflow-option-wf-1');

		expect(option.textContent).toContain('Notify Sales');
		expect(option.textContent).toContain('2026');
		expect(option.textContent).toContain('Pings the sales channel');
	});

	describe('By ID mode', () => {
		async function enterId(rendered: ReturnType<typeof renderComponent>, id: string) {
			await fireEvent.click(rendered.getByTestId('workflow-option-id'));
			await fireEvent.update(rendered.getByTestId('agent-workflow-tool-target-id'), id);
			await fireEvent.blur(rendered.getByTestId('agent-workflow-tool-target-id'));
		}

		it('resolves the id of a selectable workflow to its name', async () => {
			setProjectWorkflows([
				workflow('Notify Sales', { id: 'wf-1' }),
				workflow('Invoice Sender', { id: 'wf-2' }),
			]);

			const rendered = renderComponent({ props: { initialRef: createRef() } });
			await rendered.findByTestId('workflow-option-wf-2');
			await enterId(rendered, 'wf-2');

			await waitFor(() => {
				expect(lastEmit(rendered.emitted, 'update:node-name')).toBe('Invoice Sender');
			});
		});

		it('rejects the id of a workflow the agent could not call and keeps the target', async () => {
			setProjectWorkflows([
				workflow('Notify Sales', { id: 'wf-1' }),
				workflow('Archived Report', { id: 'wf-archived', isArchived: true }),
			]);

			const rendered = renderComponent({ props: { initialRef: createRef() } });
			await rendered.findByTestId('workflow-option-wf-1');
			await enterId(rendered, 'wf-archived');

			expect(
				await rendered.findByTestId('agent-workflow-tool-target-id-unresolvable'),
			).toBeTruthy();
			expect(lastEmit(rendered.emitted, 'update:node-name')).toBe('Notify Sales');
			expect(lastEmit(rendered.emitted, 'update:valid')).toBe(true);
		});
	});

	it('keeps an id-backed target resolved after its workflow is renamed', async () => {
		const open = vi.spyOn(window, 'open').mockImplementation(() => null);
		setProjectWorkflows([workflow('Renamed Sales', { id: 'wf-1' })]);

		const { findByTestId, queryByTestId } = renderComponent({
			props: {
				initialRef: createRef({
					workflowId: 'wf-1',
					workflow: 'Notify Sales',
				}),
			},
		});
		await fireEvent.click(await findByTestId('agent-workflow-tool-target-open'));

		expect(open).toHaveBeenCalledWith('/workflow/wf-1', '_blank');
		expect(queryByTestId('agent-workflow-tool-target-missing')).toBeNull();
		expect(queryByTestId('agent-workflow-tool-target-duplicate')).toBeNull();
	});

	it('offers no open link when the target does not resolve', async () => {
		setProjectWorkflows([]);

		const { findByTestId, container } = renderComponent({ props: { initialRef: createRef() } });
		await findByTestId('agent-workflow-tool-target-missing');

		expect(container.querySelector('[data-test-id="agent-workflow-tool-target-open"]')).toBeNull();
	});

	it('orders options from most recently updated to oldest', async () => {
		setProjectWorkflows([
			workflow('Older', { id: 'wf-old', updatedAt: '2026-07-01T12:00:00.000Z' }),
			workflow('Newer', { id: 'wf-new', updatedAt: '2026-07-20T12:00:00.000Z' }),
		]);

		const { container, findByTestId } = renderComponent({
			props: { initialRef: createRef({ workflow: 'Newer', name: 'Newer' }) },
		});
		await findByTestId('workflow-option-wf-new');

		const target = container.querySelector('[data-test-id="agent-workflow-tool-target"]');
		const rendered = [
			...(target?.querySelectorAll('[data-test-id^="workflow-option-"]') ?? []),
		].map((option) => option.getAttribute('data-test-id'));

		expect(rendered).toEqual(['workflow-option-wf-new', 'workflow-option-wf-old']);
	});

	it('flags a target that is absent from the project, but not while still loading', async () => {
		setProjectWorkflows([]);

		const { queryByTestId, findByTestId } = renderComponent({
			props: { initialRef: createRef() },
		});

		expect(queryByTestId('agent-workflow-tool-target-missing')).toBeNull();

		expect(await findByTestId('agent-workflow-tool-target-missing')).toBeTruthy();
		expect(queryByTestId('agent-workflow-tool-target-unusable')).toBeNull();
	});

	it('flags a target that exists but cannot be used as an agent tool', async () => {
		setProjectWorkflows([workflow('Notify Sales', { isArchived: true })]);

		const { queryByTestId, findByTestId } = renderComponent({
			props: { initialRef: createRef() },
		});

		expect(await findByTestId('agent-workflow-tool-target-unusable')).toBeTruthy();
		expect(queryByTestId('agent-workflow-tool-target-missing')).toBeNull();
	});

	it('flags a usable target whose workflow is not published', async () => {
		setProjectWorkflows([workflow('Notify Sales', { activeVersionId: null })]);

		const { queryByTestId, findByTestId } = renderComponent({
			props: { initialRef: createRef() },
		});

		expect(await findByTestId('agent-workflow-tool-target-unpublished')).toBeTruthy();
		expect(queryByTestId('agent-workflow-tool-target-unusable')).toBeNull();
		expect(queryByTestId('agent-workflow-tool-target-unpublished-fix-with-assistant')).toBeNull();
	});

	it('requests assistant help when Fix with Assistant is clicked for an unpublished workflow in the standalone builder', async () => {
		routeState.name = AGENT_BUILDER_VIEW;
		routeState.params = { projectId: 'project-1', agentId: 'agent-1' };
		instanceAiReadyRef.value = true;
		setProjectWorkflows([workflow('Notify Sales', { id: 'wf-42', activeVersionId: null })]);

		const onAccepted = vi.fn();
		const handleMock = vi.fn(async () => {
			received[0].onAccepted?.();
			return true;
		});
		const received: AgentWorkflowPublishHelpRequest[] = [];
		const onRequest = (request: AgentWorkflowPublishHelpRequest) => {
			received.push(request);
			request.handle = handleMock;
		};
		agentsEventBus.on('workflowPublishHelpRequested', onRequest);

		try {
			const { findByTestId } = renderComponent({
				props: { initialRef: createRef() },
				global: { provide: { [WORKFLOW_PUBLISH_HELP_ACCEPTED_KEY]: onAccepted } },
			});

			const askButton = await findByTestId(
				'agent-workflow-tool-target-unpublished-fix-with-assistant',
			);
			await fireEvent.click(askButton);

			expect(received).toHaveLength(1);
			expect(received[0]).toMatchObject({
				projectId: 'project-1',
				agentId: 'agent-1',
				workflow: { id: 'wf-42', name: 'Notify Sales' },
			});
			expect(handleMock).toHaveBeenCalledOnce();
			expect(onAccepted).toHaveBeenCalledOnce();
		} finally {
			agentsEventBus.off('workflowPublishHelpRequested', onRequest);
		}
	});

	it('hides Fix with Assistant when Instance AI is not ready', async () => {
		routeState.name = AGENT_BUILDER_VIEW;
		routeState.params = { projectId: 'project-1', agentId: 'agent-1' };
		instanceAiReadyRef.value = false;
		setProjectWorkflows([workflow('Notify Sales', { id: 'wf-42', activeVersionId: null })]);

		const { findByTestId, queryByTestId } = renderComponent({
			props: { initialRef: createRef() },
		});

		await findByTestId('agent-workflow-tool-target-unpublished');
		expect(queryByTestId('agent-workflow-tool-target-unpublished-fix-with-assistant')).toBeNull();
	});

	it('opens Advanced for a workflow configured to return all outputs', () => {
		const { getByTestId } = renderForm(createRef({ allOutputs: true }));

		expect(getByTestId('agent-workflow-tool-advanced')).toHaveAttribute('aria-expanded', 'true');
		expect(getByTestId('agent-workflow-tool-all-outputs')).toBeVisible();
	});

	describe('workflow input bindings', () => {
		it('configures an unpublished workflow whose trigger omits default parameters', async () => {
			setProjectWorkflows([
				{
					...workflow('Notify Sales', { activeVersionId: null }),
					nodes: [
						{
							type: 'n8n-nodes-base.executeWorkflowTrigger',
							typeVersion: 1.3,
							parameters: { workflowInputs: { values: [{ name: 'request' }] } },
						},
					],
				},
			]);
			const inputs: WorkflowToolRef['inputs'] = {
				request: { mode: 'fixed', value: 'Please review this request' },
			};
			const view = renderForm(createRef({ inputs }));
			await view.findByTestId('agent-workflow-tool-target-unpublished');
			expect(view.getByTestId('agent-workflow-tool-advanced')).toHaveAttribute(
				'aria-expanded',
				'true',
			);
			const field = await view.findByTestId('agent-workflow-tool-input-request');
			expect(within(field).getByRole('textbox')).toHaveValue('Please review this request');
			await fireEvent.click(view.getByRole('button', { name: 'Save' }));
			expect(view.onConfirm).toHaveBeenCalledWith(expect.objectContaining({ inputs }));
		});

		function workflowWithInputs(
			name: string,
			fields: Array<{ name: string; type?: string }>,
			overrides: { id?: string } = {},
		) {
			return {
				...workflow(name, overrides),
				nodes: [
					{
						type: 'n8n-nodes-base.executeWorkflowTrigger',
						parameters: {
							inputSource: 'workflowInputs',
							workflowInputs: { values: fields },
						},
					},
				],
			};
		}

		it('renders declared input fields for an Execute Workflow Trigger target', async () => {
			setProjectWorkflows([
				workflowWithInputs('Notify Sales', [
					{ name: 'chatId', type: 'string' },
					{ name: 'botName', type: 'string' },
				]),
			]);

			const { findByTestId, getByTestId } = renderComponent({ props: { initialRef: createRef() } });

			expect(await findByTestId('agent-workflow-tool-inputs')).not.toBeVisible();
			await fireEvent.click(getByTestId('agent-workflow-tool-advanced'));
			expect(getByTestId('agent-workflow-tool-inputs')).toBeVisible();
			expect(await findByTestId('agent-workflow-tool-input-chatId')).toBeTruthy();
			expect(await findByTestId('agent-workflow-tool-input-botName')).toBeTruthy();
		});

		it('shows a fixed value input when a binding is already fixed', async () => {
			setProjectWorkflows([
				workflowWithInputs('Notify Sales', [
					{ name: 'chatId', type: 'string' },
					{ name: 'botName', type: 'string' },
				]),
			]);

			const { findByTestId, getByTestId } = renderComponent({
				props: {
					initialRef: createRef({
						inputs: { botName: { mode: 'fixed', value: 'Jarvis' } },
					}),
				},
			});

			const field = await findByTestId('agent-workflow-tool-input-botName');
			expect(getByTestId('agent-workflow-tool-advanced')).toHaveAttribute('aria-expanded', 'true');
			expect(within(field).getByRole('textbox')).toHaveValue('Jarvis');
		});

		it.each(['constructor', 'toString', 'hasOwnProperty', '__proto__'])(
			'configures and reopens an input named %s',
			async (name) => {
				const inputs = shallowRef<NonNullable<WorkflowToolRef['inputs']>>({});
				const inputType = ref('string');
				const render = createComponentRenderer(
					defineComponent({
						setup: () => () =>
							h(WorkflowToolInputs, {
								fields: [{ name, type: inputType.value }],
								toolName: 'Notify Sales',
								submitted: false,
								modelValue: inputs.value,
								'onUpdate:modelValue': (updated: NonNullable<WorkflowToolRef['inputs']>) => {
									inputs.value = updated;
								},
							}),
					}),
				);
				const view = render();
				const field = view.getByTestId(`agent-workflow-tool-input-${name}`);
				await fireEvent.click(
					within(field).getByRole('button', {
						name: 'parameterOverride.editValue',
					}),
				);
				expect(within(field).getByRole('textbox')).toHaveValue('');
				expect(inputs.value).toEqual({ [name]: { mode: 'fixed', value: '' } });
				await fireEvent.update(within(field).getByRole('textbox'), 'Literal value');
				expect(inputs.value).toEqual({ [name]: { mode: 'fixed', value: 'Literal value' } });

				view.unmount();
				const reopened = render();
				const savedField = reopened.getByTestId(`agent-workflow-tool-input-${name}`);
				await waitFor(() =>
					expect(within(savedField).getByRole('textbox')).toHaveValue('Literal value'),
				);
				await fireEvent.click(
					within(savedField).getByRole('button', {
						name: 'parameterOverride.applyOverrideButtonTooltip',
					}),
				);
				expect(inputs.value).toEqual({});
				await fireEvent.update(within(savedField).getByRole('textbox'), 'Input guidance');
				expect(inputs.value).toEqual({ [name]: { mode: 'ai', description: 'Input guidance' } });

				inputType.value = 'object';
				await nextTick();
				await fireEvent.click(
					within(savedField).getByRole('button', { name: 'parameterOverride.editValue' }),
				);
				const rawValue = '{ "answer": 42 }';
				editExpression(savedField, rawValue);
				await waitFor(() =>
					expect(inputs.value).toEqual({ [name]: { mode: 'fixed', value: { answer: 42 } } }),
				);
				await nextTick();
				const content = savedField.querySelector<HTMLElement>('.cm-content')!;
				expect(EditorView.findFromDOM(content)?.state.doc.toString()).toBe(rawValue);
			},
		);

		it('saves and reopens all binding modes without changing the original reference', async () => {
			setProjectWorkflows([
				workflowWithInputs('Notify Sales', [
					{ name: 'query', type: 'string' },
					{ name: 'label', type: 'string' },
					{ name: 'count', type: 'number' },
				]),
			]);
			const initialRef = createRef();
			const view = renderForm(initialRef);
			await view.findByTestId('agent-workflow-tool-inputs');
			await fireEvent.click(view.getByTestId('agent-workflow-tool-advanced'));
			await fireEvent.update(
				within(view.getByTestId('agent-workflow-tool-input-query')).getByRole('textbox'),
				'Input guidance',
			);
			const label = within(view.getByTestId('agent-workflow-tool-input-label'));
			await fireEvent.click(label.getByRole('button', { name: 'parameterOverride.editValue' }));
			await fireEvent.update(label.getByRole('textbox'), '={{ literal }}');
			const count = view.getByTestId('agent-workflow-tool-input-count');
			await fireEvent.click(
				within(count).getByRole('button', { name: 'parameterOverride.editValue' }),
			);
			await fireEvent.click(within(count).getByText('parameterInput.expression'));
			editExpression(count, '{{ $json.query.length }}');
			await waitFor(() => expect(view.form.value?.canSave).toBe(true));
			await fireEvent.click(view.getByTestId('agent-workflow-tool-advanced'));
			await fireEvent.click(view.getByRole('button', { name: 'Save' }));
			expect(view.onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({
					inputs: {
						query: { mode: 'ai', description: 'Input guidance' },
						label: { mode: 'fixed', value: '={{ literal }}' },
						count: { mode: 'expression', value: '={{ $json.query.length }}' },
					},
				}),
			);
			expect(initialRef.inputs).toBeUndefined();
			const saved = view.onConfirm.mock.calls[0][0] as WorkflowToolRef;
			view.unmount();
			const reopened = renderForm(saved);
			await reopened.findByTestId('agent-workflow-tool-inputs');
			expect(reopened.getByTestId('agent-workflow-tool-advanced')).toHaveAttribute(
				'aria-expanded',
				'true',
			);
			expect(
				within(reopened.getByTestId('agent-workflow-tool-input-query')).getByRole('textbox'),
			).toHaveValue('Input guidance');
			expect(
				within(reopened.getByTestId('agent-workflow-tool-input-label')).getByRole('textbox'),
			).toHaveValue('={{ literal }}');
			expect(reopened.getByTestId('agent-workflow-tool-input-count')).toHaveTextContent(
				'$json.query.length',
			);
		});

		it.each([
			{ mode: 'expression', value: '=' },
			{ mode: 'fixed', value: 'not a number' },
		] as const)(
			'validates $mode inputs on Save and preserves them when loading fails',
			async (binding) => {
				const inputs: WorkflowToolRef['inputs'] = { count: binding };
				setProjectWorkflows([
					workflowWithInputs('Notify Sales', [{ name: 'count', type: 'number' }]),
				]);
				const view = renderForm(createRef({ inputs }));
				await view.findByTestId('agent-workflow-tool-inputs');
				for (let attempt = 0; attempt < 2; attempt++) {
					await fireEvent.click(view.getByRole('button', { name: 'Save' }));
					expect(view.onConfirm).not.toHaveBeenCalled();
					expect(view.getByTestId('agent-workflow-tool-advanced')).toHaveAttribute(
						'aria-expanded',
						'true',
					);
					await fireEvent.click(view.getByTestId('agent-workflow-tool-advanced'));
				}
				view.unmount();
				mockedStore(useWorkflowsListStore).searchWorkflows = vi
					.fn()
					.mockRejectedValue(new Error('offline'));
				const failedLoad = renderForm(createRef({ inputs }));
				expect(failedLoad.getByTestId('agent-workflow-tool-advanced')).toHaveAttribute(
					'aria-expanded',
					'true',
				);
				await failedLoad.findByText('agents.toolConfig.workflow.inputs.loadError');
				await fireEvent.click(failedLoad.getByRole('button', { name: 'Save' }));
				expect(failedLoad.onConfirm).toHaveBeenCalledWith(expect.objectContaining({ inputs }));
			},
		);

		it('does not render input bindings for passthrough workflows', async () => {
			setProjectWorkflows([
				{
					...workflow('Notify Sales'),
					nodes: [
						{
							type: 'n8n-nodes-base.executeWorkflowTrigger',
							parameters: { inputSource: 'passthrough' },
						},
					],
				},
			]);

			const { findByTestId, queryByTestId } = renderComponent({
				props: { initialRef: createRef() },
			});
			await findByTestId('agent-workflow-tool-target');

			expect(queryByTestId('agent-workflow-tool-inputs')).toBeNull();
		});
	});
});
