import { nextTick } from 'vue';

import { createComponentRenderer } from '../../__tests__/render';

import N8nColorPicker from './ColorPicker.vue';

const render = createComponentRenderer(N8nColorPicker);

describe('components', () => {
	describe('N8nColorPicker', () => {
		it.each([true, false])(
			'should forward field attributes when showInput is %s',
			async (showInput) => {
				const fieldAttrs = {
					id: 'color',
					'aria-labelledby': 'color-label',
					'aria-describedby': 'color-hint',
					'aria-invalid': true,
					'aria-required': true,
				};
				const { container, getByRole, rerender } = render({
					props: { showInput, name: 'color-picker' },
					attrs: { ...fieldAttrs, 'data-test-id': 'color-picker', title: 'Choose a color' },
				});
				await nextTick();
				const root = container.firstElementChild;
				const control = getByRole(showInput ? 'textbox' : 'button');
				for (const [key, value] of Object.entries(fieldAttrs)) {
					if (key === 'aria-required' && !showInput) {
						expect(control).not.toHaveAttribute(key);
					} else {
						expect(control).toHaveAttribute(key, String(value));
					}
					expect(root).not.toHaveAttribute(key);
				}
				expect(root).toHaveAttribute('data-test-id', 'color-picker');
				expect(root).toHaveAttribute('title', 'Choose a color');
				expect(control).not.toHaveAttribute('data-test-id');
				expect(control).not.toHaveAttribute('title');
				expect(container.querySelectorAll('#color')).toHaveLength(1);

				await rerender({
					id: 'updated-color',
					'aria-labelledby': 'updated-label',
					'aria-describedby': undefined,
					'aria-invalid': false,
					'aria-required': undefined,
				});
				expect(control).toHaveAttribute('id', 'updated-color');
				expect(control).toHaveAttribute('aria-labelledby', 'updated-label');
				expect(control).toHaveAttribute('aria-invalid', 'false');
				expect(control).not.toHaveAttribute('aria-describedby');
				expect(control).not.toHaveAttribute('aria-required');
			},
		);

		it('should render with input', () => {
			const { container } = render({
				props: {
					name: 'color-picker',
				},
			});
			expect(container).toMatchSnapshot();
		});

		it('should render without input', () => {
			const { container } = render({
				props: {
					name: 'color-picker',
					showInput: false,
				},
			});
			expect(container).toMatchSnapshot();
		});
	});
});
