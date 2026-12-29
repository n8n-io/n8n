import { renderComponent } from '@/__tests__/render';
import { createTestWorkflowExecutionResponse } from '@/__tests__/mocks';
import * as workflowHelpers from '@/app/composables/useWorkflowHelpers';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { n8nLang } from '../plugins/codemirror/n8nLang';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { fireEvent, waitFor } from '@testing-library/vue';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, vi } from 'vitest';
import { defineComponent, h, ref, toValue } from 'vue';
import { useExpressionEditor } from './useExpressionEditor';
import { createRunExecutionData, Expression, ExpressionEngineError } from 'n8n-workflow';
import * as completionUtils from '../plugins/codemirror/completions/utils';

vi.mock('@/app/composables/useAutocompleteTelemetry', () => ({
	useAutocompleteTelemetry: vi.fn(),
}));

const mockNdvStoreValue = {
	activeNode: { type: 'n8n-nodes-base.test' },
};

vi.mock('@/features/ndv/shared/ndv.store', () => ({
	useNDVStore: vi.fn(() => mockNdvStoreValue),
	injectNDVStore: vi.fn(() => ({ value: mockNdvStoreValue })),
}));

let mockActiveExecution: IExecutionResponse | null = null;

vi.mock('@/app/stores/workflowExecutionState.store', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		injectWorkflowExecutionStateStore: vi.fn(() => ({
			// Plain accessor (not `computed`) so per-test reassignment of the
			// non-reactive `mockActiveExecution` is always picked up.
			get value() {
				return {
					activeExecution: mockActiveExecution,
					activeExecutionRunData: mockActiveExecution?.data?.resultData.runData,
				};
			},
		})),
	};
});

vi.mock(import('../plugins/codemirror/completions/utils'), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		isCredentialsModalOpen: vi.fn(() => false),
	};
});

