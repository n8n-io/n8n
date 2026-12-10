import { render, screen } from '@testing-library/vue';
import { h } from 'vue';

import N8nSettingsRowGroup from './SettingsRowGroup.vue';
import N8nSettingsRow from '../N8nSettingsRow/SettingsRow.vue';

describe('N8nSettingsRowGroup', () => {
	it('renders as a card container with its slotted rows', () => {
		render(N8nSettingsRowGroup, {
			slots: { default: '<div data-test-id="row">row</div>' },
		});

		expect(screen.getByTestId('settings-row-group')).toBeInTheDocument();
		expect(screen.getByTestId('row')).toBeInTheDocument();
	});

	it('renders the requested tag', () => {
		render(N8nSettingsRowGroup, {
			props: { tag: 'section' },
			slots: { default: 'content' },
		});

		expect(screen.getByTestId('settings-row-group').tagName).toBe('SECTION');
	});

	it('draws the dividers between rows itself, so rows in the group render none', () => {
		const { container } = render({
			components: { N8nSettingsRowGroup, N8nSettingsRow },
			render() {
				return h(N8nSettingsRowGroup, null, {
					default: () => [
						h(N8nSettingsRow, { title: 'One' }),
						h(N8nSettingsRow, { title: 'Two' }),
						h(N8nSettingsRow, { title: 'Three' }),
					],
				});
			},
		});

		expect(screen.getByTestId('settings-row-group')).toHaveAttribute('data-divider', 'between');
		expect(container.querySelectorAll('[data-test-id="settings-row-divider"]')).toHaveLength(0);
		expect(
			container.querySelectorAll('[data-test-id="settings-row-group"] > [data-item]'),
		).toHaveLength(3);
	});

	it('marks rows that opt out of the divider below them', () => {
		render({
			components: { N8nSettingsRowGroup, N8nSettingsRow },
			render() {
				return h(N8nSettingsRowGroup, null, {
					default: () => [
						h(N8nSettingsRow, { title: 'One', showDivider: false }),
						h(N8nSettingsRow, { title: 'Two' }),
					],
				});
			},
		});

		const rows = screen.getByTestId('settings-row-group').querySelectorAll(':scope > [data-item]');
		expect(rows[0]).toHaveAttribute('data-divider', 'none');
		expect(rows[1]).not.toHaveAttribute('data-divider');
	});

	it('keeps the own dividers of rows in an expanded region', async () => {
		const { container } = render({
			components: { N8nSettingsRowGroup, N8nSettingsRow },
			render() {
				return h(N8nSettingsRowGroup, null, {
					default: () => [
						h(
							N8nSettingsRow,
							{ title: 'Parent', expandable: true, modelValue: true },
							{ expanded: () => [h(N8nSettingsRow, { title: 'Nested' })] },
						),
					],
				});
			},
		});

		expect(container.querySelectorAll('[data-test-id="settings-row-divider"]')).toHaveLength(1);
	});
});
