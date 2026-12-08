import {
	type CalendarDate,
	CalendarDateTime,
	getLocalTimeZone,
	today,
} from '@internationalized/date';
import userEvent from '@testing-library/user-event';
import { render, within } from '@testing-library/vue';

import DateRangePicker from './DateRangePicker.vue';

async function openCalendarPopover(container: Element) {
	const trigger = container.querySelector('[data-reka-date-field-segment="trigger"]') as Element;
	expect(trigger).toBeVisible();

	await userEvent.click(trigger);

	const popoverId = trigger.getAttribute('aria-controls') as string;
	const popover = document.getElementById(popoverId) as HTMLElement;
	expect(popover).toBeVisible();

	const anyCell = popover.querySelector('[data-reka-calendar-cell-trigger]');
	expect(anyCell).toBeVisible();

	return popover;
}

describe('N8nDateRangePicker', () => {
	it('should show the date range picker when trigger is clicked', async () => {
		const { container } = render(DateRangePicker);
		await openCalendarPopover(container);
	});

	it('should emit update:close when clicking the apply button', async () => {
		const { container, emitted, getByRole } = render(DateRangePicker);
		await openCalendarPopover(container);

		const applyButton = getByRole('button', { name: 'Apply' });
		expect(applyButton).toBeVisible();

		await userEvent.click(applyButton);

		expect(emitted('update:open')).toStrictEqual([
			[true], //opened
			[false], // closed by button interaction
		]);
	});

	it('should render date inline inputs', async () => {
		const { container } = render(DateRangePicker);
		const calendar = await openCalendarPopover(container);

		expect(
			calendar.querySelectorAll('[data-reka-date-field-segment]:not([data-segment="literal"])')
				.length,
		).toBe(6);
	});

	it('should render date stacked inputs with time', async () => {
		const { container } = render(DateRangePicker, {
			props: {
				modelValue: {
					start: new CalendarDateTime(2023, 1, 1, 12, 0, 0),
					end: new CalendarDateTime(2023, 1, 7, 12, 0, 0),
				},
			},
		});
		const calendar = await openCalendarPopover(container);

		expect(
			calendar.querySelectorAll('[data-reka-date-field-segment]:not([data-segment="literal"])')
				.length,
		).toBe(10);
	});

	it('should keep the hidden range input out of the accessibility tree', async () => {
		const { container } = render(DateRangePicker, {
			props: {
				modelValue: {
					start: new CalendarDateTime(2023, 1, 1, 12, 0, 0),
					end: new CalendarDateTime(2023, 1, 7, 12, 0, 0),
				},
			},
		});
		const calendar = await openCalendarPopover(container);

		const hiddenInput = calendar.querySelector('input');
		expect(hiddenInput).toBeInTheDocument();
		expect(hiddenInput).toHaveAttribute('aria-hidden', 'true');
		expect(within(calendar).queryByRole('textbox')).toBeNull();
	});

	describe('selected range', () => {
		it('marks the range endpoints so the endpoint styling applies to them', async () => {
			const day = today(getLocalTimeZone());
			const start = day.set({ day: 10 });
			const end = day.set({ day: 16 });

			const { container } = render(DateRangePicker, {
				props: { modelValue: { start, end } },
			});
			const calendar = await openCalendarPopover(container);

			const cellFor = (date: CalendarDate) =>
				calendar.querySelector(
					`[data-reka-calendar-cell-trigger][data-value="${date.toString()}"]`,
				);

			const startCell = cellFor(start);
			const endCell = cellFor(end);
			const middleCell = cellFor(day.set({ day: 13 }));

			// The endpoint contrast rule targets .CalendarCellTrigger cells with these
			// data attributes. jsdom does not apply the style block, so assert the selector
			// target instead of the resolved colour.
			expect(startCell).toHaveClass('CalendarCellTrigger');
			expect(startCell).toHaveAttribute('data-selection-start', 'true');
			expect(startCell).not.toHaveAttribute('data-selection-end');
			expect(endCell).toHaveClass('CalendarCellTrigger');
			expect(endCell).toHaveAttribute('data-selection-end', 'true');
			expect(endCell).not.toHaveAttribute('data-selection-start');
			expect(middleCell).toHaveClass('CalendarCellTrigger');
			expect(middleCell).toHaveAttribute('data-selected', 'true');
			expect(middleCell).not.toHaveAttribute('data-selection-start');
			expect(middleCell).not.toHaveAttribute('data-selection-end');
		});
	});

	describe('hideInputs prop', () => {
		it('should not render the input fields when hideInputs is true', async () => {
			const { container, queryByText } = render(DateRangePicker, {
				props: { hideInputs: true },
			});
			await openCalendarPopover(container);

			expect(queryByText('Apply', { selector: 'button' })).not.toBeInTheDocument();
		});
	});

	describe('presets slot', () => {
		it('should render preset buttons when provided via the presets slot', async () => {
			const { container, getByText } = render(DateRangePicker, {
				slots: {
					presets: '<button data-testid="preset-button">Preset 1</button>',
				},
			});
			await openCalendarPopover(container);

			const presetButton = getByText('Preset 1', { selector: 'button' });
			expect(presetButton).toBeVisible();
		});
	});

	describe('footer slot', () => {
		it('replaces the default Apply button when provided', async () => {
			const { container, getByRole, queryByRole } = render(DateRangePicker, {
				slots: {
					footer: '<button>Custom Footer</button>',
				},
			});
			await openCalendarPopover(container);

			expect(getByRole('button', { name: 'Custom Footer' })).toBeVisible();
			expect(queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();
		});
	});
});
