import type { INodeListSearchResult, INodeParameterResourceLocator } from 'n8n-workflow';
import { createComponentRenderer } from '@/__tests__/render';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useDataTableStore } from '@/features/core/dataTable/dataTable.store';
import type { DataTable } from '@/features/core/dataTable/dataTable.types';
import { ExpressionLocalResolveContextSymbol } from '@/app/constants';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { useWorkflowHelpers } from '@/app/composables/useWorkflowHelpers';
import ResourceLocator from './ResourceLocator.vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import { computed, shallowRef } from 'vue';
import { mockedStore } from '@/__tests__/utils';
import { vi } from 'vitest';
import {
	TEST_MODEL_VALUE,
	TEST_NODE_MULTI_MODE,
	TEST_NODE_SINGLE_MODE,
	TEST_NODE_NO_CREDENTIALS,
	TEST_NODE_URL_REDIRECT,
	TEST_PARAMETER_ADD_RESOURCE,
	TEST_PARAMETER_MULTI_MODE,
	TEST_PARAMETER_SINGLE_MODE,
	TEST_PARAMETER_SKIP_CREDENTIALS_CHECK,
	TEST_PARAMETER_URL_REDIRECT,
	TEST_PARAMETER_URL_TEMPLATE,
	TEST_NODE_URL_TEMPLATE,
} from './ResourceLocator.test.constants';

vi.mock('vue-router', async () => {
	const actual = await vi.importActual('vue-router');
	const params = {};
	const location = {};
	return {
		...actual,
		useRouter: () => ({
			push: vi.fn(),
			resolve: vi.fn(({ params }: { params: { projectId: string; id: string } }) => ({
				href: `/projects/${params.projectId}/datatables/${params.id}`,
			})),
		}),
		useRoute: () => ({
			params,
			location,
		}),
	};
});
vi.mock('@/app/composables/useWorkflowHelpers', () => {
	return {
		useWorkflowHelpers: vi.fn(() => ({
			resolveExpression: vi.fn().mockImplementation((val) => val),
			resolveRequiredParameters: vi.fn().mockImplementation((_, params) => params),
		})),
	};
});
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: vi.fn() }),
}));

// Mock window.open
vi.spyOn(window, 'open').mockImplementation(() => null);

let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;

const renderComponent = createComponentRenderer(ResourceLocator, {
	props: {
		modelValue: TEST_MODEL_VALUE,
		parameter: TEST_PARAMETER_MULTI_MODE,
		path: `parameters.${TEST_PARAMETER_MULTI_MODE.name}`,
		node: TEST_NODE_MULTI_MODE,
		displayTitle: 'Test Resource Locator',
		expressionComputedValue: '',
		isValueExpression: false,
	},
	global: {
		stubs: {
			ResourceLocatorDropdown: false,
			ExpressionParameterInput: true,
			ParameterIssues: true,
			N8nCallout: true,
			FromAiOverrideField: true,
			FromAiOverrideButton: true,
			ParameterOverrideSelectableList: true,
		},
	},
});

