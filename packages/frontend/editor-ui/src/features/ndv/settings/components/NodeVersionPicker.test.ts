import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import NodeVersionPicker from './NodeVersionPicker.vue';

const OLDER_DISABLED =
	"You can't switch to an older version here. To go back, use Undo or Version History.";
const DEPRECATED_DISABLED = 'Deprecated versions are greyed out. n8n no longer supports them.';
const UNDO_TEXT =
	'You can undo the update until you publish. Undoing also removes any edits made after updating.';

const renderComponent = createComponentRenderer(NodeVersionPicker, {
	props: {
		nodeName: 'HTTP Request',
		currentVersion: 3,
		latest: 4.5,
		versions: [4.5, 4.4, 3, 2, 1],
		deprecated: [],
		disabled: false,
	},
});

async function openMenu() {
	await userEvent.click(screen.getByTestId('node-version-select'));
	return await screen.findByRole('listbox');
}

async function pick(version: string) {
	const listbox = await openMenu();
	await userEvent.click(within(listbox).getByRole('option', { name: new RegExp(`^${version}`) }));
}

describe('NodeVersionPicker', () => {
	it('names the select after the node', () => {
		renderComponent();

		const select = screen.getByRole('combobox', { name: 'HTTP Request node version' });
		expect(select).toHaveTextContent(/^3$/);
	});

	it('lists the latest version under Recommended and the rest under Previous versions', async () => {
		renderComponent();

		const listbox = await openMenu();
		const recommended = within(listbox).getByRole('group', { name: 'Recommended' });
		const previous = within(listbox).getByRole('group', { name: 'Previous versions' });

		const recommendedOptions = within(recommended).getAllByRole('option');
		expect(recommendedOptions).toHaveLength(1);
		expect(recommendedOptions[0]).toHaveTextContent('4.5');
		expect(recommendedOptions[0]).toHaveTextContent('Latest');

		const previousOptions = within(previous).getAllByRole('option');
		expect(previousOptions.map((option) => option.textContent?.trim().split(/\s+/)[0])).toEqual([
			'4.4',
			'3',
			'2',
			'1',
		]);
		expect(previous).not.toHaveTextContent('Latest');
	});

	it('marks only the current version', async () => {
		renderComponent();

		const listbox = await openMenu();
		const marked = within(listbox)
			.getAllByRole('option')
			.filter((option) => option.textContent?.includes('Current'));

		expect(marked).toHaveLength(1);
		expect(marked[0]).toHaveTextContent('3');
		expect(marked[0]).toHaveAttribute('aria-selected', 'true');
	});

	it('disables the versions older than the current version and gives the reason', async () => {
		renderComponent();

		const listbox = await openMenu();
		const disabled = within(listbox)
			.getAllByRole('option')
			.filter((option) => option.getAttribute('aria-disabled') === 'true');

		expect(disabled.map((option) => option.textContent?.trim())).toEqual(['2', '1']);
		expect(screen.getByText(OLDER_DISABLED)).toBeInTheDocument();
	});

	it('gives no reason when no version is disabled', async () => {
		renderComponent({ props: { currentVersion: 1 } });

		await openMenu();

		expect(screen.queryByText(OLDER_DISABLED)).not.toBeInTheDocument();
	});

	it('omits the Recommended group when no version is the latest', async () => {
		renderComponent({ props: { latest: undefined } });

		const listbox = await openMenu();

		expect(within(listbox).queryByRole('group', { name: 'Recommended' })).not.toBeInTheDocument();
		expect(within(listbox).getAllByRole('option')).toHaveLength(5);
	});

	it('omits the Recommended group when the node is above the latest version', async () => {
		renderComponent({ props: { currentVersion: 4, latest: 3.1, versions: [4, 3.1, 3] } });

		const listbox = await openMenu();

		expect(within(listbox).queryByRole('group', { name: 'Recommended' })).not.toBeInTheDocument();
		expect(within(listbox).getAllByRole('option')).toHaveLength(3);
	});

	it('asks for confirmation when the user picks a newer version', async () => {
		const { emitted } = renderComponent();

		await pick('4.5');

		const dialog = await screen.findByRole('dialog');
		expect(
			within(dialog).getByRole('heading', { name: 'Update HTTP Request to version 4.5?' }),
		).toBeInTheDocument();
		expect(dialog).toHaveTextContent(
			'Your parameters carry over where the new version supports them. After updating, set any highlighted parameters.',
		);
		expect(dialog).toHaveTextContent(UNDO_TEXT);
		expect(emitted('update')).toBeUndefined();
	});

	it('emits the picked version when the user confirms', async () => {
		const { emitted } = renderComponent();

		await pick('4.5');
		const dialog = await screen.findByRole('dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Update' }));

		expect(emitted('update')).toEqual([[4.5]]);
		await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
	});

	it('emits nothing when the user cancels', async () => {
		const { emitted } = renderComponent();

		await pick('4.5');
		const dialog = await screen.findByRole('dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

		await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
		expect(emitted('update')).toBeUndefined();
		expect(screen.getByTestId('node-version-select')).toHaveTextContent('3');
	});

	it('keeps the version in the dialog title while the dialog closes', async () => {
		renderComponent();

		await pick('4.5');
		const dialog = await screen.findByRole('dialog');
		const titles: Array<string | null> = [];
		const observer = new MutationObserver(() =>
			titles.push(within(dialog).getByRole('heading').textContent),
		);
		observer.observe(dialog, { characterData: true, childList: true, subtree: true });
		await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

		await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
		observer.disconnect();
		expect(titles.join()).not.toContain('undefined');
	});

	it('emits nothing when the user closes the dialog with Escape', async () => {
		const { emitted } = renderComponent();

		await pick('4.5');
		await screen.findByRole('dialog');
		await userEvent.keyboard('{Escape}');

		await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
		expect(emitted('update')).toBeUndefined();
	});

	it('opens no dialog when the user picks the current version', async () => {
		const { emitted } = renderComponent();

		await pick('3');

		await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
		expect(emitted('update')).toBeUndefined();
	});

	it('does not open when disabled', async () => {
		renderComponent({ props: { disabled: true } });

		const select = screen.getByTestId('node-version-select');
		expect(select).toHaveAttribute('data-disabled');
		await userEvent.click(select);

		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	describe('deprecated versions', () => {
		const optionOf = (listbox: HTMLElement, version: string) =>
			within(listbox).getByRole('option', { name: new RegExp(`^${version}`) });

		beforeEach(() => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		function hover(element: Element) {
			// Reka opens a tooltip on a mouse pointermove. Vue ignores an event with the same timestamp as its listener.
			vi.advanceTimersByTime(1);
			element.dispatchEvent(
				new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
			);
		}

		it('greys out a deprecated version, tags it and gives the reason', async () => {
			renderComponent({
				props: { currentVersion: 1, latest: 2, versions: [3, 2, 1], deprecated: [3] },
			});

			const listbox = await openMenu();
			const deprecatedRow = optionOf(listbox, '3');

			expect(deprecatedRow).toHaveAttribute('aria-disabled', 'true');
			expect(deprecatedRow).toHaveTextContent('Deprecated');
			expect(optionOf(listbox, '2')).not.toHaveAttribute('aria-disabled', 'true');
			expect(optionOf(listbox, '2')).not.toHaveTextContent('Deprecated');
			expect(screen.getByText(DEPRECATED_DISABLED)).toBeInTheDocument();
			expect(screen.queryByText(OLDER_DISABLED)).not.toBeInTheDocument();

			hover(within(deprecatedRow).getByText('3'));
			await waitFor(
				() =>
					expect(
						screen.getByText("n8n deprecated this version. You can't move the node to it."),
					).toBeInTheDocument(),
				{ timeout: 2000 },
			);
		});

		it('gives both reasons, as separate sentences, when older and deprecated versions are disabled', async () => {
			renderComponent({
				props: { currentVersion: 2, latest: 3, versions: [4, 3, 2, 1], deprecated: [4] },
			});

			await openMenu();

			expect(screen.getByText(OLDER_DISABLED)).toBeInTheDocument();
			expect(screen.getByText(DEPRECATED_DISABLED)).toBeInTheDocument();
		});

		it('shows no tooltip on a supported version', async () => {
			renderComponent({
				props: { currentVersion: 1, latest: 2, versions: [3, 2, 1], deprecated: [3] },
			});

			const listbox = await openMenu();
			hover(within(optionOf(listbox, '2')).getByText('2'));
			// Longer than the tooltip delay, so a tooltip would have opened.
			await vi.advanceTimersByTimeAsync(900);

			expect(
				screen.queryByText("n8n deprecated this version. You can't move the node to it."),
			).not.toBeInTheDocument();
		});

		it('does not offer Undo for an older version that is deprecated', async () => {
			renderComponent({
				props: { currentVersion: 2, latest: 3, versions: [3, 2, 1], deprecated: [1] },
			});

			await openMenu();

			expect(screen.queryByText(OLDER_DISABLED)).not.toBeInTheDocument();
			expect(screen.getByText(DEPRECATED_DISABLED)).toBeInTheDocument();
		});

		it('tags a deprecated current version and says that the update cannot be undone', async () => {
			const { emitted } = renderComponent({
				props: { currentVersion: 1, latest: 2, versions: [2, 1], deprecated: [1] },
			});

			expect(screen.getByTestId('node-version-select')).toHaveTextContent('1 Deprecated');

			await pick('2');
			const dialog = await screen.findByRole('dialog');

			expect(dialog).toHaveTextContent(
				"You can't undo this update, because the current version is deprecated.",
			);
			expect(dialog).not.toHaveTextContent(UNDO_TEXT);

			await userEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
			expect(emitted('update')).toEqual([[2]]);
		});

		it('keeps the no-undo text when the version changes while the dialog is open', async () => {
			const { rerender } = renderComponent({
				props: { currentVersion: 1, latest: 2, versions: [2, 1], deprecated: [1] },
			});

			await pick('2');
			const dialog = await screen.findByRole('dialog');
			await rerender({ currentVersion: 2 });

			expect(dialog).toHaveTextContent(
				"You can't undo this update, because the current version is deprecated.",
			);
			expect(dialog).not.toHaveTextContent(UNDO_TEXT);
		});
	});
});
