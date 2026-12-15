import userEvent from '@testing-library/user-event';
import { render, waitFor } from '@testing-library/vue';
import { mount } from '@vue/test-utils';
import { useZIndex } from 'element-plus';
import { TooltipProvider } from 'reka-ui';
import { h } from 'vue';

// eslint-disable-next-line import-x/no-duplicates -- ?raw imports the source as a string
import Tooltip from './Tooltip.vue';
import N8nTooltipProvider from './TooltipProvider.vue';
// eslint-disable-next-line import-x/no-duplicates -- ?raw imports the source as a string
import tooltipSource from './Tooltip.vue?raw';
import N8nButton from '../N8nButton/Button.vue';

/**
 * Get tooltip content element from the DOM.
 * Reka UI tooltip content has data-dismissable-layer attribute when open.
 */
async function getTooltip() {
	return await waitFor(() => {
		const el = document.querySelector('[data-dismissable-layer]');
		if (!el) throw new Error('Tooltip not found');
		return el as HTMLElement;
	});
}

/** Resolves when the clock has left the current millisecond. */
async function nextMillisecond() {
	const now = Date.now();
	await vi.waitUntil(() => Date.now() > now, { interval: 1 });
}

/**
 * Hover over an element to trigger Reka UI tooltip.
 * Reka UI requires pointermove with pointerType: 'mouse' to show tooltips.
 * Vue ignores bubbling events with the same timestamp as their listeners.
 */
async function hoverTooltipTrigger(element: Element) {
	await nextMillisecond();
	element.dispatchEvent(
		new PointerEvent('pointermove', {
			bubbles: true,
			cancelable: true,
			pointerType: 'mouse',
			clientX: 100,
			clientY: 100,
		}),
	);
}

