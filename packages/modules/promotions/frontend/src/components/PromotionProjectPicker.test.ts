import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import PromotionProjectPicker, { type PromotionProjectPage } from './PromotionProjectPicker.vue';

const billing = { id: 'project-billing', name: 'Billing' };
const finance = { id: 'project-finance', name: 'Finance' };
const marketing = { id: 'project-marketing', name: 'Marketing' };

const page = (items: PromotionProjectPage['items'], total = items.length) => ({ items, total });

const renderPicker = createComponentRenderer(PromotionProjectPicker, {
	pinia: createTestingPinia(),
	props: { environmentName: 'Shared staging' },
});

const openPicker = async (name: RegExp | string = /project of Shared staging/) => {
	await userEvent.click(screen.getByRole('button', { name }));
	return await screen.findByRole('menu');
};

const itemNames = (menu: HTMLElement) =>
	within(menu)
		.getAllByRole('menuitem')
		.map((item) => item.textContent?.trim());

describe('PromotionProjectPicker', () => {
	beforeAll(() => {
		Element.prototype.scrollIntoView = vi.fn();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('names the current project of the environment for screen readers', () => {
		renderPicker({ props: { project: billing, fetchPage: vi.fn() } });
		expect(
			screen.getByRole('button', { name: 'Billing, project of Shared staging' }),
		).toBeVisible();
	});

	it('names the empty state of an environment without a project for screen readers', () => {
		renderPicker({ props: { fetchPage: vi.fn() } });
		expect(
			screen.getByRole('button', { name: 'No project selected, project of Shared staging' }),
		).toBeVisible();
	});

	it('lists no project first, then the current project with a check, then the others', async () => {
		const fetchPage = vi.fn().mockResolvedValue(page([finance, billing, marketing]));
		renderPicker({ props: { project: billing, fetchPage } });

		const menu = await openPicker();

		await waitFor(() =>
			expect(itemNames(menu)).toEqual(['No project selected', 'Billing', 'Finance', 'Marketing']),
		);
		expect(within(menu).getByRole('menuitem', { name: 'Billing' }).querySelector('svg')).not.toBe(
			null,
		);
	});

	it.each([
		{ current: billing, picked: 'Billing' },
		{ current: undefined, picked: 'No project selected' },
	])(
		'emits nothing when the admin picks $picked, the value that the row already has',
		async ({ current, picked }) => {
			const fetchPage = vi.fn().mockResolvedValue(page([billing, finance]));
			const { emitted } = renderPicker({ props: { project: current, fetchPage } });

			await userEvent.click(
				await within(await openPicker()).findByRole('menuitem', { name: picked }),
			);

			expect(emitted('select')).toBeUndefined();
		},
	);

	it('emits the picked project, and no project when the admin removes the current one', async () => {
		const fetchPage = vi.fn().mockResolvedValue(page([billing, finance]));
		const { emitted } = renderPicker({ props: { project: billing, fetchPage } });

		await userEvent.click(
			await within(await openPicker()).findByRole('menuitem', { name: 'Finance' }),
		);
		await userEvent.click(
			within(await openPicker()).getByRole('menuitem', { name: 'No project selected' }),
		);

		expect(emitted('select')).toEqual([[finance], [undefined]]);
	});

	it('disables a taken project and emits nothing for it', async () => {
		const fetchPage = vi
			.fn()
			.mockResolvedValue(
				page([{ ...finance, disabledReason: 'Finance already promotes to Orders production.' }]),
			);
		const { emitted } = renderPicker({ props: { fetchPage } });

		const item = await within(await openPicker()).findByRole('menuitem', { name: 'Finance' });
		expect(item).toHaveAttribute('data-disabled');
		await userEvent.click(item);

		expect(emitted('select')).toBeUndefined();
	});

	it('shows only the matches of the latest search, also when an older answer comes later', async () => {
		let answerOldSearch: (value: PromotionProjectPage) => void = () => {};
		const fetchPage = vi.fn(async (search: string) => {
			if (search === 'f')
				return await new Promise<PromotionProjectPage>((resolve) => (answerOldSearch = resolve));
			return page(search ? [marketing] : [billing, finance, marketing]);
		});
		renderPicker({ props: { fetchPage } });
		const menu = await openPicker();
		const search = within(menu).getByPlaceholderText('Search projects');

		await userEvent.type(search, 'f');
		await waitFor(() => expect(fetchPage).toHaveBeenLastCalledWith('f', 0));
		await userEvent.type(search, 'm');
		await waitFor(() => expect(fetchPage).toHaveBeenLastCalledWith('fm', 0));
		await waitFor(() => expect(itemNames(menu)).toEqual(['Marketing']));
		answerOldSearch(page([finance]));

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(itemNames(menu)).toEqual(['Marketing']);
	});

	it('loads the next page after the projects that the list shows', async () => {
		// jsdom has no IntersectionObserver. This one reports the end of the list as visible.
		vi.stubGlobal(
			'IntersectionObserver',
			class {
				constructor(private readonly report: IntersectionObserverCallback) {}
				observe() {
					this.report(
						[{ isIntersecting: true } as IntersectionObserverEntry],
						this as unknown as IntersectionObserver,
					);
				}
				disconnect() {}
			},
		);
		const fetchPage = vi
			.fn()
			.mockResolvedValueOnce(page([billing], 2))
			.mockResolvedValueOnce(page([finance], 2));
		renderPicker({ props: { fetchPage } });

		const menu = await openPicker();
		await waitFor(() => expect(fetchPage).toHaveBeenCalledWith('', 1));

		await waitFor(() =>
			expect(itemNames(menu)).toEqual(['No project selected', 'Billing', 'Finance']),
		);
	});

	it('shows none of the earlier projects when a search fails', async () => {
		const fetchPage = vi.fn(async (search: string) => {
			if (search === 'x') throw new Error('Network error');
			return page([billing, finance]);
		});
		renderPicker({ props: { fetchPage } });
		const menu = await openPicker();
		await within(menu).findByRole('menuitem', { name: 'Finance' });

		await userEvent.type(within(menu).getByPlaceholderText('Search projects'), 'x');

		expect(await within(menu).findByTestId('promotion-project-picker-message')).toBeVisible();
		expect(within(menu).queryByRole('menuitem', { name: 'Finance' })).not.toBeInTheDocument();
	});

	it('says that the projects could not load, next to the option to remove the project', async () => {
		const fetchPage = vi.fn().mockRejectedValue(new Error('Network error'));
		renderPicker({ props: { project: billing, fetchPage } });

		const menu = await openPicker();

		expect(await within(menu).findByTestId('promotion-project-picker-message')).toHaveTextContent(
			"Couldn't load the projects. Close the list and try again.",
		);
		expect(itemNames(menu)).toEqual(['No project selected', 'Billing']);
	});

	it('shows the reason of the page when it offers no project', async () => {
		const fetchPage = vi.fn().mockResolvedValue({
			items: [],
			total: 0,
			message: "Couldn't read the repository.",
		});
		renderPicker({ props: { fetchPage } });

		const menu = await openPicker();

		expect(await within(menu).findByTestId('promotion-project-picker-message')).toHaveTextContent(
			"Couldn't read the repository.",
		);
		expect(itemNames(menu)).toEqual(['No project selected']);
	});

	it('disables a locked picker and gives the reason on hover and to screen readers', async () => {
		const fetchPage = vi.fn().mockResolvedValue(page([billing]));
		renderPicker({ props: { fetchPage, lockedReason: 'This repository holds no project yet.' } });
		const trigger = screen.getByRole('button', { name: /project of Shared staging/ });

		expect(trigger).toHaveAttribute('aria-disabled', 'true');
		expect(trigger).toHaveAccessibleDescription('This repository holds no project yet.');
		await userEvent.hover(trigger);
		expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(
			'This repository holds no project yet.',
		);
		await userEvent.click(trigger);
		expect(screen.queryByRole('menu')).not.toBeInTheDocument();
		expect(fetchPage).not.toHaveBeenCalled();
	});

	it('closes the open list and keeps the focus on the trigger when the picker locks', async () => {
		const fetchPage = vi.fn().mockResolvedValue(page([]));
		const { rerender } = renderPicker({ props: { fetchPage } });
		await openPicker();

		await rerender({ fetchPage, lockedReason: 'This repository holds several projects.' });

		await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
		await waitFor(() =>
			expect(screen.getByRole('button', { name: /project of Shared staging/ })).toHaveFocus(),
		);
	});

	it('moves the focus to the locked trigger when the picker locks after the list closed', async () => {
		const fetchPage = vi.fn().mockResolvedValue(page([]));
		const { rerender } = renderPicker({ props: { fetchPage } });
		await openPicker();
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
		await waitFor(() =>
			expect(screen.getByRole('button', { name: /project of Shared staging/ })).toHaveFocus(),
		);

		await rerender({ fetchPage, lockedReason: 'This repository holds several projects.' });

		await waitFor(() =>
			expect(screen.getByRole('button', { name: /project of Shared staging/ })).toHaveFocus(),
		);
		expect(screen.getByRole('button', { name: /project of Shared staging/ })).toHaveAttribute(
			'aria-disabled',
			'true',
		);
	});

	it('loads nothing after the admin closes the list during a search', async () => {
		const fetchPage = vi.fn().mockResolvedValue(page([billing]));
		renderPicker({ props: { fetchPage } });
		const menu = await openPicker();

		await userEvent.type(within(menu).getByPlaceholderText('Search projects'), 'x');
		await waitFor(() => expect(fetchPage).toHaveBeenLastCalledWith('x', 0));
		await userEvent.keyboard('{Escape}');
		await new Promise((resolve) => setTimeout(resolve, 400));

		expect(fetchPage).toHaveBeenCalledTimes(2);
	});
});
