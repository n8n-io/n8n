import { render } from '@testing-library/vue';

import N8nCallout from './Callout.vue';

describe('components', () => {
	describe('N8nCallout', () => {
		it('should render info theme correctly', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'info',
				},
				global: {
					stubs: ['N8nIcon', 'N8nText'],
				},
				slots: {
					default: '<n8n-text size="small">This is an info callout.</n8n-text>',
				},
			});
			expect(wrapper.html()).toMatchSnapshot();
		});
		it('should render success theme correctly', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'success',
				},
				global: {
					stubs: ['N8nIcon', 'N8nText'],
				},
				slots: {
					default: '<n8n-text size="small">This is a success callout.</n8n-text>',
				},
			});
			expect(wrapper.html()).toMatchSnapshot();
		});
		it('should render warning theme correctly', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'warning',
				},
				global: {
					stubs: ['N8nIcon', 'N8nText'],
				},
				slots: {
					default: '<n8n-text size="small">This is a warning callout.</n8n-text>',
				},
			});
			expect(wrapper.html()).toMatchSnapshot();
		});
		it('should render danger theme correctly', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'danger',
				},
				global: {
					stubs: ['N8nIcon', 'N8nText'],
				},
				slots: {
					default: '<n8n-text size="small">This is a danger callout.</n8n-text>',
				},
			});
			expect(wrapper.html()).toMatchSnapshot();
		});
		it('should render secondary theme correctly', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'secondary',
				},
				global: {
					stubs: ['N8nIcon', 'N8nText'],
				},
				slots: {
					default: '<n8n-text size="small">This is a secondary callout.</n8n-text>',
				},
			});
			expect(wrapper.html()).toMatchSnapshot();
		});
		it('should render custom theme correctly', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'custom',
					icon: 'git-branch',
				},
				global: {
					stubs: ['N8nIcon', 'N8nText'],
				},
				slots: {
					default: '<n8n-text size="small">This is a secondary callout.</n8n-text>',
				},
			});
			expect(wrapper.html()).toMatchSnapshot();
		});
		it('should wrap icon in a tooltip when iconTooltip is provided', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'custom',
					icon: 'info',
					iconTooltip: 'Useful explanation',
				},
				global: {
					stubs: {
						N8nIcon: true,
						N8nText: true,
						N8nTooltip: {
							template: '<div data-test-id="icon-tooltip" :data-content="content"><slot /></div>',
							props: ['content'],
						},
					},
				},
				slots: {
					default: '<n8n-text size="small">This is a callout with an icon tooltip.</n8n-text>',
				},
			});
			const tooltip = wrapper.container.querySelector('[data-test-id="icon-tooltip"]');
			expect(tooltip).toBeTruthy();
			expect(tooltip?.getAttribute('data-content')).toBe('Useful explanation');
			expect(tooltip?.querySelector('n8n-icon-stub')).toBeTruthy();
		});
		it('should not render a tooltip when iconTooltip is not provided', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'info',
				},
				global: {
					stubs: ['N8nIcon', 'N8nText', 'N8nTooltip'],
				},
				slots: {
					default: '<n8n-text size="small">This is an info callout.</n8n-text>',
				},
			});
			expect(wrapper.container.querySelector('n8n-tooltip-stub')).toBeFalsy();
		});
		it('should stretch the message when stretchMessage is set', () => {
			const wrapper = render(N8nCallout, {
				props: { theme: 'info', stretchMessage: true },
				slots: { default: 'Stretched message' },
			});
			const callout = wrapper.container.querySelector('.n8n-callout');
			expect(callout?.className).toMatch(/stretchMessage/);
		});
		it('should not add a non-breaking space after a stretched message', () => {
			const wrapper = render(N8nCallout, {
				props: { theme: 'info', stretchMessage: true },
				slots: { default: 'Message' },
			});
			const messageSection = wrapper.container.querySelector('.n8n-callout > div');
			expect(messageSection?.textContent?.trim()).toBe('Message');
			expect(messageSection?.textContent).not.toContain('\u00a0');
		});
		it('should keep the non-breaking space between a stretched message and its actions', () => {
			const wrapper = render(N8nCallout, {
				props: { theme: 'info', stretchMessage: true },
				slots: { default: 'Message', actions: 'Action' },
			});
			const messageSection = wrapper.container.querySelector('.n8n-callout > div');
			expect(messageSection?.textContent).toContain('\u00a0');
		});
		it('should keep the non-breaking space after a message by default', () => {
			const wrapper = render(N8nCallout, {
				props: { theme: 'info' },
				slots: { default: 'Message' },
			});
			const messageSection = wrapper.container.querySelector('.n8n-callout > div');
			expect(messageSection?.textContent).toContain('\u00a0');
		});
		it('should not stretch the message by default', () => {
			const wrapper = render(N8nCallout, {
				props: { theme: 'info' },
				slots: { default: 'Message' },
			});
			const callout = wrapper.container.querySelector('.n8n-callout');
			expect(callout?.className).not.toMatch(/stretchMessage/);
		});
		it('should render additional slots correctly', () => {
			const wrapper = render(N8nCallout, {
				props: {
					theme: 'custom',
					icon: 'git-branch',
				},
				global: {
					stubs: ['N8nIcon', 'N8nText', 'N8nLink'],
				},
				slots: {
					default: '<n8n-text size="small">This is a secondary callout.</n8n-text>',
					actions: '<n8n-link size="small">Do something!</n8n-link>',
					trailingContent:
						'<n8n-link theme="secondary" size="small" :bold="true" :underline="true" to="https://n8n.io">Learn more</n8n-link>',
				},
			});
			expect(wrapper.html()).toMatchSnapshot();
		});
	});
});
