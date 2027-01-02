import { fireEvent, render } from '@testing-library/vue';

import N8nAvatar from './Avatar.vue';

describe('components', () => {
	describe('N8nAvatar', () => {
		test.each([
			['Firstname', 'Lastname', 'FL'],
			['Firstname', undefined, 'Fi'],
			[undefined, 'Lastname', 'La'],
			[null, 'Lastname', 'La'],
			[null, null, ''],
			[undefined, undefined, ''],
			['', '', ''],
		])('should render initials for name "%s %s" as %s', (firstName, lastName, initials) => {
			const { container, getByText } = render(N8nAvatar, {
				props: { firstName, lastName },
			});

			if (firstName || lastName) {
				expect(container.querySelector('svg')).toBeVisible();
				expect(getByText(initials)).toBeVisible();
			} else {
				expect(container.querySelector('svg')).not.toBeInTheDocument();
			}
		});

		it('keeps the initials on a user-designed artwork', () => {
			const { container, getByText } = render(N8nAvatar, {
				props: { firstName: 'Jan', lastName: 'Oster', seed: 'k3j9d0a1bc' },
			});

			expect(container.querySelector('svg')).toBeVisible();
			expect(getByText('JO')).toBeVisible();
		});

		it('drops the initials when a picture is shown', () => {
			const { queryByText } = render(N8nAvatar, {
				props: { firstName: 'Jan', lastName: 'Oster', src: 'blob:picture' },
			});

			expect(queryByText('JO')).toBeNull();
		});

		it('falls back to initials after a load error and retries when the picture changes', async () => {
			const { getByRole, getByText, rerender } = render(N8nAvatar, {
				props: { firstName: 'Jan', lastName: 'Oster', src: 'blob:old' },
			});

			await fireEvent.error(getByRole('img', { name: 'Jan Oster' }));
			expect(getByText('JO')).toBeVisible();

			await rerender({ src: 'blob:new' });
			expect(getByRole('img', { name: 'Jan Oster' })).toHaveAttribute('src', 'blob:new');
		});
	});
});
