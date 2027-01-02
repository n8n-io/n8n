import { nextTick } from 'vue';
import type { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { createTestingPinia } from '@pinia/testing';
import type { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import type { useSettingsStore } from '@n8n/stores/settings.store';
import ParameterInputFull from './ParameterInputFull.vue';
import { FROM_AI_AUTO_GENERATED_MARKER } from 'n8n-workflow';
import { fireEvent, waitFor } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestNodeProperties } from '@/__tests__/mocks';
import { parameterInputRegistry } from '@n8n/frontend-module-sdk';
import { NodeVersionNewParameterKey } from '@/app/constants';

const collectionOverhaul = vi.hoisted(() => ({ isEnabled: { value: false } }));
vi.mock('@/app/composables/useCollectionOverhaul', () => ({
	useCollectionOverhaul: () => collectionOverhaul,
}));

// Instantiates a store that derives the workflow id from the route. These tests run
// without a router, so resolve the id directly.
vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowId: () => computed(() => ''),
		useRouteWorkflowId: () => computed(() => ''),
	};
});

type Writeable<T> = { -readonly [P in keyof T]: T[P] };

let mockNdvState: Partial<ReturnType<typeof useNDVStore>>;
let mockNodeTypesState: Writeable<Partial<ReturnType<typeof useNodeTypesStore>>>;
let mockSettingsState: Writeable<Partial<ReturnType<typeof useSettingsStore>>>;

