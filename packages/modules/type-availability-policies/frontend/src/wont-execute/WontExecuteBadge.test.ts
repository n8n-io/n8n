import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { describe, it, expect } from 'vitest';

import WontExecuteBadge from './WontExecuteBadge.vue';

const renderComponent = createComponentRenderer(WontExecuteBadge);

describe('WontExecuteBadge', () => {
	it('names the causes in its accessible name and can take the focus', () => {
		const { getByTestId } = renderComponent({
			props: { causes: ['restrictedNode', 'credentialNeedsSetup'] },
		});

		const badge = getByTestId('wont-execute-badge');
		expect(badge).toHaveTextContent("Won't execute");
		expect(badge).toHaveAttribute(
			'aria-label',
			"Won't execute: Restricted node and Credential needs setup",
		);
		expect(badge).toHaveAttribute('tabindex', '0');
		expect(badge.querySelector('[data-icon="triangle-alert"]')).toBeInTheDocument();
	});

	it('lists each cause in the tooltip', async () => {
		const { getByTestId, findAllByRole } = renderComponent({
			props: { causes: ['restrictedCredential', 'missingCredential'] },
		});

		await userEvent.hover(getByTestId('wont-execute-badge'));

		const items = await findAllByRole('listitem');
		expect(items.map((item) => item.textContent)).toEqual([
			'Restricted credential',
			'Missing credential',
		]);
	});
});
