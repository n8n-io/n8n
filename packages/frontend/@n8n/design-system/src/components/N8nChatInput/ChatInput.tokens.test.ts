import { generateJSON } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { fireEvent, waitFor } from '@testing-library/vue';
import { mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';

import N8nChatInput from './ChatInput.vue';
import { ChatTokenNode, textToDoc } from './chatInputTokens';

const WORKFLOW = '[@Orders](n8n-resource://workflow/1)';

async function mountTokenInput(
	modelValue = '',
	trigger = true,
	extraProps: Record<string, unknown> = {},
) {
	const wrapper = mount(N8nChatInput, {
		props: {
			modelValue,
			tokens: { trigger, icon: () => 'workflow' },
			...extraProps,
			'onUpdate:modelValue': async (value: string) => await wrapper.setProps({ modelValue: value }),
		},
		global: { stubs: { N8nTooltip: { template: '<div><slot /></div>' } } },
		attachTo: document.body,
	});
	await waitFor(() => expect(wrapper.vm.getEditorElement()).toBeDefined());
	// The editor finishes its setup, such as the caret position, on the next task.
	await new Promise((resolve) => setTimeout(resolve, 0));
	return wrapper;
}

function queries(wrapper: Awaited<ReturnType<typeof mountTokenInput>>) {
	return (wrapper.emitted('token-query') ?? []).map(([query]) => query);
}

function lastModelValue(wrapper: Awaited<ReturnType<typeof mountTokenInput>>) {
	const updates = wrapper.emitted('update:modelValue') ?? [];
	return updates[updates.length - 1]?.[0];
}

describe('N8nChatInput with tokens', () => {
	afterEach(() => {
		document.body.innerHTML = '';
	});

	it('turns each line into a paragraph with inline tokens', () => {
		const doc = textToDoc(`Fix ${WORKFLOW} and\n[@Bot](n8n-resource://agent/2) please`);
		expect(doc.content).toHaveLength(2);
		expect(doc.content?.[0].content?.[1]).toEqual({
			type: 'chatToken',
			attrs: { label: 'Orders', href: 'n8n-resource://workflow/1' },
		});
	});

	it('keeps lines, empty lines and tokens through the editor', async () => {
		const text = `One ${WORKFLOW}\n\nTwo`;
		const wrapper = await mountTokenInput(text);
		wrapper.vm.getTokenEditor()?.insertText('!');
		await nextTick();
		expect(lastModelValue(wrapper)).toBe(`${text}!`);
		// Literal link text serializes the same, so check that the chip is still a chip.
		await waitFor(() => expect(wrapper.find('[data-test-id="chat-token"]').exists()).toBe(true));
		wrapper.unmount();
	});

	it('leaves an image in the strip on an empty draft and inserts later images at the selection', async () => {
		const images = [
			{ label: 'Image 1', thumbnail: 'blob:first' },
			{ label: 'Image 2', thumbnail: 'blob:second' },
		];
		const wrapper = await mountTokenInput('', false, { tokens: { images: () => images } });
		const editor = wrapper.vm.getTokenEditor()!;
		editor.insertImages(1);
		expect(wrapper.find('img').exists()).toBe(false);
		editor.insertText('Before after');
		await nextTick();
		const element = wrapper.vm.getEditorElement()!;
		element.focus();
		document.getSelection()?.collapse(element.querySelector('p')!.firstChild, 6);
		document.dispatchEvent(new Event('selectionchange'));
		editor.insertImages(1);
		await nextTick();
		expect(lastModelValue(wrapper)).toBe('Before [Image 2] after');
		expect(wrapper.get('img').attributes('src')).toBe('blob:second');
		wrapper.unmount();
	});

	it('keeps the composer empty when sending clears the draft and images together', async () => {
		const images = ref([{ label: 'Image 1', thumbnail: 'blob:first' }]);
		const wrapper = await mountTokenInput('Check [Image 1]', false, {
			tokens: { images: () => images.value },
		});
		expect(wrapper.get('img').attributes('src')).toBe('blob:first');
		const cleared = wrapper.setProps({ modelValue: '' });
		images.value = [];
		await cleared;
		expect(wrapper.vm.getEditorElement()?.textContent).toBe('');
		expect(wrapper.props('modelValue')).toBe('');
		wrapper.unmount();
	});

	it('exposes the image-only editor as a named multiline textbox', async () => {
		const wrapper = await mountTokenInput('Draft', false, {
			placeholder: 'Message Orders',
			tokens: { imagesOnly: true },
		});
		const editor = wrapper.vm.getEditorElement()!;
		expect(editor).toHaveAttribute('role', 'textbox');
		expect(editor).toHaveAttribute('aria-multiline', 'true');
		expect(editor).toHaveAccessibleName('Message Orders');
		wrapper.unmount();
	});

	it('keeps resource links editable in an image-only chat, including after paste', async () => {
		const wrapper = await mountTokenInput(`${WORKFLOW} [Image 1] `, false, {
			tokens: { imagesOnly: true, images: () => [{ label: 'Image 1', thumbnail: 'blob:first' }] },
		});
		const editor = wrapper.vm.getEditorElement()!;
		await fireEvent.paste(editor, { clipboardData: { files: [], getData: () => WORKFLOW } });
		expect(editor.textContent).toBe(`${WORKFLOW} Image 1 ${WORKFLOW}`);
		expect(wrapper.findAll('[data-test-id="chat-token"]')).toHaveLength(1);
		expect(wrapper.get('img').attributes('src')).toBe('blob:first');
		expect(lastModelValue(wrapper)).toBe(`${WORKFLOW} [Image 1] ${WORKFLOW}`);
		wrapper.unmount();
	});

	it('shows the tokens of the value as chips', async () => {
		const wrapper = await mountTokenInput(`Fix ${WORKFLOW} now`);
		await waitFor(() => expect(wrapper.find('[data-test-id="chat-token"]').exists()).toBe(true));
		expect(wrapper.find('[data-test-id="chat-token"]').text()).toBe('Orders');
		expect(wrapper.find('textarea').exists()).toBe(false);
		wrapper.unmount();
	});

	it('reports the query after a typed @ and replaces it with the picked token', async () => {
		const wrapper = await mountTokenInput('Fix ');
		const tokenEditor = wrapper.vm.getTokenEditor();
		tokenEditor?.insertText('@Ord');
		await nextTick();
		expect(queries(wrapper).at(-1)).toBe('Ord');

		tokenEditor?.insertToken({ label: 'Orders', href: 'n8n-resource://workflow/1' });
		await nextTick();
		expect(lastModelValue(wrapper)).toBe(`Fix ${WORKFLOW} `);
		wrapper.unmount();
	});

	it('does not report an @ inside a word', async () => {
		const wrapper = await mountTokenInput('');
		wrapper.vm.getTokenEditor()?.insertText('me@example');
		await nextTick();
		expect(wrapper.emitted('token-query')).toBeUndefined();
		wrapper.unmount();
	});

	it('reports a deleted trigger', async () => {
		const wrapper = await mountTokenInput('');
		const tokenEditor = wrapper.vm.getTokenEditor();
		tokenEditor?.insertText('@');
		await nextTick();
		expect(tokenEditor?.removeEmptyTrigger()).toBe(true);
		await nextTick();
		expect(lastModelValue(wrapper)).toBe('');
		wrapper.unmount();
	});

	it('removes just the active query when a pick creates an attachment', async () => {
		const wrapper = await mountTokenInput('');
		const editor = wrapper.vm.getTokenEditor();
		editor?.insertText('Find @web');
		await nextTick();
		expect(editor?.removeEmptyTrigger()).toBe(false);
		expect(editor?.removeTrigger()).toBe(true);
		await nextTick();
		expect(lastModelValue(wrapper)).toBe('Find ');
		wrapper.unmount();
	});

	it('removes nothing when no query is open', async () => {
		const wrapper = await mountTokenInput('');
		const editor = wrapper.vm.getTokenEditor();
		editor?.insertText('Find the news');
		await nextTick();
		expect(editor?.removeTrigger()).toBe(false);
		await nextTick();
		expect(lastModelValue(wrapper)).toBe('Find the news');
		wrapper.unmount();
	});

	it('does not reopen a dismissed trigger', async () => {
		const wrapper = await mountTokenInput('');
		const tokenEditor = wrapper.vm.getTokenEditor();
		tokenEditor?.insertText('@Or');
		await nextTick();
		tokenEditor?.dismissTrigger();
		tokenEditor?.insertText('d');
		await nextTick();
		expect(queries(wrapper)).toEqual(['Or']);
		wrapper.unmount();
	});

	it('reports no query while the trigger is off', async () => {
		const wrapper = await mountTokenInput('', false);
		wrapper.vm.getTokenEditor()?.insertText('@Ord');
		await nextTick();
		expect(wrapper.emitted('token-query')).toBeUndefined();
		wrapper.unmount();
	});

	it('submits on Enter', async () => {
		const wrapper = await mountTokenInput(`Fix ${WORKFLOW}`);
		const element = wrapper.vm.getEditorElement();
		if (!element) throw new Error('No editor');
		await fireEvent.keyDown(element, { key: 'Enter' });
		expect(wrapper.emitted('submit')).toHaveLength(1);
		wrapper.unmount();
	});

	it('submits on Shift+Enter in the single-line layout', async () => {
		const wrapper = await mountTokenInput('Fix', true, { layout: 'single-line' });
		const element = wrapper.vm.getEditorElement();
		if (!element) throw new Error('No editor');
		await fireEvent.keyDown(element, { key: 'Enter', shiftKey: true });
		expect(wrapper.emitted('submit')).toHaveLength(1);
		expect(lastModelValue(wrapper)).toBeUndefined();
		wrapper.unmount();
	});

	it('keeps the text within maxLength, counting a token by its text form', async () => {
		const wrapper = await mountTokenInput('Fix ', true, { maxLength: 10 });
		const tokenEditor = wrapper.vm.getTokenEditor();
		tokenEditor?.insertToken({ label: 'Orders', href: 'n8n-resource://workflow/1' });
		tokenEditor?.insertText('a long text');
		await nextTick();
		expect(lastModelValue(wrapper)).toBeUndefined();
		tokenEditor?.insertText('up');
		await nextTick();
		expect(lastModelValue(wrapper)).toBe('Fix up');
		wrapper.unmount();
	});

	it('keeps the part of a paste that fits within maxLength', async () => {
		const wrapper = await mountTokenInput('Fix ', true, { maxLength: 8 });
		const element = wrapper.vm.getEditorElement();
		if (!element) throw new Error('No editor');
		await fireEvent.paste(element, {
			clipboardData: { files: [], getData: () => 'this now' },
		});
		await nextTick();
		expect(lastModelValue(wrapper)).toBe('Fix this');
		wrapper.unmount();
	});

	it('reads a token back from the HTML that it renders', () => {
		const json = generateJSON(
			'<p>Fix <span data-chat-token="" data-href="n8n-resource://workflow/1">@Orders</span></p>',
			[StarterKit, ChatTokenNode],
		);
		expect(json.content?.[0].content?.[1]).toMatchObject({
			type: 'chatToken',
			attrs: { label: 'Orders', href: 'n8n-resource://workflow/1' },
		});
	});

	it('replaces the content when the value changes from outside', async () => {
		const wrapper = await mountTokenInput('Draft');
		await wrapper.setProps({ modelValue: `Fix ${WORKFLOW}` });
		await waitFor(() => expect(wrapper.find('[data-test-id="chat-token"]').exists()).toBe(true));
		await wrapper.setProps({ modelValue: '' });
		await waitFor(() => expect(wrapper.find('[data-test-id="chat-token"]').exists()).toBe(false));
		wrapper.unmount();
	});
});
