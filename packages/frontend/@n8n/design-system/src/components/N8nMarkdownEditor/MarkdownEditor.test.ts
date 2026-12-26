import userEvent from '@testing-library/user-event';
import { fireEvent, render, waitFor } from '@testing-library/vue';
import type { Editor } from '@tiptap/core';

import N8nMarkdownEditor from './MarkdownEditor.vue';

vi.mock('@tiptap/vue-3/menus', function mockTiptapMenus() {
	return {
		BubbleMenu: {
			name: 'BubbleMenu',
			template: '<div data-test-id="markdown-editor-bubble-menu"><slot /></div>',
		},
	};
});

describe('components/N8nMarkdownEditorToolbar', () => {
	it('renders the toolbar from toggle groups by default', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
			},
		});

		await waitFor(() => expect(wrapper.getByTestId('markdown-editor-toolbar')).toBeInTheDocument());

		/** NOTE(@heymynameisrob): These are the defaults we always want.  */
		expect(wrapper.getByRole('button', { name: 'Bold' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Italic' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Strikethrough' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Text' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Bullet list' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Task list' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Code block' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Blockquote' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
		expect(wrapper.getByRole('button', { name: 'Redo' })).toBeInTheDocument();
	});

	it('shows the toolbar as always visible and pads content by default', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
			},
		});

		await waitFor(() => expect(wrapper.getByTestId('markdown-editor-toolbar')).toBeInTheDocument());

		expect(wrapper.getByTestId('markdown-editor-toolbar')).toHaveClass('alwaysVisible');
		expect(
			wrapper.container.querySelector('[data-test-id="n8n-markdown-editor-content"]')
				?.parentElement,
		).toHaveClass('padTop');
	});

	it('uses the contained variant by default', () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
			},
		});

		expect(wrapper.getByTestId('n8n-markdown-editor')).toHaveClass('contained');
	});

	it('uses a transparent toolbar background for the ghost variant', () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				variant: 'ghost',
			},
		});

		expect(wrapper.getByTestId('n8n-markdown-editor')).toHaveClass('ghost');
	});

	it('hides the toolbar when showToolbar is never', () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				showToolbar: 'never',
			},
		});

		expect(wrapper.queryByTestId('markdown-editor-toolbar')).not.toBeInTheDocument();
	});

	it('renders the toolbar when showToolbar is always', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				showToolbar: 'always',
			},
		});

		await waitFor(() => expect(wrapper.getByTestId('markdown-editor-toolbar')).toBeInTheDocument());
		expect(wrapper.getByRole('button', { name: 'Text' })).toBeInTheDocument();
	});

	it('reserves content space for the hover toolbar', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				showToolbar: 'hover',
			},
		});

		await waitFor(() => expect(wrapper.getByTestId('markdown-editor-toolbar')).toBeInTheDocument());
		expect(wrapper.getByTestId('n8n-markdown-editor-content').parentElement).toHaveClass('padTop');
	});

	it('renders the floating toolbar in a TipTap bubble menu', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				showToolbar: 'floating',
			},
		});

		await waitFor(() =>
			expect(wrapper.getByTestId('markdown-editor-bubble-menu')).toBeInTheDocument(),
		);
		expect(wrapper.getByTestId('markdown-editor-toolbar')).toHaveClass('floating');
		expect(wrapper.getByRole('button', { name: 'Bold' })).toBeInTheDocument();
	});

	it('keeps raw mode inactive and hides its toggle for the floating toolbar', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				showToolbar: 'floating',
			},
		});

		await waitFor(() =>
			expect(wrapper.getByTestId('markdown-editor-bubble-menu')).toBeInTheDocument(),
		);
		expect(wrapper.queryByTestId('n8n-markdown-editor-raw-content')).not.toBeInTheDocument();
		expect(wrapper.queryByRole('button', { name: 'Raw markdown' })).not.toBeInTheDocument();
	});

	it('does not add fixed-toolbar padding for the floating toolbar', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				showToolbar: 'floating',
			},
		});

		await waitFor(() =>
			expect(wrapper.getByTestId('n8n-markdown-editor-content')).toBeInTheDocument(),
		);
		expect(wrapper.getByTestId('n8n-markdown-editor-content').parentElement).not.toHaveClass(
			'padTop',
		);
	});

	it('disables toolbar controls when editor is disabled', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				disabled: true,
			},
		});

		await waitFor(() => expect(wrapper.getByTestId('markdown-editor-toolbar')).toBeInTheDocument());

		expect(wrapper.getByRole('button', { name: 'Bold' })).toBeDisabled();
		expect(wrapper.getByRole('button', { name: 'Undo' })).toBeDisabled();
	});
});