describe('ResourceLocator', () => {
	beforeEach(() => {
		createTestingPinia();
		nodeTypesStore = mockedStore(useNodeTypesStore);
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue({ displayName: 'Test Node' });
		projectsStore = mockedStore(useProjectsStore);
		projectsStore.currentProjectId = 'test-project-123';
	});
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('renders multi-mode correctly', async () => {
		const { getByTestId } = renderComponent();
		expect(getByTestId(`resource-locator-${TEST_PARAMETER_MULTI_MODE.name}`)).toBeInTheDocument();
		// Should render mode selector with all available modes
		expect(getByTestId('rlc-mode-selector')).toBeInTheDocument();
		await userEvent.click(getByTestId('rlc-mode-selector'));
		TEST_PARAMETER_MULTI_MODE.modes?.forEach((mode) => {
			expect(screen.getByTestId(`mode-${mode.name}`)).toBeInTheDocument();
		});
	});

	it('renders single mode correctly', async () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				modelValue: TEST_MODEL_VALUE,
				parameter: TEST_PARAMETER_SINGLE_MODE,
				path: `parameters.${TEST_PARAMETER_SINGLE_MODE.name}`,
				node: TEST_NODE_SINGLE_MODE,
				displayTitle: 'Test Resource Locator',
				expressionComputedValue: '',
			},
		});
		expect(getByTestId(`resource-locator-${TEST_PARAMETER_SINGLE_MODE.name}`)).toBeInTheDocument();
		// Should not render mode selector
		expect(queryByTestId('rlc-mode-selector')).not.toBeInTheDocument();
	});

	it('renders fetched resources correctly', async () => {
		const TEST_ITEMS = [
			{ name: 'Test Resource', value: 'test-resource', url: 'https://test.com/test-resource' },
			{
				name: 'Test Resource 2',
				value: 'test-resource-2',
				url: 'https://test.com/test-resource-2',
			},
		];
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: TEST_ITEMS,
			paginationToken: undefined,
		});
		const { getByTestId, getByText, getAllByTestId } = renderComponent();

		expect(getByTestId(`resource-locator-${TEST_PARAMETER_MULTI_MODE.name}`)).toBeInTheDocument();
		// Focus on the input to fetch resources (the dropdown opens on focus)
		const input = getByTestId('rlc-input');
		await fireEvent.focus(input);
		// Wait for the resources to be fetched
		await waitFor(() => {
			expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalled();
		});
		// Expect the items to be rendered, including the cached value from
		// TEST_MODEL_VALUE
		expect(getAllByTestId('rlc-item')).toHaveLength(TEST_ITEMS.length + 1);
		// We should be getting one item for each result
		TEST_ITEMS.forEach((item) => {
			expect(getByText(item.name)).toBeInTheDocument();
		});
	});

	it('reopens a non-searchable list after Escape closes it', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Choice', value: 'choice' }],
		});
		const view = renderComponent({
			props: {
				parameter: {
					...TEST_PARAMETER_MULTI_MODE,
					modes: TEST_PARAMETER_MULTI_MODE.modes?.map((mode) => ({
						...mode,
						typeOptions: { ...mode.typeOptions, searchable: false },
					})),
				},
			},
		});
		const input = view.getByTestId('rlc-input');
		await userEvent.click(input);
		expect(await view.findByText('Choice')).toBeVisible();
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(input).not.toHaveFocus());
		expect(view.queryByText('Choice')).toBeNull();
		await userEvent.click(input);
		expect(await view.findByText('Choice')).toBeVisible();
	});

	it('toggles the list from the chevron and leaves outside dismissal available', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Chevron choice', value: 'choice' }],
		});

		const view = renderComponent();
		const trigger = view.getByRole('button', { name: 'Show options' });
		const icon = trigger.querySelector('svg');
		if (!icon) throw new Error('Chevron icon was not rendered');

		const closedIconClasses = icon.getAttribute('class');

		// Click the nested SVG to exercise the click-outside exclusion.
		await userEvent.click(icon);

		expect(trigger).toHaveAttribute('aria-expanded', 'true');
		expect(trigger.querySelector('svg')).toBe(icon);
		expect(icon.getAttribute('class')).not.toBe(closedIconClasses);
		expect(await view.findByText('Chevron choice')).toBeVisible();

		// A second chevron click closes the list.
		const expandedIcon = trigger.querySelector('svg');
		if (!expandedIcon) throw new Error('Chevron icon was not rendered');
		await userEvent.click(expandedIcon);

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
		expect(trigger.querySelector('svg')).toBe(icon);
		expect(icon.getAttribute('class')).toBe(closedIconClasses);

		// Reopen before checking dismissal from outside the control.
		const closedIcon = trigger.querySelector('svg');
		if (!closedIcon) throw new Error('Chevron icon was not rendered');
		await userEvent.click(closedIcon);

		expect(trigger).toHaveAttribute('aria-expanded', 'true');
		expect(await view.findByText('Chevron choice')).toBeVisible();

		await userEvent.click(document.body);

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
	});

	it.each(['{Enter}', ' '])('opens the chevron with keyboard input %s', async (key) => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({ results: [] });
		const view = renderComponent();
		const trigger = view.getByRole('button', { name: 'Show options' });

		trigger.focus();
		await userEvent.keyboard(key);

		expect(trigger).toHaveAttribute('aria-expanded', 'true');

		// Searchable lists move focus to the search field when they open.
		trigger.focus();
		await userEvent.keyboard(' ');

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
	});

	it('keeps a non-searchable list open from its keyboard trigger and closes when focus leaves', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Keyboard choice', value: 'choice' }],
		});

		const view = renderComponent({
			props: {
				parameter: {
					...TEST_PARAMETER_MULTI_MODE,
					modes: TEST_PARAMETER_MULTI_MODE.modes?.map((mode) => ({
						...mode,
						typeOptions: { ...mode.typeOptions, searchable: false },
					})),
				},
			},
		});

		const trigger = view.getByRole('button', { name: 'Show options' });
		trigger.focus();
		await userEvent.keyboard('{Enter}');

		expect(trigger).toHaveFocus();
		expect(trigger).toHaveAttribute('aria-expanded', 'true');
		expect(await view.findByText('Keyboard choice')).toBeVisible();

		await userEvent.keyboard('{Escape}');

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));

		trigger.focus();
		await userEvent.keyboard('{Enter}');

		expect(trigger).toHaveAttribute('aria-expanded', 'true');

		await userEvent.keyboard('{Escape}');

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));

		trigger.focus();
		await userEvent.keyboard('{Enter}');

		expect(await view.findByText('Keyboard choice')).toBeVisible();

		// Tab to a real control outside the locator to test focus-based dismissal.
		const outsideButton = document.createElement('button');
		outsideButton.textContent = 'Outside control';
		document.body.append(outsideButton);
		try {
			await userEvent.tab();

			expect(outsideButton).toHaveFocus();
			await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
		} finally {
			outsideButton.remove();
		}
	});

	it('selects a non-searchable option from the focused chevron', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Selected choice', value: 'selected-choice' }],
		});

		const view = renderComponent({
			props: {
				modelValue: { __rl: true, mode: 'list', value: '' },
				parameter: {
					...TEST_PARAMETER_MULTI_MODE,
					modes: TEST_PARAMETER_MULTI_MODE.modes?.map((mode) => ({
						...mode,
						typeOptions: { ...mode.typeOptions, searchable: false },
					})),
				},
			},
		});

		const trigger = view.getByRole('button', { name: 'Show options' });
		trigger.focus();
		await userEvent.keyboard('{Enter}');

		expect(await view.findByText('Selected choice')).toBeVisible();
		expect(trigger).toHaveFocus();

		const enterEvents: KeyboardEvent[] = [];
		const trackEnter = (event: Event) => {
			if (event instanceof KeyboardEvent && event.target === trigger && event.key === 'Enter') {
				enterEvents.push(event);
			}
		};

		// Capture the event before the component stops propagation, then inspect it after handling.
		document.addEventListener('keydown', trackEnter, true);
		try {
			await userEvent.keyboard('{ArrowDown}{Enter}');
		} finally {
			document.removeEventListener('keydown', trackEnter, true);
		}

		// Selection must cancel the native button click so the list cannot reopen.
		expect(enterEvents.at(-1)?.defaultPrevented).toBe(true);
		expect(view.emitted('update:modelValue')?.at(-1)).toEqual([
			{
				__rl: true,
				value: 'selected-choice',
				mode: 'list',
				cachedResultName: 'Selected choice',
			},
		]);
		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
	});

	it('toggles closed on Enter when no option is highlighted', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Available choice', value: 'available-choice' }],
		});

		const view = renderComponent({
			props: {
				modelValue: { __rl: true, mode: 'list', value: '' },
				parameter: {
					...TEST_PARAMETER_MULTI_MODE,
					modes: TEST_PARAMETER_MULTI_MODE.modes?.map((mode) => ({
						...mode,
						typeOptions: { ...mode.typeOptions, searchable: false },
					})),
				},
			},
		});

		const trigger = view.getByRole('button', { name: 'Show options' });
		trigger.focus();
		await userEvent.keyboard('{Enter}');

		expect(await view.findByText('Available choice')).toBeVisible();

		const enterEvents: KeyboardEvent[] = [];
		const trackEnter = (event: Event) => {
			if (event instanceof KeyboardEvent && event.target === trigger && event.key === 'Enter') {
				enterEvents.push(event);
			}
		};

		// Capture the event before the component stops propagation, then inspect it after handling.
		document.addEventListener('keydown', trackEnter, true);
		try {
			await userEvent.keyboard('{Enter}');
		} finally {
			document.removeEventListener('keydown', trackEnter, true);
		}

		// Without a selection, the native button click must still toggle the list.
		expect(enterEvents.at(-1)?.defaultPrevented).toBe(false);
		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
		expect(view.emitted('update:modelValue')).toBeUndefined();
	});

	it('does not move focus when the chevron is pressed with the mouse', async () => {
		const view = renderComponent();
		const trigger = view.getByRole('button', { name: 'Show options' });

		const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		trigger.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
	});

	it('closes a non-searchable list opened by focus when the chevron is clicked, without the chevron taking focus', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Choice', value: 'choice' }],
		});
		const view = renderComponent({
			props: {
				parameter: {
					...TEST_PARAMETER_MULTI_MODE,
					modes: TEST_PARAMETER_MULTI_MODE.modes?.map((mode) => ({
						...mode,
						typeOptions: { ...mode.typeOptions, searchable: false },
					})),
				},
			},
		});
		const input = view.getByTestId('rlc-input');
		const trigger = view.getByRole('button', { name: 'Show options' });

		input.focus();
		expect(await view.findByText('Choice')).toBeVisible();
		expect(trigger).toHaveAttribute('aria-expanded', 'true');

		await userEvent.click(trigger);

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
		await flushPromises();
		expect(view.queryByText('Choice')).toBeNull();
		expect(trigger).toHaveAttribute('aria-expanded', 'false');
		// Closing the list blurs the input, so only check that the trigger did not take focus.
		expect(trigger).not.toHaveFocus();
	});

	it('focuses the input when a non-searchable list is opened by clicking the chevron', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Choice', value: 'choice' }],
		});
		const view = renderComponent({
			props: {
				parameter: {
					...TEST_PARAMETER_MULTI_MODE,
					modes: TEST_PARAMETER_MULTI_MODE.modes?.map((mode) => ({
						...mode,
						typeOptions: { ...mode.typeOptions, searchable: false },
					})),
				},
			},
		});
		const trigger = view.getByRole('button', { name: 'Show options' });

		await userEvent.click(trigger);

		expect(await view.findByText('Choice')).toBeVisible();
		expect(view.getByTestId('rlc-input')).toHaveFocus();
	});

	it('disables the chevron on read-only locators', async () => {
		const view = renderComponent({ props: { isReadOnly: true } });
		expect(view.getByRole('button', { name: 'Show options' })).toBeDisabled();
	});

	it('renders add resource button', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [],
			paginationToken: undefined,
		});
		const { getByTestId } = renderComponent({
			props: {
				modelValue: TEST_MODEL_VALUE,
				parameter: TEST_PARAMETER_ADD_RESOURCE,
				path: `parameters.${TEST_PARAMETER_ADD_RESOURCE.name}`,
				node: TEST_NODE_SINGLE_MODE,
				displayTitle: 'Test Resource Locator',
				expressionComputedValue: '',
			},
		});

		expect(getByTestId(`resource-locator-${TEST_PARAMETER_ADD_RESOURCE.name}`)).toBeInTheDocument();
		// Click on the input to open it
		await userEvent.click(getByTestId('rlc-input'));
		// Expect the button to create a new resource to be rendered
		expect(getByTestId('rlc-item-add-resource')).toBeInTheDocument();
	});

	it('creates new resource passing search filter as name', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [],
			paginationToken: undefined,
		});
		nodeTypesStore.getNodeParameterActionResult.mockResolvedValue('new-resource');

		const { getByTestId } = renderComponent({
			props: {
				modelValue: TEST_MODEL_VALUE,
				parameter: TEST_PARAMETER_ADD_RESOURCE,
				path: `parameters.${TEST_PARAMETER_ADD_RESOURCE.name}`,
				node: TEST_NODE_SINGLE_MODE,
				displayTitle: 'Test Resource Locator',
				expressionComputedValue: '',
			},
		});

		// Click on the input to open it
		await userEvent.click(getByTestId('rlc-input'));
		// Type in the input to name the resource
		await userEvent.type(getByTestId('rlc-search'), 'Test Resource');
		// Click on the add resource button
		await userEvent.click(getByTestId('rlc-item-add-resource'));

		expect(nodeTypesStore.getNodeParameterActionResult).toHaveBeenCalledWith({
			nodeTypeAndVersion: {
				name: TEST_NODE_SINGLE_MODE.type,
				version: TEST_NODE_SINGLE_MODE.typeVersion,
			},
			path: `parameters.${TEST_PARAMETER_ADD_RESOURCE.name}`,
			currentNodeParameters: expect.any(Object),
			credentials: TEST_NODE_SINGLE_MODE.credentials,
			handler: 'testAddResource',
			payload: {
				name: 'Test Resource',
			},
		});
	});

	it('renders error when credentials are required and skipCredentialsCheckInRLC is false', async () => {
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [
				{
					name: 'Test Resource',
					value: 'test-resource',
					url: 'https://test.com/test-resource',
				},
			],
			paginationToken: undefined,
		});
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue({
			displayName: 'Test Node',
			credentials: [
				{
					name: 'testAuth',
					required: true,
				},
			],
		});

		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				modelValue: TEST_MODEL_VALUE,
				parameter: TEST_PARAMETER_MULTI_MODE,
				path: `parameters.${TEST_PARAMETER_MULTI_MODE.name}`,
				node: TEST_NODE_NO_CREDENTIALS,
				displayTitle: 'Test Resource Locator',
				expressionComputedValue: '',
				isValueExpression: false,
			},
		});

		expect(getByTestId(`resource-locator-${TEST_PARAMETER_MULTI_MODE.name}`)).toBeInTheDocument();

		const input = getByTestId('rlc-input');
		await fireEvent.focus(input);

		expect(getByTestId('rlc-error-container')).toBeInTheDocument();
		expect(getByTestId('permission-error-link')).toBeInTheDocument();
		expect(queryByTestId('rlc-item')).not.toBeInTheDocument();
	});

	it('asks for a credential when the list needs a search filter', async () => {
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue({
			displayName: 'Test Node',
			credentials: [{ name: 'testAuth', required: true }],
		});
		const { getByTestId } = renderComponent({
			props: {
				node: TEST_NODE_NO_CREDENTIALS,
				parameter: {
					...TEST_PARAMETER_MULTI_MODE,
					modes: TEST_PARAMETER_MULTI_MODE.modes?.map((mode) => ({
						...mode,
						typeOptions: { ...mode.typeOptions, searchFilterRequired: true },
					})),
				},
			},
		});

		await fireEvent.focus(getByTestId('rlc-input'));

		await waitFor(() =>
			expect(getByTestId('rlc-error-container')).toHaveTextContent('Add your credential'),
		);
	});

	it('clears the value only when a parameter that it depends on changes', async () => {
		const { emitted, rerender } = renderComponent({ props: { dependentParametersValues: null } });

		await rerender({ dependentParametersValues: 'document-1' });
		expect(emitted('update:modelValue')).toBeUndefined();

		await rerender({ dependentParametersValues: 'document-2' });
		expect(emitted('update:modelValue')).toEqual([
			[{ ...TEST_MODEL_VALUE, value: '', cachedResultName: '', cachedResultUrl: '' }],
		]);
	});

	it('renders list items when skipCredentialsCheckInRLC is true even without credentials', async () => {
		const TEST_ITEMS = [
			{ name: 'Test Resource', value: 'test-resource', url: 'https://test.com/test-resource' },
			{
				name: 'Test Resource 2',
				value: 'test-resource-2',
				url: 'https://test.com/test-resource-2',
			},
		];
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: TEST_ITEMS,
			paginationToken: undefined,
		});
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue({
			displayName: 'Test Node',
			credentials: [
				{
					name: 'testAuth',
					required: true,
				},
			],
		});

		const { getByTestId, getByText, getAllByTestId, queryByTestId } = renderComponent({
			props: {
				modelValue: TEST_MODEL_VALUE,
				parameter: TEST_PARAMETER_SKIP_CREDENTIALS_CHECK,
				path: `parameters.${TEST_PARAMETER_SKIP_CREDENTIALS_CHECK.name}`,
				node: TEST_NODE_NO_CREDENTIALS,
				displayTitle: 'Test Resource Locator',
				expressionComputedValue: '',
				isValueExpression: false,
			},
		});

		expect(
			getByTestId(`resource-locator-${TEST_PARAMETER_SKIP_CREDENTIALS_CHECK.name}`),
		).toBeInTheDocument();

		const input = getByTestId('rlc-input');
		await fireEvent.focus(input);

		await waitFor(() => {
			expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalled();
		});

		// Expect the items to be rendered, including the cached value from
		// TEST_MODEL_VALUE
		expect(getAllByTestId('rlc-item')).toHaveLength(TEST_ITEMS.length + 1);
		TEST_ITEMS.forEach((item) => {
			expect(getByText(item.name)).toBeInTheDocument();
		});
		expect(queryByTestId('rlc-error-container')).not.toBeInTheDocument();
		expect(queryByTestId('permission-error-link')).not.toBeInTheDocument();
	});

	// Testing error message deduplication
	describe('ResourceLocator credentials error handling', () => {
		it.each([
			{
				testName: 'period-separated credential message',
				error: {
					message: 'Authentication failed. Please check your credentials.',
					httpCode: '401',
					description: 'Authentication failed. Please check your credentials.',
				},
				expectedMessage: 'Authentication failed.',
			},
			{
				testName: 'dash-separated credential message',
				error: {
					message: 'Authentication failed - Please check your credentials.',
					httpCode: '401',
					description: 'Authentication failed. Please check your credentials.',
				},
				expectedMessage: 'Authentication failed',
			},
			{
				testName: 'credential message with "Perhaps" phrasing',
				error: {
					message: 'Authentication failed - Perhaps check your credentials?',
					httpCode: '401',
					description: 'Authentication failed. Please check your credentials.',
				},
				expectedMessage: 'Authentication failed',
			},
			{
				testName: 'singular credential phrasing',
				error: {
					message: 'Authentication failed. You should check your credential.',
					httpCode: '401',
					description: 'Authentication failed.',
				},
				expectedMessage: 'Authentication failed.',
			},
			{
				testName: 'verify credentials phrasing',
				error: {
					message: 'Authentication failed - Please verify your credentials.',
					httpCode: '401',
					description: 'Authentication failed.',
				},
				expectedMessage: 'Authentication failed',
			},
		])('$testName', async ({ error, expectedMessage }) => {
			nodeTypesStore.getResourceLocatorResults.mockRejectedValue(error);

			const { getByTestId, findByTestId } = renderComponent();

			expect(getByTestId(`resource-locator-${TEST_PARAMETER_MULTI_MODE.name}`)).toBeInTheDocument();

			const input = getByTestId('rlc-input');
			await fireEvent.focus(input);
			await waitFor(() => {
				expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalled();
			});

			const errorContainer = await findByTestId('rlc-error-container');
			expect(errorContainer).toBeInTheDocument();

			expect(getByTestId('rlc-error-code')).toHaveTextContent(error.httpCode);
			expect(getByTestId('rlc-error-message')).toHaveTextContent(expectedMessage);

			expect(getByTestId('permission-error-link')).toBeInTheDocument();
		});

		it('renders generic error correctly', async () => {
			const TEST_500_ERROR = {
				message: 'Whoops',
				httpCode: '500',
				description: 'Something went wrong. Please try again later.',
			};

			nodeTypesStore.getResourceLocatorResults.mockRejectedValue(TEST_500_ERROR);
			const { getByTestId, findByTestId, queryByTestId } = renderComponent();

			expect(getByTestId(`resource-locator-${TEST_PARAMETER_MULTI_MODE.name}`)).toBeInTheDocument();

			const input = getByTestId('rlc-input');
			await fireEvent.focus(input);

			await waitFor(() => {
				expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalled();
			});

			const errorContainer = await findByTestId('rlc-error-container');
			expect(errorContainer).toBeInTheDocument();

			expect(errorContainer).toHaveTextContent(TEST_500_ERROR.httpCode);
			expect(errorContainer).toHaveTextContent(TEST_500_ERROR.message);

			expect(queryByTestId('permission-error-link')).not.toBeInTheDocument();
		});
	});

	it('switches to expression when user enters "{{ "', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { modelValue: { ...TEST_MODEL_VALUE, value: '', mode: 'id' } },
		});

		const input = getByTestId('rlc-input');
		await userEvent.click(input);
		const expression = new DataTransfer();
		// '{' is an escape character: '{{{{' === '{{'
		expression.setData('text', '{{ ');
		await userEvent.clear(input);
		await userEvent.paste(expression);

		expect(emitted('update:modelValue')).toEqual([
			[
				{
					__rl: true,
					mode: 'id',
					value: '={{  }}',
				},
			],
		]);
	});

	it('switches to expression when user pastes a complete "{{ }}" expression', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { modelValue: { ...TEST_MODEL_VALUE, value: '', mode: 'id' } },
		});

		const input = getByTestId('rlc-input');
		await userEvent.click(input);
		const expression = new DataTransfer();
		expression.setData('text', '{{ $json.fileId }}');
		await userEvent.paste(expression);

		expect(emitted('update:modelValue')).toEqual([
			[
				{
					__rl: true,
					mode: 'id',
					value: '={{ $json.fileId }}',
				},
			],
		]);
	});

	it('switches to expression when user pastes an expression over a stored id', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { modelValue: { ...TEST_MODEL_VALUE, value: 'stored-id', mode: 'id' } },
		});

		const input = getByTestId('rlc-input');
		await userEvent.click(input);
		await userEvent.clear(input);
		const expression = new DataTransfer();
		expression.setData('text', '{{ $json.fileId }}');
		await userEvent.paste(expression);

		expect(emitted('update:modelValue')?.at(-1)).toEqual([
			{
				__rl: true,
				mode: 'id',
				value: '={{ $json.fileId }}',
			},
		]);
	});

	it('can switch between modes', async () => {
		const { getByTestId, emitted } = renderComponent();

		await userEvent.click(getByTestId('rlc-mode-selector'));
		await userEvent.click(screen.getByTestId('mode-id'));
		expect(emitted('update:modelValue')).toEqual([
			[
				{
					__rl: true,
					mode: 'id',
					value: 'test',
				},
			],
		]);
	});

	it('opens URL in new tab when add resource button is clicked with URL configuration', async () => {
		const windowOpenSpy = vi.spyOn(window, 'open');
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [],
			paginationToken: undefined,
		});

		const { getByTestId } = renderComponent({
			props: {
				modelValue: TEST_MODEL_VALUE,
				parameter: TEST_PARAMETER_URL_REDIRECT,
				path: `parameters.${TEST_PARAMETER_URL_REDIRECT.name}`,
				node: TEST_NODE_URL_REDIRECT,
				displayTitle: 'Test Resource Locator',
				expressionComputedValue: '',
			},
		});

		await userEvent.click(getByTestId('rlc-input'));

		await userEvent.click(getByTestId('rlc-item-add-resource'));

		expect(windowOpenSpy).toHaveBeenCalledWith(
			'/projects/test-project-123/datatables/new',
			'_blank',
			'noopener,noreferrer',
		);

		expect(nodeTypesStore.getNodeParameterActionResult).not.toHaveBeenCalled();
	});

	it('uses the workflow homeProject ID over currentProjectId when adding a resource', async () => {
		const windowOpenSpy = vi.spyOn(window, 'open');
		projectsStore.currentProjectId = 'former-project-123';
		nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
			results: [],
			paginationToken: undefined,
		});

		const mockWorkflowDocumentStore = shallowRef({
			documentId: 'test-workflow@latest',
			homeProject: { id: 'home-project-456', name: 'Test Project', type: 'team' },
		});

		const { getByTestId } = renderComponent({
			props: {
				modelValue: TEST_MODEL_VALUE,
				parameter: TEST_PARAMETER_URL_REDIRECT,
				path: `parameters.${TEST_PARAMETER_URL_REDIRECT.name}`,
				node: TEST_NODE_URL_REDIRECT,
				displayTitle: 'Test Resource Locator',
				expressionComputedValue: '',
			},
			global: {
				provide: {
					[WorkflowDocumentStoreKey as symbol]: mockWorkflowDocumentStore,
				},
			},
		});

		await userEvent.click(getByTestId('rlc-input'));
		await userEvent.click(getByTestId('rlc-item-add-resource'));

		expect(windowOpenSpy).toHaveBeenCalledWith(
			'/projects/home-project-456/datatables/new',
			'_blank',
			'noopener,noreferrer',
		);
	});

	it('opens a list-mode cachedResultUrl with noopener,noreferrer', async () => {
		const windowOpenSpy = vi.spyOn(window, 'open');
		const { getByTestId } = renderComponent({
			props: {
				modelValue: {
					__rl: true,
					mode: 'list',
					value: 'x',
					cachedResultName: 'x',
					cachedResultUrl: 'https://example.com/resource',
				},
			},
		});

		const link = await waitFor(() => getByTestId('rlc-open-resource-link'));
		await userEvent.click(link);

		expect(windowOpenSpy).toHaveBeenCalledWith(
			'https://example.com/resource',
			'_blank',
			'noopener,noreferrer',
		);
	});

	it('does not open a list-mode cachedResultUrl with a disallowed scheme', async () => {
		const windowOpenSpy = vi.spyOn(window, 'open');
		const { getByTestId } = renderComponent({
			props: {
				modelValue: {
					__rl: true,
					mode: 'list',
					value: 'x',
					cachedResultName: 'x',
					cachedResultUrl: 'javascript:opener.document.body.dataset.xss="1";void 0',
				},
			},
		});

		const link = await waitFor(() => getByTestId('rlc-open-resource-link'));
		await userEvent.click(link);

		expect(windowOpenSpy).not.toHaveBeenCalled();
	});

	it('clears cached resources after URL redirect so fresh data is fetched on re-open', async () => {
		const TEST_ITEMS = [{ name: 'Old Table', value: 'old-table' }];
		const TEST_ITEMS_UPDATED = [
			{ name: 'Old Table', value: 'old-table' },
			{ name: 'New Table', value: 'new-table' },
		];

		nodeTypesStore.getResourceLocatorResults
			.mockResolvedValueOnce({ results: TEST_ITEMS, paginationToken: undefined })
			.mockResolvedValueOnce({ results: TEST_ITEMS_UPDATED, paginationToken: undefined });

		const { getByTestId, getByText } = renderComponent({
			props: {
				modelValue: { __rl: true, value: '', mode: 'list' },
				parameter: TEST_PARAMETER_URL_REDIRECT,
				path: `parameters.${TEST_PARAMETER_URL_REDIRECT.name}`,
				node: TEST_NODE_URL_REDIRECT,
				displayTitle: 'Test Resource Locator',
				expressionComputedValue: '',
			},
		});

		// Open dropdown — first fetch returns old data
		await fireEvent.focus(getByTestId('rlc-input'));
		await waitFor(() => {
			expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledTimes(1);
		});
		expect(getByText('Old Table')).toBeInTheDocument();

		// Click "Create new" — opens URL and clears cache
		await userEvent.click(getByTestId('rlc-item-add-resource'));

		// Re-open dropdown — should fetch fresh data since cache was cleared
		await fireEvent.focus(getByTestId('rlc-input'));
		await waitFor(() => {
			expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalledTimes(2);
		});
		expect(getByText('New Table')).toBeInTheDocument();
	});

	describe('slow load notice', () => {
		it('should pass slowLoadNotice configuration to dropdown component', async () => {
			vi.useFakeTimers();
			const SLOW_LOAD_PARAMETER = {
				...TEST_PARAMETER_SINGLE_MODE,
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list' as const,
						typeOptions: {
							searchListMethod: 'getItems',
							slowLoadNotice: {
								message: 'This is taking longer than expected',
								timeout: 500,
							},
						},
					},
				],
			};

			// Use a slow response to keep loading state
			let resolvePromise: ((value: INodeListSearchResult) => void) | undefined;
			nodeTypesStore.getResourceLocatorResults.mockReturnValue(
				new Promise((resolve) => {
					resolvePromise = resolve;
				}),
			);

			const { getByTestId, queryByText } = renderComponent({
				props: {
					modelValue: TEST_MODEL_VALUE,
					parameter: SLOW_LOAD_PARAMETER,
					path: `parameters.${SLOW_LOAD_PARAMETER.name}`,
					node: TEST_NODE_SINGLE_MODE,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
				},
			});

			// Focus to open dropdown - Focus triggers onInputFocus -> showResourceDropdown
			// Use fireEvent instead of userEvent because userEvent doesn't work with fake timers
			await fireEvent.focus(getByTestId('rlc-input'));
			await vi.advanceTimersByTimeAsync(100);

			// Advance time past the slowLoadNotice timeout (500ms)
			await vi.advanceTimersByTimeAsync(600);

			expect(queryByText('This is taking longer than expected')).toBeInTheDocument();

			if (resolvePromise) {
				resolvePromise({ results: [], paginationToken: undefined });
			}
			vi.useRealTimers();
		}, 10000);

		it('should not show notice when dropdown is not visible', async () => {
			vi.useFakeTimers();
			const SLOW_LOAD_PARAMETER = {
				...TEST_PARAMETER_SINGLE_MODE,
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list' as const,
						typeOptions: {
							searchListMethod: 'getItems',
							slowLoadNotice: {
								message: 'This is taking longer than expected',
								timeout: 100,
							},
						},
					},
				],
			};

			nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
				results: [],
				paginationToken: undefined,
			});

			const { queryByText } = renderComponent({
				props: {
					modelValue: TEST_MODEL_VALUE,
					parameter: SLOW_LOAD_PARAMETER,
					path: `parameters.${SLOW_LOAD_PARAMETER.name}`,
					node: TEST_NODE_SINGLE_MODE,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
				},
			});

			await vi.advanceTimersByTimeAsync(200);
			expect(queryByText('This is taking longer than expected')).not.toBeInTheDocument();
			vi.useRealTimers();
		});

		it('should hide notice when loading completes', async () => {
			vi.useFakeTimers();
			const SLOW_LOAD_PARAMETER = {
				...TEST_PARAMETER_SINGLE_MODE,
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list' as const,
						typeOptions: {
							searchListMethod: 'getItems',
							slowLoadNotice: {
								message: 'This is taking longer than expected',
								timeout: 100,
							},
						},
					},
				],
			};

			nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
				results: [{ name: 'Test Item', value: 'test-item' }],
				paginationToken: undefined,
			});

			const { getByTestId, queryByText } = renderComponent({
				props: {
					modelValue: TEST_MODEL_VALUE,
					parameter: SLOW_LOAD_PARAMETER,
					path: `parameters.${SLOW_LOAD_PARAMETER.name}`,
					node: TEST_NODE_SINGLE_MODE,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
				},
			});

			// Focus to open dropdown
			// Use fireEvent instead of userEvent because userEvent doesn't work with fake timers
			await fireEvent.focus(getByTestId('rlc-input'));

			// Allow time for loading to complete - the mock resolves immediately
			await vi.advanceTimersByTimeAsync(200);

			// Since the mock resolves immediately, the loading should be complete
			// and the slow load notice should not be shown (timeout is 100ms, but loading finishes faster)
			expect(queryByText('This is taking longer than expected')).not.toBeInTheDocument();
			vi.useRealTimers();
		});

		it('should not show notice when slowLoadNotice is not configured', async () => {
			vi.useFakeTimers();
			let resolvePromise: ((value: INodeListSearchResult) => void) | undefined;
			nodeTypesStore.getResourceLocatorResults.mockReturnValue(
				new Promise((resolve) => {
					resolvePromise = resolve;
				}),
			);

			const { getByTestId } = renderComponent({
				props: {
					modelValue: TEST_MODEL_VALUE,
					parameter: TEST_PARAMETER_SINGLE_MODE,
					path: `parameters.${TEST_PARAMETER_SINGLE_MODE.name}`,
					node: TEST_NODE_SINGLE_MODE,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
				},
			});

			// Focus to open dropdown
			// Use fireEvent instead of userEvent because userEvent doesn't work with fake timers
			await fireEvent.focus(getByTestId('rlc-input'));

			await vi.advanceTimersByTimeAsync(500);

			const noticeContainer = document.querySelector('[class*="slowLoadNoticeContainer"]');
			expect(noticeContainer).not.toBeInTheDocument();

			if (resolvePromise) {
				resolvePromise({ results: [], paginationToken: undefined });
			}
			vi.useRealTimers();
		});
	});

	describe('credential change validates value', () => {
		const SELECTED_MODEL: typeof TEST_MODEL_VALUE = {
			...TEST_MODEL_VALUE,
			value: 'selected-model',
			cachedResultName: 'GPT-4',
			cachedResultUrl: 'https://test.com/gpt-4',
		};

		function renderWithValue(modelValue: typeof TEST_MODEL_VALUE) {
			return renderComponent({
				props: {
					modelValue,
					parameter: TEST_PARAMETER_MULTI_MODE,
					path: `parameters.${TEST_PARAMETER_MULTI_MODE.name}`,
					node: { ...TEST_NODE_MULTI_MODE },
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
					isValueExpression: false,
				},
			});
		}

		async function switchCredentials(rerender: ReturnType<typeof renderComponent>['rerender']) {
			await rerender({
				node: {
					...TEST_NODE_MULTI_MODE,
					credentials: { testAuth: { id: '5678', name: 'Different Account' } },
				},
			});
		}

		it('should preserve value and refresh cached label when it is still valid for the new credentials', async () => {
			nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
				results: [
					{ name: 'GPT-4 (renamed)', value: 'selected-model', url: 'https://new.com/gpt-4' },
					{ name: 'Other', value: 'other-model', url: 'https://new.com/other' },
				],
				paginationToken: undefined,
			});

			const { emitted, rerender } = renderWithValue(SELECTED_MODEL);
			await switchCredentials(rerender);

			await waitFor(() => {
				expect(emitted('update:modelValue')).toEqual([
					[
						{
							...SELECTED_MODEL,
							cachedResultName: 'GPT-4 (renamed)',
							cachedResultUrl: 'https://new.com/gpt-4',
						},
					],
				]);
			});
		});

		it('should reset value when it is no longer valid for the new credentials', async () => {
			nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
				results: [{ name: 'Other', value: 'other-model', url: 'https://new.com/other' }],
				paginationToken: undefined,
			});

			const { emitted, rerender } = renderWithValue(SELECTED_MODEL);
			await switchCredentials(rerender);

			await waitFor(() => {
				expect(emitted('update:modelValue')).toEqual([
					[{ ...SELECTED_MODEL, cachedResultName: '', cachedResultUrl: '', value: '' }],
				]);
			});
		});

		it('should reset value when the reloaded list fails to load', async () => {
			nodeTypesStore.getResourceLocatorResults.mockRejectedValue(new Error('Failed to load'));

			const { emitted, rerender } = renderWithValue(SELECTED_MODEL);
			await switchCredentials(rerender);

			await waitFor(() => {
				expect(emitted('update:modelValue')).toEqual([
					[{ ...SELECTED_MODEL, cachedResultName: '', cachedResultUrl: '', value: '' }],
				]);
			});
		});

		it('should preserve value but clear cached label when the list cannot be confirmed complete', async () => {
			nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
				results: [{ name: 'Other', value: 'other-model', url: 'https://new.com/other' }],
				paginationToken: 'next-page',
			});

			const { emitted, rerender } = renderWithValue(SELECTED_MODEL);
			await switchCredentials(rerender);

			await waitFor(() => {
				expect(emitted('update:modelValue')).toEqual([
					[{ ...SELECTED_MODEL, cachedResultName: '', cachedResultUrl: '' }],
				]);
			});
		});

		it('should preserve value but clear cached label when the list requires a search filter', async () => {
			const searchRequiredParam: typeof TEST_PARAMETER_MULTI_MODE = {
				...TEST_PARAMETER_MULTI_MODE,
				name: 'searchRequiredParam',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'testSearch',
							searchable: true,
							searchFilterRequired: true,
						},
					},
				],
			};

			const { emitted, rerender } = renderComponent({
				props: {
					modelValue: SELECTED_MODEL,
					parameter: searchRequiredParam,
					path: `parameters.${searchRequiredParam.name}`,
					node: { ...TEST_NODE_MULTI_MODE },
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
					isValueExpression: false,
				},
			});
			await switchCredentials(rerender);

			await waitFor(() => {
				expect(emitted('update:modelValue')).toEqual([
					[{ ...SELECTED_MODEL, cachedResultName: '', cachedResultUrl: '' }],
				]);
			});
		});

		it('should ignore a stale search filter and validate against the full list', async () => {
			// A non-empty filter hides the selected value; the full (unfiltered) list contains it.
			nodeTypesStore.getResourceLocatorResults.mockImplementation(async (params) => {
				if (params.filter) {
					return {
						results: [{ name: 'Other', value: 'other-model', url: 'https://new.com/other' }],
						paginationToken: undefined,
					};
				}
				return {
					results: [{ name: 'GPT-4', value: 'selected-model', url: 'https://new.com/gpt-4' }],
					paginationToken: undefined,
				};
			});

			const { emitted, rerender, getByTestId } = renderWithValue(SELECTED_MODEL);

			// Leave a stale search filter that excludes the selected value.
			await fireEvent.focus(getByTestId('rlc-input'));
			await userEvent.type(getByTestId('rlc-search'), 'zzz');

			await switchCredentials(rerender);
			await flushPromises();

			const updates = (emitted('update:modelValue') ?? []) as Array<[typeof SELECTED_MODEL]>;
			expect(updates.every(([value]) => value.value === 'selected-model')).toBe(true);
		});

		describe('while a test world gives the lists', () => {
			beforeEach(() => {
				nodeTypesStore.isParameterListSourceActive = true;
			});

			it.each([
				['does not have the saved value', [{ name: 'Test model', value: 'model-1' }]],
				[
					'has the saved value with another name',
					[{ name: 'Test GPT-4', value: 'selected-model' }],
				],
				['is empty', []],
			])('should keep the saved value and its label when the list %s', async (_case, results) => {
				nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
					results,
					paginationToken: undefined,
				});

				const { emitted, rerender } = renderWithValue(SELECTED_MODEL);
				await switchCredentials(rerender);
				await waitFor(() => expect(nodeTypesStore.getResourceLocatorResults).toHaveBeenCalled());
				await flushPromises();

				expect(emitted('update:modelValue')).toBeUndefined();
			});

			it('should still save a value that the user picks', async () => {
				nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
					results: [{ name: 'Test model', value: 'model-1' }],
					paginationToken: undefined,
				});

				const { emitted } = renderWithValue(SELECTED_MODEL);
				await fireEvent.focus(screen.getByTestId('rlc-input'));
				await userEvent.click(await screen.findByText('Test model'));

				expect(emitted('update:modelValue')).toContainEqual([
					expect.objectContaining({ value: 'model-1', cachedResultName: 'Test model' }),
				]);
			});
		});

		it('should not reset value in manual (id) mode', async () => {
			const { emitted, rerender } = renderWithValue({
				...TEST_MODEL_VALUE,
				mode: 'id',
				value: 'manual-id',
			});
			await switchCredentials(rerender);

			expect(emitted('update:modelValue')).toBeUndefined();
		});

		it('should not apply a stale reloaded list after credentials change again mid-load', async () => {
			let resolveStale!: (result: INodeListSearchResult) => void;
			const staleLoad = new Promise<INodeListSearchResult>((resolve) => {
				resolveStale = resolve;
			});
			let resolveCurrent!: (result: INodeListSearchResult) => void;
			const currentLoad = new Promise<INodeListSearchResult>((resolve) => {
				resolveCurrent = resolve;
			});
			const validList = {
				results: [{ name: 'GPT-4', value: 'selected-model', url: 'https://new.com/gpt-4' }],
				paginationToken: undefined,
			};
			nodeTypesStore.getResourceLocatorResults
				.mockReturnValueOnce(staleLoad)
				.mockReturnValueOnce(currentLoad)
				.mockResolvedValue(validList);

			const { emitted, rerender } = renderWithValue(SELECTED_MODEL);
			await rerender({
				node: {
					...TEST_NODE_MULTI_MODE,
					credentials: { testAuth: { id: '5678', name: 'Second' } },
				},
			});
			await rerender({
				node: { ...TEST_NODE_MULTI_MODE, credentials: { testAuth: { id: '9999', name: 'Third' } } },
			});

			// Resolve the stale reload while the current one is still pending; the guard must drop it.
			resolveStale({
				results: [{ name: 'Other', value: 'other-model' }],
				paginationToken: undefined,
			});
			await flushPromises();

			resolveCurrent(validList);
			await flushPromises();

			const updates = (emitted('update:modelValue') ?? []) as Array<[typeof SELECTED_MODEL]>;
			expect(updates.length).toBeGreaterThan(0);
			expect(updates.every(([value]) => value.value === 'selected-model')).toBe(true);
		});

		it('should not reset value when credentials have not changed', async () => {
			const modelValue: typeof TEST_MODEL_VALUE = {
				...TEST_MODEL_VALUE,
				value: 'selected-model',
			};

			const node = { ...TEST_NODE_MULTI_MODE };

			const { emitted, rerender } = renderComponent({
				props: {
					modelValue,
					parameter: TEST_PARAMETER_MULTI_MODE,
					path: `parameters.${TEST_PARAMETER_MULTI_MODE.name}`,
					node,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
					isValueExpression: false,
				},
			});

			// Re-render with same credentials but different parameter
			await rerender({
				node: {
					...node,
					parameters: { ...node.parameters, operation: 'list' },
				},
			});

			expect(emitted('update:modelValue')).toBeUndefined();
		});

		it('should not reset value on initial mount', async () => {
			const { emitted } = renderComponent({
				props: {
					modelValue: TEST_MODEL_VALUE,
					parameter: TEST_PARAMETER_MULTI_MODE,
					path: `parameters.${TEST_PARAMETER_MULTI_MODE.name}`,
					node: TEST_NODE_MULTI_MODE,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
					isValueExpression: false,
				},
			});

			expect(emitted('update:modelValue')).toBeUndefined();
		});

		it('should not reset when value is already empty', async () => {
			const modelValue: typeof TEST_MODEL_VALUE = {
				...TEST_MODEL_VALUE,
				value: '',
			};

			const node = { ...TEST_NODE_MULTI_MODE };

			const { emitted, rerender } = renderComponent({
				props: {
					modelValue,
					parameter: TEST_PARAMETER_MULTI_MODE,
					path: `parameters.${TEST_PARAMETER_MULTI_MODE.name}`,
					node,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
					isValueExpression: false,
				},
			});

			await rerender({
				node: {
					...node,
					credentials: {
						testAuth: {
							id: '5678',
							name: 'Different Account',
						},
					},
				},
			});

			expect(emitted('update:modelValue')).toBeUndefined();
		});

		it('should not reset value on first credential assignment', async () => {
			const modelValue: typeof TEST_MODEL_VALUE = {
				...TEST_MODEL_VALUE,
				value: 'selected-model',
				cachedResultName: 'GPT-4',
				cachedResultUrl: 'https://test.com/gpt-4',
			};

			// Start with no credentials
			const node = {
				...TEST_NODE_MULTI_MODE,
				credentials: undefined,
			};

			const { emitted, rerender } = renderComponent({
				props: {
					modelValue,
					parameter: TEST_PARAMETER_MULTI_MODE,
					path: `parameters.${TEST_PARAMETER_MULTI_MODE.name}`,
					node,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
					isValueExpression: false,
				},
			});

			// Assign credentials for the first time
			await rerender({
				node: {
					...node,
					credentials: {
						testAuth: {
							id: '1234',
							name: 'Test Account',
						},
					},
				},
			});

			expect(emitted('update:modelValue')).toBeUndefined();
		});
	});

	describe('ExpressionLocalResolveContext injection', () => {
		const mockResolveExpression = vi.fn().mockImplementation((val) => val);
		const mockResolveRequiredParameters = vi.fn().mockImplementation((_, params) => params);

		beforeEach(() => {
			vi.mocked(useWorkflowHelpers).mockReturnValue({
				resolveExpression: mockResolveExpression,
				resolveRequiredParameters: mockResolveRequiredParameters,
			} as unknown as ReturnType<typeof useWorkflowHelpers>);
		});

		afterEach(() => {
			mockResolveExpression.mockClear();
			mockResolveRequiredParameters.mockClear();
		});

		it('passes injected context to resolveRequiredParameters when loading resources', async () => {
			const testContext = { localResolve: true, nodeName: 'TestTool' };

			nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
				results: [],
				paginationToken: undefined,
			});

			const { getByTestId } = renderComponent({
				global: {
					provide: {
						[ExpressionLocalResolveContextSymbol as symbol]: computed(() => testContext),
					},
				},
			});

			const input = getByTestId('rlc-input');
			await fireEvent.focus(input);

			await waitFor(() => {
				expect(mockResolveRequiredParameters).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					expect.anything(),
					testContext,
				);
			});
		});

		it('passes empty object when no context is injected', async () => {
			nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
				results: [],
				paginationToken: undefined,
			});

			const { getByTestId } = renderComponent();

			const input = getByTestId('rlc-input');
			await fireEvent.focus(input);

			await waitFor(() => {
				expect(mockResolveRequiredParameters).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					expect.anything(),
					{},
				);
			});
		});

		it('passes injected context to resolveRequiredParameters when adding a resource', async () => {
			const testContext = { localResolve: true, nodeName: 'TestTool' };

			nodeTypesStore.getResourceLocatorResults.mockResolvedValue({
				results: [],
				paginationToken: undefined,
			});
			nodeTypesStore.getNodeParameterActionResult.mockResolvedValue('new-resource');

			const { getByTestId } = renderComponent({
				props: {
					modelValue: TEST_MODEL_VALUE,
					parameter: TEST_PARAMETER_ADD_RESOURCE,
					path: `parameters.${TEST_PARAMETER_ADD_RESOURCE.name}`,
					node: TEST_NODE_SINGLE_MODE,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
				},
				global: {
					provide: {
						[ExpressionLocalResolveContextSymbol as symbol]: computed(() => testContext),
					},
				},
			});

			await userEvent.click(getByTestId('rlc-input'));
			await userEvent.click(getByTestId('rlc-item-add-resource'));

			await waitFor(() => {
				expect(mockResolveRequiredParameters).toHaveBeenCalledWith(
					expect.anything(),
					expect.anything(),
					expect.anything(),
					testContext,
				);
			});
		});
	});

	describe('url template link resolution', () => {
		const mockResolveExpression = vi.fn().mockImplementation((val) => val);

		beforeEach(() => {
			vi.mocked(useWorkflowHelpers).mockReturnValue({
				resolveExpression: mockResolveExpression,
				resolveRequiredParameters: vi.fn().mockImplementation((_, params) => params),
			} as unknown as ReturnType<typeof useWorkflowHelpers>);
		});

		afterEach(() => {
			mockResolveExpression.mockClear();
		});

		it('resolves a link when the value is a literal', async () => {
			const { getByTestId } = renderComponent({
				props: {
					modelValue: { __rl: true, mode: 'id', value: 'clean-id' },
					parameter: TEST_PARAMETER_URL_TEMPLATE,
					path: `parameters.${TEST_PARAMETER_URL_TEMPLATE.name}`,
					node: TEST_NODE_URL_TEMPLATE,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '',
					isValueExpression: false,
				},
			});

			await waitFor(() => {
				expect(mockResolveExpression).toHaveBeenCalledWith(
					'=https://test.com/clean-id',
					expect.anything(),
					expect.anything(),
				);
			});
			expect(await waitFor(() => getByTestId('rlc-open-resource-link'))).toBeInTheDocument();
		});

		it.each([
			['opening braces', '{{ 1 + 1 }}'],
			['a closing brace fragment', 'abc }}'],
			['an opening brace fragment', '{{ abc'],
		])(
			'does not splice a literal value containing %s into the url template',
			async (_label, value) => {
				const { queryByTestId } = renderComponent({
					props: {
						modelValue: { __rl: true, mode: 'id', value },
						parameter: TEST_PARAMETER_URL_TEMPLATE,
						path: `parameters.${TEST_PARAMETER_URL_TEMPLATE.name}`,
						node: TEST_NODE_URL_TEMPLATE,
						displayTitle: 'Test Resource Locator',
						expressionComputedValue: '',
						isValueExpression: false,
					},
				});

				await flushPromises();

				expect(mockResolveExpression).not.toHaveBeenCalled();
				expect(queryByTestId('rlc-open-resource-link')).not.toBeInTheDocument();
			},
		);

		it('does not splice a computed expression value containing braces into the url template', async () => {
			const { queryByTestId } = renderComponent({
				props: {
					modelValue: { __rl: true, mode: 'id', value: '={{ $json.id }}' },
					parameter: TEST_PARAMETER_URL_TEMPLATE,
					path: `parameters.${TEST_PARAMETER_URL_TEMPLATE.name}`,
					node: TEST_NODE_URL_TEMPLATE,
					displayTitle: 'Test Resource Locator',
					expressionComputedValue: '{{ 1 + 1 }}',
					isValueExpression: true,
				},
			});

			await flushPromises();

			expect(mockResolveExpression).not.toHaveBeenCalled();
			expect(queryByTestId('rlc-open-resource-link')).not.toBeInTheDocument();
		});
	});

	describe('data table link resolution', () => {
		const TABLE_ID = 'table-123';
		const TABLE_URL = `/projects/project-1/datatables/${TABLE_ID}`;

		const DATA_TABLE_PARAMETER = {
			displayName: 'Data table',
			name: 'dataTableId',
			type: 'resourceLocator' as const,
			default: { mode: 'list', value: '' },
			modes: [
				{
					displayName: 'From List',
					name: 'list',
					type: 'list' as const,
					typeOptions: { searchListMethod: 'dataTableSearch', searchable: true },
				},
				{ displayName: 'ID', name: 'id', type: 'string' as const },
			],
		};

		const EVALUATION_TRIGGER_NODE = {
			id: 'eval-trigger',
			name: 'When fetching a dataset row',
			type: 'n8n-nodes-base.evaluationTrigger',
			typeVersion: 4.7,
			position: [0, 0] as [number, number],
			parameters: {},
		};

		let dataTableStore: ReturnType<typeof mockedStore<typeof useDataTableStore>>;

		const DATA_TABLE_NODE = {
			...EVALUATION_TRIGGER_NODE,
			id: 'data-table',
			name: 'Data table',
			type: 'n8n-nodes-base.dataTable',
			typeVersion: 1.1,
		};

		const renderDataTableLocator = (
			modelValue: Omit<INodeParameterResourceLocator, '__rl'>,
			{
				parameter = DATA_TABLE_PARAMETER,
				node = EVALUATION_TRIGGER_NODE,
				...props
			}: {
				parameter?: typeof DATA_TABLE_PARAMETER;
				node?: typeof EVALUATION_TRIGGER_NODE;
				isValueExpression?: boolean;
				expressionComputedValue?: string;
			} = {},
		) =>
			renderComponent({
				props: {
					modelValue: { __rl: true, ...modelValue },
					parameter,
					path: `parameters.${parameter.name}`,
					node,
					displayTitle: 'Data table',
					expressionComputedValue: '',
					isValueExpression: false,
					...props,
				},
			});

		beforeEach(() => {
			dataTableStore = mockedStore(useDataTableStore);
			dataTableStore.fetchDataTableById.mockResolvedValue({
				id: TABLE_ID,
				projectId: 'project-1',
			} as DataTable);
		});

		it('links a list value without a cached url by looking the table up by id', async () => {
			const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
			const { getByTestId } = renderDataTableLocator({
				mode: 'list',
				value: TABLE_ID,
				cachedResultName: 'h1_asset_eval',
			});

			const link = await waitFor(() => getByTestId('rlc-open-resource-link'));
			expect(dataTableStore.fetchDataTableById).toHaveBeenCalledWith(TABLE_ID);

			await userEvent.click(link);
			expect(windowOpenSpy).toHaveBeenCalledWith(TABLE_URL, '_blank', 'noopener,noreferrer');
		});

		it('uses the cached url of a list value without a lookup', async () => {
			// Differs from the url a lookup would build, so the test shows which one is used.
			const cachedUrl = `/projects/cached-project/datatables/${TABLE_ID}`;
			const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
			const { getByTestId } = renderDataTableLocator({
				mode: 'list',
				value: TABLE_ID,
				cachedResultName: 'h1_asset_eval',
				cachedResultUrl: cachedUrl,
			});

			const link = await waitFor(() => getByTestId('rlc-open-resource-link'));
			await userEvent.click(link);

			expect(windowOpenSpy).toHaveBeenCalledWith(cachedUrl, '_blank', 'noopener,noreferrer');
			expect(dataTableStore.fetchDataTableById).not.toHaveBeenCalled();
		});

		it('links an id value on an Evaluation node', async () => {
			const { getByTestId } = renderDataTableLocator({ mode: 'id', value: TABLE_ID });

			expect(await waitFor(() => getByTestId('rlc-open-resource-link'))).toBeInTheDocument();
			expect(dataTableStore.fetchDataTableById).toHaveBeenCalledWith(TABLE_ID);
		});

		it('does not show a link when the table is not found', async () => {
			dataTableStore.fetchDataTableById.mockResolvedValue(null);
			const { queryByTestId } = renderDataTableLocator({
				mode: 'list',
				value: 'missing-table',
				cachedResultName: 'Missing table',
			});

			await flushPromises();

			expect(dataTableStore.fetchDataTableById).toHaveBeenCalledWith('missing-table');
			expect(queryByTestId('rlc-open-resource-link')).not.toBeInTheDocument();
		});

		it('does not show a link when no table is selected', async () => {
			const { queryByTestId } = renderDataTableLocator({ mode: 'list', value: '' });

			await flushPromises();

			expect(dataTableStore.fetchDataTableById).not.toHaveBeenCalled();
			expect(queryByTestId('rlc-open-resource-link')).not.toBeInTheDocument();
		});

		it('does not look up other resource locators on the same node', async () => {
			const { queryByTestId } = renderDataTableLocator(
				{ mode: 'list', value: 'sheet-1', cachedResultName: 'Sheet 1' },
				{ parameter: { ...DATA_TABLE_PARAMETER, name: 'documentId' } },
			);

			await flushPromises();

			expect(dataTableStore.fetchDataTableById).not.toHaveBeenCalled();
			expect(queryByTestId('rlc-open-resource-link')).not.toBeInTheDocument();
		});

		it('links a list value without a cached url on the Data table node', async () => {
			const { getByTestId } = renderDataTableLocator(
				{ mode: 'list', value: TABLE_ID, cachedResultName: 'h1_asset_eval' },
				{ node: DATA_TABLE_NODE },
			);

			expect(await waitFor(() => getByTestId('rlc-open-resource-link'))).toBeInTheDocument();
			expect(dataTableStore.fetchDataTableById).toHaveBeenCalledWith(TABLE_ID);
		});

		it('looks up the resolved id of a list-mode expression', async () => {
			const { getByTestId } = renderDataTableLocator(
				{ mode: 'list', value: '={{ $json.tableId }}' },
				{ isValueExpression: true, expressionComputedValue: TABLE_ID },
			);

			expect(await waitFor(() => getByTestId('rlc-open-resource-link'))).toBeInTheDocument();
			expect(dataTableStore.fetchDataTableById).toHaveBeenCalledWith(TABLE_ID);
		});

		it('uses a table the store already holds without a request', async () => {
			dataTableStore.dataTables = [{ id: TABLE_ID, projectId: 'project-1' } as DataTable];
			const { getByTestId } = renderDataTableLocator({
				mode: 'list',
				value: TABLE_ID,
				cachedResultName: 'h1_asset_eval',
			});

			expect(await waitFor(() => getByTestId('rlc-open-resource-link'))).toBeInTheDocument();
			expect(dataTableStore.fetchDataTableById).not.toHaveBeenCalled();
		});

		it('does not show a link when the lookup fails', async () => {
			dataTableStore.fetchDataTableById.mockRejectedValue(new Error('Network error'));
			const { queryByTestId } = renderDataTableLocator({
				mode: 'list',
				value: TABLE_ID,
				cachedResultName: 'h1_asset_eval',
			});

			await flushPromises();

			expect(dataTableStore.fetchDataTableById).toHaveBeenCalledWith(TABLE_ID);
			expect(queryByTestId('rlc-open-resource-link')).not.toBeInTheDocument();
		});
	});
});
