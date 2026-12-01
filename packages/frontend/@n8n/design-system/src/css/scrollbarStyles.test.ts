import userEvent from '@testing-library/user-event';
import { render, waitFor } from '@testing-library/vue';
import { ElDatePicker, ElDropdown, ElDropdownItem, ElDropdownMenu } from 'element-plus';
import { defineComponent, ref } from 'vue';

import { getWebkitScrollbarDisplay, mountDesignSystemThemeStyle } from '../__tests__/themeStyles';

describe('Element Plus scrollbar styles', () => {
	let themeStyle: HTMLStyleElement | null = null;

	beforeAll(async () => {
		themeStyle = await mountDesignSystemThemeStyle();
	}, 60_000);

	afterAll(() => {
		themeStyle?.remove();
		themeStyle = null;
	});

	it('hides the native scrollbar in ElDropdown scroll areas', async () => {
		const host = defineComponent({
			components: { ElDropdown, ElDropdownItem, ElDropdownMenu },
			template: `
				<ElDropdown trigger="click" :teleported="false">
					<button type="button">Open menu</button>
					<template #dropdown>
						<ElDropdownMenu>
							<ElDropdownItem v-for="index in 12" :key="index">
								Item {{ index }}
							</ElDropdownItem>
						</ElDropdownMenu>
					</template>
				</ElDropdown>
			`,
		});

		const { container, getByRole } = render(host);
		await userEvent.click(getByRole('button', { name: 'Open menu' }));

		const wrap = await waitFor(() => {
			const el = container.querySelector<HTMLElement>('.el-dropdown__popper .el-scrollbar__wrap');
			expect(el).not.toBeNull();
			return el!;
		});

		expect(wrap).toHaveClass('el-scrollbar__wrap--hidden-default');
		expect(getComputedStyle(wrap).getPropertyValue('scrollbar-width').trim()).toBe('none');
		expect(getWebkitScrollbarDisplay(wrap, themeStyle!.sheet!)).toBe('none');
	});

	it('hides the native scrollbar in ElDatePicker datetime spinners', async () => {
		const host = defineComponent({
			components: { ElDatePicker },
			setup() {
				const value = ref(new Date(2026, 0, 15, 10, 30, 0));
				return { value };
			},
			template: '<ElDatePicker v-model="value" type="datetime" :teleported="false" />',
		});

		const { container } = render(host);
		const pickerInput = container.querySelector<HTMLInputElement>('.el-date-editor input');
		expect(pickerInput).not.toBeNull();
		await userEvent.click(pickerInput!);

		const timeInput = await waitFor(() => {
			const inputs = container.querySelectorAll<HTMLInputElement>(
				'.el-date-picker__time-header input',
			);
			expect(inputs.length).toBeGreaterThanOrEqual(2);
			return inputs[1];
		});
		await userEvent.click(timeInput);

		const spinnerWraps = await waitFor(() => {
			const wraps = container.querySelectorAll<HTMLElement>(
				'.el-time-spinner__wrapper .el-scrollbar__wrap',
			);
			expect(wraps.length).toBeGreaterThanOrEqual(2);
			return wraps;
		});

		for (const wrap of spinnerWraps) {
			expect(wrap).toHaveClass('el-scrollbar__wrap--hidden-default');
			expect(getComputedStyle(wrap).getPropertyValue('scrollbar-width').trim()).toBe('none');
			expect(getWebkitScrollbarDisplay(wrap, themeStyle!.sheet!)).toBe('none');
		}
	});

	it('preserves the native scrollbar when the hidden-default modifier is absent', () => {
		const host = defineComponent({
			template: '<div class="el-scrollbar"><div class="el-scrollbar__wrap"></div></div>',
		});

		const { container } = render(host);
		const wrap = container.querySelector<HTMLElement>('.el-scrollbar__wrap');
		expect(wrap).not.toBeNull();
		expect(wrap).not.toHaveClass('el-scrollbar__wrap--hidden-default');
		expect(getComputedStyle(wrap!).getPropertyValue('scrollbar-width').trim()).not.toBe('none');
		expect(getWebkitScrollbarDisplay(wrap!, themeStyle!.sheet!)).not.toBe('none');
	});
});