beforeEach(() => {
	mockNdvState = {
		hasInputData: true,
		activeNode: {
			id: '123',
			name: 'myParam',
			parameters: {},
			position: [0, 0],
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
	};
	mockNodeTypesState = {
		allNodeTypes: [],
		getNodeType: vi.fn().mockReturnValue({}),
		getAllNodeTypes: vi.fn().mockReturnValue({
			nodeTypes: {},
			init: async () => {},
			getByNameAndVersion: () => undefined,
		}),
	};
	mockSettingsState = {
		settings: {
			releaseChannel: 'stable',
		} as never,
		isEnterpriseFeatureEnabled: { externalSecrets: false } as never,
	};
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

vi.mock('@n8n/stores/settings.store', () => {
	return {
		useSettingsStore: vi.fn(() => mockSettingsState),
	};
});

const renderComponent = createComponentRenderer(ParameterInputFull, {
	pinia: createTestingPinia(),
	props: {
		path: 'myParam',
		value: '',
		parameter: createTestNodeProperties({
			displayName: 'My Param',
			name: 'myParam',
			type: 'string',
		}),
	},
});

describe('ParameterInputFull.vue', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should render basic parameter', async () => {
		const { getByTestId } = renderComponent();
		expect(getByTestId('parameter-input')).toBeInTheDocument();
	});

	it('should render parameter with override button inline', async () => {
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			codex: {
				categories: ['AI'],
				subcategories: { AI: ['Tools'] },
			},
		});
		const { getByTestId } = renderComponent();
		expect(getByTestId('parameter-input')).toBeInTheDocument();
		expect(getByTestId('from-ai-override-button')).toBeInTheDocument();
	});

	it('keeps explicit input modes separate from the parameter value', async () => {
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			codex: {
				categories: ['AI'],
				subcategories: { AI: ['Tools'] },
			},
		});
		const {
			findByDisplayValue,
			getByRole,
			getByText,
			getByTestId,
			queryByTestId,
			emitted,
			rerender,
		} = renderComponent({
			props: { inputMode: 'fixed', value: '=literal', displayOptions: true },
		});

		expect(await findByDisplayValue('=literal')).toBeInTheDocument();

		await fireEvent.click(getByText('Expression'));
		expect(emitted()['update:inputMode']).toEqual([['expression']]);

		await fireEvent.click(getByTestId('from-ai-override-button'));
		expect(emitted()['update:inputMode']).toEqual([['expression'], ['ai']]);
		expect(emitted().update).toBeUndefined();

		await rerender({ inputMode: 'ai' });
		expect(getByTestId('fromAI-override-field')).toBeInTheDocument();
		expect(queryByTestId('selectable-list-selectable-description')).not.toBeInTheDocument();

		await fireEvent.click(getByRole('button', { name: 'Edit value' }));
		expect(emitted()['update:inputMode']).toEqual([['expression'], ['ai'], ['fixed']]);
		expect(emitted().update).toBeUndefined();

		await rerender({
			inputMode: undefined,
			value: `={{ ${FROM_AI_AUTO_GENERATED_MARKER} $fromAI('myParam') }}`,
		});
		expect(getByTestId('selectable-list-selectable-description')).toBeInTheDocument();
	});

	it('does not offer a model override when disabled', () => {
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			codex: {
				categories: ['AI'],
				subcategories: { AI: ['Tools'] },
			},
		});
		const { queryByTestId } = renderComponent({ props: { disableFromAi: true } });

		expect(queryByTestId('from-ai-override-button')).not.toBeInTheDocument();
	});

	it('should render parameter with override button in options', async () => {
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			codex: {
				categories: ['AI'],
				subcategories: { AI: ['Tools'] },
			},
		});
		const { getByTestId } = renderComponent({
			props: {
				value: `={{
					'and the air is free'


				}}`,
			},
		});
		expect(getByTestId('parameter-input')).toBeInTheDocument();
		expect(getByTestId('from-ai-override-button')).toBeInTheDocument();
	});

	it('should render parameter with active override', async () => {
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			codex: {
				categories: ['AI'],
				subcategories: { AI: ['Tools'] },
			},
		});
		const { queryByTestId, getByTestId, getByRole, emitted } = renderComponent({
			props: {
				value: `={{ ${FROM_AI_AUTO_GENERATED_MARKER} $fromAI('myParam') }}`,
				disableFromAi: true,
			},
		});
		expect(getByTestId('fromAI-override-field')).toBeInTheDocument();
		expect(queryByTestId('override-button')).not.toBeInTheDocument();

		await fireEvent.click(getByRole('button', { name: 'Edit value' }));
		expect(emitted().update).toEqual([[{ node: 'myParam', name: 'myParam', value: '' }]]);
	});

	it('keeps validation issues visible in read-only parameters', () => {
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			codex: {
				categories: ['AI'],
				subcategories: { AI: ['Tools'] },
			},
		});
		const { getByTestId, queryByRole } = renderComponent({
			props: {
				value: `={{ ${FROM_AI_AUTO_GENERATED_MARKER} $fromAI('myParam') }}`,
				disableFromAi: true,
				isReadOnly: true,
				externalIssues: ["The model can't set the URL. Enter a fixed URL."],
			},
		});

		expect(getByTestId('fromAI-override-field')).toBeInTheDocument();
		expect(getByTestId('parameter-issues')).toBeInTheDocument();
		expect(queryByRole('button', { name: 'Edit value' })).not.toBeInTheDocument();
	});

	it('should render an existing fromAI override for static options parameters', async () => {
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			codex: {
				categories: ['AI'],
				subcategories: { AI: ['Tools'] },
			},
		});
		const { queryByTestId, getByTestId } = renderComponent({
			props: {
				value: `={{ ${FROM_AI_AUTO_GENERATED_MARKER} $fromAI('priorityId', 'Priority value', 'number') }}`,
				parameter: createTestNodeProperties({
					displayName: 'Priority',
					name: 'priorityId',
					type: 'options',
					options: [
						{ name: 'Urgent', value: 1 },
						{ name: 'No Priority', value: 0 },
					],
				}),
			},
		});

		expect(getByTestId('fromAI-override-field')).toBeInTheDocument();
		expect(queryByTestId('parameter-input')).not.toBeInTheDocument();
		expect(queryByTestId('from-ai-override-button')).not.toBeInTheDocument();
	});

	it('should not render an existing fromAI override for dynamic options parameters', async () => {
		mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
			codex: {
				categories: ['AI'],
				subcategories: { AI: ['Tools'] },
			},
		});
		const { queryByTestId, getByTestId } = renderComponent({
			props: {
				value: `={{ ${FROM_AI_AUTO_GENERATED_MARKER} $fromAI('teamId', 'Team ID', 'string') }}`,
				parameter: createTestNodeProperties({
					displayName: 'Team',
					name: 'teamId',
					type: 'options',
					typeOptions: {
						loadOptionsMethod: 'getTeams',
					},
				}),
			},
		});

		expect(queryByTestId('fromAI-override-field')).not.toBeInTheDocument();
		expect(getByTestId('parameter-input')).toBeInTheDocument();
	});

	it('should emit on wrapper hover', async () => {
		const { getByTestId, emitted } = renderComponent();
		const wrapper = getByTestId('input-label');

		await fireEvent.mouseEnter(wrapper);
		await nextTick();

		expect(emitted().hover).toEqual([[true]]);

		await fireEvent.mouseLeave(wrapper);
		await nextTick();

		expect(emitted().hover).toEqual([[true], [false]]);
	});

	describe('drag ghost position on a fixed input', () => {
		const targetRect = new DOMRect(85, 190, 360, 150);
		const inputRect = { left: 100, top: 200, width: 300, height: 30 };
		const ghostWidth = 40;
		const ghostHeight = 20;
		const fieldStyle = {
			padding: '4px 11px',
			fontFamily: 'Arial',
			fontSize: '14px',
			fontWeight: '500',
			lineHeight: '18px',
		};
		let preview: HTMLElement;
		let mirror: HTMLElement;

		const fieldsParameter = createTestNodeProperties({
			displayName: 'Fields To Include',
			name: 'fieldsToInclude',
			type: 'string',
			default: '',
			requiresDataPath: 'multiple',
		});

		beforeEach(() => {
			preview = document.createElement('div');
			preview.dataset.dragPreview = 'mapping';
			const pill = document.createElement('div');
			vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue(
				new DOMRect(0, 0, ghostWidth, ghostHeight),
			);
			preview.append(pill);
			document.body.append(preview);
		});

		afterEach(() => {
			preview.remove();
			vi.restoreAllMocks();
		});

		const startMappingDrag = () => {
			mockNdvState.isDraggableDragging = true;
			mockNdvState.draggableType = 'mapping';
			mockNdvState.draggable = {
				isDragging: true,
				type: 'mapping',
				data: '{{ $json.age }}',
				dimensions: new DOMRect(0, 0, 500, 50),
				activeTarget: null,
			};
			mockNdvState.setDraggableTarget = vi.fn();
		};

		const hoverDropTarget = async (
			value: string,
			{
				parameter = fieldsParameter,
				rect = inputRect,
				markerX = 90,
				markerY = 0,
				scrollLeft = 0,
				scrollHeight = rect.height,
			}: {
				parameter?: typeof fieldsParameter;
				rect?: typeof inputRect;
				markerX?: number;
				markerY?: number;
				scrollLeft?: number;
				scrollHeight?: number;
			} = {},
		) => {
			startMappingDrag();
			const { getByTestId, getByRole } = renderComponent({
				props: { path: parameter.name, parameter, value },
			});

			const field = getByRole('textbox');
			Object.assign(field.style, fieldStyle);
			field.scrollLeft = scrollLeft;
			vi.spyOn(field, 'clientHeight', 'get').mockReturnValue(rect.height);
			vi.spyOn(field, 'scrollHeight', 'get').mockReturnValue(scrollHeight);
			vi.spyOn(field, 'getBoundingClientRect').mockReturnValue(
				new DOMRect(rect.left, rect.top, rect.width, rect.height),
			);
			// jsdom has no text layout. Supply the marker position and check what the browser measures.
			vi.spyOn(HTMLSpanElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
				this: HTMLSpanElement,
			) {
				mirror = this.parentElement!;
				return markerX;
			});
			vi.spyOn(HTMLSpanElement.prototype, 'offsetTop', 'get').mockReturnValue(markerY);

			// The DraggableTarget root is the direct child of the input label
			const inputLabel = getByTestId('input-label');
			let dropTarget = getByTestId('parameter-input');
			while (dropTarget.parentElement && dropTarget.parentElement !== inputLabel) {
				dropTarget = dropTarget.parentElement;
			}
			vi.spyOn(dropTarget, 'getBoundingClientRect').mockReturnValue(targetRect);

			await fireEvent.mouseEnter(dropTarget);
			await nextTick();

			const calls = vi.mocked(mockNdvState.setDraggableTarget!).mock.calls;
			const target = calls[calls.length - 1]?.[0];
			expect(target).toBeTruthy();
			return target!.stickyPosition;
		};

		it('snaps the ghost to the start of an empty field', async () => {
			const stickyPosition = await hoverDropTarget('');

			expect(stickyPosition).toEqual([inputRect.left + 3, inputRect.top + 3]);
		});

		it('snaps after the existing fields when dragging a wide table header', async () => {
			const stickyPosition = await hoverDropTarget('name, email', { markerX: 90 });

			expect(mirror.textContent).toBe('name, email, ');
			expect(mirror.style).toMatchObject(fieldStyle);
			expect(mirror.isConnected).toBe(false);
			expect(stickyPosition).toEqual([inputRect.left + 90, inputRect.top + 3]);
		});

		it('snaps after a fixed string and the space before the mapped expression', async () => {
			const stickyPosition = await hoverDropTarget('Hello', {
				parameter: createTestNodeProperties({ name: 'value', type: 'string' }),
				markerX: 50,
			});

			expect(stickyPosition).toEqual([inputRect.left + 50, inputRect.top + 3]);
			expect(mirror.textContent).toBe('Hello ');
		});

		it('measures a masked textarea without copying its value into the mirror', async () => {
			await hoverDropTarget('abc\ndef', {
				parameter: createTestNodeProperties({ type: 'string', typeOptions: { password: true } }),
			});

			expect(mirror.textContent).toBe('•••\n••••');
		});

		it('accounts for horizontal scroll', async () => {
			const stickyPosition = await hoverDropTarget('name, email', { markerX: 310, scrollLeft: 65 });

			expect(stickyPosition).toEqual([inputRect.left + 245, inputRect.top + 3]);
		});

		it('scrolls to the last line before positioning the ghost', async () => {
			const textareaRect = { ...inputRect, height: 68 };
			const stickyPosition = await hoverDropTarget('name,\nemail', {
				rect: textareaRect,
				markerX: 55,
				markerY: 58,
				scrollHeight: 86,
			});

			expect(mirror.textContent).toBe('name,\nemail, ');
			expect(stickyPosition).toEqual([textareaRect.left + 55, textareaRect.top + 40]);
		});

		it('keeps the ghost inside the textarea when the value has more lines than it shows', async () => {
			const textareaRect = { ...inputRect, height: 100 };
			const stickyPosition = await hoverDropTarget(
				Array.from({ length: 10 }, (_, i) => `field${i}`).join(',\n'),
				{ rect: textareaRect, markerY: 165 },
			);

			expect(stickyPosition![1]).toBe(textareaRect.top + textareaRect.height - ghostHeight - 3);
		});

		it('keeps the ghost inside the input when the existing fields are wider than it', async () => {
			const stickyPosition = await hoverDropTarget('a'.repeat(200), { markerX: 1200 });

			expect(stickyPosition).toEqual([
				inputRect.left + inputRect.width - ghostWidth - 3,
				inputRect.top + 3,
			]);
		});

		it('keeps the ghost at the start of a field whose value is replaced on drop', async () => {
			const stickyPosition = await hoverDropTarget('name', {
				parameter: createTestNodeProperties({
					displayName: 'Field To Split Out',
					name: 'fieldToSplitOut',
					type: 'string',
					default: '',
					requiresDataPath: 'single',
				}),
			});

			expect(stickyPosition).toEqual([targetRect.left + 3, targetRect.top + 3]);
		});
	});

	// Guards the three capability reads in this component. Each test pairs a baseline
	// with the flag set, so reverting a read back to the literal
	// `isResourceLocator` list flips the flagged case and fails here.
	describe('new parameter tag', () => {
		const provide = {
			[NodeVersionNewParameterKey as symbol]: (path: string) => path === 'parameters.myParam',
		};

		afterEach(() => {
			collectionOverhaul.isEnabled.value = false;
		});

		it.each([
			['a string parameter', 'string', ''],
			['a boolean parameter with the inline switch', 'boolean', false],
		] as const)('shows the tag on the label of %s', (_, type, value) => {
			collectionOverhaul.isEnabled.value = true;
			const parameter = createTestNodeProperties({
				displayName: 'My Param',
				name: 'myParam',
				type,
			});

			const tagged = renderComponent({
				props: { path: 'parameters.myParam', value, parameter },
				global: { provide },
			});
			expect(tagged.getByText('My Param').parentElement).toContainElement(
				tagged.getByTestId('parameter-new-tag'),
			);
			tagged.unmount();

			const other = renderComponent({
				props: { path: 'parameters.options.myParam', value, parameter },
				global: { provide },
			});
			expect(other.queryByTestId('parameter-new-tag')).not.toBeInTheDocument();
		});

		it('hides the tag while the inline switch label shows its options on hover', async () => {
			collectionOverhaul.isEnabled.value = true;
			const { getByTestId, queryByTestId } = renderComponent({
				props: {
					path: 'parameters.myParam',
					value: false,
					parameter: createTestNodeProperties({
						displayName: 'My Param',
						name: 'myParam',
						type: 'boolean',
					}),
				},
				global: { provide },
			});
			const wrapper = getByTestId('input-label').parentElement as HTMLElement;

			expect(getByTestId('parameter-new-tag')).toBeInTheDocument();

			await fireEvent.mouseEnter(wrapper);
			expect(queryByTestId('parameter-new-tag')).not.toBeInTheDocument();

			await fireEvent.mouseLeave(wrapper);
			expect(getByTestId('parameter-new-tag')).toBeInTheDocument();
		});

		it('hides the tag while the block label shows its options on focus', async () => {
			mockNdvState.setMappableNDVInputFocus = vi.fn();
			mockNdvState.setFocusedInputPath = vi.fn();
			const { getByTestId, queryByTestId, getByRole } = renderComponent({
				props: { path: 'parameters.myParam', value: '' },
				global: { provide },
			});

			expect(getByTestId('parameter-new-tag')).toBeInTheDocument();

			await fireEvent.focus(getByRole('textbox'));
			await waitFor(() => expect(queryByTestId('parameter-new-tag')).not.toBeInTheDocument());

			await fireEvent.blur(getByRole('textbox'));
			await waitFor(() => expect(getByTestId('parameter-new-tag')).toBeInTheDocument());
		});

		it('keeps the tag on the block label on hover', async () => {
			const { getByTestId } = renderComponent({
				props: { path: 'parameters.myParam', value: '' },
				global: { provide },
			});

			await fireEvent.mouseEnter(getByTestId('input-label'));

			expect(getByTestId('parameter-new-tag')).toBeInTheDocument();
		});

		it('shows no tag when the label is hidden', () => {
			const { queryByTestId } = renderComponent({
				props: { path: 'parameters.myParam', hideLabel: true },
				global: { provide },
			});

			expect(queryByTestId('parameter-new-tag')).not.toBeInTheDocument();
		});
	});

	describe('module-contributed capabilities', () => {
		const contributedInput = { render: () => null };

		const asAiToolNode = () => {
			mockNodeTypesState.getNodeType = vi.fn().mockReturnValue({
				codex: { categories: ['AI'], subcategories: { AI: ['Tools'] } },
			});
		};

		afterEach(() => {
			parameterInputRegistry.clear();
		});

		describe('ownsFromAiOverride', () => {
			it('offers the from-AI override to a contributed input that does not claim it', () => {
				asAiToolNode();
				parameterInputRegistry.register({ type: 'string', component: contributedInput });

				const { getByTestId } = renderComponent();

				expect(getByTestId('from-ai-override-button')).toBeInTheDocument();
			});

			it('hides the shell override when the contributed input owns it', () => {
				asAiToolNode();
				parameterInputRegistry.register({
					type: 'string',
					component: contributedInput,
					capabilities: { ownsFromAiOverride: true },
				});

				const { queryByTestId } = renderComponent();

				expect(queryByTestId('from-ai-override-button')).not.toBeInTheDocument();
			});
		});

		describe('disableDrop', () => {
			// `DraggableTarget` only reports `droppable` mid-drag, and that flag reaches
			// the DOM as the `droppable` class on the parameter input.
			const startMappingDrag = () => {
				mockNdvState.isDraggableDragging = true;
				mockNdvState.draggableType = 'mapping';
				mockNdvState.draggable = {
					isDragging: true,
					type: 'mapping',
					data: '',
					dimensions: { width: 0, height: 0 },
					activeTarget: null,
					stickyPosition: null,
				} as never;
				mockNdvState.setDraggableTarget = vi.fn();
			};

			it('accepts a drop for a contributed input that does not disable it', () => {
				startMappingDrag();
				parameterInputRegistry.register({ type: 'string', component: contributedInput });

				const { container } = renderComponent();

				expect(container.querySelector('.droppable')).toBeInTheDocument();
			});

			it('refuses the drop when the contributed input disables it', () => {
				startMappingDrag();
				parameterInputRegistry.register({
					type: 'string',
					component: contributedInput,
					capabilities: { disableDrop: true },
				});

				const { container } = renderComponent();

				expect(container.querySelector('.droppable')).not.toBeInTheDocument();
			});
		});

		describe('ownsExpressionRendering', () => {
			// A list-only parameter is where the two paths diverge: the flagged path
			// derives the selector from the modes, the default path does not look at them.
			const listOnlyParameter = createTestNodeProperties({
				displayName: 'My Param',
				name: 'myParam',
				type: 'string',
				modes: [{ displayName: 'From list', name: 'list', type: 'list' }],
			});

			it('keeps the expression selector for a contributed input that does not own expression rendering', () => {
				parameterInputRegistry.register({ type: 'string', component: contributedInput });

				const { getByTestId } = renderComponent({
					props: { parameter: listOnlyParameter, displayOptions: true },
				});

				expect(getByTestId('radio-button-expression')).toBeInTheDocument();
			});

			it('drops the expression selector for a list-only parameter when the input owns expression rendering', () => {
				parameterInputRegistry.register({
					type: 'string',
					component: contributedInput,
					capabilities: { ownsExpressionRendering: true },
				});

				const { queryByTestId } = renderComponent({
					props: { parameter: listOnlyParameter, displayOptions: true },
				});

				expect(queryByTestId('radio-button-expression')).not.toBeInTheDocument();
			});
		});
	});
});