describe('components/N8nTooltip', () => {
	describe('provider', () => {
		it('creates a fallback provider for standalone use', () => {
			const wrapper = mount(Tooltip, {
				slots: { default: '<button>Hover me</button>' },
			});

			expect(wrapper.findAllComponents(TooltipProvider)).toHaveLength(1);
			wrapper.unmount();
		});

		it('reuses an existing provider without creating another one', () => {
			const wrapper = mount({
				render() {
					return h(
						N8nTooltipProvider,
						{},
						{
							default: () =>
								h(
									Tooltip,
									{},
									{
										default: () => h('button', 'Hover me'),
									},
								),
						},
					);
				},
			});

			expect(wrapper.findComponent(Tooltip).findAllComponents(TooltipProvider)).toHaveLength(0);
			expect(wrapper.findComponent(Tooltip).find('button').text()).toBe('Hover me');
			wrapper.unmount();
		});
	});

	describe('disabled button explanations', () => {
		const reason = 'Add a credential before you run this workflow';
		const renderExplainedButton = () =>
			render({
				components: { Tooltip, N8nButton },
				setup: () => ({ reason }),
				template: `
					<Tooltip as-child :content="reason">
						<N8nButton disabled focusable-when-disabled aria-describedby="disabled-reason">
							Run workflow
						</N8nButton>
					</Tooltip>
					<p id="disabled-reason">{{ reason }}</p>
				`,
			});

		it('shows the explanation on keyboard focus and dismisses it with Escape', async () => {
			const user = userEvent.setup();
			const { getByRole, queryByRole } = renderExplainedButton();
			const button = getByRole('button', { name: 'Run workflow' });

			expect(button).toHaveAttribute('aria-disabled', 'true');
			expect(button).toHaveAccessibleDescription(reason);
			expect(queryByRole('tooltip')).not.toBeInTheDocument();
			await user.tab();
			expect(button).toHaveFocus();
			expect(await getTooltip()).toHaveTextContent(reason);
			expect(button).toHaveAccessibleDescription(reason);

			await user.keyboard('{Escape}');
			await waitFor(() => expect(queryByRole('tooltip')).not.toBeInTheDocument());
			expect(button).toHaveFocus();
			expect(button).toHaveAccessibleDescription(reason);
		});

		it('shows the explanation on hover and dismisses it with Escape', async () => {
			const user = userEvent.setup();
			const { getByRole, queryByRole } = renderExplainedButton();
			await hoverTooltipTrigger(getByRole('button', { name: 'Run workflow' }));

			expect(await getTooltip()).toHaveTextContent(reason);
			await user.keyboard('{Escape}');
			await waitFor(() => expect(queryByRole('tooltip')).not.toBeInTheDocument());
		});

		it('keeps the linked explanation visible for touch users without opening a tooltip', async () => {
			const user = userEvent.setup();
			const { getByRole, getByText, queryByRole } = renderExplainedButton();
			const button = getByRole('button', { name: 'Run workflow' });

			await user.pointer([{ keys: '[TouchA>]', target: button }, { keys: '[/TouchA]' }]);

			expect(queryByRole('tooltip')).not.toBeInTheDocument();
			expect(getByText(reason)).toBeVisible();
			expect(button).toHaveAccessibleDescription(reason);
		});
	});

	describe('rendering', () => {
		it('should render trigger element', () => {
			const wrapper = render(Tooltip, {
				props: {
					content: 'Test tooltip',
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});
			expect(wrapper.getByText('Hover me')).toBeInTheDocument();
		});

		it('should show tooltip with content prop', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip content',
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const tooltip = await getTooltip();
			expect(tooltip).toHaveTextContent('Test tooltip content');
		});

		it('should show tooltip with custom content slot', async () => {
			render(Tooltip, {
				props: {
					content: 'Ignored content',
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
					content: '<div>Custom content</div>',
				},
			});

			const tooltip = await getTooltip();
			expect(tooltip).toHaveTextContent('Custom content');
		});

		it('should render with HTML content (sanitized)', async () => {
			render(Tooltip, {
				props: {
					content: '<strong>Bold</strong> text',
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const tooltip = await getTooltip();
			expect(tooltip.querySelector('strong')).toBeInTheDocument();
			expect(tooltip).toHaveTextContent('Bold text');
		});
	});

	describe('placements', () => {
		const placements = [
			'top',
			'top-start',
			'top-end',
			'bottom',
			'bottom-start',
			'bottom-end',
			'left',
			'left-start',
			'left-end',
			'right',
			'right-start',
			'right-end',
		] as const;

		placements.forEach((placement) => {
			it(`should render with placement=${placement}`, async () => {
				render(Tooltip, {
					props: {
						content: 'Test tooltip',
						placement,
						visible: true,
					},
					slots: {
						default: '<button>Hover me</button>',
					},
				});

				const tooltip = await getTooltip();
				expect(tooltip).toBeInTheDocument();

				// Check data-side attribute matches expected side
				const [expectedSide] = placement.split('-');
				expect(tooltip).toHaveAttribute('data-side', expectedSide);
			});
		});
	});

	describe('disabled state', () => {
		it('should disable trigger interactions when disabled', () => {
			// The disabled prop disables trigger interactions (hover, focus, click)
			// but does not prevent programmatic visibility via visible prop
			// This is consistent with Reka UI's TooltipRoot behavior
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					disabled: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			// Trigger should still render but tooltip won't show on interaction
			const trigger = document.querySelector('[data-grace-area-trigger]');
			expect(trigger).toBeInTheDocument();

			// Tooltip content should not be present since we didn't trigger it
			const tooltipContent = document.querySelector('[data-dismissable-layer]');
			expect(tooltipContent).not.toBeInTheDocument();
		});
	});

	describe('delayed show', () => {
		it('should accept showAfter prop', () => {
			// This test verifies the prop is passed correctly
			// The actual delay behavior is handled by Reka UI's TooltipRoot
			const wrapper = render(Tooltip, {
				props: {
					content: 'Test tooltip',
					showAfter: 500,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			// Verify the component renders with the prop
			expect(wrapper.getByText('Hover me')).toBeInTheDocument();
		});
	});

	describe('programmatic visibility', () => {
		it('should show tooltip when visible prop is true', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
				},
				slots: {
					default: '<button>Click me</button>',
				},
			});

			await waitFor(() => {
				const tooltipContent = document.querySelector('[data-dismissable-layer]');
				expect(tooltipContent).toBeInTheDocument();
			});
		});

		it('should hide tooltip when visible prop is false', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: false,
				},
				slots: {
					default: '<button>Click me</button>',
				},
			});

			const tooltipContent = document.querySelector('[data-dismissable-layer]');
			expect(tooltipContent).not.toBeInTheDocument();
		});

		it('should update visibility when visible prop changes', async () => {
			const wrapper = render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: false,
				},
				slots: {
					default: '<button>Click me</button>',
				},
			});

			// Initially hidden
			let tooltipContent = document.querySelector('[data-dismissable-layer]');
			expect(tooltipContent).not.toBeInTheDocument();

			// Update to visible
			await wrapper.rerender({ visible: true });

			await waitFor(() => {
				tooltipContent = document.querySelector('[data-dismissable-layer]');
				expect(tooltipContent).toBeInTheDocument();
			});
		});

		it('should emit before-show and hide when visible prop changes', async () => {
			const wrapper = render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: false,
				},
				slots: {
					default: '<button>Click me</button>',
				},
			});

			expect(wrapper.emitted('before-show')).toBeUndefined();

			await wrapper.rerender({ visible: true });
			await waitFor(() => expect(wrapper.emitted('before-show')).toHaveLength(1));
			expect(wrapper.emitted('hide')).toBeUndefined();

			await wrapper.rerender({ visible: false });
			await waitFor(() => expect(wrapper.emitted('hide')).toHaveLength(1));
			expect(wrapper.emitted('before-show')).toHaveLength(1);
		});

		it('should emit before-show once when mounted with visible true', async () => {
			const wrapper = render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
				},
				slots: {
					default: '<button>Click me</button>',
				},
			});

			await waitFor(() => expect(wrapper.emitted('before-show')).toHaveLength(1));
			expect(wrapper.emitted('hide')).toBeUndefined();
		});
	});

	describe('default class', () => {
		it('should apply default n8n-tooltip class', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			await waitFor(() => {
				const tooltipContent = document.querySelector('.n8n-tooltip');
				expect(tooltipContent).toBeInTheDocument();
			});
		});
	});

	describe('teleportation', () => {
		it('should teleport tooltip outside its container by default', async () => {
			const { container } = render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const tooltipContent = await getTooltip();
			expect(container).not.toContainElement(tooltipContent);
			expect(document.body).toContainElement(tooltipContent);
		});

		it('should render tooltip inside its container when teleported is false', async () => {
			const { container } = render(Tooltip, {
				props: {
					content: 'Test tooltip',
					teleported: false,
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const tooltipContent = await getTooltip();
			expect(container).toContainElement(tooltipContent);
		});
	});

	describe('stacking order', () => {
		it('should open a hovered tooltip above a menu opened after mount', async () => {
			const { nextZIndex } = useZIndex();
			const wrapper = render(Tooltip, {
				props: { content: 'Test tooltip' },
				slots: { default: '<button>Hover me</button>' },
			});
			const menuZIndex = nextZIndex();

			await hoverTooltipTrigger(wrapper.getByText('Hover me'));

			const tooltip = await getTooltip();
			expect(Number(tooltip.style.getPropertyValue('--tooltip--z'))).toBeGreaterThan(menuZIndex);
		});

		it('should open a visible tooltip above existing menus', async () => {
			const { nextZIndex } = useZIndex();
			const menuZIndex = nextZIndex();
			render(Tooltip, {
				props: { content: 'Test tooltip', visible: true },
				slots: { default: '<button>Hover me</button>' },
			});

			const tooltip = await getTooltip();
			expect(Number(tooltip.style.getPropertyValue('--tooltip--z'))).toBeGreaterThan(menuZIndex);
		});

		it('should update the stacking order each time the tooltip opens', async () => {
			const { nextZIndex } = useZIndex();
			const wrapper = render(Tooltip, {
				props: { content: 'Test tooltip', visible: false },
				slots: { default: '<button>Hover me</button>' },
			});

			for (let openCount = 0; openCount < 2; openCount++) {
				const menuZIndex = nextZIndex();
				await wrapper.rerender({ visible: true });
				const tooltip = await getTooltip();
				expect(Number(tooltip.style.getPropertyValue('--tooltip--z'))).toBeGreaterThan(menuZIndex);
				await wrapper.rerender({ visible: false });
			}
		});
	});

	describe('offset', () => {
		it('should apply offset prop', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					offset: 20,
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			await waitFor(() => {
				const tooltipContent = document.querySelector('[data-dismissable-layer]');
				expect(tooltipContent).toBeInTheDocument();
				// The offset is applied via CSS transform, checking that tooltip exists is sufficient
			});
		});
	});

	describe('buttons', () => {
		it('should render buttons when provided and handle click', async () => {
			const buttonSpy = vi.fn();
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
					buttons: [
						{
							attrs: { label: 'Button 1' },
							listeners: { onClick: buttonSpy },
						},
					],
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			await waitFor(() => {
				expect(document.querySelector('[data-dismissable-layer]')).toBeInTheDocument();
			});

			const button = document.querySelector('[data-dismissable-layer] button');
			expect(button).toBeInTheDocument();
			expect(button).toHaveTextContent('Button 1');

			// Verify click handler is called
			const user = userEvent.setup();
			await user.click(button!);
			expect(buttonSpy).toHaveBeenCalledTimes(1);
		});

		it('should not render buttons section when buttons array is empty', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
					buttons: [],
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			await waitFor(() => {
				const tooltipContent = document.querySelector('[data-dismissable-layer]');
				expect(tooltipContent).toBeInTheDocument();
				// Only the arrow SVG should be a button-related element, not our custom buttons
				const buttons = tooltipContent?.querySelectorAll('button');
				expect(buttons?.length ?? 0).toBe(0);
			});
		});
	});

	describe('contentClass', () => {
		it('should apply contentClass to tooltip content', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
					contentClass: 'custom-class',
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			await waitFor(() => {
				const tooltipContent = document.querySelector('.n8n-tooltip.custom-class');
				expect(tooltipContent).toBeInTheDocument();
			});
		});
	});

	describe('avoidCollisions', () => {
		it('should render with avoidCollisions prop', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
					avoidCollisions: false,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			await waitFor(() => {
				const tooltipContent = document.querySelector('[data-dismissable-layer]');
				expect(tooltipContent).toBeInTheDocument();
			});
		});
	});

	describe('enterable', () => {
		it('should have TooltipProvider configured for enterable behavior', async () => {
			// This test verifies the component renders correctly with enterable prop
			// The actual enterable behavior (allowing mouse to enter tooltip content)
			// is handled by Reka UI's TooltipProvider via disableHoverableContent
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					enterable: true,
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const tooltip = await getTooltip();
			expect(tooltip).toBeInTheDocument();
		});

		it('should have TooltipProvider configured for non-enterable behavior', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					enterable: false,
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const tooltip = await getTooltip();
			expect(tooltip).toBeInTheDocument();
		});
	});

	describe('trigger attributes', () => {
		it('should have data-grace-area-trigger attribute on trigger element', () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const trigger = document.querySelector('[data-grace-area-trigger]');
			expect(trigger).toBeInTheDocument();
		});

		it('should have data-state attribute on trigger element', () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const trigger = document.querySelector('[data-state]');
			expect(trigger).toBeInTheDocument();
			expect(trigger).toHaveAttribute('data-state', 'closed');
		});

		it('should update data-state to open when visible', async () => {
			render(Tooltip, {
				props: {
					content: 'Test tooltip',
					visible: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			await waitFor(() => {
				const trigger = document.querySelector('[data-grace-area-trigger]');
				expect(trigger).toHaveAttribute('data-state', 'instant-open');
			});
		});
	});

	describe('long unbroken strings (ADO-5415)', () => {
		// ADO-5415: Long unbroken strings (e.g. session IDs) overflow the tooltip bounds.
		//
		// The tooltip is a flex container with `max-width: 180px`. The inner content span
		// is a flex item, which defaults to `min-width: auto` (= `min-content`). For a
		// string with no break opportunities, `min-content` equals the full string width,
		// so the flex item — and therefore the tooltip — overflows.
		//
		// `word-wrap: break-word` (currently set) does NOT shrink the min-content size of
		// a flex item. To bound the tooltip width, the CSS must use one of:
		//   - `overflow-wrap: anywhere`  (shrinks min-content)
		//   - `word-break: break-all`    (breaks at any character)
		//   - `word-break: break-word`   (legacy alias that shrinks min-content)
		// …or set `min-width: 0` on the flex item so it can shrink below its content.
		it('should declare CSS that breaks long unbroken strings', () => {
			const globalRuleMatch = tooltipSource.match(/:global\(\.n8n-tooltip\)\s*\{([\s\S]*?)\}/);
			expect(globalRuleMatch, 'expected :global(.n8n-tooltip) rule').not.toBeNull();
			const globalRuleBody = globalRuleMatch![1];

			const breaksUnbreakableContent =
				/overflow-wrap:\s*anywhere/.test(globalRuleBody) ||
				/word-break:\s*break-(all|word)/.test(globalRuleBody) ||
				/min-width:\s*0/.test(globalRuleBody);

			expect(
				breaksUnbreakableContent,
				'long unbroken strings will overflow the tooltip — see ADO-5415',
			).toBe(true);
		});
	});

	describe('hover interaction', () => {
		it('should show tooltip on hover', async () => {
			const wrapper = render(Tooltip, {
				props: {
					content: 'Test tooltip',
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const trigger = wrapper.getByText('Hover me');

			// Tooltip should not be visible initially
			expect(document.querySelector('[data-dismissable-layer]')).not.toBeInTheDocument();

			// Hover to show tooltip
			await hoverTooltipTrigger(trigger);

			// Wait for tooltip to appear
			await waitFor(() => {
				expect(document.querySelector('[data-dismissable-layer]')).toBeInTheDocument();
			});
			expect(document.querySelector('[data-dismissable-layer]')).toHaveTextContent('Test tooltip');
			expect(wrapper.emitted('before-show')).toHaveLength(1);
		});

		it('should not show tooltip on hover when disabled', async () => {
			const wrapper = render(Tooltip, {
				props: {
					content: 'Test tooltip',
					disabled: true,
				},
				slots: {
					default: '<button>Hover me</button>',
				},
			});

			const trigger = wrapper.getByText('Hover me');

			// Hover to try showing tooltip
			await hoverTooltipTrigger(trigger);

			// Give some time for potential tooltip to appear
			await new Promise((r) => setTimeout(r, 100));

			// Tooltip should not appear when disabled
			expect(document.querySelector('[data-dismissable-layer]')).not.toBeInTheDocument();
		});
	});
});
