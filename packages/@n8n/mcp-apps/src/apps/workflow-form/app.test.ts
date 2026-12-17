import { createApp, nextTick, ref, shallowRef, type App as VueApp } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '@mcp-apps/i18n';

import App from './App.vue';
import type { WorkflowFormSpec } from './form';

// The host gets the arguments through postMessage, which can't copy Vue proxies.
const callServerTool = vi.fn(async (request: unknown) => {
	structuredClone(request);
	return { content: [{ type: 'text', text: 'The workflow ran successfully.' }] };
});
const sendMessage = vi.fn(async () => ({}));
const toolResult = shallowRef<unknown>();

vi.mock('@mcp-apps/composables/use-mcp-host-app', () => ({
	useMcpHostApp: () => ({
		app: shallowRef({ callServerTool, sendMessage }),
		connectionStatus: ref('connected'),
		hostContext: ref(undefined),
		toolResult,
	}),
}));

const spec: WorkflowFormSpec = {
	workflowId: 'wf-1',
	title: 'Order equipment',
	fields: [
		{ key: 'field-0', label: 'Item', type: 'text', required: true },
		{ key: 'field-1', label: 'Price', type: 'number', required: true },
		{
			key: 'field-2',
			label: 'Extras',
			type: 'multiselect',
			required: false,
			options: ['Bag', 'Mouse'],
		},
	],
	values: { 'field-0': 'Monitor', 'field-1': 300, 'field-2': ['Mouse'] },
};

let root: HTMLElement | undefined;
let mounted: VueApp | undefined;

afterEach(() => {
	mounted?.unmount();
	root?.remove();
	toolResult.value = undefined;
	vi.clearAllMocks();
});

async function mountForm() {
	root = document.createElement('div');
	document.body.appendChild(root);
	mounted = createApp(App).use(i18n);
	mounted.mount(root);
	toolResult.value = { ...spec };
	await nextTick();
	return root;
}

const flush = async () => await new Promise((resolve) => setTimeout(resolve));

describe('workflow form app', () => {
	it('sends an edited number and checked boxes as plain values', async () => {
		const form = await mountForm();

		const price = form.querySelector<HTMLInputElement>('#field-field-1')!;
		price.value = '450';
		price.dispatchEvent(new Event('input'));
		const bag = form.querySelector<HTMLInputElement>('input[type="checkbox"][value="Bag"]')!;
		bag.click();
		await nextTick();

		form.querySelector('form')!.dispatchEvent(new Event('submit'));
		await flush();

		expect(callServerTool).toHaveBeenCalledWith({
			name: 'submit_workflow_form',
			arguments: {
				workflowId: 'wf-1',
				values: { 'field-0': 'Monitor', 'field-1': 450, 'field-2': ['Mouse', 'Bag'] },
			},
		});
		expect(form.querySelector('[role="status"]')?.textContent).toContain(
			'The workflow ran successfully.',
		);
		expect(sendMessage).toHaveBeenCalled();
	});

	it('ignores the result of a form the host has replaced', async () => {
		let finishSubmit: (value: Awaited<ReturnType<typeof callServerTool>>) => void = () => {};
		callServerTool.mockImplementationOnce(
			async () => await new Promise((resolve) => (finishSubmit = resolve)),
		);
		const form = await mountForm();

		form.querySelector('form')!.dispatchEvent(new Event('submit'));
		await flush();
		toolResult.value = { ...spec, workflowId: 'wf-2', title: 'Other form' };
		await nextTick();
		finishSubmit({ content: [{ type: 'text', text: 'The workflow ran successfully.' }] });
		await flush();

		expect(form.querySelector('[role="status"]')).toBeNull();
		expect(form.querySelector('form')).not.toBeNull();
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it('shows the server error and keeps the form open', async () => {
		callServerTool.mockResolvedValueOnce({
			isError: true,
			content: [{ type: 'text', text: 'Fill in "Item".' }],
		} as never);
		const form = await mountForm();

		form.querySelector('form')!.dispatchEvent(new Event('submit'));
		await flush();

		expect(callServerTool).toHaveBeenCalledWith(
			expect.objectContaining({
				arguments: expect.objectContaining({
					values: expect.objectContaining({ 'field-0': 'Monitor' }),
				}),
			}),
		);
		expect(form.querySelector('[role="alert"]')?.textContent).toBe('Fill in "Item".');
		expect(form.querySelector('form')).not.toBeNull();
		expect(sendMessage).not.toHaveBeenCalled();
	});
});
