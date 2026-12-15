import { createComponentRenderer } from '@/__tests__/render';

import SkillNoticeBar from './SkillNoticeBar.vue';

const renderComponent = createComponentRenderer(SkillNoticeBar);

describe('SkillNoticeBar', () => {
	it('shows the notice as a callout with the info theme by default', () => {
		const { getByRole } = renderComponent({ slots: { default: 'Synced from GitHub' } });

		const callout = getByRole('alert');
		expect(callout).toHaveTextContent('Synced from GitHub');
		expect(callout.className).toContain('info');
	});

	it('uses the theme of the caller', () => {
		const { getByRole } = renderComponent({
			props: { theme: 'warning' },
			slots: { default: 'The content is missing' },
		});

		expect(getByRole('alert').className).toContain('warning');
	});

	it('is a strip: it has no round corners and only a bottom border', () => {
		const { getByRole } = renderComponent({ slots: { default: 'Notice' } });

		const callout = getByRole('alert');
		expect(callout.className).toContain('onlyBottomBorder');
		expect(callout.className).not.toContain('round');
	});

	it('puts the actions of the caller at the end of the strip', () => {
		const { getByRole } = renderComponent({
			slots: { default: 'Pinned to v1', actions: '<button>Use latest</button>' },
		});

		expect(getByRole('button', { name: 'Use latest' })).toBeInTheDocument();
	});

	it('passes the attributes of the caller to the callout', () => {
		const { getByTestId } = renderComponent({
			attrs: { 'data-test-id': 'skill-notice' },
			slots: { default: 'Notice' },
		});

		expect(getByTestId('skill-notice')).toHaveAttribute('role', 'alert');
	});
});
