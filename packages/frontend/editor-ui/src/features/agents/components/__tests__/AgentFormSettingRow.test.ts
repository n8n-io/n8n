import { describe, expect, it } from 'vitest';
import { h } from 'vue';
import { N8nSwitch, type FormFieldSlotProps } from '@n8n/design-system';

import { createComponentRenderer } from '@/__tests__/render';
import AgentFormSettingRow from '@/features/agents/components/AgentFormSettingRow.vue';

const renderRow = createComponentRenderer(AgentFormSettingRow);

describe('AgentFormSettingRow', () => {
	it('connects title and description to the slotted control through controlProps', () => {
		const { getByRole, getByText } = renderRow({
			props: {
				title: 'Require approval',
				description: 'Ask before running this tool',
			},
			slots: {
				default: ({ controlProps }: FormFieldSlotProps) => h(N8nSwitch, controlProps),
			},
		});

		const control = getByRole('switch', { name: 'Require approval' });
		expect(control).toHaveAccessibleDescription('Ask before running this tool');
		expect(getByText('Require approval').closest('label')?.control).toBe(control);
	});

	it('omits aria-describedby when no description is provided', () => {
		const { getByRole } = renderRow({
			props: { title: 'Always online' },
			slots: {
				default: ({ controlProps }: FormFieldSlotProps) => h(N8nSwitch, controlProps),
			},
		});

		const control = getByRole('switch', { name: 'Always online' });
		expect(control).not.toHaveAttribute('aria-describedby');
	});

	it('constrains the horizontal action column width when actionMaxWidth is set', () => {
		const { container } = renderRow({
			props: {
				title: 'Send approval to',
				actionMaxWidth: '50%',
			},
			slots: {
				default: ({ controlProps }: FormFieldSlotProps) => h('button', controlProps, 'Slack'),
			},
		});

		const root = container.firstElementChild as HTMLElement;
		expect(root).toHaveAttribute('data-layout', 'horizontal');
		expect(root.style.gridTemplateColumns).toBe('minmax(0, 1fr) fit-content(50%)');
	});

	it('ignores actionMaxWidth in vertical layout', () => {
		const { container } = renderRow({
			props: {
				title: 'Allow messages from',
				layout: 'vertical',
				actionMaxWidth: '50%',
			},
			slots: {
				default: ({ controlProps }: FormFieldSlotProps) => h('input', controlProps),
			},
		});

		const root = container.firstElementChild as HTMLElement;
		expect(root).toHaveAttribute('data-layout', 'vertical');
		expect(root.style.gridTemplateColumns).toBe('');
	});
});
