import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';

import DateRangePicker from './DateRangePicker.vue';

const meta = {
	component: DateRangePicker,
	title: 'Experimental/DateRangePicker',
	tags: ['visual'],
} satisfies Meta<typeof DateRangePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/**
 * The open calendar, for the visual tests. The calendar teleports to `body`, so the
 * screenshot is of the viewport. The visual tests fix the date, so the month is stable.
 */
export const DefaultOpen: Story = {
	parameters: { visual: { target: 'viewport' } },
	play: async ({ canvasElement }) => {
		await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open calendar' }));
		await waitFor(async () => await expect(within(document.body).getByRole('grid')).toBeVisible());
	},
};
