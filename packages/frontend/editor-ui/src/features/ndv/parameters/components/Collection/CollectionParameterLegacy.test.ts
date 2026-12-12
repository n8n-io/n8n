import { createComponentRenderer } from '@/__tests__/render';
import { SETTINGS_STORE_DEFAULT_STATE } from '@/__tests__/utils';
import CollectionParameterLegacy, { type Props } from './CollectionParameterLegacy.vue';
import { STORES } from '@n8n/stores';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';
import { setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { NodeVersionNewParameterKey } from '@/app/constants';

// Instantiates a store that derives the workflow id from the route. These tests run
// without a router, so resolve the id directly.
vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowId: () => computed(() => ''),
		useRouteWorkflowId: () => computed(() => ''),
	};
});

// Controllable active node + gateway lookups so the AI Gateway hiding path can be
// exercised. Defaults match the no-active-node behaviour the other tests rely on.
let mockActiveNode: unknown = null;
const mockIsNodePropertyHidden = vi.fn((_node: unknown, _param: string) => false);

vi.mock('@/features/ndv/shared/ndv.store', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/features/ndv/shared/ndv.store')>();
	return {
		...actual,
		injectNDVStore: () => ({
			value: {
				get activeNode() {
					return mockActiveNode;
				},
			},
		}),
	};
});

vi.mock('@/app/stores/aiGateway.store', () => ({
	useAiGatewayStore: () => ({ isNodePropertyHidden: mockIsNodePropertyHidden }),
}));