describe('useExpressionEditor', () => {
	const mockResolveExpression = () => {
		const mock = vi.fn();
		vi.spyOn(workflowHelpers, 'useWorkflowHelpers').mockReturnValueOnce({
			...workflowHelpers.useWorkflowHelpers(),
			resolveExpression: mock,
		});

		return mock;
	};

	const renderExpressionEditor = async (
		options: Omit<Parameters<typeof useExpressionEditor>[0], 'editorRef'> = {},
	) => {
		let expressionEditor!: ReturnType<typeof useExpressionEditor>;
		const renderResult = renderComponent(
			defineComponent({
				setup() {
					const root = ref<HTMLElement>();
					expressionEditor = useExpressionEditor({ ...options, editorRef: root });

					return () => h('div', { ref: root, 'data-test-id': 'editor-root' });
				},
			}),
		);
		expect(renderResult.getByTestId('editor-root')).toBeInTheDocument();
		await waitFor(() => toValue(expressionEditor.editor));
		return { renderResult, expressionEditor };
	};

	beforeEach(() => {
		setActivePinia(createTestingPinia());
		mockActiveExecution = null;
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	test('should create an editor', async () => {
		const { expressionEditor } = await renderExpressionEditor();

		await waitFor(() => expect(toValue(expressionEditor.editor)).toBeInstanceOf(EditorView));
	});

	test('should calculate segments', async () => {
		mockResolveExpression().mockReturnValueOnce(15);

		const {
			expressionEditor: { segments },
		} = await renderExpressionEditor({
			editorValue: 'before {{ $json.test.length }} after',
			extensions: [n8nLang()],
		});

		await waitFor(() => {
			expect(toValue(segments.all)).toEqual([
				{
					from: 0,
					kind: 'plaintext',
					plaintext: 'before ',
					to: 7,
				},
				{
					error: null,
					from: 7,
					kind: 'resolvable',
					resolvable: '{{ $json.test.length }}',
					resolved: '15',
					state: 'valid',
					to: 30,
				},
				{
					from: 30,
					kind: 'plaintext',
					plaintext: ' after',
					to: 36,
				},
			]);

			expect(toValue(segments.resolvable)).toEqual([
				{
					error: null,
					from: 7,
					kind: 'resolvable',
					resolvable: '{{ $json.test.length }}',
					resolved: '15',
					state: 'valid',
					to: 30,
				},
			]);

			expect(toValue(segments.plaintext)).toEqual([
				{
					from: 0,
					kind: 'plaintext',
					plaintext: 'before ',
					to: 7,
				},
				{
					from: 30,
					kind: 'plaintext',
					plaintext: ' after',
					to: 36,
				},
			]);
		});
	});

	test('surfaces deprecated $getPairedItem as an error segment', async () => {
		mockResolveExpression();

		const {
			expressionEditor: { segments },
		} = await renderExpressionEditor({
			editorValue: '{{ $getPairedItem }}',
			extensions: [n8nLang()],
		});

		await waitFor(() => {
			expect(toValue(segments.resolvable)).toEqual([
				{
					error: expect.any(Error),
					from: 0,
					kind: 'resolvable',
					resolvable: '{{ $getPairedItem }}',
					resolved: '[$getPairedItem is deprecated and will be removed]',
					state: 'invalid',
					to: 20,
				},
			]);
		});
	});

	test('render [empty] when expression evaluates to an empty string', async () => {
		mockResolveExpression().mockReturnValueOnce('');

		const {
			expressionEditor: { segments },
		} = await renderExpressionEditor({
			editorValue: "{{ '' }}",
			extensions: [n8nLang()],
		});

		await waitFor(() => {
			expect(toValue(segments.all)).toEqual([
				{
					error: null,
					from: 0,
					kind: 'resolvable',
					resolvable: "{{ '' }}",
					resolved: '[empty]',
					state: 'valid',
					to: 8,
				},
			]);

			expect(toValue(segments.resolvable)).toEqual([
				{
					error: null,
					from: 0,
					kind: 'resolvable',
					resolvable: "{{ '' }}",
					resolved: '[empty]',
					state: 'valid',
					to: 8,
				},
			]);

			expect(toValue(segments.plaintext)).toEqual([]);
		});
	});

	test('does not render [empty] when expression evaluates to an empty string within a string', async () => {
		mockResolveExpression().mockReturnValueOnce('');

		const {
			expressionEditor: { segments },
		} = await renderExpressionEditor({
			editorValue: "before {{ '' }} after",
			extensions: [n8nLang()],
		});

		await waitFor(() => {
			expect(toValue(segments.all)).toEqual([
				{
					from: 0,
					kind: 'plaintext',
					plaintext: 'before ',
					to: 7,
				},
				{
					error: null,
					from: 7,
					kind: 'resolvable',
					resolvable: "{{ '' }}",
					resolved: '',
					state: 'valid',
					to: 15,
				},
				{
					from: 15,
					kind: 'plaintext',
					plaintext: ' after',
					to: 21,
				},
			]);

			expect(toValue(segments.resolvable)).toEqual([
				{
					error: null,
					from: 7,
					kind: 'resolvable',
					resolvable: "{{ '' }}",
					resolved: '',
					state: 'valid',
					to: 15,
				},
			]);

			expect(toValue(segments.plaintext)).toEqual([
				{
					from: 0,
					kind: 'plaintext',
					plaintext: 'before ',
					to: 7,
				},
				{
					from: 15,
					kind: 'plaintext',
					plaintext: ' after',
					to: 21,
				},
			]);
		});
	});

	describe('redacted execution data', () => {
		/**
		 * Redaction empties `item.json` and marks the item, so every expression that
		 * reads a field of it resolves to `undefined` until the user reveals.
		 */
		const createRedactedExecution = (canReveal = true) =>
			createTestWorkflowExecutionResponse({
				status: 'success',
				data: createRunExecutionData({
					redactionInfo: { isRedacted: true, reason: 'workflow_redaction_policy', canReveal },
					resultData: {
						runData: {
							Set: [
								{
									startTime: 0,
									executionTime: 1,
									executionIndex: 0,
									source: [],
									executionStatus: 'success',
									data: {
										main: [
											[
												{
													json: {},
													redaction: { redacted: true, reason: 'workflow_redaction_policy' },
												},
											],
										],
									},
								},
							],
						},
					},
				}),
			});

		test('shows a redacted reveal prompt instead of [undefined] when data is redacted', async () => {
			mockResolveExpression().mockReturnValueOnce(undefined);
			mockActiveExecution = createRedactedExecution();

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: '{{ $json.test }}',
				extensions: [n8nLang()],
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					{
						error: null,
						from: 0,
						kind: 'resolvable',
						resolvable: '{{ $json.test }}',
						resolved: 'Reveal data first to see value',
						state: 'redacted',
						to: 16,
					},
				]);
			});
		});

		test('shows a no-permission prompt when the user cannot reveal redacted data', async () => {
			mockResolveExpression().mockReturnValueOnce(undefined);
			mockActiveExecution = createRedactedExecution(false);

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: '{{ $json.test }}',
				extensions: [n8nLang()],
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					{
						error: null,
						from: 0,
						kind: 'resolvable',
						resolvable: '{{ $json.test }}',
						resolved: 'No permission to reveal redacted data',
						state: 'redacted',
						to: 16,
					},
				]);
			});
		});

		test('shows [undefined] for a redacted execution when the expression does not read item data', async () => {
			mockResolveExpression().mockReturnValueOnce(undefined);
			mockActiveExecution = createRedactedExecution();

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: '{{ $vars.test }}',
				extensions: [n8nLang()],
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					{
						error: null,
						from: 0,
						kind: 'resolvable',
						resolvable: '{{ $vars.test }}',
						resolved: '[undefined]',
						state: 'invalid',
						to: 16,
					},
				]);
			});
		});

		test('shows [undefined] when the expression is undefined and data is not redacted', async () => {
			mockResolveExpression().mockReturnValueOnce(undefined);

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: '{{ $json.test }}',
				extensions: [n8nLang()],
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					{
						error: null,
						from: 0,
						kind: 'resolvable',
						resolvable: '{{ $json.test }}',
						resolved: '[undefined]',
						state: 'invalid',
						to: 16,
					},
				]);
			});
		});
	});

	describe('expression engine unavailable', () => {
		test('shows a non-error preview not available state when no engine can evaluate', async () => {
			const engineError = new ExpressionEngineError({ reason: 'not_started' });
			mockResolveExpression().mockRejectedValueOnce(engineError);

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: '{{ (() => 1)() }}',
				extensions: [n8nLang()],
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					{
						error: engineError,
						from: 0,
						kind: 'resolvable',
						resolvable: '{{ (() => 1)() }}',
						resolved: '[Preview not available]',
						state: 'pending',
						to: 17,
					},
				]);
			});
		});

		test('keeps valid segments alongside unavailable ones in a mixed expression', async () => {
			const engineError = new ExpressionEngineError({ reason: 'not_started' });
			mockResolveExpression().mockResolvedValueOnce('Ada').mockRejectedValueOnce(engineError);

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: '{{ $json.name }} {{ (() => 1)() }}',
				extensions: [n8nLang()],
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					{
						error: null,
						from: 0,
						kind: 'resolvable',
						resolvable: '{{ $json.name }}',
						resolved: 'Ada',
						state: 'valid',
						to: 16,
					},
					{
						error: engineError,
						from: 17,
						kind: 'resolvable',
						resolvable: '{{ (() => 1)() }}',
						resolved: '[Preview not available]',
						state: 'pending',
						to: 34,
					},
				]);
			});
		});

		test('shows preview not available in the credential modal when standalone evaluation has no engine', async () => {
			const engineError = new ExpressionEngineError({ reason: 'not_started' });
			vi.spyOn(Expression, 'withStandaloneResolver').mockRejectedValueOnce(engineError);
			vi.spyOn(completionUtils, 'isCredentialsModalOpen').mockReturnValueOnce(true);

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: '{{ (() => 1)() }}',
				extensions: [n8nLang()],
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					{
						error: engineError,
						from: 0,
						kind: 'resolvable',
						resolvable: '{{ (() => 1)() }}',
						resolved: '[Preview not available]',
						state: 'pending',
						to: 17,
					},
				]);
			});
		});

		test('keeps standalone engine evaluation failures on the invalid error path in the credential modal', async () => {
			const engineError = new ExpressionEngineError({ cause: new Error('timeout') });
			vi.spyOn(Expression, 'withStandaloneResolver').mockRejectedValueOnce(engineError);
			vi.spyOn(completionUtils, 'isCredentialsModalOpen').mockReturnValueOnce(true);

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: '{{ (() => { while (true) {} })() }}',
				extensions: [n8nLang()],
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					{
						error: engineError,
						from: 0,
						kind: 'resolvable',
						resolvable: '{{ (() => { while (true) {} })() }}',
						resolved: '[The expression engine did not complete the evaluation]',
						state: 'invalid',
						to: 35,
					},
				]);
			});
		});
	});

	describe('readEditorValue()', () => {
		test('should return the full editor value (unresolved)', async () => {
			mockResolveExpression().mockReturnValueOnce(15);
			const {
				expressionEditor: { readEditorValue },
			} = await renderExpressionEditor({
				editorValue: 'before {{ $json.test.length }} after',
				extensions: [n8nLang()],
			});

			expect(readEditorValue()).toEqual('before {{ $json.test.length }} after');
		});
	});

	describe('setCursorPosition()', () => {
		test('should set cursor position to number correctly', async () => {
			const editorValue = 'text here';
			const {
				expressionEditor: { editor, setCursorPosition },
			} = await renderExpressionEditor({
				editorValue,
			});

			setCursorPosition(4);
			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(4));
		});

		test('should set cursor position to end correctly', async () => {
			const editorValue = 'text here';
			const correctPosition = editorValue.length;
			const {
				expressionEditor: { editor, setCursorPosition },
			} = await renderExpressionEditor({
				editorValue,
			});

			setCursorPosition('end');
			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(correctPosition));
		});

		test('should set cursor position to last expression correctly', async () => {
			const editorValue = 'text {{ $json.foo }} {{ $json.bar }} here';
			const correctPosition = editorValue.indexOf('bar') + 'bar'.length;
			const {
				expressionEditor: { editor, setCursorPosition },
			} = await renderExpressionEditor({
				editorValue,
				extensions: [n8nLang()],
			});

			setCursorPosition('lastExpression');
			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(correctPosition));
		});
	});

	describe('initialCursorPosition', () => {
		test('should place cursor inside the empty expression block when value is auto-converted', async () => {
			const editorValue = 'Hello {{  }}';
			const expectedPosition = editorValue.lastIndexOf(' }}');
			const {
				expressionEditor: { editor },
			} = await renderExpressionEditor({
				editorValue,
				initialCursorPosition: 'lastExpression',
				extensions: [n8nLang()],
			});

			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(expectedPosition));
		});

		test('should place cursor at end when option is "end"', async () => {
			const editorValue = 'text here';
			const {
				expressionEditor: { editor },
			} = await renderExpressionEditor({
				editorValue,
				initialCursorPosition: 'end',
			});

			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(editorValue.length));
		});

		test('should place cursor at the given numeric position', async () => {
			const editorValue = 'text here';
			const {
				expressionEditor: { editor },
			} = await renderExpressionEditor({
				editorValue,
				initialCursorPosition: 3,
			});

			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(3));
		});

		test('should keep the cursor position set by a click', async () => {
			const editorValue = 'text here';
			const {
				expressionEditor: { editor },
			} = await renderExpressionEditor({
				editorValue,
				initialCursorPosition: 'end',
			});

			const view = toValue(editor);
			if (!view) throw new Error('editor not created');
			await fireEvent.mouseDown(view.contentDOM);
			view.dispatch({ selection: EditorSelection.cursor(2) });
			view.focus();
			await new Promise((resolve) => requestAnimationFrame(resolve));

			expect(view.state.selection).toEqual(EditorSelection.single(2));
		});

		test('should default to position 0 when no option is provided', async () => {
			const editorValue = 'Hello {{  }}';
			const {
				expressionEditor: { editor },
			} = await renderExpressionEditor({
				editorValue,
				extensions: [n8nLang()],
			});

			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(0));
		});
	});

	describe('select()', () => {
		test('should select number range', async () => {
			const editorValue = 'text here';
			const {
				expressionEditor: { editor, select },
			} = await renderExpressionEditor({
				editorValue,
			});

			select(4, 7);
			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(4, 7));
		});

		test('should select until end', async () => {
			const editorValue = 'text here';
			const {
				expressionEditor: { editor, select },
			} = await renderExpressionEditor({
				editorValue,
			});

			select(4, 'end');
			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(4, 9));
		});
	});

	describe('selectAll()', () => {
		test('should select all', async () => {
			const editorValue = 'text here';
			const {
				expressionEditor: { editor, selectAll },
			} = await renderExpressionEditor({
				editorValue,
			});

			selectAll();
			expect(toValue(editor)?.state.selection).toEqual(EditorSelection.single(0, 9));
		});
	});

	describe('blur on click outside', () => {
		test('should blur when another element is clicked', async () => {
			const { renderResult, expressionEditor } = await renderExpressionEditor();

			const root = renderResult.getByTestId('editor-root');
			const input = root.querySelector('.cm-line') as HTMLDivElement;

			await userEvent.click(input);
			expect(expressionEditor.editor.value?.hasFocus).toBe(true);

			await fireEvent(document, new MouseEvent('click'));
			expect(expressionEditor.editor.value?.hasFocus).toBe(false);
		});

		test('should NOT blur when another element is clicked while selecting', async () => {
			const { renderResult, expressionEditor } = await renderExpressionEditor();

			const root = renderResult.getByTestId('editor-root');
			const input = root.querySelector('.cm-line') as HTMLDivElement;

			await userEvent.click(input);
			expect(expressionEditor.editor.value?.hasFocus).toBe(true);
			await fireEvent(input, new MouseEvent('mousedown', { bubbles: true }));

			await fireEvent(document, new MouseEvent('click'));
			expect(expressionEditor.editor.value?.hasFocus).toBe(true);
		});
	});

	describe('typing with an IME', () => {
		const HIGHLIGHT_DELAY_MS = 200;

		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const replaceTextBeforeCaret = (previousText: string, text: string) => {
			const caret = document.getSelection();
			if (!(caret?.focusNode instanceof Text)) throw new Error('caret is not in a text node');
			const { focusNode, focusOffset } = caret;
			const from = focusOffset - previousText.length;
			focusNode.replaceData(from, previousText.length, text);
			caret.collapse(focusNode, from + text.length);
		};

		const composeWithIme = async (contentDOM: HTMLElement, compositionSteps: string[]) => {
			await fireEvent.compositionStart(contentDOM);
			let composedText = '';
			for (const text of compositionSteps) {
				replaceTextBeforeCaret(composedText, text);
				await fireEvent.input(contentDOM, { inputType: 'insertCompositionText', data: text });
				await vi.advanceTimersByTimeAsync(HIGHLIGHT_DELAY_MS);
				composedText = text;
			}
			await fireEvent.compositionEnd(contentDOM, { data: composedText });
			await vi.advanceTimersByTimeAsync(HIGHLIGHT_DELAY_MS);
		};

		test('should keep the expression when text is composed after it', async () => {
			mockResolveExpression().mockReturnValue('sunny');
			const {
				expressionEditor: { editor, readEditorValue },
			} = await renderExpressionEditor({
				editorValue: 'Weather: {{ $json.weather }} today',
				initialCursorPosition: 'end',
				extensions: [n8nLang()],
			});
			const view = toValue(editor);
			if (!view) throw new Error('editor not created');
			view.focus();
			await vi.advanceTimersByTimeAsync(HIGHLIGHT_DELAY_MS);
			expect(view.contentDOM.querySelector('.cm-valid-resolvable')).toBeInTheDocument();

			await composeWithIme(view.contentDOM, ['あ', 'あん', '安心']);

			expect(readEditorValue()).toBe('Weather: {{ $json.weather }} today安心');
		});
	});

	describe('credential modal expression resolution', () => {
		test('should evaluate in the active engine when credentials modal is open, even with active node', async () => {
			const resolveWithoutWorkflowSpy = vi.spyOn(Expression, 'resolveWithoutWorkflow');
			const resolveStandalone = vi.fn().mockResolvedValue('***');
			const withStandaloneResolverSpy = vi
				.spyOn(Expression, 'withStandaloneResolver')
				.mockImplementation(async (fn) => await fn(resolveStandalone));
			const resolveExpressionMock = mockResolveExpression();
			vi.spyOn(completionUtils, 'isCredentialsModalOpen').mockReturnValueOnce(true);

			const secretsData = {
				$secrets: { awsSecretsManager: { cred: '***' } },
			};

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: "{{ $secrets.awsSecretsManager['cred'] }}",
				extensions: [n8nLang()],
				additionalData: secretsData,
			});

			await waitFor(() => {
				const resolvable = toValue(segments.resolvable);
				expect(resolvable).toHaveLength(1);
				expect(resolvable[0].state).toBe('valid');
			});

			expect(withStandaloneResolverSpy).toHaveBeenCalled();
			expect(resolveStandalone).toHaveBeenCalledWith(
				"{{ $secrets.awsSecretsManager['cred'] }}",
				secretsData,
			);
			expect(resolveWithoutWorkflowSpy).not.toHaveBeenCalled();
			expect(resolveExpressionMock).not.toHaveBeenCalled();
		});

		test('should defer previewing transformed external secrets until execution', async () => {
			vi.spyOn(completionUtils, 'isCredentialsModalOpen').mockReturnValueOnce(true);

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: "{{ JSON.parse($secrets.awsSecretsManager['cred']).password }}",
				extensions: [n8nLang()],
				additionalData: {
					$secrets: { awsSecretsManager: { cred: '*********' } },
				},
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					expect.objectContaining({
						resolved: '[evaluated during execution]',
						state: 'pending',
					}),
				]);
			});
		});

		test('should keep unknown external secret references invalid', async () => {
			vi.spyOn(completionUtils, 'isCredentialsModalOpen').mockReturnValueOnce(true);

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: "{{ JSON.parse($secrets.awsSecretsManager['name-with-typo']).password }}",
				extensions: [n8nLang()],
				additionalData: {
					$secrets: { awsSecretsManager: { cred: '*********' } },
				},
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					expect.objectContaining({
						resolved: '[secret not found]',
						state: 'invalid',
					}),
				]);
			});
		});

		test('should leave secret previews to the credential modal', async () => {
			mockResolveExpression();

			const {
				expressionEditor: { segments },
			} = await renderExpressionEditor({
				editorValue: "{{ JSON.parse($secrets.awsSecretsManager['cred']).password }}",
				extensions: [n8nLang()],
				additionalData: {
					$secrets: { awsSecretsManager: { cred: '*********' } },
				},
			});

			await waitFor(() => {
				expect(toValue(segments.resolvable)).toEqual([
					expect.objectContaining({
						resolved: '[undefined]',
						state: 'invalid',
					}),
				]);
			});
		});
	});
});
