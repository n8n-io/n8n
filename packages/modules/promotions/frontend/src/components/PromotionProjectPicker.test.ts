import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import PromotionProjectPicker, {
	type PromotionProjectOption,
	type PromotionProjectPage,
} from './PromotionProjectPicker.vue';

const billing = { id: 'project-billing', name: 'Billing' };
const analytics = { id: 'project-analytics', name: 'Analytics' };
const finance = {
	id: 'project-finance',
	name: 'Finance',
	disabledReason: 'Finance already promotes to Prod - Finance.',
};

const page = (...items: PromotionProjectOption[]): PromotionProjectPage => ({
	items,
	total: items.length,
});

const renderPicker = createComponentRenderer(PromotionProjectPicker, {
	props: { environmentName: 'Prod - Billings' },
});

const trigger = () => screen.getByRole('button', { name: 'Project of Prod - Billings' });

const openPicker = async () => {
	await userEvent.click(trigger());
	return await screen.findAllByRole('menuitem');
};

const labels = (items: HTMLElement[]) => items.map((item) => item.textContent?.trim());

const isChecked = (item: HTMLElement) => item.querySelector('[data-icon="check"]') !== null;

const tooltipText = async () => (await screen.findByTestId('tooltip-content')).textContent?.trim();

/** Reports the end of the list as visible, like the browser API, so the menu asks for more. */
class NearEndObserver {
	constructor(private readonly onIntersection: IntersectionObserverCallback) {}
	observe() {
		this.onIntersection(
			[{ isIntersecting: true } as IntersectionObserverEntry],
			this as unknown as IntersectionObserver,
		);
	}
	disconnect() {}
}

describe('PromotionProjectPicker', () => {
	beforeEach(() => {
		createTestingPinia();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('lists No project selected first, then the current project, then the other projects once', async () => {
		const fetchPage = vi.fn(async () => page(analytics, billing, finance));
		renderPicker({ props: { project: billing, fetchPage } });

		expect(trigger()).toHaveTextContent('Billing');
		const items = await openPicker();

		expect(labels(items)).toEqual(['No project selected', 'Billing', 'Analytics', 'Finance']);
		expect(items.map(isChecked)).toEqual([false, true, false, false]);
		expect(fetchPage).toHaveBeenCalledWith('', 0);
	});

	it('shows No project selected on the trigger and checks it when the environment has no project', async () => {
		renderPicker({ props: { fetchPage: async () => page(billing) } });

		expect(trigger()).toHaveTextContent('No project selected');
		const items = await openPicker();

		expect(labels(items)).toEqual(['No project selected', 'Billing']);
		expect(items.map(isChecked)).toEqual([true, false]);
	});

	it.each([
		{ case: 'another project', project: billing, pick: 'Analytics', emitted: [[analytics]] },
		{
			case: 'No project selected',
			project: billing,
			pick: 'No project selected',
			emitted: [[undefined]],
		},
		{ case: 'the current project', project: billing, pick: 'Billing', emitted: undefined },
		{
			case: 'No project selected again',
			project: undefined,
			pick: 'No project selected',
			emitted: undefined,
		},
	])('emits a change only for a real change: $case', async ({ project, pick, emitted }) => {
		const { emitted: events } = renderPicker({
			props: { project, fetchPage: async () => page(billing, analytics) },
		});

		await openPicker();
		await userEvent.click(screen.getByRole('menuitem', { name: pick }));

		expect(events().select).toEqual(emitted);
	});

	it('disables a project that the admin can not pick, shows the reason on hover, and emits nothing on click', async () => {
		const { emitted } = renderPicker({ props: { fetchPage: async () => page(billing, finance) } });

		await openPicker();
		const taken = screen.getByRole('menuitem', { name: 'Finance' });

		expect(taken).toHaveAttribute('data-disabled');
		expect(screen.getByRole('menuitem', { name: 'Billing' })).not.toHaveAttribute('data-disabled');
		await userEvent.hover(taken);
		await waitFor(async () =>
			expect(await tooltipText()).toContain('Finance already promotes to Prod - Finance.'),
		);
		await userEvent.click(taken);
		expect(emitted().select).toBeUndefined();
	});

	it('asks for the first page of matches for the search, and lists only the matches', async () => {
		const fetchPage = vi.fn(async (search: string) =>
			search ? page(analytics) : page(billing, analytics),
		);
		renderPicker({ props: { project: billing, fetchPage } });
		await openPicker();

		await userEvent.type(screen.getByPlaceholderText('Search projects'), '  Ana ');

		await waitFor(() => expect(fetchPage).toHaveBeenLastCalledWith('Ana', 0));
		await waitFor(() => expect(labels(screen.getAllByRole('menuitem'))).toEqual(['Analytics']));
	});

	it('keeps the matches of the last search when an older search answers later', async () => {
		const older = Promise.withResolvers<PromotionProjectPage>();
		const fetchPage = vi.fn(async (search: string) => {
			if (search === 'B') return await older.promise;
			if (search === 'Bi') return page(billing);
			return page(billing, analytics);
		});
		renderPicker({ props: { fetchPage } });
		await openPicker();
		const input = screen.getByPlaceholderText('Search projects');

		await userEvent.type(input, 'B');
		await waitFor(() => expect(fetchPage).toHaveBeenLastCalledWith('B', 0));
		await userEvent.type(input, 'i');
		await waitFor(() => expect(labels(screen.getAllByRole('menuitem'))).toEqual(['Billing']));
		older.resolve(page(analytics, billing));
		await flushPromises();

		expect(labels(screen.getAllByRole('menuitem'))).toEqual(['Billing']);
	});

	it('loads the next page after the projects shown so far, and stops when all are loaded', async () => {
		vi.stubGlobal('IntersectionObserver', NearEndObserver);
		const first = Array.from({ length: 20 }, (_, index) => ({
			id: `project-${index}`,
			name: `Project ${index}`,
		}));
		const fetchPage = vi.fn(async (_search: string, skip: number) => ({
			items: skip === 0 ? first : [analytics],
			total: 21,
		}));
		renderPicker({ props: { fetchPage } });

		await openPicker();

		await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Analytics' })).toBeVisible());
		expect(fetchPage.mock.calls).toEqual([
			['', 0],
			['', 20],
		]);
		expect(screen.queryByTestId('dropdown-menu-load-more')).not.toBeInTheDocument();
	});

	it('disables the trigger of a locked picker and shows the reason on hover', async () => {
		const fetchPage = vi.fn(async () => page(billing));
		renderPicker({
			props: { fetchPage, lockedReason: 'This repository holds no project yet.' },
		});

		expect(trigger()).toBeDisabled();
		await userEvent.hover(trigger().parentElement!);
		await waitFor(async () =>
			expect(await tooltipText()).toContain('This repository holds no project yet.'),
		);
		expect(fetchPage).not.toHaveBeenCalled();
	});
});
