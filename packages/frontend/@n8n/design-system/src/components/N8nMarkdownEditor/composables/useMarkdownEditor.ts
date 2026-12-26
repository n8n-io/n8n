/** These probably should be lazy loaded */
import { type EditorEvents, findChildren } from '@tiptap/core';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import { Table } from '@tiptap/extension-table';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TableRow from '@tiptap/extension-table-row';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import Underline from '@tiptap/extension-underline';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import { useEditor } from '@tiptap/vue-3';
import { createLowlight } from 'lowlight';
import { watch } from 'vue';
import type { SetupContext } from 'vue';

import type { N8nMarkdownEditorEmits, N8nMarkdownEditorProps } from '../MarkdownEditor.types';
import {
	copyMarkdown,
	getEditorContent,
	pasteMarkdown,
	setEditorContent,
} from '../markdownEditorUtils';
import { MarkdownWithMinimalEscapes } from '../encodeMarkdownText';

type EditorProps = NonNullable<N8nMarkdownEditorProps['editorProps']>;
type EditorAttributes = EditorProps['attributes'];
type AttributeMap = Record<string, string>;

const mergeMarkdownAttributes = (attributes: AttributeMap = {}) => ({
	...attributes,
	class: ['n8n-markdown', attributes.class].filter(Boolean).join(' '),
	'data-test-id': 'n8n-markdown-editor-content',
});

const getMarkdownAttributes = (attributes: EditorAttributes): EditorAttributes => {
	if (typeof attributes === 'function') {
		return (state: EditorState) => mergeMarkdownAttributes(attributes(state));
	}

	return mergeMarkdownAttributes(attributes);
};

const lowlight = {
	...createLowlight(),
	/** Tiptap calls this for missing and unknown languages. Leave the text without decorations. */
	highlightAuto: () => ({ children: [] }),
};

const MarkdownCodeBlock = CodeBlockLowlight.configure({ lowlight }).extend({
	addProseMirrorPlugins() {
		const plugins = this.parent?.() ?? [];
		const highlighter = plugins.find((plugin) => plugin.props.decorations);
		if (!highlighter || lowlight.listLanguages().length) return plugins;

		/** Delay only the decoration plugin. It reads the current document when it starts. */
		const { editor } = this;
		const loadLanguages = async (event?: EditorEvents['transaction']) => {
			if (event && !event.transaction.docChanged) return;
			const blocks = findChildren(
				editor.state.doc,
				(node) => node.type.name === this.name && !!node.attrs.language,
			);
			if (!blocks.length) return;

			editor.off('transaction', loadLanguages);
			try {
				const languages = await import('../../N8nCodeBlock/languageModules');
				if (!lowlight.listLanguages().length) lowlight.register(languages);
			} catch {
				/** Keep the code as plain text if the languages cannot load. */
				return;
			}
			if (!editor.isDestroyed) editor.registerPlugin(highlighter);
		};
		editor.on('transaction', loadLanguages);
		void loadLanguages();
		return plugins.filter((plugin) => plugin !== highlighter);
	},
});

export const useMarkdownEditor = (
	props: Readonly<N8nMarkdownEditorProps>,
	emit: SetupContext<Omit<N8nMarkdownEditorEmits, 'update:collapsed'>>['emit'],
) => {
	const baseExtensions = [
		StarterKit.configure({ link: false, codeBlock: false }),
		MarkdownCodeBlock,
		Link.configure({
			openOnClick: false,
		}),
		Placeholder.configure({
			placeholder: () => props.placeholder ?? '',
		}),
		Table.configure({
			resizable: true,
		}),
		TableRow,
		TableHeader,
		TableCell,
		TaskList,
		TaskItem.configure({
			nested: true,
		}),
		Underline,
		MarkdownWithMinimalEscapes.configure({
			markedOptions: {
				gfm: true,
				breaks: false,
			},
		}),
	];

	let lastEmittedMarkdown: string | undefined;
	let lastEmittedDoc: ProseMirrorNode | undefined;

	const editor = useEditor({
		content: getEditorContent(props.modelValue),
		contentType: props.modelValue ? 'markdown' : undefined,
		extensions: [...baseExtensions, ...(props.extensions ?? [])],
		editable: !props.disabled && !props.readonly,
		editorProps: {
			...props.editorProps,
			attributes: getMarkdownAttributes(props.editorProps?.attributes),
			handleDOMEvents: {
				...props.editorProps?.handleDOMEvents,
				copy: (view: EditorView, event: ClipboardEvent) =>
					props.editorProps?.handleDOMEvents?.copy?.(view, event) ||
					(editor.value ? copyMarkdown(editor.value, event) : false),
				paste: (view: EditorView, event: ClipboardEvent) =>
					props.editorProps?.handleDOMEvents?.paste?.(view, event) ||
					(editor.value ? pasteMarkdown(editor.value, event) : false),
			},
		},
		onCreate: ({ editor }) => {
			emit('ready', editor);
		},
		onUpdate: ({ editor }) => {
			const markdown = editor.getMarkdown();
			lastEmittedMarkdown = markdown;
			lastEmittedDoc = editor.state.doc;

			emit('update:modelValue', markdown);
			emit('input', markdown);
		},
		onFocus: ({ event }) => {
			emit('focus', event);
		},
		onBlur: ({ editor, event }) => {
			emit('blur', editor.getMarkdown(), event);
		},
	});

	watch(
		() => props.modelValue,
		(value) => {
			if (!editor.value) return;

			if (value === lastEmittedMarkdown && editor.value.state.doc === lastEmittedDoc) {
				return;
			}

			const currentMarkdown = editor.value.getMarkdown();

			if (currentMarkdown === value) return;

			setEditorContent(editor.value, value ?? '');
		},
	);

	watch(
		() => [props.disabled, props.readonly] as const,
		([disabled, readonly]) => {
			// `emitUpdate: false` — toggling editability is not a content change.
			// With the default (`true`), tiptap fires `onUpdate`, so consumers see a
			// spurious `update:modelValue` whenever a parent flips disabled/readonly
			// (e.g. mid-stream in the agent builder) and mistake it for a real edit.
			editor.value?.setEditable(!disabled && !readonly, false);
		},
	);

	return editor;
};