describe('components/N8nMarkdownEditor', () => {
	afterEach(function restoreMocks() {
		vi.restoreAllMocks();
	});

	const getEditorElement = (container: Element) =>
		container.querySelector<HTMLElement>('[data-test-id="n8n-markdown-editor-content"]');

	const renderEditor = async (modelValue: string) => {
		let editor: Editor | undefined;
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue,
				placeholder: 'Write instructions...',
				showToolbar: 'never',
				onReady: (readyEditor: Editor) => {
					editor = readyEditor;
				},
			},
		});

		await waitFor(() => expect(getEditorElement(wrapper.container)).toBeInTheDocument());
		await waitFor(() => expect(editor).toBeDefined());

		return { wrapper, editor: editor as Editor };
	};

	it('registers one link extension that does not open links on click', async () => {
		const { editor } = await renderEditor('[n8n](https://n8n.io)');
		const linkExtensions = editor.extensionManager.extensions.filter(
			(extension) => extension.name === 'link',
		);

		expect(linkExtensions).toHaveLength(1);
		expect(linkExtensions[0].options.openOnClick).toBe(false);
	});

	it('renders the editor', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
			},
		});

		await waitFor(() => expect(getEditorElement(wrapper.container)).toBeInTheDocument());
		expect(getEditorElement(wrapper.container)).toHaveTextContent('Content');
	});

	it.each(['', 'Content'])(
		'keeps text edits from the editor DOM with initial content %j',
		async (initialContent) => {
			const { wrapper, editor } = await renderEditor(initialContent);
			const paragraph = getEditorElement(wrapper.container)!.querySelector('p')!;
			const updatedContent = `${initialContent}x`;

			// Browser typing changes the DOM before ProseMirror reads the new text.
			paragraph.textContent = updatedContent;

			await waitFor(() => expect(editor.getMarkdown()).toBe(updatedContent));
			expect(wrapper.emitted<string[]>('update:modelValue').at(-1)?.[0]).toBe(updatedContent);

			await wrapper.rerender({ modelValue: updatedContent, showToolbar: 'never' });
			expect(getEditorElement(wrapper.container)).toHaveTextContent(updatedContent);
		},
	);

	it('hooks into Tiptap MarkdownManager.encodeTextForMarkdown on serialize', async () => {
		const { editor } = await renderEditor('');
		const manager = editor.markdown;
		if (!manager) throw new Error('Expected editor.markdown to be initialized');

		expect(typeof Reflect.get(Object.getPrototypeOf(manager), 'encodeTextForMarkdown')).toBe(
			'function',
		);

		const seenParents: Array<string | undefined> = [];
		const original = Reflect.get(manager, 'encodeTextForMarkdown') as (
			text: string,
			node: { type?: string; text?: string },
			parentNode?: { type?: string },
		) => string;
		const spy = vi.fn(
			(
				text: string,
				node: { type?: string; text?: string },
				parentNode?: { type?: string },
			): string => {
				seenParents.push(parentNode?.type);
				return original(text, node, parentNode);
			},
		);
		Reflect.set(manager, 'encodeTextForMarkdown', spy);

		const serialized = manager.serialize({
			type: 'doc',
			content: [{ type: 'paragraph', content: [{ type: 'text', text: 'detect_anomalies' }] }],
		});

		expect(spy).toHaveBeenCalledTimes(1);
		expect(seenParents).toEqual(['paragraph']);
		expect(serialized).toBe('detect_anomalies');
	});

	it('skips re-serializing when modelValue echoes the emitted update', async () => {
		const { wrapper, editor } = await renderEditor('Call detect_anomalies');
		const getMarkdownSpy = vi.spyOn(editor, 'getMarkdown');

		editor.commands.insertContentAt(editor.state.doc.content.size - 1, '.');
		expect(getMarkdownSpy).toHaveBeenCalledTimes(1);

		await wrapper.rerender({ modelValue: 'Call detect_anomalies.', showToolbar: 'never' });
		expect(getMarkdownSpy).toHaveBeenCalledTimes(1);

		await wrapper.rerender({ modelValue: 'External update', showToolbar: 'never' });
		expect(getEditorElement(wrapper.container)).toHaveTextContent('External update');
	});

	it('preserves instruction text after a one-character edit', async () => {
		// AGENT-1109: A UI edit must not change identifiers or placeholders.
		const instructions =
			'Call detect_anomalies(as_of) for github_* and custom:<metric_id> & report results';
		const { wrapper } = await renderEditor(instructions);
		const paragraph = getEditorElement(wrapper.container)!.querySelector('p')!;
		const updatedInstructions = `${instructions}.`;

		expect(paragraph).toHaveTextContent(instructions);
		expect(wrapper.emitted('update:modelValue')).toBeUndefined();

		// Browser typing changes the DOM before ProseMirror reads the new text.
		paragraph.textContent = updatedInstructions;

		await waitFor(() =>
			expect(wrapper.emitted<string[]>('update:modelValue')?.at(-1)?.[0]).toBe(updatedInstructions),
		);

		expect(paragraph).toHaveTextContent(updatedInstructions);
	});

	it.each([
		'Use C:\\reports\\daily, an unmatched `, github_*, [metric_id], a~b, <x> & > 0',
		'Use **detect_anomalies(as_of)** for github_* and custom:<metric_id> & report results',
		'Use `github_* &lt;metric_id&gt;`\n\n```text\nC:\\reports\\daily github_* <metric_id> &lt; &\n```\n\nFinish',
	])('keeps literal characters and code after repeated edits: %s', async (instructions) => {
		const { wrapper, editor } = await renderEditor(instructions);

		for (const suffix of ['.', '..']) {
			editor.commands.insertContentAt(editor.state.doc.content.size - 1, '.');
			const updatedInstructions = `${instructions}${suffix}`;
			expect(wrapper.emitted<string[]>('update:modelValue').at(-1)?.[0]).toBe(updatedInstructions);
			await wrapper.rerender({ modelValue: updatedInstructions, showToolbar: 'never' });
			editor.commands.setContent(updatedInstructions, {
				contentType: 'markdown',
				emitUpdate: false,
			});
			expect(editor.getMarkdown()).toBe(updatedInstructions);
		}
	});

	it.each([
		'Use \\*literal\\* and \\`ticks\\` with identifier_a',
		'\\* item with identifier_a',
		'Before\n\\* item with identifier_a',
		'Before\n  \\* item with identifier_a',
		'\\* **item** with identifier_a',
		'**github_\\*** and identifier_a',
		'**github_\\*\\*** and identifier_a',
		'**C:\\reports\\\\** and identifier_a',
		'Use [run_bigquery](https://example.com/run_bigquery) with identifier_a',
		'Use [a\\]b](https://example.com) with identifier_a',
		'Use [see \\[1](https://example.com) with identifier_a',
		'[a\\]b identifier_a](https://example.com)',
		'[a\\]b\\]](https://example.com) with identifier_a',
		'[\\]a](https://example.com) with identifier_a',
		'[**a\\]b**](https://example.com) with identifier_a',
		'[<metric_id> a\\]b](https://example.com) with identifier_a',
		'[a\\\\\\]b](https://example.com) with identifier_a',
		'\\> literal quote with identifier_a',
		'Before\n  \\> literal quote with identifier_a',
		'Use <metric>**literal**</metric> with identifier_a',
		'| Key | Value |\n| --- | --- |\n| metric_id | A & <metric_id> |\n\nFinish identifier_a',
	])('keeps Markdown structure after saving and loading: %s', async (instructions) => {
		const { editor } = await renderEditor(instructions);

		for (let edit = 0; edit < 2; edit++) {
			editor.commands.insertContentAt(editor.state.doc.content.size - 1, '.');
			const document = editor.getJSON();
			const markdown = editor.getMarkdown();

			editor.commands.setContent(markdown, { contentType: 'markdown' });

			expect(editor.getJSON()).toEqual(document);
			expect(editor.getMarkdown()).toBe(markdown);
			expect(markdown).toContain('identifier_a.');
		}
	});

	it('does not add line-start escapes to mid-line punctuation or plain bracket notes', async () => {
		const { editor } = await renderEditor(
			'[NOTE]: Call detect_anomalies(as_of)\n\n**bold** > 0 and **bold** * item',
		);
		editor.commands.insertContentAt(editor.state.doc.content.size - 1, '.');

		expect(editor.getMarkdown()).toBe(
			'[NOTE]: Call detect_anomalies(as_of)\n\n**bold** > 0 and **bold** * item.',
		);
	});

	it.each([
		{
			name: 'heading',
			initial: '# Check detect_anomalies',
			expected: '# Check detect_anomalies now',
		},
		{
			name: 'bullet list item',
			initial: '- Call detect_anomalies(as_of)\n- Check github_*',
			expected: '- Call detect_anomalies(as_of)\n- Check github_* now',
		},
		{
			name: 'table cell',
			initial: '| Key | Value |\n| --- | --- |\n| metric_id | A & <metric_id> |',
			expected: '| metric_id | A & <metric_id> now |',
		},
	])(
		'keeps identifiers unescaped when typing a spaced word at the end of a $name',
		async ({ initial, expected }) => {
			const { editor } = await renderEditor(initial);
			let endPos = editor.state.doc.content.size - 1;
			while (endPos > 0 && !editor.state.doc.resolve(endPos).parent.isTextblock) {
				endPos -= 1;
			}

			for (const char of ' now') {
				editor.view.dispatch(editor.state.tr.insertText(char, endPos, endPos));
				endPos += 1;
			}

			expect(editor.getMarkdown().trim()).toContain(expected);
		},
	);

	it('patches only the edited occurrence when identical text appears in multiple blocks', async () => {
		const initial = [
			'Always check detect_anomalies(as_of).',
			'',
			'Middle github_* note.',
			'',
			'Always check detect_anomalies(as_of).',
		].join('\n');
		const { editor } = await renderEditor(initial);

		editor.commands.insertContentAt(editor.state.doc.content.size - 1, '!');

		expect(editor.getMarkdown()).toBe(
			[
				'Always check detect_anomalies(as_of).',
				'',
				'Middle github_* note.',
				'',
				'Always check detect_anomalies(as_of).!',
			].join('\n'),
		);
	});

	it('preserves identifiers when typing into an empty editor', async () => {
		const { editor } = await renderEditor('');
		const text = 'Call detect_anomalies(as_of)';

		for (const char of text) {
			const pos = editor.state.doc.content.size - 1;
			editor.view.dispatch(editor.state.tr.insertText(char, pos, pos));
		}

		expect(editor.getMarkdown()).toBe(text);
	});

	it('preserves identifiers across undo and redo', async () => {
		const initial = 'Call detect_anomalies(as_of)';
		const { editor } = await renderEditor(initial);

		editor.commands.insertContentAt(editor.state.doc.content.size - 1, '!');
		expect(editor.getMarkdown()).toBe(`${initial}!`);

		editor.commands.undo();
		expect(editor.getMarkdown()).toBe(initial);

		editor.commands.redo();
		expect(editor.getMarkdown()).toBe(`${initial}!`);
	});

	it('preserves original Markdown when appending plain text after a trailing link', async () => {
		const { editor } = await renderEditor('Call [detect_anomalies](https://example.com)');
		const pos = editor.state.doc.content.size - 1;

		editor.view.dispatch(editor.state.tr.insert(pos, editor.schema.text('.')));

		expect(editor.getMarkdown()).toBe('Call [detect_anomalies](https://example.com).');
	});

	it('shows original Markdown verbatim when toggling raw mode without editing', async () => {
		const user = userEvent.setup();
		const instructions =
			'Call detect_anomalies(as_of) for github_* and custom:<metric_id> & report results';
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: instructions,
			},
		});

		await user.click(await wrapper.findByRole('button', { name: 'Raw markdown' }));

		expect(wrapper.getByTestId('n8n-markdown-editor-raw-content')).toHaveValue(instructions);
	});

	it('escapes recognized HTML tags while keeping nearby identifiers unescaped', async () => {
		const { editor } = await renderEditor('Check detect_anomalies');
		const pos = editor.state.doc.content.size - 1;

		editor.view.dispatch(editor.state.tr.insertText(' <em>', pos, pos));

		const document = editor.getJSON();
		const markdown = editor.getMarkdown();
		expect(markdown).toBe('Check detect_anomalies &lt;em&gt;');

		editor.commands.setContent(markdown, { contentType: 'markdown' });
		expect(editor.getJSON()).toEqual(document);
	});

	it('keeps identifiers unescaped when editing a link label that matches its URL', async () => {
		const { editor } = await renderEditor('Use [run_bigquery](https://example.com/run_bigquery)');
		editor.view.dispatch(editor.state.tr.insertText('_v2', 17, 17));

		expect(editor.getMarkdown()).toBe('Use [run_bigquery_v2](https://example.com/run_bigquery)');
	});

	it('keeps identifiers unescaped across structural formatting and paragraph splits', async () => {
		const { editor } = await renderEditor('Call detect_anomalies now');
		editor.commands.setTextSelection({ from: 1, to: 5 });
		editor.commands.toggleBold();
		expect(editor.getMarkdown()).toBe('**Call** detect_anomalies now');

		editor.commands.setTextSelection(editor.state.doc.content.size - 1);
		editor.commands.splitBlock();
		editor.commands.insertContent('Check github_* and <metric_id>');

		expect(editor.getMarkdown()).toBe(
			'**Call** detect_anomalies now\n\nCheck github_* and <metric_id>',
		);
	});

	it.each([
		'```',
		'~~~',
		'***',
		'_ _ _',
		'[ref]: https://example.com',
		'<!-- TODO check identifier_a -->',
		'<!DOCTYPE html>',
	])('escapes line-start block syntax while keeping identifiers unescaped: %s', async (line) => {
		const { editor } = await renderEditor('');
		editor.commands.setContent(
			{
				type: 'doc',
				content: [
					{ type: 'paragraph', content: [{ type: 'text', text: line }] },
					{ type: 'paragraph', content: [{ type: 'text', text: 'Keep identifier_a' }] },
				],
			},
			{ emitUpdate: false },
		);

		const document = editor.getJSON();
		const markdown = editor.getMarkdown();
		expect(markdown).toContain('Keep identifier_a');

		editor.commands.setContent(markdown, { contentType: 'markdown' });
		expect(editor.getJSON()).toEqual(document);
	});

	it('does not show the collapse control by default', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				maxHeight: 100,
			},
		});

		await waitFor(() => expect(getEditorElement(wrapper.container)).toBeInTheDocument());
		expect(wrapper.queryByRole('button', { name: 'Expand editor' })).not.toBeInTheDocument();
	});

	it('shows the expanded view control only when expanded view is enabled', async function showExpandedViewControl() {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
			},
		});

		await waitFor(function waitForEditor() {
			expect(getEditorElement(wrapper.container)).toBeInTheDocument();
		});
		expect(wrapper.queryByRole('button', { name: 'Expand editor' })).not.toBeInTheDocument();

		await wrapper.rerender({ modelValue: 'Content', allowExpandedView: true });

		expect(wrapper.getByRole('button', { name: 'Expand editor' })).toBeInTheDocument();
	});

	it('keeps edited content when the expanded view opens and closes', async function keepExpandedViewContent() {
		let editor: Editor | undefined;
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: '',
				allowExpandedView: true,
				onReady: function setEditor(readyEditor: Editor) {
					editor = readyEditor;
				},
			},
		});

		await waitFor(function waitForEditor() {
			expect(editor).toBeDefined();
		});
		editor?.commands.insertContent('Inline content');
		await fireEvent.click(wrapper.getByRole('button', { name: 'Expand editor' }));

		await waitFor(function waitForExpandedView() {
			expect(wrapper.getByRole('dialog', { name: 'Markdown editor' })).toBeInTheDocument();
			expect(wrapper.getByRole('button', { name: 'Close editor' })).toBeInTheDocument();
			expect(wrapper.getByTestId('n8n-markdown-editor-content')).toHaveTextContent(
				'Inline content',
			);
		});

		const closeButton = wrapper.getByRole('button', { name: 'Close editor' });
		closeButton.dispatchEvent(
			new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
		);
		expect(await wrapper.findByTestId('tooltip-content')).toHaveTextContent('Close editor');

		editor?.commands.insertContent(' expanded content');
		await fireEvent.click(closeButton);

		await waitFor(function waitForInlineView() {
			expect(wrapper.queryByRole('dialog', { name: 'Markdown editor' })).not.toBeInTheDocument();
			expect(wrapper.getByTestId('n8n-markdown-editor-content')).toHaveTextContent(
				'Inline content expanded content',
			);
		});
		expect(wrapper.emitted<string[]>('update:modelValue')?.at(-1)?.[0]).toBe(
			'Inline content expanded content',
		);
	});

	it('applies the requested minimum height only in the expanded view', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Short instructions',
				allowExpandedView: true,
				expandedViewMinHeight: '60dvh',
			},
		});
		const editor = wrapper.getByTestId('n8n-markdown-editor');
		const minHeight = '--markdown-editor-expanded-min-height';

		expect(editor.style.getPropertyValue(minHeight)).toBe('');
		await fireEvent.click(await wrapper.findByRole('button', { name: 'Expand editor' }));
		await waitFor(() => expect(editor.style.getPropertyValue(minHeight)).toBe('60dvh'));
		await fireEvent.click(wrapper.getByRole('button', { name: 'Close editor' }));
		await waitFor(() => expect(editor.style.getPropertyValue(minHeight)).toBe(''));
	});

	it('closes the expanded view when Escape is pressed', async function closeExpandedViewWithEscape() {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				allowExpandedView: true,
			},
		});

		await fireEvent.click(await wrapper.findByRole('button', { name: 'Expand editor' }));
		const expandedEditor = await wrapper.findByTestId('n8n-markdown-editor-expanded');
		await fireEvent.keyDown(expandedEditor, { key: 'Escape' });

		await waitFor(function waitForInlineView() {
			expect(wrapper.queryByRole('dialog', { name: 'Markdown editor' })).not.toBeInTheDocument();
			expect(wrapper.getByRole('button', { name: 'Expand editor' })).toBeInTheDocument();
		});
	});

	it('keeps raw Markdown when the expanded view opens and closes', async function keepExpandedRawMarkdown() {
		const user = userEvent.setup();
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Initial content',
				allowExpandedView: true,
			},
		});

		await user.click(await wrapper.findByRole('button', { name: 'Raw markdown' }));
		const rawEditor = wrapper.getByTestId('n8n-markdown-editor-raw-content');
		await user.clear(rawEditor);
		await user.type(rawEditor, '# Raw content');
		await user.click(wrapper.getByRole('button', { name: 'Expand editor' }));

		await waitFor(function waitForExpandedRawEditor() {
			expect(wrapper.getByTestId('n8n-markdown-editor-raw-content')).toHaveValue('# Raw content');
		});
		await user.click(wrapper.getByRole('button', { name: 'Close editor' }));

		await waitFor(function waitForInlineRawEditor() {
			expect(wrapper.getByTestId('n8n-markdown-editor-raw-content')).toHaveValue('# Raw content');
		});
	});

	it('opens the expanded view from the floating toolbar control', async function openExpandedFloatingView() {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				allowExpandedView: true,
				showToolbar: 'floating',
			},
		});

		await fireEvent.click(await wrapper.findByRole('button', { name: 'Expand editor' }));

		await waitFor(function waitForExpandedView() {
			expect(wrapper.getByRole('dialog', { name: 'Markdown editor' })).toBeInTheDocument();
			expect(wrapper.getByRole('button', { name: 'Close editor' })).toBeInTheDocument();
		});
	});

	it('expands and collapses content that exceeds the collapsed height', async function toggleLongContent() {
		/** The test environment does not calculate content height. */
		vi.spyOn(HTMLDivElement.prototype, 'scrollHeight', 'get').mockReturnValue(512);
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'A paragraph of agent instructions.\n\n'.repeat(20),
				isCollapsible: true,
			},
		});

		const expandButton = await wrapper.findByRole('button', { name: 'Expand editor' });
		expect(wrapper.getByTestId('n8n-markdown-editor')).toHaveClass('collapsed');
		await fireEvent.click(expandButton);

		await waitFor(function waitForExpandedContent() {
			expect(wrapper.emitted('update:collapsed')).toEqual([[false]]);
			expect(wrapper.getByTestId('n8n-markdown-editor')).not.toHaveClass('collapsed');
		});
		await fireEvent.click(wrapper.getByRole('button', { name: 'Collapse editor' }));

		await waitFor(function waitForCollapsedContent() {
			expect(wrapper.emitted('update:collapsed')).toEqual([[false], [true]]);
			expect(wrapper.getByTestId('n8n-markdown-editor')).toHaveClass('collapsed');
			expect(wrapper.getByRole('button', { name: 'Expand editor' })).toBeInTheDocument();
		});
	});

	it('does not show expand or collapse controls for short content', async function hideShortContentControls() {
		const contentHeight = vi
			.spyOn(HTMLDivElement.prototype, 'scrollHeight', 'get')
			.mockReturnValue(24);
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				isCollapsible: true,
			},
		});

		await waitFor(function waitForContentMeasurement() {
			expect(contentHeight).toHaveBeenCalled();
		});

		expect(getEditorElement(wrapper.container)).toHaveTextContent('Content');
		expect(wrapper.queryByRole('button', { name: 'Expand editor' })).not.toBeInTheDocument();
		expect(wrapper.queryByRole('button', { name: 'Collapse editor' })).not.toBeInTheDocument();
		expect(wrapper.getByTestId('n8n-markdown-editor')).not.toHaveClass('collapsed');
		expect(wrapper.emitted('update:collapsed')).toBeUndefined();
	});

	it('renders markdown content as editor nodes', async () => {
		const { wrapper, editor } = await renderEditor(
			[
				'# Heading',
				'',
				'This has **bold**, *italic*, ~~struck~~, and [a link](https://n8n.io).',
				'',
				'- First item',
				'- Second item',
				'',
				'> Quoted text',
				'',
				'```ts',
				'const value = 1;',
				'```',
			].join('\n'),
		);
		const editorElement = getEditorElement(wrapper.container)!;

		expect(editorElement.querySelector('h1')).toHaveTextContent('Heading');
		expect(editorElement.querySelector('strong')).toHaveTextContent('bold');
		expect(editorElement.querySelector('em')).toHaveTextContent('italic');
		expect(editorElement.querySelector('s')).toHaveTextContent('struck');
		expect(editorElement.querySelector('a')).toHaveAttribute('href', 'https://n8n.io');
		expect(editorElement.querySelectorAll('li')).toHaveLength(2);
		expect(editorElement.querySelector('blockquote')).toHaveTextContent('Quoted text');
		const code = editorElement.querySelector('pre code.language-ts');
		expect(code).toHaveTextContent('const value = 1;');
		await waitFor(() =>
			expect(code?.querySelector('span.hljs-keyword')).toHaveTextContent('const'),
		);
		expect(editor.getMarkdown()).toContain('**bold**');
	});

	it('highlights only fences with a supported language and preserves the Markdown', async () => {
		const markdown = [
			'```json\n{"count": 1}\n```',
			'```unknown\nconst count = 1;\n```',
			'```\nconst count = 1;\n```',
		].join('\n\n');
		const { wrapper, editor } = await renderEditor('');
		await wrapper.rerender({ modelValue: markdown, showToolbar: 'never' });
		const [json, unknown, unlabelled] = wrapper.container.querySelectorAll('pre code');

		await waitFor(() => expect(json.querySelector('span.hljs-attr')).toHaveTextContent('"count"'));
		expect(json).toHaveClass('language-json');
		for (const block of [unknown, unlabelled]) {
			expect(block).toHaveTextContent('const count = 1;');
			expect(block.querySelector('span')).toBeNull();
		}
		expect(editor.getMarkdown().trimEnd()).toBe(markdown);
		expect(wrapper.emitted('update:modelValue')).toBeUndefined();
	});

	it('shows placeholder before the editor is focused', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: '',
				placeholder: 'Write instructions...',
				showToolbar: 'never',
			},
		});

		await waitFor(() =>
			expect(
				wrapper.container.querySelector(
					'.is-editor-empty[data-placeholder="Write instructions..."]',
				),
			).toBeInTheDocument(),
		);
	});

	it.each(['', 'Existing instructions'])(
		'keeps empty paragraphs free of placeholders after pasting into %j',
		async (initialContent) => {
			const { wrapper, editor } = await renderEditor(initialContent);
			const textbox = getEditorElement(wrapper.container)!;
			const markdown = 'First paragraph\n\n<p></p>\n\nSecond paragraph';

			await fireEvent.paste(textbox, {
				clipboardData: {
					getData: (type: string) => (type === 'text/plain' ? markdown : ''),
				},
			});

			expect(textbox).toHaveTextContent('First paragraph');
			expect(textbox).toHaveTextContent('Second paragraph');
			expect(textbox.querySelectorAll('p')).toHaveLength(initialContent ? 4 : 3);
			expect(textbox.querySelector('.is-editor-empty')).not.toBeInTheDocument();

			editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
			expect(editor.state.selection.$from.parent.content.size).toBe(0);
			expect(textbox.querySelector('.is-editor-empty')).not.toBeInTheDocument();
		},
	);

	it('shows the placeholder again after clearing the editor', async () => {
		const { wrapper, editor } = await renderEditor('Instructions');

		editor.commands.clearContent();

		expect(
			wrapper.container.querySelector('.is-editor-empty[data-placeholder="Write instructions..."]'),
		).toBeInTheDocument();
	});

	it('disables the editor when disabled', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				disabled: true,
			},
		});

		await waitFor(() => expect(getEditorElement(wrapper.container)).toBeInTheDocument());
		expect(getEditorElement(wrapper.container)).toHaveAttribute('contenteditable', 'false');
	});

	it('sets the editor to readonly', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: {
				modelValue: 'Content',
				readonly: true,
			},
		});

		await waitFor(() => expect(getEditorElement(wrapper.container)).toBeInTheDocument());
		expect(getEditorElement(wrapper.container)).toHaveAttribute('contenteditable', 'false');
	});

	it('does not emit update:modelValue when readonly/disabled is toggled', async () => {
		const wrapper = render(N8nMarkdownEditor, {
			props: { modelValue: 'Content', showToolbar: 'never' },
		});

		await waitFor(() => expect(getEditorElement(wrapper.container)).toBeInTheDocument());

		// Toggling editability (e.g. a parent disabling the editor mid-stream) must
		// not look like a content edit.
		await wrapper.rerender({ modelValue: 'Content', showToolbar: 'never', readonly: true });
		await wrapper.rerender({ modelValue: 'Content', showToolbar: 'never', readonly: false });
		await wrapper.rerender({ modelValue: 'Content', showToolbar: 'never', disabled: true });
		await wrapper.rerender({ modelValue: 'Content', showToolbar: 'never', disabled: false });

		expect(wrapper.emitted('update:modelValue')).toBeUndefined();
	});

	it('copies selected editor content as markdown', async () => {
		const { wrapper, editor } = await renderEditor(
			['# Heading', '', '**Bold text**', '', '- List item 1', '- List item 2'].join('\n'),
		);
		const textbox = getEditorElement(wrapper.container) as HTMLElement;
		const clipboardData = {
			setData: vi.fn(),
			getData: vi.fn(),
			clearData: vi.fn(),
		};
		const copyEvent = new Event('copy', { bubbles: true, cancelable: true });

		editor.commands.selectAll();
		Object.defineProperty(copyEvent, 'clipboardData', {
			value: clipboardData,
		});

		await fireEvent(textbox, copyEvent);

		expect(clipboardData.setData).toHaveBeenCalledWith(
			'text/plain',
			'# Heading\n\n**Bold text**\n\n- List item 1\n- List item 2\n\n',
		);
	});

	it('copies only the selected editor content as markdown', async () => {
		const { wrapper, editor } = await renderEditor(
			['# Heading', '', '**Bold text**', '', '- List item 1', '- List item 2'].join('\n'),
		);
		const textbox = getEditorElement(wrapper.container) as HTMLElement;
		const clipboardData = {
			setData: vi.fn(),
			getData: vi.fn(),
			clearData: vi.fn(),
		};
		const copyEvent = new Event('copy', { bubbles: true, cancelable: true });
		let selectionRange: { from: number; to: number } | undefined;

		editor.state.doc.descendants((node, position) => {
			if (!node.isText || !node.text) return true;

			const textIndex = node.text.indexOf('Bold text');

			if (textIndex === -1) return true;

			selectionRange = {
				from: position + textIndex,
				to: position + textIndex + 'Bold text'.length,
			};

			return false;
		});

		if (!selectionRange) throw new Error('Expected to find text selection range');

		editor.commands.setTextSelection(selectionRange);
		Object.defineProperty(copyEvent, 'clipboardData', {
			value: clipboardData,
		});

		await fireEvent(textbox, copyEvent);

		expect(clipboardData.setData).toHaveBeenCalledWith('text/plain', '**Bold text**');
	});

	it('pastes markdown content into the editor', async () => {
		const { wrapper, editor } = await renderEditor('');
		const textbox = getEditorElement(wrapper.container) as HTMLElement;
		const markdownContent = [
			'# Heading',
			'',
			'**Bold text**',
			'',
			'- List item 1',
			'- List item 2',
		].join('\n');

		await fireEvent.paste(textbox, {
			clipboardData: {
				getData: (type: string) => (type === 'text/plain' ? markdownContent : ''),
			},
		});

		await waitFor(() => expect(textbox).toHaveTextContent('Heading'));
		expect(textbox.querySelector('h1')).toHaveTextContent('Heading');
		expect(textbox.querySelector('strong')).toHaveTextContent('Bold text');
		expect(textbox.querySelectorAll('li')).toHaveLength(2);
		expect(editor.getMarkdown().trimEnd()).toBe(markdownContent);
		expect(wrapper.emitted<string[]>('update:modelValue').at(-1)?.[0].trimEnd()).toBe(
			markdownContent,
		);
	});
});
