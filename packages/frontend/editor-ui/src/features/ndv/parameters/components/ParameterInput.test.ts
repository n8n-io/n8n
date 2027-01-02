import { computed, defineComponent, h, nextTick, reactive, ref, shallowRef } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import {
	NodeVersionNewParameterKey,
	ToolConfigCredentialSelectedKey,
	ParameterInputModalContextKey,
	WorkflowDocumentStoreKey,
	WorkflowIdKey,
} from '@/app/constants/injectionKeys';
import ParameterInput from './ParameterInput.vue';
import type { useNDVStore } from '@/features/ndv/shared/ndv.store';
import type { CompletionResult } from '@codemirror/autocomplete';
import { createTestingPinia } from '@pinia/testing';
import { faker } from '@faker-js/faker';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import type { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore } from '@/__tests__/utils';
import { createEventBus } from '@n8n/utils/event-bus';
import {
	createTestExpressionLocalResolveContext,
	createMockEnterpriseSettings,
	createTestNodeProperties,
} from '@/__tests__/mocks';
import * as workflowHelpers from '@/app/composables/useWorkflowHelpers';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import {
	type IDataObject,
	type INode,
	type INodeParameterResourceLocator,
	type INodeProperties,
	type INodePropertyOptions,
	type NodeParameterValueType,
} from 'n8n-workflow';
import type {
	INodeUpdatePropertiesInformation,
	IWorkflowDb,
	WorkflowListResource,
} from '@/Interface';
import { mock } from 'vitest-mock-extended';
import { ExpressionLocalResolveContextSymbol } from '@/app/constants';
import { parameterInputRegistry } from '@n8n/frontend-module-sdk';
import { captureMessage } from '@sentry/vue';
import type { PropType } from 'vue';
import type { EventBus } from '@n8n/utils/event-bus';

vi.mock('@sentry/vue', () => ({
	captureMessage: vi.fn(),
}));

function getNdvStateMock(): Partial<ReturnType<typeof useNDVStore>> {
	return {
		hasInputData: true,
		activeNode: {
			id: faker.string.uuid(),
			name: faker.word.words(3),
			parameters: {},
			position: [faker.number.int(), faker.number.int()],
			type: 'test',
			typeVersion: 1,
		},
		isInputPanelEmpty: false,
		isOutputPanelEmpty: false,
		ndvInputDataWithPinnedData: [],
		getHoveringItem: undefined,
		expressionOutputItemIndex: 0,
		isTableHoverOnboarded: false,
		setHighlightDraggables: vi.fn(),
		setNDVPanelDataIsEmpty: vi.fn(),
		setNDVPanelShownDisplayMode: vi.fn(),
		setNDVBranchIndex: vi.fn(),
	};
}

function getNodeTypesStateMock(): Partial<ReturnType<typeof useNodeTypesStore>> {
	return {
		allNodeTypes: [],
		getAllNodeTypes: vi.fn().mockReturnValue({
			nodeTypes: {},
			init: async () => {},
			getByNameAndVersion: () => undefined,
		}),
	};
}

let mockNdvState = getNdvStateMock();
let mockNodeTypesState = getNodeTypesStateMock();
let mockCompletionResult: Partial<CompletionResult> = {};

beforeEach(() => {
	mockNdvState = getNdvStateMock();
	mockNodeTypesState = getNodeTypesStateMock();
	mockCompletionResult = {};
	mockBuilderState.trackWorkflowBuilderJourney.mockClear();
	mockIsPlaceholderValue.mockReset();
	mockExtractPlaceholderLabels.mockReset().mockReturnValue([]);
	mockBuilderState.isAIBuilderEnabled = true;
});

vi.mock('@/features/ndv/shared/ndv.store', () => {
	return {
		useNDVStore: vi.fn(() => mockNdvState),
		injectNDVStore: vi.fn(() => ({ value: mockNdvState })),
		injectNDVStoreIfProvided: vi.fn(() => ({ value: mockNdvState })),
	};
});

vi.mock('@/app/stores/nodeTypes.store', () => {
	return {
		useNodeTypesStore: vi.fn(() => mockNodeTypesState),
	};
});

vi.mock('@/features/shared/editors/plugins/codemirror/completions/datatype.completions', () => {
	return {
		datatypeCompletions: vi.fn(() => mockCompletionResult),
	};
});

vi.mock('vue-router', () => {
	const push = vi.fn();
	return {
		useRouter: () => ({
			push,
			resolve: vi.fn().mockReturnValue({
				href: '/projects/1/folders/1',
			}),
		}),
		useRoute: () => ({}),
		RouterLink: vi.fn(),
	};
});

vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	const { useWorkflowsStore } = await import('@/app/stores/workflows.store');
	return {
		useWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
		useRouteWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
	};
});

const mockBuilderState = {
	trackWorkflowBuilderJourney: vi.fn(),
	isAIBuilderEnabled: true,
};

vi.mock('@/features/ai/assistant/builder.store', () => {
	return {
		useBuilderStore: vi.fn(() => mockBuilderState),
	};
});

const mockIsPlaceholderValue = vi.fn();
const mockExtractPlaceholderLabels = vi.fn().mockReturnValue([]);

vi.mock('@/features/ai/assistant/composables/useBuilderTodos', () => {
	return {
		isPlaceholderValue: (value: unknown) => mockIsPlaceholderValue(value),
		extractPlaceholderLabels: (value: unknown) => mockExtractPlaceholderLabels(value),
	};
});

const { mockIsActionOptionVisible } = vi.hoisted(() => ({
	mockIsActionOptionVisible: vi.fn(
		(_node: unknown, _parameterName: string, _optionValue: string): boolean => true,
	),
}));

vi.mock('@/app/composables/useAiGateway', () => ({
	useAiGateway: vi.fn(() => ({ isActionOptionVisible: mockIsActionOptionVisible })),
}));

const renderComponent = createComponentRenderer(ParameterInput, {
	pinia: createTestingPinia(),
	global: {
		provide: {
			[WorkflowIdKey as unknown as string]: computed(() => 'test-workflow-id'),
		},
	},
});

const settingsStore = mockedStore(useSettingsStore);
const workflowsListStore = mockedStore(useWorkflowsListStore);