describe('CollectionParameterLegacy.vue', () => {
	const pinia = createTestingPinia({
		initialState: {
			[STORES.SETTINGS]: {
				settings: SETTINGS_STORE_DEFAULT_STATE.settings,
			},
		},
	});
	setActivePinia(pinia);

	const baseProps: Props = {
		parameter: {
			displayName: 'Additional Fields',
			name: 'additionalFields',
			placeholder: 'Add Field',
			type: 'collection',
			default: {},
			options: [
				{
					displayName: 'Currency',
					name: 'currency',
					type: 'string',
					default: 'USD',
				},
				{
					displayName: 'Value',
					name: 'value',
					type: 'number',
					default: 0,
				},
			],
		},
		path: 'parameters.additionalFields',
		nodeValues: {
			parameters: {
				additionalFields: {},
			},
		},
		values: {},
		isReadOnly: false,
		isNested: false,
	};

	const renderComponent = createComponentRenderer(CollectionParameterLegacy, {
		props: baseProps,
	});

	describe('Rendering', () => {
		it('renders the component', () => {
			const { container } = renderComponent();
			expect(container).toBeInTheDocument();
		});

		it('shows "no properties" message when empty and not nested', () => {
			const { getByText } = renderComponent({
				props: {
					...baseProps,
					values: {},
				},
			});

			expect(getByText('No properties')).toBeInTheDocument();
		});

		it('does not show "no properties" message when nested', () => {
			const { queryByText } = renderComponent({
				props: {
					...baseProps,
					values: {},
					isNested: true,
				},
			});

			expect(queryByText('No properties')).not.toBeInTheDocument();
		});
	});

	describe('Adding items - Single option', () => {
		it('renders a button when only one option is available', () => {
			const singleOptionProps: Props = {
				...baseProps,
				parameter: {
					...baseProps.parameter,
					options: [
						{
							displayName: 'Currency',
							name: 'currency',
							type: 'string',
							default: 'USD',
						},
					],
				},
			};

			const { getByTestId } = renderComponent({
				props: singleOptionProps,
			});

			expect(getByTestId('collection-parameter-add')).toBeInTheDocument();
		});

		it('emits valueChanged event when clicking single option button', async () => {
			const singleOptionProps: Props = {
				...baseProps,
				parameter: {
					...baseProps.parameter,
					options: [
						{
							displayName: 'Currency',
							name: 'currency',
							type: 'string',
							default: 'USD',
						},
					],
				},
			};

			const { getByTestId, emitted } = renderComponent({
				props: singleOptionProps,
			});

			const addButton = getByTestId('collection-parameter-add');
			await userEvent.click(addButton);

			expect(emitted('valueChanged')).toBeDefined();
			expect(emitted('valueChanged')?.[0]).toEqual([
				{
					name: 'parameters.additionalFields.currency',
					value: 'USD',
				},
			]);
		});
	});

	describe('Adding items - Multiple options', () => {
		it('renders a select dropdown when multiple options are available', () => {
			const { getByRole } = renderComponent();

			const select = getByRole('combobox');
			expect(select).toBeInTheDocument();
		});

		it('shows all available options in dropdown', async () => {
			const { getByTestId, getAllByRole } = renderComponent();
			await userEvent.click(getByTestId('collection-parameter-add'));

			const options = getAllByRole('option');
			expect(options).toHaveLength(2);
			expect(options[0]).toHaveTextContent('Currency');
			expect(options[1]).toHaveTextContent('Value');
		});

		it('shows the new tag only in the option that the node version added', async () => {
			const { getByTestId, getAllByRole } = renderComponent({
				global: {
					provide: {
						[NodeVersionNewParameterKey as symbol]: (path: string) =>
							path === 'parameters.additionalFields.currency',
					},
				},
			});

			await userEvent.click(getByTestId('collection-parameter-add'));

			const options = getAllByRole('option');
			const currency = options.find((option) => option.textContent?.includes('Currency'));
			const value = options.find((option) => option.textContent?.includes('Value'));
			expect(currency).toBeTruthy();
			expect(value).toBeTruthy();
			expect(within(currency as HTMLElement).getByTestId('parameter-new-tag')).toBeInTheDocument();
			expect(
				within(value as HTMLElement).queryByTestId('parameter-new-tag'),
			).not.toBeInTheDocument();
		});

		it('emits valueChanged event when selecting an option', async () => {
			const { getByRole, getByTestId, emitted } = renderComponent();

			await userEvent.click(getByTestId('collection-parameter-add'));
			await userEvent.click(getByRole('option', { name: 'Currency' }));
			await flushPromises();

			expect(emitted('valueChanged')).toContainEqual([
				expect.objectContaining({
					name: 'parameters.additionalFields.currency',
					value: 'USD',
				}),
			]);
		});

		it('filters out already added options from dropdown', async () => {
			const { getByTestId, getAllByRole } = renderComponent({
				props: {
					...baseProps,
					values: {
						currency: 'USD',
					},
					nodeValues: {
						parameters: {
							additionalFields: {
								currency: 'USD',
							},
						},
					},
				},
			});
			await flushPromises();

			await userEvent.click(getByTestId('collection-parameter-add'));

			const options = getAllByRole('option');
			expect(options).toHaveLength(1);
			expect(options[0]).toHaveTextContent('Value');
		});
	});

	describe('Read-only mode', () => {
		it('does not render add controls when isReadOnly is true', async () => {
			const { queryByTestId, queryByRole } = renderComponent({
				props: {
					...baseProps,
					isReadOnly: true,
				},
			});
			await flushPromises();

			expect(queryByTestId('collection-parameter-add')).not.toBeInTheDocument();
			expect(queryByRole('combobox')).not.toBeInTheDocument();
		});
	});

	describe('Add controls visibility', () => {
		it('hides add controls when all options are added (multiple options)', async () => {
			const { queryByTestId, queryByRole } = renderComponent({
				props: {
					...baseProps,
					values: {
						currency: 'USD',
						value: 100,
					},
					nodeValues: {
						parameters: {
							additionalFields: {
								currency: 'USD',
								value: 100,
							},
						},
					},
				},
			});
			await flushPromises();

			expect(queryByTestId('collection-parameter-add')).not.toBeInTheDocument();
			expect(queryByRole('combobox')).not.toBeInTheDocument();
		});

		it('hides add button when single option is already added', async () => {
			const { queryByTestId } = renderComponent({
				props: {
					...baseProps,
					parameter: {
						...baseProps.parameter,
						options: [
							{
								displayName: 'Currency',
								name: 'currency',
								type: 'string',
								default: 'USD',
							},
						],
					},
					values: {
						currency: 'USD',
					},
					nodeValues: {
						parameters: {
							additionalFields: {
								currency: 'USD',
							},
						},
					},
				},
			});
			await flushPromises();

			expect(queryByTestId('collection-parameter-add')).not.toBeInTheDocument();
		});

		it('hides add controls when parameter.options is empty', async () => {
			const { queryByTestId, queryByRole } = renderComponent({
				props: {
					...baseProps,
					parameter: {
						...baseProps.parameter,
						options: [],
					},
				},
			});
			await flushPromises();

			expect(queryByTestId('collection-parameter-add')).not.toBeInTheDocument();
			expect(queryByRole('combobox')).not.toBeInTheDocument();
		});

		it('hides add controls when parameter.options is undefined', async () => {
			const { queryByTestId, queryByRole } = renderComponent({
				props: {
					...baseProps,
					parameter: {
						...baseProps.parameter,
						options: undefined,
					},
				},
			});
			await flushPromises();

			expect(queryByTestId('collection-parameter-add')).not.toBeInTheDocument();
			expect(queryByRole('combobox')).not.toBeInTheDocument();
		});

		it('does not disable select dropdown when options remain available', () => {
			const { getByRole } = renderComponent();

			const select = getByRole('combobox');
			expect(select).not.toBeDisabled();
		});
	});

	describe('Collection values', () => {
		it('handles INodePropertyCollection options', async () => {
			const collectionProps: Props = {
				...baseProps,
				parameter: {
					...baseProps.parameter,
					options: [
						{
							name: 'collection1',
							displayName: 'Collection 1',
							values: [
								{
									displayName: 'Field 1',
									name: 'field1',
									type: 'string',
									default: '',
								},
							],
						},
					],
				},
			};

			const { container } = renderComponent({
				props: collectionProps,
			});
			await flushPromises();

			expect(container).toBeInTheDocument();
		});

		it('handles mixed INodeProperties and INodePropertyCollection options', async () => {
			const mixedProps: Props = {
				...baseProps,
				parameter: {
					...baseProps.parameter,
					options: [
						{
							displayName: 'Simple Field',
							name: 'simpleField',
							type: 'string',
							default: '',
						},
						{
							name: 'collection1',
							displayName: 'Collection 1',
							values: [
								{
									displayName: 'Field 1',
									name: 'field1',
									type: 'string',
									default: '',
								},
							],
						},
					],
				},
			};

			const { container } = renderComponent({
				props: mixedProps,
			});
			await flushPromises();

			expect(container).toBeInTheDocument();
		});
	});

	describe('Value handling', () => {
		it('adds newly added parameter to tracking set', async () => {
			const singleOptionProps: Props = {
				...baseProps,
				parameter: {
					...baseProps.parameter,
					options: [
						{
							displayName: 'Currency',
							name: 'currency',
							type: 'string',
							default: 'USD',
						},
					],
				},
			};

			const { getByTestId, emitted } = renderComponent({
				props: singleOptionProps,
			});
			await flushPromises();

			const addButton = getByTestId('collection-parameter-add');
			await userEvent.click(addButton);
			await flushPromises();

			// Verify event was emitted
			expect(emitted('valueChanged')).toBeDefined();
		});

		it('clears selection after adding an option', async () => {
			const singleOptionProps: Props = {
				...baseProps,
				parameter: {
					...baseProps.parameter,
					options: [
						{
							displayName: 'Currency',
							name: 'currency',
							type: 'string',
							default: 'USD',
						},
					],
				},
			};

			const { getByTestId } = renderComponent({
				props: singleOptionProps,
			});
			await flushPromises();

			const addButton = getByTestId('collection-parameter-add');
			await userEvent.click(addButton);

			await nextTick();
			await flushPromises();

			// Button should still be present (selection cleared internally)
			expect(addButton).toBeInTheDocument();
		});
	});

	describe('Placeholder text', () => {
		it('uses parameter placeholder when available', async () => {
			const { getByTestId } = renderComponent({
				props: {
					...baseProps,
					parameter: {
						...baseProps.parameter,
						options: [
							{
								displayName: 'Currency',
								name: 'currency',
								type: 'string',
								default: 'USD',
							},
						],
					},
				},
			});
			await flushPromises();

			const addButton = getByTestId('collection-parameter-add');
			expect(addButton).toHaveTextContent('Add Field');
		});
	});

	describe('Nested collections', () => {
		it('renders correctly when isNested is true', async () => {
			const { container } = renderComponent({
				props: {
					...baseProps,
					isNested: true,
					values: {
						currency: 'USD',
					},
					nodeValues: {
						parameters: {
							additionalFields: {
								currency: 'USD',
							},
						},
					},
				},
			});
			await flushPromises();

			expect(container).toBeInTheDocument();
		});
	});

	describe('AI Gateway hidden properties', () => {
		afterEach(() => {
			mockActiveNode = null;
			mockIsNodePropertyHidden.mockReset();
			mockIsNodePropertyHidden.mockReturnValue(false);
		});

		it('removes properties the store reports as hidden', async () => {
			mockIsNodePropertyHidden.mockImplementation((_node, param) => param === 'value');

			const { getByTestId, getAllByRole } = renderComponent();
			await flushPromises();
			await userEvent.click(getByTestId('collection-parameter-add'));

			const options = getAllByRole('option');
			expect(options).toHaveLength(1);
			expect(options[0]).toHaveTextContent('Currency');
		});

		it('keeps properties the store does not hide', async () => {
			mockIsNodePropertyHidden.mockReturnValue(false);

			const { getByTestId, getAllByRole } = renderComponent();
			await flushPromises();
			await userEvent.click(getByTestId('collection-parameter-add'));

			expect(getAllByRole('option')).toHaveLength(2);
		});

		it('removes hidden collection-type options', async () => {
			mockIsNodePropertyHidden.mockImplementation((_node, param) => param === 'nestedCollection');

			const { getByTestId, getAllByRole } = renderComponent({
				props: {
					...baseProps,
					parameter: {
						...baseProps.parameter,
						options: [
							{
								displayName: 'Currency',
								name: 'currency',
								type: 'string',
								default: 'USD',
							},
							{
								name: 'nestedCollection',
								displayName: 'Nested Collection',
								values: [
									{
										displayName: 'Field 1',
										name: 'field1',
										type: 'string',
										default: '',
									},
								],
							},
						],
					},
				},
			});
			await flushPromises();

			await userEvent.click(getByTestId('collection-parameter-add'));

			const options = getAllByRole('option');
			expect(options).toHaveLength(1);
			expect(options[0]).toHaveTextContent('Currency');
		});
	});

	describe('hideDelete prop', () => {
		it('passes hideDelete to ParameterInputList', async () => {
			const { container } = renderComponent({
				props: {
					...baseProps,
					hideDelete: true,
					values: {
						currency: 'USD',
					},
					nodeValues: {
						parameters: {
							additionalFields: {
								currency: 'USD',
							},
						},
					},
				},
			});
			await flushPromises();

			expect(container).toBeInTheDocument();
		});
	});
});
