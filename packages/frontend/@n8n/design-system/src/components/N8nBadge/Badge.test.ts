import { fireEvent, render, screen } from '@testing-library/vue';
import { createMemoryHistory, createRouter } from 'vue-router';

import N8nBadge from './Badge.vue';

describe('components', function describeComponents() {
	describe('N8nBadge', function describeN8nBadge() {
		describe('props', function describeProps() {
			it('should render with default values correctly', function testDefaultValues() {
				const wrapper = render(N8nBadge, {
					slots: {
						default: 'Default badge',
					},
				});

				expect(screen.getByText('Default badge')).toBeVisible();
				expect(wrapper.container.firstElementChild).toHaveClass('n8n-badge');
				expect(wrapper.html()).toMatchSnapshot();
			});

			it('should not render an empty label without a slot', function testNoLabel() {
				const wrapper = render(N8nBadge, { props: { leadingIcon: 'arrow-up' } });

				expect(wrapper.container.querySelector('.n8n-badge')).toBeInTheDocument();
				expect(wrapper.container.querySelector('.n8n-text')).toBeNull();
			});

			it('should render the selected variant and size', function testVariantAndSize() {
				const wrapper = render(N8nBadge, {
					props: {
						variant: 'secondary',
						size: 'medium',
					},
					slots: {
						default: 'Secondary badge',
					},
				});

				expect(screen.getByText('Secondary badge')).toBeVisible();
				expect(wrapper.html()).toMatchSnapshot();
			});

			it('should render a button when clickable', function testClickable() {
				const wrapper = render(N8nBadge, {
					props: {
						clickable: true,
					},
					slots: {
						default: 'Clickable badge',
					},
				});

				expect(screen.getByRole('button', { name: 'Clickable badge' })).toHaveAttribute(
					'type',
					'button',
				);
				expect(screen.getByRole('button', { name: 'Clickable badge' })).toHaveClass('n8n-badge');
				expect(wrapper.html()).toMatchSnapshot();
			});

			it('should render a router link when `to` is provided', async function testLink() {
				const router = createRouter({
					history: createMemoryHistory(),
					routes: [
						{ path: '/', component: { template: '<div />' } },
						{ path: '/inbox', name: 'Inbox', component: { template: '<div />' } },
					],
				});
				await router.push('/');
				await router.isReady();
				const onClick = vi.fn();

				render(N8nBadge, {
					props: {
						to: { name: 'Inbox' },
						variant: 'warning',
						onClick,
					},
					slots: {
						default: '1 fix to review',
					},
					global: {
						plugins: [router],
					},
				});

				const link = screen.getByRole('link', { name: '1 fix to review' });
				expect(link).toHaveAttribute('href', '/inbox');
				expect(link).toHaveClass('n8n-badge');
				expect(link).not.toHaveAttribute('type');

				await fireEvent.click(link);
				expect(onClick).toHaveBeenCalledTimes(1);
			});

			it('should render an external anchor when `to` is an external URL', function testExternalLink() {
				render(N8nBadge, {
					props: {
						to: 'https://n8n.io',
					},
					slots: {
						default: 'External docs',
					},
				});

				const link = screen.getByRole('link', { name: 'External docs' });
				expect(link).toHaveAttribute('href', 'https://n8n.io');
				expect(link).toHaveAttribute('target', '_blank');
				expect(link).toHaveClass('n8n-badge');
			});

			it('should render a disabled span and suppress clicks when `to` and `disabled` are both set', async function testDisabledLink() {
				const onClick = vi.fn();

				render(N8nBadge, {
					props: {
						to: '/inbox',
						disabled: true,
						onClick,
					},
					slots: {
						default: 'Disabled link badge',
					},
				});

				expect(screen.queryByRole('link')).not.toBeInTheDocument();
				const badge = screen.getByText('Disabled link badge').closest('.n8n-badge');
				expect(badge?.tagName).toBe('SPAN');
				expect(badge).toHaveAttribute('aria-disabled', 'true');

				await fireEvent.click(badge!);
				expect(onClick).not.toHaveBeenCalled();
			});

			it('should apply the icon class when leading and trailing icons are present', function testIconClass() {
				render(N8nBadge, {
					props: {
						leadingIcon: 'check',
						trailingIcon: 'x',
					},
					slots: {
						default: 'Badge with icons',
					},
				});

				expect(screen.getByText('Badge with icons')).toHaveClass('hasIcon');
			});

			it.each([
				{ size: 'xxsmall', pixels: '12px' },
				{ size: 'xsmall', pixels: '12px' },
				{ size: 'small', pixels: '14px' },
				{ size: 'medium', pixels: '14px' },
				{ size: 'large', pixels: '20px' },
				{ size: 'xlarge', pixels: '20px' },
			] as const)(
				'should render $pixels icons for size $size',
				function testIconSize({ size, pixels }) {
					const { container } = render(N8nBadge, {
						props: { size, leadingIcon: 'check', trailingIcon: 'x' },
						slots: { default: 'Badge' },
					});

					for (const icon of ['check', 'x']) {
						const element = container.querySelector(`[data-icon="${icon}"]`);
						expect(element).toHaveAttribute('width', pixels);
						expect(element).toHaveAttribute('height', pixels);
					}
				},
			);

			it('should render small icons at the default size', function testDefaultIconSize() {
				const { container } = render(N8nBadge, {
					props: { leadingIcon: 'check' },
					slots: { default: 'Badge' },
				});

				const element = container.querySelector('[data-icon="check"]');
				expect(element).toHaveAttribute('width', '12px');
				expect(element).toHaveAttribute('height', '12px');
			});
		});
	});
});
