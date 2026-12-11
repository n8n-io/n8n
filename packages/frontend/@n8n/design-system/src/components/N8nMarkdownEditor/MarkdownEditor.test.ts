import userEvent from '@testing-library/user-event';
import { fireEvent, render, waitFor } from '@testing-library/vue';
import type { Editor, JSONContent } from '@tiptap/core';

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

		await waitFor(() => expect(wrapper.emitted('update:modelValue')).toBeDefined());

		expect(paragraph).toHaveTextContent(updatedInstructions);
		expect(wrapper.emitted<string[]>('update:modelValue').at(-1)?.[0]).toBe(updatedInstructions);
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

	it.each<{ name: string; content: JSONContent[]; unescaped: string[] }>([
		{
			name: 'fenced backtick opener at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '```' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'fenced backtick with language at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '```ts' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'fenced tilde opener at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '~~~' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'asterisk thematic break at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '***' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'spaced underscore thematic break at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '  _ _ _' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'link reference definition at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '[ref]: https://example.com' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'See [ref] and identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'link reference definition without space after colon',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '[ref]:/docs/guide' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'See [ref] and identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'unclosed HTML comment at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '<!-- TODO check identifier_a' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep this' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'closed HTML comment at line start',
			content: [
				{
					type: 'paragraph',
					content: [{ type: 'text', text: '<!-- TODO check identifier_a -->' }],
				},
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep this' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'processing instruction at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '<?php echo identifier_a;' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep this' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'DOCTYPE declaration at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '<!DOCTYPE html>' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'CDATA section at line start',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '<![CDATA[identifier_a]]>' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep this' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'bullet item starting with unchecked task marker',
			content: [
				{
					type: 'bulletList',
					content: [
						{
							type: 'listItem',
							content: [
								{ type: 'paragraph', content: [{ type: 'text', text: '[ ] x with identifier_a' }] },
							],
						},
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'bullet item starting with uppercase checked task marker',
			content: [
				{
					type: 'bulletList',
					content: [
						{
							type: 'listItem',
							content: [
								{ type: 'paragraph', content: [{ type: 'text', text: '[X] x with identifier_a' }] },
							],
						},
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'nested bullet item starting with unchecked task marker',
			content: [
				{
					type: 'bulletList',
					content: [
						{
							type: 'listItem',
							content: [
								{ type: 'paragraph', content: [{ type: 'text', text: 'Outer identifier_a' }] },
								{
									type: 'bulletList',
									content: [
										{
											type: 'listItem',
											content: [
												{ type: 'paragraph', content: [{ type: 'text', text: '[ ] inner task' }] },
											],
										},
									],
								},
							],
						},
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'blockquote paragraph starting with literal quote and thematic break',
			content: [
				{
					type: 'blockquote',
					content: [
						{ type: 'paragraph', content: [{ type: 'text', text: '> nested identifier_a' }] },
						{ type: 'paragraph', content: [{ type: 'text', text: '***' }] },
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'table cell with HTML-like tags wrapping a bold node',
			content: [
				{
					type: 'table',
					content: [
						{
							type: 'tableRow',
							content: [
								{
									type: 'tableHeader',
									content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Key' }] }],
								},
								{
									type: 'tableHeader',
									content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Value' }] }],
								},
							],
						},
						{
							type: 'tableRow',
							content: [
								{
									type: 'tableCell',
									content: [{ type: 'paragraph', content: [{ type: 'text', text: 'metric_id' }] }],
								},
								{
									type: 'tableCell',
									content: [
										{
											type: 'paragraph',
											content: [
												{ type: 'text', text: '<answer> ' },
												{ type: 'text', text: 'detect_anomalies', marks: [{ type: 'bold' }] },
												{ type: 'text', text: ' </answer> identifier_a' },
											],
										},
									],
								},
							],
						},
					],
				},
			],
			unescaped: ['metric_id', 'detect_anomalies', 'identifier_a'],
		},
		{
			name: 'bullet item starting with checked task marker and bold',
			content: [
				{
					type: 'bulletList',
					content: [
						{
							type: 'listItem',
							content: [
								{
									type: 'paragraph',
									content: [
										{ type: 'text', text: '[x] ' },
										{ type: 'text', text: 'identifier_a', marks: [{ type: 'bold' }] },
									],
								},
							],
						},
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'indented blockquote marker after soft line break',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: 'line\n  > text identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'indented blockquote marker after hard break',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'line' },
						{ type: 'hardBreak' },
						{ type: 'text', text: '  > text identifier_a' },
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'standalone &nbsp; paragraph',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: '&nbsp;' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Keep identifier_a' }] },
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'unmatched asterisks across a hard break',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'Match *.json' },
						{ type: 'hardBreak' },
						{ type: 'text', text: 'and data*.csv for identifier_a' },
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'unmatched backticks across a bold node',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: '`before ' },
						{ type: 'text', text: 'detect_anomalies', marks: [{ type: 'bold' }] },
						{ type: 'text', text: ' after` for identifier_a' },
					],
				},
			],
			unescaped: ['detect_anomalies', 'identifier_a'],
		},
		{
			name: 'unmatched underscores across a bold node',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'a _b ' },
						{ type: 'text', text: 'word', marks: [{ type: 'bold' }] },
						{ type: 'text', text: ' c_ for identifier_a' },
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'unmatched tildes across a bold node',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'a ~~b ' },
						{ type: 'text', text: 'word', marks: [{ type: 'bold' }] },
						{ type: 'text', text: ' c~~ for identifier_a' },
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'unmatched backtick with trailing space before a code span',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'use ` ' },
						{ type: 'text', text: 'x', marks: [{ type: 'code' }] },
						{ type: 'text', text: ' for identifier_a' },
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'link syntax split across a bold node',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'see [foo ' },
						{ type: 'text', text: 'word', marks: [{ type: 'bold' }] },
						{ type: 'text', text: ' bar](/docs) for identifier_a' },
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'HTML-like tags wrapping a bold node across text boundaries',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: '<answer> ' },
						{ type: 'text', text: 'detect_anomalies', marks: [{ type: 'bold' }] },
						{ type: 'text', text: ' </answer> for identifier_a' },
					],
				},
			],
			unescaped: ['detect_anomalies', 'identifier_a'],
		},
		{
			name: 'HTML-like tag on a line followed by a hard break and bold text',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: '<customer_name>' },
						{ type: 'hardBreak' },
						{ type: 'text', text: 'important', marks: [{ type: 'bold' }] },
						{ type: 'text', text: ' for identifier_a' },
					],
				},
			],
			unescaped: ['customer_name', 'identifier_a'],
		},
		{
			name: 'HTML-like tag on a line followed by a hard break and plain text',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: '<customer_name>' },
						{ type: 'hardBreak' },
						{ type: 'text', text: 'plain text for identifier_a' },
					],
				},
			],
			unescaped: ['customer_name', 'identifier_a'],
		},
		{
			name: 'link label with an unbalanced opening bracket',
			content: [
				{
					type: 'paragraph',
					content: [
						{
							type: 'text',
							text: 'see [1',
							marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
						},
						{ type: 'text', text: ' for identifier_a' },
					],
				},
			],
			unescaped: ['identifier_a'],
		},
		{
			name: 'multi-node link label with an unbalanced opening bracket',
			content: [
				{
					type: 'paragraph',
					content: [
						{
							type: 'text',
							text: 'see [1 ',
							marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
						},
						{
							type: 'text',
							text: 'detect_anomalies',
							marks: [{ type: 'link', attrs: { href: 'https://example.com' } }, { type: 'bold' }],
						},
						{ type: 'text', text: ' for identifier_a' },
					],
				},
			],
			unescaped: ['detect_anomalies', 'identifier_a'],
		},
		{
			name: 'link label with balanced brackets and underscore identifier',
			content: [
				{
					type: 'paragraph',
					content: [
						{
							type: 'text',
							text: '[metric_id]',
							marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
						},
						{ type: 'text', text: ' for identifier_a' },
					],
				},
			],
			unescaped: ['metric_id', 'identifier_a'],
		},
		{
			name: 'multiple cross-node issues in the same paragraph',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: '<answer> ' },
						{ type: 'text', text: 'detect_anomalies', marks: [{ type: 'bold' }] },
						{ type: 'text', text: ' </answer>' },
						{ type: 'hardBreak' },
						{ type: 'text', text: 'Match *.json' },
						{ type: 'hardBreak' },
						{ type: 'text', text: 'and data*.csv for identifier_a' },
					],
				},
			],
			unescaped: ['detect_anomalies', 'identifier_a'],
		},
	])(
		'preserves typed document structure on save and reload: $name',
		async ({ content, unescaped }) => {
			const { editor } = await renderEditor('');
			editor.commands.setContent({ type: 'doc', content }, { emitUpdate: false });

			for (let edit = 0; edit < 2; edit++) {
				editor.commands.insertContentAt(editor.state.doc.content.size - 1, '.');
				const document = editor.getJSON();
				const markdown = editor.getMarkdown();

				editor.commands.setContent(markdown, { contentType: 'markdown' });

				expect(editor.getJSON()).toEqual(document);
				expect(editor.getMarkdown()).toBe(markdown);
				for (const token of unescaped) {
					expect(markdown).toContain(token);
				}
			}
		},
	);

	it('does not add line-start escapes to mid-line punctuation or plain bracket notes', async () => {
		const { editor } = await renderEditor(
			'[NOTE]: Call detect_anomalies(as_of)\n\n**bold** > 0 and **bold** * item',
		);
		editor.commands.insertContentAt(editor.state.doc.content.size - 1, '.');

		expect(editor.getMarkdown()).toBe(
			'[NOTE]: Call detect_anomalies(as_of)\n\n**bold** > 0 and **bold** * item.',
		);
	});

	it('does not add escapes when a paragraph only has pre-existing Markdown syntax', async () => {
		const { editor } = await renderEditor('');
		editor.commands.setContent(
			{
				type: 'doc',
				content: [
					{ type: 'paragraph', content: [{ type: 'text', text: '# literal detect_anomalies' }] },
				],
			},
			{ emitUpdate: false },
		);

		expect(editor.getMarkdown()).toBe('# literal detect_anomalies');
	});

	it('stays round-trip safe when a paragraph exceeds the surgical repair check budget', async () => {
		const { editor } = await renderEditor('');
		const inlineNodes: JSONContent[] = [];
		for (let i = 0; i < 40; i++) {
			if (i > 0) inlineNodes.push({ type: 'hardBreak' });
			inlineNodes.push({ type: 'text', text: `match *.file${i}` });
		}
		editor.commands.setContent(
			{ type: 'doc', content: [{ type: 'paragraph', content: inlineNodes }] },
			{ emitUpdate: false },
		);

		const document = editor.getJSON();
		const markdown = editor.getMarkdown();
		editor.commands.setContent(markdown, { contentType: 'markdown' });

		expect(editor.getJSON()).toEqual(document);
		expect(editor.getMarkdown()).toBe(markdown);
	});

	it('repairs only the failing block when another block has pre-existing Markdown syntax', async () => {
		const { editor } = await renderEditor('');
		editor.commands.setContent(
			{
				type: 'doc',
				content: [
					{ type: 'paragraph', content: [{ type: 'text', text: '# literal detect_anomalies' }] },
					{
						type: 'paragraph',
						content: [
							{ type: 'text', text: '<answer> ' },
							{ type: 'text', text: 'bold_value', marks: [{ type: 'bold' }] },
							{ type: 'text', text: ' </answer>' },
						],
					},
				],
			},
			{ emitUpdate: false },
		);

		const markdown = editor.getMarkdown();
		expect(markdown).toContain('# literal detect_anomalies');
		expect(markdown).toContain('**bold_value**');

		editor.commands.setContent(markdown, { contentType: 'markdown' });
		const secondParagraph = editor.getJSON().content?.[1];
		expect(secondParagraph).toEqual({
			type: 'paragraph',
			content: [
				{ type: 'text', text: '<answer> ' },
				{ type: 'text', text: 'bold_value', marks: [{ type: 'bold' }] },
				{ type: 'text', text: ' </answer>' },
			],
		});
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
		expect(editorElement.querySelector('pre code')).toHaveTextContent('const value = 1;');
		expect(editor.getMarkdown()).toContain('**bold**');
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