describe('ParameterInput.vue', () => {
	beforeEach(() => {
		mockNdvState = {
			hasInputData: true,
			activeNode: {
				id: faker.string.uuid(),
				name: faker.word.words(3),
				parameters: {},
				position: [faker.number.int(), faker.number.int()],
				type: 'test',
				typeVersion: 1,
			},
			isInputPanelEmpty: false,
			isOutputPanelEmpty: false,
			ndvInputDataWithPinnedData: [],
			getHoveringItem: undefined,
			expressionOutputItemIndex: 0,
			isTableHoverOnboarded: false,
			setHighlightDraggables: vi.fn(),
			setNDVPanelDataIsEmpty: vi.fn(),
			setNDVPanelShownDisplayMode: vi.fn(),
			setNDVBranchIndex: vi.fn(),
		};
		mockNodeTypesState = {
			allNodeTypes: [],
			getNodeType: vi.fn().mockReturnValue(null),
			getAllNodeTypes: vi.fn().mockReturnValue({
				nodeTypes: {},
				init: async () => {},
				getByNameAndVersion: () => undefined,
			}),
		};
		settingsStore.settings.enterprise = createMockEnterpriseSettings();
		mockIsActionOptionVisible.mockReset();
		mockIsActionOptionVisible.mockReturnValue(true);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	test('should render an options parameter (select)', async () => {
		const { container, baseElement, emitted } = renderComponent({
			props: {
				path: 'operation',
				parameter: {
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					noDataExpression: true,
					displayOptions: { show: { resource: ['sheet'] } },
					options: [
						{
							name: 'Append or Update Row',
							value: 'appendOrUpdate',
							description: 'Append a new row or update an existing one (upsert)',
							action: 'Append or update row in sheet',
						},
						{
							name: 'Append Row',
							value: 'append',
							description: 'Create a new row in a sheet',
							action: 'Append row in sheet',
						},
					],
					default: 'appendOrUpdate',
				},
				modelValue: 'appendOrUpdate',
			},
		});
		const select = container.querySelector('input') as HTMLInputElement;
		const selectTrigger = container.querySelector('.select-trigger') as HTMLElement;
		expect(select).toBeInTheDocument();
		expect(selectTrigger).toBeInTheDocument();
		await waitFor(() => expect(select).toHaveValue('Append or Update Row'));

		await userEvent.click(selectTrigger);

		const options = baseElement.querySelectorAll('.list-option');
		expect(options.length).toEqual(2);
		expect(options[0].querySelector('.option-headline')).toHaveTextContent('Append or Update Row');
		expect(options[0].querySelector('.option-description')).toHaveTextContent(
			'Append a new row or update an existing one (upsert)',
		);
		expect(options[1].querySelector('.option-headline')).toHaveTextContent('Append Row');
		expect(options[1].querySelector('.option-description')).toHaveTextContent(
			'Create a new row in a sheet',
		);

		await userEvent.click(options[1]);

		expect(emitted('update')).toContainEqual([expect.objectContaining({ value: 'append' })]);
	});

	test('should clamp long multi-option descriptions without truncating their content', async () => {
		const longDescription =
			'<p>Search every page and database in the workspace.</p><p>Returns complete metadata and matching content for the agent.</p>';
		const { container, baseElement } = renderComponent({
			props: {
				path: 'includeTools',
				parameter: {
					displayName: 'Tools to Include',
					name: 'includeTools',
					type: 'multiOptions',
					options: [
						{
							name: 'Search',
							value: 'search',
							description: longDescription,
						},
					],
					default: [],
				},
				modelValue: [],
			},
		});

		await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

		const description = baseElement.querySelector('.option-description');
		expect(description).toHaveTextContent(
			'Search every page and database in the workspace.Returns complete metadata and matching content for the agent.',
		);
		expect(description).toHaveClass('option-description--clamped');
	});

	test('should match the search in an options dropdown against the label and the value', async () => {
		const { container, baseElement } = renderComponent({
			props: {
				path: 'modelName',
				parameter: createTestNodeProperties({
					displayName: 'Model',
					name: 'modelName',
					type: 'options',
					options: [
						{ name: 'Gemini 2.5 Pro', value: 'models/gemini-2.5-pro' },
						{ name: 'Gemini 2.5 Flash', value: 'models/gemini-2.5-flash' },
					],
					default: 'models/gemini-2.5-flash',
				}),
				modelValue: 'models/gemini-2.5-flash',
			},
		});
		const select = container.querySelector('input') as HTMLInputElement;
		const optionHeadlines = () =>
			Array.from(baseElement.querySelectorAll('.option-headline')).map((el) =>
				el.textContent?.trim(),
			);

		await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);
		await fireEvent.update(select, 'gemini-2.5-pro');
		await waitFor(() => expect(optionHeadlines()).toEqual(['Gemini 2.5 Pro']));

		await fireEvent.update(select, '2.5 flash');
		await waitFor(() => expect(optionHeadlines()).toEqual(['Gemini 2.5 Flash']));
	});

	test('should pass option disabled state to N8nOption', async () => {
		const options = [
			{ name: 'Connected Chat Trigger Node', value: 'auto', disabled: true },
			{ name: 'Define below', value: 'define' },
		] as unknown as INodePropertyOptions[];

		const { container, baseElement } = renderComponent({
			props: {
				path: 'operation',
				parameter: createTestNodeProperties({
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options,
					default: 'define',
				}),
				modelValue: 'define',
			},
		});

		const selectTrigger = container.querySelector('.select-trigger') as HTMLElement;
		await userEvent.click(selectTrigger);

		const optionsInDropdown = baseElement.querySelectorAll('[data-test-id="parameter-input-item"]');
		expect(optionsInDropdown).toHaveLength(2);
		expect(optionsInDropdown[0]).toHaveAttribute('aria-disabled', 'true');
		expect(optionsInDropdown[1]).not.toHaveAttribute('aria-disabled', 'true');
	});

	it('shows the new tag only on a dropdown value that the node version added', async () => {
		const { container, baseElement } = renderComponent({
			props: {
				path: 'parameters.resource',
				parameter: createTestNodeProperties({
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					options: [
						{ name: 'Message', value: 'message' },
						{ name: 'Thread', value: 'thread' },
					],
					default: 'message',
				}),
				modelValue: 'message',
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => 'test-workflow-id'),
					[NodeVersionNewParameterKey as symbol]: (path: string) =>
						path === 'parameters.resource=thread',
				},
			},
		});

		await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

		const [message, thread] = Array.from(
			baseElement.querySelectorAll<HTMLElement>('[data-test-id="parameter-input-item"]'),
		);
		expect(within(thread).getByTestId('parameter-new-tag')).toBeInTheDocument();
		expect(within(message).queryByTestId('parameter-new-tag')).not.toBeInTheDocument();
	});

	it('shows the new tag only on a multi-select value that the node version added', async () => {
		const { container, baseElement } = renderComponent({
			props: {
				path: 'parameters.events',
				parameter: createTestNodeProperties({
					displayName: 'Events',
					name: 'events',
					type: 'multiOptions',
					options: [
						{ name: 'Created', value: 'created' },
						{ name: 'Deleted', value: 'deleted' },
					],
					default: [],
				}),
				modelValue: [],
			},
			global: {
				provide: {
					[WorkflowIdKey as unknown as string]: computed(() => 'test-workflow-id'),
					[NodeVersionNewParameterKey as symbol]: (path: string) =>
						path === 'parameters.events=deleted',
				},
			},
		});

		await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

		const tags = baseElement.querySelectorAll('[data-test-id="parameter-new-tag"]');
		expect(tags).toHaveLength(1);
		expect(tags[0].closest('.list-option')).toHaveTextContent('Deleted');
	});

	describe('AI gateway action filtering', () => {
		const operationParameter = {
			displayName: 'Operation',
			name: 'operation',
			type: 'options' as const,
			noDataExpression: true,
			options: [
				{ name: 'Append or Update Row', value: 'appendOrUpdate' },
				{ name: 'Append Row', value: 'append' },
			],
			default: 'appendOrUpdate',
		};

		test('hides operation options the AI gateway cannot run', async () => {
			mockIsActionOptionVisible.mockImplementation(
				(_node, _name, value) => value === 'appendOrUpdate',
			);

			const { container, baseElement } = renderComponent({
				props: {
					path: 'parameters.operation',
					parameter: operationParameter,
					modelValue: 'appendOrUpdate',
				},
			});

			await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

			const options = baseElement.querySelectorAll('.list-option');
			expect(options.length).toEqual(1);
			expect(options[0].querySelector('.option-headline')).toHaveTextContent(
				'Append or Update Row',
			);
		});

		test('keeps the current value visible even when unsupported', async () => {
			mockIsActionOptionVisible.mockReturnValue(false);

			const { container, baseElement } = renderComponent({
				props: {
					path: 'parameters.operation',
					parameter: operationParameter,
					modelValue: 'append',
				},
			});

			await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

			const options = baseElement.querySelectorAll('.list-option');
			expect(options.length).toEqual(1);
			expect(options[0].querySelector('.option-headline')).toHaveTextContent('Append Row');
		});

		test('uses the resource locator value as the current value', async () => {
			mockIsActionOptionVisible.mockReturnValue(false);

			const { container, baseElement } = renderComponent({
				props: {
					path: 'parameters.operation',
					parameter: operationParameter,
					modelValue: { __rl: true, value: 'append', mode: 'list' },
				},
			});

			await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

			const options = baseElement.querySelectorAll('.list-option');
			expect(options.length).toEqual(1);
			expect(options[0].querySelector('.option-headline')).toHaveTextContent('Append Row');
		});

		test('passes a null node to the gateway check when there is no active node', async () => {
			mockNdvState.activeNode = undefined;
			mockIsActionOptionVisible.mockReturnValue(false);

			const { container } = renderComponent({
				props: {
					path: 'parameters.operation',
					parameter: operationParameter,
					modelValue: 'append',
				},
			});

			await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

			expect(mockIsActionOptionVisible).toHaveBeenCalledWith(null, 'operation', 'appendOrUpdate');
		});

		test('does not filter nested operation parameters', async () => {
			mockIsActionOptionVisible.mockReturnValue(false);

			const { container, baseElement } = renderComponent({
				props: {
					path: 'parameters.filters.operation',
					parameter: operationParameter,
					modelValue: 'appendOrUpdate',
				},
			});

			await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

			const options = baseElement.querySelectorAll('.list-option');
			expect(options.length).toEqual(2);
			expect(mockIsActionOptionVisible).not.toHaveBeenCalled();
		});

		test('filters options when the path has no parameters root (standalone tool config)', async () => {
			// The tool-config form renders ParameterInputList with an empty path root,
			// so the top-level operation param arrives as `operation`, not
			// `parameters.operation`. The gateway filter must still apply.
			mockIsActionOptionVisible.mockImplementation(
				(_node, _name, value) => value === 'appendOrUpdate',
			);

			const { container, baseElement } = renderComponent({
				props: {
					path: 'operation',
					parameter: operationParameter,
					modelValue: 'appendOrUpdate',
				},
			});

			await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

			const options = baseElement.querySelectorAll('.list-option');
			expect(options.length).toEqual(1);
			expect(options[0].querySelector('.option-headline')).toHaveTextContent(
				'Append or Update Row',
			);
		});

		test('hides resource options the AI gateway does not support (standalone tool config)', async () => {
			// The standalone tool-config form renders with an empty path root, so the
			// top-level resource param arrives as `resource`, not `parameters.resource`.
			// The gateway filter must still apply.
			const resourceParameter = {
				displayName: 'Resource',
				name: 'resource',
				type: 'options' as const,
				noDataExpression: true,
				options: [
					{ name: 'Record', value: 'record' },
					{ name: 'Base', value: 'base' },
				],
				default: 'record',
			};
			mockIsActionOptionVisible.mockImplementation((_node, name, value) => {
				expect(name).toBe('resource');
				return value === 'record';
			});

			const { container, baseElement } = renderComponent({
				props: {
					path: 'resource',
					parameter: resourceParameter,
					modelValue: 'record',
				},
			});

			await userEvent.click(container.querySelector('.select-trigger') as HTMLElement);

			const options = baseElement.querySelectorAll('.list-option');
			expect(options.length).toEqual(1);
			expect(options[0].querySelector('.option-headline')).toHaveTextContent('Record');
		});
	});

	test('should render an options parameter even if it has invalid fields (like displayName)', async () => {
		// Test case based on the Schedule node
		// type=options parameters shouldn't have a displayName field, but some do
		const { container, baseElement, emitted } = renderComponent({
			props: {
				path: 'operation',
				parameter: {
					displayName: 'Trigger at Hour',
					name: 'triggerAtHour',
					type: 'options',
					default: 0,
					options: [
						{
							name: 'Midnight',
							displayName: 'Midnight',
							value: 0,
						},
						{
							name: '1am',
							displayName: '1am',
							value: 1,
						},
					],
					description: 'The hour of the day to trigger',
				},
				modelValue: 0,
			},
		});
		const select = container.querySelector('input') as HTMLInputElement;
		const selectTrigger = container.querySelector('.select-trigger') as HTMLElement;

		await waitFor(() => expect(select).toHaveValue('Midnight'));

		await userEvent.click(selectTrigger);

		const options = baseElement.querySelectorAll('.list-option');
		expect(options.length).toEqual(2);
		expect(options[0].querySelector('.option-headline')).toHaveTextContent('Midnight');
		expect(options[1].querySelector('.option-headline')).toHaveTextContent('1am');

		await userEvent.click(options[1]);

		await waitFor(() =>
			expect(emitted('update')).toContainEqual([expect.objectContaining({ value: 1 })]),
		);
	});

	/**
	 * TODO DS-579:
	 * N8nInput and N8nSelect don't have aligned size tokens.
	 * What is 'medium' for one isn't the same the other.
	 * This has caused a few bugs where coding models have mixed the sizes up and they've slipped through the review.
	 * For now, we'll use these tests to prevent further regression mixing the two up.
	 */
	test('uses medium input size by default', () => {
		const { getByTestId } = renderComponent({
			props: {
				path: 'tag',
				parameter: createTestNodeProperties({
					displayName: 'Tag',
					name: 'tag',
					type: 'string',
				}),
				modelValue: '',
			},
			global: {
				stubs: {
					N8nInput: {
						props: ['size'],
						template: '<input data-test-id="parameter-input-field" :data-size="size" />',
					},
				},
			},
		});

		expect(getByTestId('parameter-input-field')).toHaveAttribute('data-size', 'medium');
	});

	test('uses small select size by default', () => {
		const { container } = renderComponent({
			props: {
				path: 'operation',
				parameter: createTestNodeProperties({
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options: [{ name: 'Append Row', value: 'append' }],
				}),
				modelValue: 'append',
			},
		});

		expect(container.querySelector('.el-select')).toHaveClass('el-select--small');
	});

	test('should render a string parameter', async () => {
		const { container, emitted } = renderComponent({
			props: {
				path: 'tag',
				parameter: createTestNodeProperties({
					displayName: 'Tag',
					name: 'tag',
					type: 'string',
				}),
				modelValue: '',
			},
		});
		const input = container.querySelector('input') as HTMLInputElement;
		expect(input).toBeInTheDocument();

		await userEvent.type(input, 'foo');

		await waitFor(() =>
			expect(emitted('update')).toContainEqual([expect.objectContaining({ value: 'foo' })]),
		);
	});

	test('shows an object held by a string parameter as JSON with an issue', async () => {
		const { container, getByTestId } = renderComponent({
			props: {
				path: 'channelId',
				parameter: createTestNodeProperties({
					displayName: 'Channel',
					name: 'channelId',
					type: 'string',
				}),
				modelValue: { __rl: true, mode: 'id', value: 'C0123' },
			},
		});

		await waitFor(() =>
			expect(container.querySelector('input')).toHaveValue(
				'{"__rl":true,"mode":"id","value":"C0123"}',
			),
		);
		expect(getByTestId('parameter-issues')).toBeInTheDocument();
	});

	test('should normalize a numeric string and emit numbers from a credential number parameter', async () => {
		const { container, emitted } = renderComponent({
			props: {
				path: 'port',
				parameter: createTestNodeProperties({
					displayName: 'Port',
					name: 'port',
					type: 'number',
				}),
				modelValue: '1433',
				isForCredential: true,
			},
		});
		const input = container.querySelector('input');
		expect(input).toBeInstanceOf(HTMLInputElement);
		if (!(input instanceof HTMLInputElement)) {
			throw new Error('Expected input element');
		}

		expect(input).toHaveValue('1433');
		expect(emitted('update')).toBeUndefined();

		await userEvent.clear(input);
		await userEvent.type(input, '1434');
		await userEvent.tab();

		await waitFor(() => {
			expect(emitted('update')).toContainEqual([expect.objectContaining({ value: 1434 })]);
		});
		expect(emitted('textInput')).toBeUndefined();
	});

	describe('paste events', () => {
		async function paste(input: HTMLInputElement, text: string) {
			const expression = new DataTransfer();
			expression.setData('text', text);
			await userEvent.clear(input);
			await userEvent.paste(expression);
		}

		test('should handle pasting into a string parameter', async () => {
			const { container, emitted } = renderComponent({
				props: {
					path: 'tag',
					parameter: createTestNodeProperties({
						displayName: 'Tag',
						name: 'tag',
						type: 'string',
					}),
					modelValue: '',
				},
			});
			const input = container.querySelector('input') as HTMLInputElement;
			expect(input).toBeInTheDocument();
			await userEvent.click(input);

			await paste(input, 'foo');
			await waitFor(() =>
				expect(emitted('update')).toContainEqual([expect.objectContaining({ value: 'foo' })]),
			);

			await paste(input, '={{ $json.foo }}');
			await waitFor(() =>
				expect(emitted('update')).toContainEqual([
					expect.objectContaining({ value: '={{ $json.foo }}' }),
				]),
			);

			await paste(input, '=flDvzj%y1nP');
			await waitFor(() =>
				expect(emitted('update')).toContainEqual([
					expect.objectContaining({ value: '==flDvzj%y1nP' }),
				]),
			);
		});

		test('should handle pasting an expression into a number parameter', async () => {
			const { container, emitted } = renderComponent({
				props: {
					path: 'percentage',
					parameter: createTestNodeProperties({
						displayName: 'Percentage',
						name: 'percentage',
						type: 'number',
					}),
					modelValue: 1,
				},
			});
			const input = container.querySelector('input') as HTMLInputElement;
			expect(input).toBeInTheDocument();
			await userEvent.click(input);

			await paste(input, '{{ $json.foo }}');
			await waitFor(() =>
				expect(emitted('update')).toContainEqual([
					expect.objectContaining({ value: '={{ $json.foo }}' }),
				]),
			);
		});
	});

	test('should not reset the value of a multi-select with loadOptionsMethod on load', async () => {
		mockNodeTypesState.getNodeParameterOptions = vi.fn(async () => [
			{ name: 'ID', value: 'id' },
			{ name: 'Title', value: 'title' },
			{ name: 'Description', value: 'description' },
		]);

		const { emitted, container } = renderComponent({
			props: {
				path: 'columns',
				parameter: createTestNodeProperties({
					displayName: 'Columns',
					name: 'columns',
					type: 'multiOptions',
					typeOptions: { loadOptionsMethod: 'getColumnsMultiOptions' },
				}),
				modelValue: ['id', 'title'],
			},
		});

		const input = container.querySelector('input') as HTMLInputElement;
		expect(input).toBeInTheDocument();

		// Nothing should be emitted
		expect(emitted('update')).toBeUndefined();
	});

	test('should show message when can not load options without credentials', async () => {
		mockNodeTypesState.getNodeParameterOptions = vi.fn(async () => {
			throw new Error('Node does not have any credentials set');
		});

		// @ts-expect-error Readonly property
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			displayName: 'Test',
			properties: [],
			credentials: [
				{
					name: 'openAiApi',
					required: true,
				},
			],
		});

		const { emitted, container, getByTestId } = renderComponent({
			props: {
				path: 'columns',
				parameter: createTestNodeProperties({
					displayName: 'Columns',
					name: 'columns',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getColumnsMultiOptions' },
				}),
				modelValue: 'id',
			},
		});

		await waitFor(() => expect(getByTestId('parameter-input-field')).toBeInTheDocument());

		const input = container.querySelector('input') as HTMLInputElement;
		expect(input).toBeInTheDocument();

		expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalled();

		expect(input.value.toLowerCase()).not.toContain('error');
		expect(input).toHaveValue('Set up credential to see options');
		await waitFor(() => expect(getByTestId('parameter-input-field').title).toContain('has issues'));

		expect(emitted('update')).toBeUndefined();
	});

	test('should show the message of a node error payload when options fail to load', async () => {
		mockNodeTypesState.getNodeParameterOptions = vi.fn(async () => {
			throw { name: 'NodeApiError', message: 'Authentication required' };
		});

		const { getByTestId, findByText } = renderComponent({
			props: {
				path: 'columns',
				parameter: createTestNodeProperties({
					displayName: 'Columns',
					name: 'columns',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getColumnsMultiOptions' },
				}),
				modelValue: 'id',
			},
		});

		await waitFor(() => expect(getByTestId('parameter-issues')).toBeInTheDocument());
		expect(getByTestId('parameter-input-field').title).toContain('has issues');
		await userEvent.hover(getByTestId('parameter-issues').firstElementChild as HTMLElement);

		expect(await findByText(/"Authentication required"/)).toBeInTheDocument();
	});

	test('should not load remote options again when another parameter changes', async () => {
		const { useWorkflowHelpers } = workflowHelpers;
		vi.spyOn(workflowHelpers, 'useWorkflowHelpers').mockImplementationOnce(() => ({
			...useWorkflowHelpers(),
			resolveParameter: vi.fn().mockImplementation(async (parameter: unknown) => parameter),
			resolveRequiredParameters: async (_, parameters) => parameters as IDataObject,
		}));
		const activeNode = reactive({
			...mockNdvState.activeNode!,
			parameters: { other: '', source: 'a' },
		});
		mockNdvState.activeNode = activeNode;
		mockNodeTypesState.getNodeParameterOptions = vi.fn(async () => [{ name: 'ID', value: 'id' }]);

		renderComponent({
			props: {
				path: 'columns',
				parameter: createTestNodeProperties({
					displayName: 'Columns',
					name: 'columns',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getColumns', loadOptionsDependsOn: ['source'] },
				}),
				modelValue: 'id',
			},
		});
		await flushPromises();
		expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalled();
		vi.mocked(mockNodeTypesState.getNodeParameterOptions).mockClear();

		for (const other of ['test1', 'test2', 'test3']) {
			activeNode.parameters = { ...activeNode.parameters, other };
			await flushPromises();
		}
		expect(mockNodeTypesState.getNodeParameterOptions).not.toHaveBeenCalled();

		activeNode.parameters = { ...activeNode.parameters, source: 'b' };
		await waitFor(() =>
			expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalledTimes(1),
		);
	});

	test('should clear a resource locator when a parameter that it depends on changes', async () => {
		const { useWorkflowHelpers } = workflowHelpers;
		vi.spyOn(workflowHelpers, 'useWorkflowHelpers').mockImplementationOnce(() => ({
			...useWorkflowHelpers(),
			resolveParameter: vi.fn().mockImplementation(async (parameter: unknown) => parameter),
		}));
		const activeNode = reactive({
			...mockNdvState.activeNode!,
			parameters: { other: '', document: 'a' },
		});
		mockNdvState.activeNode = activeNode;
		Object.assign(mockNdvState, { $subscribe: vi.fn() });
		const modelValue: INodeParameterResourceLocator = { __rl: true, mode: 'id', value: 'sheet-1' };

		const { emitted } = renderComponent({
			props: {
				path: 'sheet',
				parameter: createTestNodeProperties({
					displayName: 'Sheet',
					name: 'sheet',
					type: 'resourceLocator',
					default: { mode: 'id', value: '' },
					modes: [{ displayName: 'By ID', name: 'id', type: 'string' }],
					typeOptions: { loadOptionsDependsOn: ['document'] },
				}),
				modelValue,
			},
		});
		await flushPromises();

		activeNode.parameters = { ...activeNode.parameters, other: 'changed' };
		await flushPromises();
		expect(emitted('update')).toBeUndefined();

		activeNode.parameters = { ...activeNode.parameters, document: 'b' };
		await waitFor(() =>
			expect(emitted('update')).toEqual([
				[expect.objectContaining({ value: expect.objectContaining({ value: '' }) })],
			]),
		);
	});

	test('should not load remote options in read-only mode', async () => {
		mockNodeTypesState.getNodeParameterOptions = vi.fn(async () => [{ name: 'ID', value: 'id' }]);

		const { container } = renderComponent({
			props: {
				path: 'columns',
				isReadOnly: true,
				parameter: createTestNodeProperties({
					displayName: 'Columns',
					name: 'columns',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getColumns' },
				}),
				modelValue: 'id',
			},
		});
		await flushPromises();

		expect(mockNodeTypesState.getNodeParameterOptions).not.toHaveBeenCalled();
		const input = container.querySelector('input') as HTMLInputElement;
		expect(input).toHaveValue('id');
	});

	test('should render workflow selector without issues when selected workflow is not archived', async () => {
		const workflowId = faker.string.uuid();
		const modelValue = {
			mode: 'id',
			value: workflowId,
		};

		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([
			mock<WorkflowListResource>({
				id: workflowId,
				name: 'Test',
				active: false,
				isArchived: false,
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				// nodes: [],
				// connections: {},
				versionId: faker.string.uuid(),
			}),
		]);

		const { emitted, container, getByTestId, queryByTestId } = renderComponent({
			props: {
				path: 'columns',
				parameter: {
					displayName: 'Workflow',
					name: 'workflowId',
					type: 'workflowSelector',
					default: '',
				},
				modelValue,
			},
		});

		await waitFor(() => expect(getByTestId('resource-locator-workflowId')).toBeInTheDocument());

		expect(container.querySelector('.has-issues')).not.toBeInTheDocument();

		const inputs = container.querySelectorAll('input');
		const mode = inputs[0];
		expect(mode).toBeInTheDocument();
		expect(mode).toHaveValue('By ID');

		const value = inputs[1];
		expect(value).toBeInTheDocument();
		expect(value).toHaveValue(workflowId);

		expect(queryByTestId('parameter-issues')).not.toBeInTheDocument();

		expect(emitted('update')).toBeUndefined();
	});

	test('should show error when workflow selector has archived workflow selected', async () => {
		const workflowId = faker.string.uuid();
		const modelValue: INodeParameterResourceLocator = {
			__rl: true,
			mode: 'id',
			value: workflowId,
		};

		const workflowBase = {
			id: workflowId,
			name: 'Test',
			active: false,
			isArchived: true,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			versionId: faker.string.uuid(),
		};
		workflowsListStore.allWorkflows = [mock<IWorkflowDb>(workflowBase)];
		workflowsListStore.fetchWorkflowsPage.mockResolvedValue([
			mock<WorkflowListResource>(workflowBase),
		]);

		const { emitted, container, getByTestId } = renderComponent({
			props: {
				path: 'columns',
				parameter: {
					displayName: 'Workflow',
					name: 'workflowId',
					type: 'workflowSelector',
					default: '',
				},
				modelValue,
			},
		});

		await waitFor(() => expect(getByTestId('resource-locator-workflowId')).toBeInTheDocument());

		expect(container.querySelector('.has-issues')).toBeInTheDocument();

		const inputs = container.querySelectorAll('input');
		const mode = inputs[0];
		expect(mode).toBeInTheDocument();
		expect(mode).toHaveValue('By ID');

		const value = inputs[1];
		expect(value).toBeInTheDocument();
		expect(value).toHaveValue(workflowId);

		expect(getByTestId('parameter-issues')).toBeInTheDocument();

		expect(emitted('update')).toBeUndefined();
	});

	test('should reset bool on eventBus:removeExpression', async () => {
		const eventBus = createEventBus();
		const { emitted } = renderComponent({
			props: {
				path: 'aSwitch',
				parameter: {
					displayName: 'A Switch',
					name: 'aSwitch',
					type: 'boolean',
					default: true,
				},
				modelValue: '={{ }}', // note that this makes a syntax error
				eventBus,
			},
		});

		eventBus.emit('optionSelected', 'removeExpression');
		expect(emitted('update')).toContainEqual([expect.objectContaining({ value: true })]);
	});

	test('should reset bool with undefined evaluation on eventBus:removeExpression', async () => {
		const eventBus = createEventBus();
		const { emitted } = renderComponent({
			props: {
				path: 'aSwitch',
				parameter: {
					displayName: 'A Switch',
					name: 'aSwitch',
					type: 'boolean',
					default: true,
				},
				modelValue: undefined,
				eventBus,
			},
		});

		eventBus.emit('optionSelected', 'removeExpression');
		expect(emitted('update')).toContainEqual([expect.objectContaining({ value: true })]);
	});

	test('should reset number on eventBus:removeExpression', async () => {
		const eventBus = createEventBus();
		const { emitted } = renderComponent({
			props: {
				path: 'aNum',
				parameter: {
					displayName: 'A Num',
					name: 'aNum',
					type: 'number',
					default: 6,
				},
				modelValue: '={{ }}', // note that this makes a syntax error
				eventBus,
			},
		});

		eventBus.emit('optionSelected', 'removeExpression');
		expect(emitted('update')).toContainEqual([expect.objectContaining({ value: 6 })]);
	});

	test('should reset string on eventBus:removeExpression', async () => {
		mockNdvState = {
			...getNdvStateMock(),
			activeNode: {
				id: faker.string.uuid(),
				name: 'Test Node',
				parameters: {
					aStr: 'test',
				},
				position: [0, 0],
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 1,
			},
		};

		const eventBus = createEventBus();
		const { emitted } = renderComponent({
			props: {
				path: 'parameters.aStr',
				parameter: {
					displayName: 'A Str',
					name: 'aStr',
					type: 'string',
					default: 'some default',
				},
				modelValue: '={{ }}', // note that this makes a syntax error
				eventBus,
			},
		});

		eventBus.emit('optionSelected', 'removeExpression');
		expect(emitted('update')).toContainEqual([expect.objectContaining({ value: '{{ }}' })]);
	});

	test('should maintain focus after changing to expression', async () => {
		const { rerender, getByRole, getByTestId } = renderComponent({
			props: {
				path: 'name',
				parameter: createTestNodeProperties({
					displayName: 'Name',
					name: 'name',
					type: 'string',
				}),
				modelValue: 'test',
			},
		});
		const input = getByRole('textbox');
		expect(input).toBeInTheDocument();
		await userEvent.click(input);
		await rerender({ modelValue: '={{ $json.foo }}' });

		const expressionEditor = getByTestId('inline-expression-editor-input');
		expect(expressionEditor).toBeInTheDocument();
		const expressionEditorInput = within(expressionEditor).getByRole('textbox');
		await waitFor(() => expect(expressionEditorInput).toHaveFocus());
	});

	it('hosts the expanded expression editor and clears its focus state on close or unmount', async () => {
		const openDialogs = ref(new Set<string>());
		const view = renderComponent({
			global: {
				provide: { [ParameterInputModalContextKey]: { openDialogs, appendTo: 'body' } },
			},
			props: {
				path: 'name',
				parameter: createTestNodeProperties({ name: 'name', type: 'string' }),
				modelValue: '={{ $json.name }}',
			},
		});

		await fireEvent.click(view.getByTestId('expander'));
		const expandedInput = await view.findByTestId('expression-modal-input');
		expect(view.container.contains(expandedInput)).toBe(false);
		expect(expandedInput.closest('#app-modals')).toBeNull();
		expect(openDialogs.value.size).toBe(1);
		await fireEvent.click(view.getByRole('button', { name: 'Close dialog' }));
		await waitFor(() => expect(openDialogs.value.size).toBe(0));

		await fireEvent.click(view.getByTestId('expander'));
		expect(openDialogs.value.size).toBe(1);
		view.unmount();
		expect(openDialogs.value.size).toBe(0);
	});

	describe('when not in focus', () => {
		test('should not focus after changing to expression ', async () => {
			const { rerender, getByRole, getByTestId } = renderComponent({
				props: {
					path: 'name',
					parameter: createTestNodeProperties({
						displayName: 'Name',
						name: 'name',
						type: 'string',
					}),
					modelValue: 'test',
				},
			});
			const input = getByRole('textbox');
			expect(input).toBeInTheDocument();
			await rerender({ modelValue: '={{ $json.foo }}' });

			const expressionEditor = getByTestId('inline-expression-editor-input');
			expect(expressionEditor).toBeInTheDocument();
			const expressionEditorInput = within(expressionEditor).getByRole('textbox');
			await waitFor(() => expect(expressionEditorInput).not.toHaveFocus());
		});
	});

	describe('debounced input', () => {
		test('should debounce text input and emit update event only once', async () => {
			const { container, emitted } = renderComponent({
				props: {
					path: 'textField',
					parameter: createTestNodeProperties({
						displayName: 'Text Field',
						name: 'textField',
						type: 'string',
					}),
					modelValue: '',
				},
			});

			const input = container.querySelector('input') as HTMLInputElement;
			expect(input).toBeInTheDocument();

			await userEvent.click(input);

			await userEvent.type(input, 'h');
			await userEvent.type(input, 'e');
			await userEvent.type(input, 'l');
			await userEvent.type(input, 'l');
			await userEvent.type(input, 'o');
			// by now the update event should not have been emitted because of debouncing
			expect(emitted('update')).not.toContainEqual([expect.objectContaining({ value: 'hello' })]);

			// Now the update event should have been emitted
			await waitFor(() => {
				expect(emitted('update')).toContainEqual([expect.objectContaining({ value: 'hello' })]);
			});
			expect(emitted('update').length).toBeLessThan(5);
		});
	});

	describe('data mapper', () => {
		const ctx = createTestExpressionLocalResolveContext({
			nodeName: 'n0',
			inputNode: { name: 'n1', runIndex: 0, branchIndex: 0 },
		});

		it('should render mapper when the current value is empty', async () => {
			const rendered = renderComponent({
				global: { provide: { [ExpressionLocalResolveContextSymbol]: ctx } },
				props: {
					path: 'name',
					parameter: createTestNodeProperties(),
					modelValue: '',
				},
			});

			await nextTick();
			await fireEvent.focusIn(rendered.container.querySelector('.parameter-input')!);

			expect(rendered.queryByTestId('ndv-input-panel')).toBeInTheDocument();
		});

		it('should render mapper when editor type is specified in the parameter', async () => {
			const rendered = renderComponent({
				global: { provide: { [ExpressionLocalResolveContextSymbol]: ctx } },
				props: {
					path: 'name',
					parameter: createTestNodeProperties({ typeOptions: { editor: 'sqlEditor' } }),
					modelValue: 'SELECT 1;',
				},
			});

			await nextTick();
			await fireEvent.focusIn(rendered.container.querySelector('.parameter-input')!);

			expect(rendered.queryByTestId('ndv-input-panel')).toBeInTheDocument();
		});

		it('should render mapper when the current value is an expression', async () => {
			const rendered = renderComponent({
				global: { provide: { [ExpressionLocalResolveContextSymbol]: ctx } },
				props: {
					path: 'name',
					parameter: createTestNodeProperties(),
					modelValue: '={{$today}}',
				},
			});

			await nextTick();
			await fireEvent.focusIn(rendered.container.querySelector('.parameter-input')!);

			expect(rendered.queryByTestId('ndv-input-panel')).toBeInTheDocument();
		});

		it('should not render mapper if given node property is a node setting', async () => {
			const rendered = renderComponent({
				global: { provide: { [ExpressionLocalResolveContextSymbol]: ctx } },
				props: {
					path: 'name',
					parameter: createTestNodeProperties({ isNodeSetting: true }),
					modelValue: '',
				},
			});

			await nextTick();
			await fireEvent.focusIn(rendered.container.querySelector('.parameter-input')!);

			expect(rendered.queryByTestId('ndv-input-panel')).not.toBeInTheDocument();
		});

		it('should not render mapper if given node property has datetime type', async () => {
			const rendered = renderComponent({
				global: { provide: { [ExpressionLocalResolveContextSymbol]: ctx } },
				props: {
					path: 'name',
					parameter: createTestNodeProperties({ type: 'dateTime' }),
					modelValue: '',
				},
			});

			await nextTick();
			await fireEvent.focusIn(rendered.container.querySelector('.parameter-input')!);

			expect(rendered.queryByTestId('ndv-input-panel')).not.toBeInTheDocument();
		});
	});

	describe('placeholder tracking', () => {
		it('tracks field_focus_placeholder_in_ndv when focusing placeholder value', async () => {
			mockIsPlaceholderValue.mockReturnValue(true);
			mockNdvState = {
				...getNdvStateMock(),
				activeNode: {
					id: faker.string.uuid(),
					name: 'Test Node',
					parameters: {},
					position: [0, 0],
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
				},
			};

			const rendered = renderComponent({
				props: {
					path: 'url',
					parameter: createTestNodeProperties({ name: 'url', type: 'string' }),
					modelValue: '<__PLACEHOLDER_VALUE__API URL__>',
				},
			});

			await nextTick();
			const input = rendered.container.querySelector('input');
			if (input) {
				await fireEvent.focus(input);
			}

			// Wait for debounced tracking call
			await waitFor(() => {
				expect(mockBuilderState.trackWorkflowBuilderJourney).toHaveBeenCalledWith(
					'field_focus_placeholder_in_ndv',
					{ node_type: 'n8n-nodes-base.httpRequest' },
				);
			});
		});

		it('does not track when value is not a placeholder', async () => {
			mockIsPlaceholderValue.mockReturnValue(false);
			mockNdvState = {
				...getNdvStateMock(),
				activeNode: {
					id: faker.string.uuid(),
					name: 'Test Node',
					parameters: {},
					position: [0, 0],
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
				},
			};

			const rendered = renderComponent({
				props: {
					path: 'url',
					parameter: createTestNodeProperties({ name: 'url', type: 'string' }),
					modelValue: 'https://api.example.com',
				},
			});

			await nextTick();
			const input = rendered.container.querySelector('input');
			if (input) {
				await fireEvent.focus(input);
			}

			expect(mockBuilderState.trackWorkflowBuilderJourney).not.toHaveBeenCalled();
		});

		it('does not track when AI builder is disabled', async () => {
			mockIsPlaceholderValue.mockReturnValue(true);
			mockBuilderState.isAIBuilderEnabled = false;
			mockNdvState = {
				...getNdvStateMock(),
				activeNode: {
					id: faker.string.uuid(),
					name: 'Test Node',
					parameters: {},
					position: [0, 0],
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
				},
			};

			const rendered = renderComponent({
				props: {
					path: 'url',
					parameter: createTestNodeProperties({ name: 'url', type: 'string' }),
					modelValue: '<__PLACEHOLDER_VALUE__API URL__>',
				},
			});

			await nextTick();
			const input = rendered.container.querySelector('input');
			if (input) {
				await fireEvent.focus(input);
			}

			expect(mockBuilderState.trackWorkflowBuilderJourney).not.toHaveBeenCalled();
		});
	});

	describe('credential change validates options value', () => {
		function renderModelParam(
			getModels: () => Promise<Array<{ name: string; value: string }>>,
			modelValue: string = 'gpt-3.5-turbo',
			isReadOnly = false,
		) {
			mockNodeTypesState.getNodeParameterOptions = vi.fn(getModels);
			const activeNode = reactive({
				id: faker.string.uuid(),
				name: 'Test Node',
				parameters: { model: 'gpt-3.5-turbo' },
				position: [0, 0] as [number, number],
				type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				typeVersion: 1,
				credentials: { openAiApi: { id: '1', name: 'OpenAI Account 1' } } as Record<
					string,
					{ id: string; name: string }
				>,
			});
			mockNdvState = { ...getNdvStateMock(), activeNode };
			const { emitted } = renderComponent({
				props: {
					path: 'model',
					parameter: createTestNodeProperties({
						displayName: 'Model',
						name: 'model',
						type: 'options',
						default: 'gpt-4',
						typeOptions: { loadOptionsMethod: 'getModels' },
					}),
					modelValue,
					isReadOnly,
				},
			});
			return { emitted, activeNode };
		}

		async function switchCredentialsAndReload(activeNode: {
			credentials: Record<string, { id: string; name: string }>;
		}) {
			await waitFor(() => expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalled());
			activeNode.credentials = { openAiApi: { id: '2', name: 'OpenAI Account 2' } };
			await nextTick();
			await waitFor(() =>
				expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalledTimes(2),
			);
			await flushPromises();
		}

		async function expectModelResetToDefault(
			emitted: ReturnType<typeof renderComponent>['emitted'],
		) {
			await waitFor(() => {
				expect(emitted('update')).toContainEqual([
					expect.objectContaining({ name: 'model', value: 'gpt-4' }),
				]);
			});
		}

		test('should preserve options value when it is still valid for the new credentials', async () => {
			const { emitted, activeNode } = renderModelParam(async () => [
				{ name: 'GPT-4', value: 'gpt-4' },
				{ name: 'GPT-3.5', value: 'gpt-3.5-turbo' },
			]);
			await switchCredentialsAndReload(activeNode);
			expect(emitted('update') ?? []).not.toContainEqual([
				expect.objectContaining({ name: 'model' }),
			]);
		});

		test('should not reset an expression value on credential change', async () => {
			const { emitted, activeNode } = renderModelParam(
				async () => [{ name: 'GPT-4', value: 'gpt-4' }],
				'={{ $json.model }}',
			);
			await switchCredentialsAndReload(activeNode);
			expect(emitted('update') ?? []).not.toContainEqual([
				expect.objectContaining({ name: 'model' }),
			]);
		});

		test('should reset options value to default when it is no longer valid for the new credentials', async () => {
			const { emitted, activeNode } = renderModelParam(async () => [
				{ name: 'GPT-4', value: 'gpt-4' },
			]);
			await switchCredentialsAndReload(activeNode);
			await expectModelResetToDefault(emitted);
		});

		test('should reset options value to default when the reloaded options fail to load', async () => {
			const { emitted, activeNode } = renderModelParam(async () => {
				throw new Error('Failed to load options');
			});
			await switchCredentialsAndReload(activeNode);
			await expectModelResetToDefault(emitted);
		});

		test('should reset options value to default when the reloaded list is empty', async () => {
			const { emitted, activeNode } = renderModelParam(async () => []);
			await switchCredentialsAndReload(activeNode);
			await expectModelResetToDefault(emitted);
		});

		test.each([
			['the test world list does not have it', async () => [{ name: 'GPT-4', value: 'gpt-4' }]],
			['the test world list is empty', async () => []],
			[
				'the test world list fails to load',
				async () => {
					throw new Error('The test world is gone.');
				},
			],
		])(
			'should keep the saved value on credential change while a test world gives the lists and %s',
			async (_case, getModels) => {
				mockNodeTypesState = { ...mockNodeTypesState, isParameterListSourceActive: true };
				const { emitted, activeNode } = renderModelParam(getModels);
				await switchCredentialsAndReload(activeNode);
				expect(emitted('update') ?? []).not.toContainEqual([
					expect.objectContaining({ name: 'model' }),
				]);
			},
		);

		test('should reset options value to default when no test world gives the lists', async () => {
			mockNodeTypesState = { ...mockNodeTypesState, isParameterListSourceActive: false };
			const { emitted, activeNode } = renderModelParam(async () => [
				{ name: 'GPT-4', value: 'gpt-4' },
			]);
			await switchCredentialsAndReload(activeNode);
			await expectModelResetToDefault(emitted);
		});

		test('should keep the value and load nothing when credentials change in read-only mode', async () => {
			const { emitted, activeNode } = renderModelParam(async () => [], 'gpt-3.5-turbo', true);
			activeNode.credentials = { openAiApi: { id: '2', name: 'OpenAI Account 2' } };
			await nextTick();
			await flushPromises();

			expect(mockNodeTypesState.getNodeParameterOptions).not.toHaveBeenCalled();
			expect(emitted('update')).toBeUndefined();
		});

		test('should not apply a stale reload when credentials change again mid-load', async () => {
			let resolveLoad!: (options: Array<{ name: string; value: string }>) => void;
			const pendingLoad = new Promise<Array<{ name: string; value: string }>>((resolve) => {
				resolveLoad = resolve;
			});
			let call = 0;
			const { emitted, activeNode } = renderModelParam(async () => {
				call += 1;
				return call === 1 ? [{ name: 'GPT-3.5', value: 'gpt-3.5-turbo' }] : await pendingLoad;
			});

			await waitFor(() => expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalled());

			activeNode.credentials = { openAiApi: { id: '2', name: 'OpenAI Account 2' } };
			await nextTick();
			await waitFor(() =>
				expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalledTimes(2),
			);

			// Swap again before the first reload resolves, then resolve it stale.
			activeNode.credentials = { openAiApi: { id: '3', name: 'OpenAI Account 3' } };
			await nextTick();
			resolveLoad([{ name: 'GPT-4', value: 'gpt-4' }]);
			await flushPromises();

			expect(emitted('update') ?? []).not.toContainEqual([
				expect.objectContaining({ name: 'model' }),
			]);
		});

		test('should not reset non-options parameter when credentials change', async () => {
			const activeNode = reactive({
				id: faker.string.uuid(),
				name: 'Test Node',
				parameters: { temperature: 0.9 },
				position: [0, 0] as [number, number],
				type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				typeVersion: 1,
				credentials: {
					openAiApi: { id: '1', name: 'OpenAI Account 1' },
				},
			});

			mockNodeTypesState.getNodeParameterOptions = vi.fn(async () => []);

			mockNdvState = {
				...getNdvStateMock(),
				activeNode,
			};

			const { emitted } = renderComponent({
				props: {
					path: 'temperature',
					parameter: createTestNodeProperties({
						displayName: 'Temperature',
						name: 'temperature',
						type: 'number',
						default: 0.7,
						typeOptions: { loadOptionsMethod: 'getTemperature' },
					}),
					modelValue: 0.9,
				},
			});

			await waitFor(() => {
				expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalled();
			});

			activeNode.credentials = {
				openAiApi: { id: '2', name: 'OpenAI Account 2' },
			};
			await nextTick();

			await waitFor(() => {
				expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalledTimes(2);
			});

			const updates = emitted('update') ?? [];
			expect(updates).not.toContainEqual([expect.objectContaining({ name: 'temperature' })]);
		});

		test('should not reset options value on initial load', async () => {
			mockNodeTypesState.getNodeParameterOptions = vi.fn(async () => [
				{ name: 'GPT-4', value: 'gpt-4' },
			]);

			mockNdvState = {
				...getNdvStateMock(),
				activeNode: reactive({
					id: faker.string.uuid(),
					name: 'Test Node',
					parameters: { model: 'gpt-4' },
					position: [0, 0] as [number, number],
					type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
					typeVersion: 1,
					credentials: {
						openAiApi: { id: '1', name: 'OpenAI Account 1' },
					},
				}),
			};

			const { emitted } = renderComponent({
				props: {
					path: 'model',
					parameter: createTestNodeProperties({
						displayName: 'Model',
						name: 'model',
						type: 'options',
						default: 'gpt-4',
						typeOptions: { loadOptionsMethod: 'getModels' },
					}),
					modelValue: 'gpt-4',
				},
			});

			await waitFor(() => {
				expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalled();
			});

			expect(emitted('update')).toBeUndefined();
		});

		test('should not reset options value on first credential assignment', async () => {
			mockNodeTypesState.getNodeParameterOptions = vi.fn(async () => [
				{ name: 'GPT-4', value: 'gpt-4' },
				{ name: 'GPT-3.5', value: 'gpt-3.5-turbo' },
			]);

			const activeNode = reactive({
				id: faker.string.uuid(),
				name: 'Test Node',
				parameters: { model: 'gpt-3.5-turbo' },
				position: [0, 0] as [number, number],
				type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				typeVersion: 1,
				credentials: {} as Record<string, { id: string; name: string }>,
			});

			mockNdvState = {
				...getNdvStateMock(),
				activeNode,
			};

			const { emitted } = renderComponent({
				props: {
					path: 'model',
					parameter: createTestNodeProperties({
						displayName: 'Model',
						name: 'model',
						type: 'options',
						default: 'gpt-4',
						typeOptions: { loadOptionsMethod: 'getModels' },
					}),
					modelValue: 'gpt-3.5-turbo',
				},
			});

			await waitFor(() => {
				expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalled();
			});

			// Assign credentials for the first time (from empty to having credentials)
			activeNode.credentials = {
				openAiApi: { id: '1', name: 'OpenAI Account 1' },
			};
			await nextTick();

			await waitFor(() => {
				expect(mockNodeTypesState.getNodeParameterOptions).toHaveBeenCalledTimes(2);
			});

			// Should NOT reset the value since this is first credential assignment, not a change
			const updates = emitted('update') ?? [];
			expect(updates).not.toContainEqual([expect.objectContaining({ name: 'model' })]);
		});
	});

	describe('multi-line string handling', () => {
		test('should render multi-line string value as textarea', async () => {
			const multiLineValue = 'line1\nline2\nline3';
			const { container } = renderComponent({
				props: {
					path: 'description',
					parameter: createTestNodeProperties({
						displayName: 'Description',
						name: 'description',
						type: 'string',
					}),
					modelValue: multiLineValue,
					expressionEvaluated: undefined,
				},
			});

			await nextTick();
			const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
			await waitFor(() => {
				expect(textarea.value).toBe(multiLineValue);
			});
		});

		test('should preserve newlines in multi-row textarea', async () => {
			const multiLineValue = 'line1\nline2\nline3';
			const { container } = renderComponent({
				props: {
					path: 'description',
					parameter: createTestNodeProperties({
						displayName: 'Description',
						name: 'description',
						type: 'string',
						typeOptions: { rows: 5 },
					}),
					modelValue: multiLineValue,
					expressionEvaluated: undefined,
				},
			});

			await nextTick();
			const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
			expect(textarea.value).toBe(multiLineValue);
		});

		test('should keep pipe characters as-is in single-line input', async () => {
			const { container } = renderComponent({
				props: {
					path: 'pattern',
					parameter: createTestNodeProperties({
						displayName: 'Pattern',
						name: 'pattern',
						type: 'string',
					}),
					modelValue: 'foo|bar',
					expressionEvaluated: undefined,
				},
			});

			await nextTick();
			const input = container.querySelector('input') as HTMLInputElement;
			await waitFor(() => {
				expect(input.value).toBe('foo|bar');
			});
		});

		test('should render string with consecutive newlines as textarea', async () => {
			const { container } = renderComponent({
				props: {
					path: 'test',
					parameter: createTestNodeProperties({
						displayName: 'Test',
						name: 'test',
						type: 'string',
					}),
					modelValue: 'a\n\n\nb',
					expressionEvaluated: undefined,
				},
			});

			await nextTick();
			const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
			await waitFor(() => {
				expect(textarea.value).toBe('a\n\n\nb');
			});
		});
	});

	describe('multi-line masked (password) fields', () => {
		test('renders a masked textarea (not a single-line password input) for a multi-line secret', async () => {
			const { container } = renderComponent({
				props: {
					path: 'privateKey',
					parameter: createTestNodeProperties({
						displayName: 'Private Key',
						name: 'privateKey',
						type: 'string',
						typeOptions: { rows: 4, password: true },
					}),
					modelValue: '',
				},
			});

			await nextTick();
			// A single-line <input type="password"> strips newlines and corrupts keys.
			expect(container.querySelector('input[type="password"]')).not.toBeInTheDocument();
			expect(container.querySelector('textarea')).toBeInTheDocument();
			// Kept out of PostHog capture even in a node (non-credential) context.
			expect(container.querySelector('.ph-no-capture')).toBeInTheDocument();
		});

		test('still renders a single-line password input for a single-line secret', async () => {
			const { container } = renderComponent({
				props: {
					path: 'passphrase',
					parameter: createTestNodeProperties({
						displayName: 'Passphrase',
						name: 'passphrase',
						type: 'string',
						typeOptions: { password: true },
					}),
					modelValue: '',
				},
			});

			await nextTick();
			expect(container.querySelector('input[type="password"]')).toBeInTheDocument();
			expect(container.querySelector('textarea')).not.toBeInTheDocument();
		});
	});

	describe('sqlEditor sizing (ADO-5553)', () => {
		// Converts a CSS length ('40vh' | '53.3em' | '120px') to pixels using the
		// current jsdom viewport, so a min-height in `em` can be compared against a
		// max-height in `vh`.
		function toPx(value: string): number {
			const match = value.trim().match(/([\d.]+)\s*(vh|rem|em|px)/);
			if (!match) throw new Error(`Unable to parse CSS length: "${value}"`);
			const amount = Number.parseFloat(match[1]);
			switch (match[2]) {
				case 'vh':
					return (amount / 100) * window.innerHeight;
				case 'em':
				case 'rem':
					return amount * 16;
				default:
					return amount;
			}
		}

		function getScrollerHeights() {
			const css = Array.from(document.querySelectorAll('style'))
				.map((style) => style.textContent ?? '')
				.join('\n');
			const rule = [...css.matchAll(/([^{}]*)\{([^}]*)\}/g)].find(
				(match) =>
					match[1].includes('cm-scroller') &&
					/max-height/.test(match[2]) &&
					/min-height/.test(match[2]),
			);
			if (!rule) throw new Error('Could not find the .cm-scroller sizing rule');
			const body = rule[2];
			const maxHeight = body.match(/max-height:\s*([^;]+);/)?.[1] ?? '';
			const minHeight = body.match(/min-height:\s*([^;]+);/)?.[1] ?? '';
			return { minHeight, maxHeight };
		}

		// Happy path: a short query fits comfortably, proving the harness reads the
		// scroller sizing correctly and the assertion passes when sizing is sane.
		it('keeps the editor min-height within its max-height for a short query', async () => {
			const { container } = renderComponent({
				props: {
					path: 'sqlQuery',
					parameter: createTestNodeProperties({
						displayName: 'SQL Query',
						name: 'sqlQuery',
						type: 'string',
						noDataExpression: true,
						typeOptions: { editor: 'sqlEditor' },
					}),
					modelValue: 'SELECT * FROM dataset.table LIMIT 100',
					expressionEvaluated: undefined,
				},
			});

			await waitFor(() => expect(container.querySelector('.cm-scroller')).toBeInTheDocument());

			const { minHeight, maxHeight } = getScrollerHeights();
			expect(toPx(minHeight)).toBeLessThanOrEqual(toPx(maxHeight));
		});

		// The BigQuery "SQL Query" field is a `sqlEditor` string parameter with no
		// `rows` typeOption, so the editor height auto-follows the number of lines
		// in the query. A long query must still fit within the NDV: the editor's
		// min-height must never exceed its max-height, otherwise its bottom is
		// pushed past the NDV boundary and becomes unreachable even by scrolling.
		it('keeps the editor min-height within its max-height for a long query', async () => {
			const longQuery = Array.from(
				{ length: 40 },
				(_, i) => `SELECT col_${i} FROM dataset.table_${i}`,
			).join('\n');

			const { container } = renderComponent({
				props: {
					path: 'sqlQuery',
					parameter: createTestNodeProperties({
						displayName: 'SQL Query',
						name: 'sqlQuery',
						type: 'string',
						noDataExpression: true,
						typeOptions: { editor: 'sqlEditor' },
					}),
					modelValue: longQuery,
					expressionEvaluated: undefined,
				},
			});

			await waitFor(() => expect(container.querySelector('.cm-scroller')).toBeInTheDocument());

			const { minHeight, maxHeight } = getScrollerHeights();
			expect(toPx(minHeight)).toBeLessThanOrEqual(toPx(maxHeight));
		});
	});

	describe('JSON Password Field Validation', () => {
		const jsonPasswordParameter = createTestNodeProperties({
			displayName: 'Service Account Key',
			name: 'serviceAccountKey',
			type: 'json',
			default: '',
			required: true,
			typeOptions: {
				password: true,
			},
			noDataExpression: true,
		});

		it('renders as a password input', async () => {
			const { container } = renderComponent({
				props: {
					path: 'serviceAccountKey',
					parameter: jsonPasswordParameter,
					modelValue: '',
				},
			});

			await nextTick();
			const input = container.querySelector('input[type="password"]');
			expect(input).toBeInTheDocument();
		});

		it('shows validation error for invalid JSON input', async () => {
			const { container, queryByTestId } = renderComponent({
				props: {
					path: 'serviceAccountKey',
					parameter: jsonPasswordParameter,
					modelValue: '',
				},
			});

			await nextTick();
			const input = container.querySelector('input') as HTMLInputElement;
			await fireEvent.update(input, '{invalid');

			expect(queryByTestId('parameter-issues')).toBeInTheDocument();
		});

		it('does not show validation error for valid JSON input', async () => {
			const { container, queryByTestId } = renderComponent({
				props: {
					path: 'serviceAccountKey',
					parameter: jsonPasswordParameter,
					modelValue: '',
				},
			});

			await nextTick();
			const input = container.querySelector('input') as HTMLInputElement;
			await fireEvent.update(input, '{"type": "service_account"}');

			expect(queryByTestId('parameter-issues')).not.toBeInTheDocument();
		});

		it('does not show validation error for empty input', async () => {
			const { container, queryByTestId } = renderComponent({
				props: {
					path: 'serviceAccountKey',
					parameter: jsonPasswordParameter,
					modelValue: '',
				},
			});

			await nextTick();
			const input = container.querySelector('input') as HTMLInputElement;
			await fireEvent.update(input, '');

			expect(queryByTestId('parameter-issues')).not.toBeInTheDocument();
		});

		it('clears validation error when invalid JSON is corrected', async () => {
			const { container, queryByTestId } = renderComponent({
				props: {
					path: 'serviceAccountKey',
					parameter: jsonPasswordParameter,
					modelValue: '',
				},
			});

			await nextTick();
			const input = container.querySelector('input') as HTMLInputElement;

			await fireEvent.update(input, '{invalid');
			expect(queryByTestId('parameter-issues')).toBeInTheDocument();

			await fireEvent.update(input, '{"valid": true}');
			expect(queryByTestId('parameter-issues')).not.toBeInTheDocument();
		});
	});

	describe('credentialSelected', () => {
		const credentialUpdate: INodeUpdatePropertiesInformation = {
			name: 'HTTP Tool',
			properties: {
				credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Darwin Webhook Auth' } },
			},
		};

		it('invokes ToolConfigCredentialSelectedKey when CredentialsSelect emits credentialSelected', async () => {
			const onToolConfigCredentialSelected = vi.fn();
			const updateNodeProperties = vi.fn();

			const CredentialsSelectStub = defineComponent({
				emits: ['credentialSelected'],
				setup(_, { emit }) {
					return {
						emitCredentialSelected: () => emit('credentialSelected', credentialUpdate),
					};
				},
				template:
					'<button data-test-id="emit-credential-selected" @click="emitCredentialSelected" />',
			});

			const { getByTestId } = renderComponent({
				props: {
					path: 'parameters.genericAuthType',
					parameter: createTestNodeProperties({
						displayName: 'Generic Auth Type',
						name: 'genericAuthType',
						type: 'credentialsSelect',
					}),
					modelValue: 'httpHeaderAuth',
				},
				global: {
					provide: {
						[ToolConfigCredentialSelectedKey as symbol]: onToolConfigCredentialSelected,
						[WorkflowDocumentStoreKey as symbol]: shallowRef({
							updateNodeProperties,
							getNodeByName: vi.fn().mockReturnValue(null),
						}),
					},
					stubs: {
						CredentialsSelect: CredentialsSelectStub,
					},
				},
			});

			await fireEvent.click(getByTestId('emit-credential-selected'));

			expect(updateNodeProperties).toHaveBeenCalledWith(credentialUpdate);
			expect(onToolConfigCredentialSelected).toHaveBeenCalledWith(credentialUpdate);
		});
	});

	describe('module-contributed parameter inputs', () => {
		// The whole contract, spelled out because a `.ts` file has no SFC compiler.
		// A module writes `defineProps<ParameterInputProps>()` in `<script setup>`
		// and gets the same runtime props generated for it.
		const contractProps = {
			parameter: { type: Object as PropType<INodeProperties>, required: true as const },
			modelValue: {
				type: null as unknown as PropType<NodeParameterValueType>,
				required: true as const,
			},
			path: { type: String, required: true as const },
			node: { type: Object as PropType<INode>, required: false as const },
			displayTitle: { type: String, required: true as const },
			isReadOnly: { type: Boolean, required: true as const },
			isValueExpression: { type: Boolean, required: true as const },
			expressionDisplayValue: { type: String, required: true as const },
			expressionComputedValue: {
				type: null as unknown as PropType<unknown>,
				required: true as const,
			},
			dependentParametersValues: {
				type: String as unknown as PropType<string | null>,
				required: false as const,
			},
			parameterIssues: { type: Array as PropType<string[]>, required: true as const },
			droppable: { type: Boolean, required: true as const },
			eventBus: { type: Object as PropType<EventBus>, required: false as const },
		};

		const ContributedInput = defineComponent({
			props: contractProps,
			emits: ['update:modelValue'],
			setup:
				(props, { emit }) =>
				() =>
					h(
						'button',
						{
							'data-test-id': 'contributed-input',
							onClick: () => emit('update:modelValue', 'from-module'),
						},
						String(props.modelValue),
					),
		});

		const stringParameter = {
			displayName: 'Custom',
			name: 'custom',
			type: 'string' as const,
			default: '',
		};

		afterEach(() => {
			parameterInputRegistry.clear();
		});

		test('should render the built-in input when no module claims the type', () => {
			const { container, queryByTestId } = renderComponent({
				props: { path: 'custom', parameter: stringParameter, modelValue: 'built-in' },
			});

			expect(queryByTestId('contributed-input')).not.toBeInTheDocument();
			expect(container.querySelector('input')).toBeInTheDocument();
		});

		test('should render a contributed input for the claimed type', async () => {
			parameterInputRegistry.register({ type: 'string', component: ContributedInput });

			const { getByTestId } = renderComponent({
				props: { path: 'custom', parameter: stringParameter, modelValue: 'from-shell' },
			});
			await nextTick();

			expect(getByTestId('contributed-input')).toHaveTextContent('from-shell');
		});

		test('should emit the parameter update a contributed input sends', async () => {
			parameterInputRegistry.register({ type: 'string', component: ContributedInput });

			const { getByTestId, emitted } = renderComponent({
				props: { path: 'custom', parameter: stringParameter, modelValue: '' },
			});
			await nextTick();

			await fireEvent.click(getByTestId('contributed-input'));
			await waitFor(() => expect(emitted().update).toBeTruthy());

			expect(emitted().update[0]).toEqual([
				expect.objectContaining({ name: 'custom', value: 'from-module' }),
			]);
		});

		test('should leave another type on its built-in branch', async () => {
			parameterInputRegistry.register({ type: 'string', component: ContributedInput });

			const { container, queryByTestId } = renderComponent({
				props: {
					path: 'count',
					parameter: { displayName: 'Count', name: 'count', type: 'number', default: 0 },
					modelValue: 3,
				},
			});
			await nextTick();

			expect(queryByTestId('contributed-input')).not.toBeInTheDocument();
			expect(container.querySelector('input')).toBeInTheDocument();
		});

		test('should yield to the expression editor when the input does not own expression rendering', async () => {
			parameterInputRegistry.register({ type: 'string', component: ContributedInput });

			const { queryByTestId } = renderComponent({
				props: {
					path: 'custom',
					parameter: stringParameter,
					modelValue: '={{ $json.value }}',
				},
			});
			await nextTick();

			expect(queryByTestId('contributed-input')).not.toBeInTheDocument();
		});

		test('should keep an expression value when the input owns expression rendering', async () => {
			parameterInputRegistry.register({
				type: 'string',
				component: ContributedInput,
				capabilities: { ownsExpressionRendering: true },
			});

			const { getByTestId } = renderComponent({
				props: {
					path: 'custom',
					parameter: stringParameter,
					modelValue: '={{ $json.value }}',
				},
			});
			await nextTick();

			expect(getByTestId('contributed-input')).toBeInTheDocument();
		});
	});

	describe('invalid parameter options reporting', () => {
		test('should report only safe node metadata and parameter name without node payload or options', async () => {
			mockNdvState.activeNode = {
				id: 'node-1',
				name: 'Customer Secret Node',
				parameters: { apiKey: 'sk-secret-value', email: 'jane@example.com' },
				position: [0, 0],
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.2,
			};

			const { rerender } = renderComponent({
				props: {
					path: 'operation',
					parameter: {
						displayName: 'Operation',
						name: 'operation',
						type: 'options',
						default: 'get',
						options: [{ name: 'Get', value: 'get' }],
					},
					modelValue: 'get',
				},
			});

			await rerender({
				parameter: {
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					default: 'get',
					options: [{ name: 'Broken', value: undefined as unknown as string }],
				},
			});
			await nextTick();

			expect(captureMessage).toHaveBeenCalledWith('Invalid parameter options', {
				level: 'error',
				extra: {
					nodeType: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					parameter: 'operation',
				},
			});
		});
	});
});
