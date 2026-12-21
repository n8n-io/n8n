import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';

import McpServerAppSamples from './McpServerAppSamples.vue';

const renderComponent = createComponentRenderer(McpServerAppSamples);

const tools = [
	{ name: 'list_tasks', entry: true },
	{ name: 'filter_tasks', entry: false },
];
const samples = {
	list_tasks: { data: [{ title: 'Plan' }] },
	filter_tasks: { data: [] },
};

function render(props: Record<string, unknown> = {}) {
	return renderComponent({
		props: { tools, samples, canUpdate: true, saving: false, ...props },
	});
}

const field = (tool: string) => screen.getByRole('textbox', { name: `Sample data for ${tool}` });

async function replace(tool: string, text: string) {
	await userEvent.clear(field(tool));
	if (text) {
		await userEvent.click(field(tool));
		await userEvent.paste(text);
	}
}

describe('McpServerAppSamples', () => {
	it('shows the saved sample of each tool of the app, and what the tool is for', () => {
		render();
		expect(field('list_tasks')).toHaveValue(JSON.stringify(samples.list_tasks, null, 2));
		expect(field('filter_tasks')).toHaveValue(JSON.stringify(samples.filter_tasks, null, 2));
		expect(screen.getByText('Opens the app')).toBeVisible();
		expect(screen.getByText('The app can call it')).toBeVisible();
		// Nothing to save before an edit.
		expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
	});

	it('gives each valid edit to the preview, and saves on request', async () => {
		const { emitted } = render();
		await replace('filter_tasks', '{"data":[{"title":"Open task"}]}');
		const edited = { ...samples, filter_tasks: { data: [{ title: 'Open task' }] } };
		expect(emitted('edit').at(-1)).toEqual([edited]);
		expect(emitted('save')).toBeUndefined();

		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(emitted('save')).toEqual([[edited]]);
	});

	it.each(['[1, 2]', '{"data":', '"text"'])(
		'does not save %s, which is not a JSON object',
		async (text) => {
			const { emitted } = render();
			await replace('filter_tasks', text);
			expect(field('filter_tasks')).toHaveAttribute('aria-invalid', 'true');
			expect(field('filter_tasks')).toHaveAccessibleDescription('Enter a JSON object');
			expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
			// The preview keeps the last valid data: the empty field from before the paste.
			expect(emitted('edit').at(-1)).toEqual([{ list_tasks: samples.list_tasks }]);
			expect(emitted('save')).toBeUndefined();
		},
	);

	it('removes the sample of a tool that the app calls when its field is empty', async () => {
		const { emitted } = render();
		await replace('filter_tasks', '');
		expect(field('filter_tasks')).not.toHaveAttribute('aria-invalid');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(emitted('save')).toEqual([[{ list_tasks: samples.list_tasks }]]);
	});

	it('requires sample data for the tool that opens the app', async () => {
		const { emitted } = render();
		await replace('list_tasks', '');
		expect(field('list_tasks')).toHaveAccessibleDescription(
			'Enter sample data for the tool that opens the app',
		);
		expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
		expect(emitted('save')).toBeUndefined();
	});

	it('puts the saved data back when the user discards the edits', async () => {
		const { emitted } = render();
		await replace('filter_tasks', '{"data":[1]}');
		await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
		expect(field('filter_tasks')).toHaveValue(JSON.stringify(samples.filter_tasks, null, 2));
		expect(emitted('edit').at(-1)).toEqual([null]);
		expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
	});

	it('shows new saved data after a change from outside, for example by the Assistant', async () => {
		const { rerender } = render();
		await rerender({ samples: { list_tasks: { data: [{ title: 'From the Assistant' }] } } });
		expect(field('list_tasks')).toHaveValue(
			JSON.stringify({ data: [{ title: 'From the Assistant' }] }, null, 2),
		);
		expect(field('filter_tasks')).toHaveValue('');
	});

	it('is read-only for a person who cannot change the server', async () => {
		render({ canUpdate: false });
		expect(field('list_tasks')).toHaveAttribute('readonly');
		await userEvent.type(field('list_tasks'), 'x');
		expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
	});
});
