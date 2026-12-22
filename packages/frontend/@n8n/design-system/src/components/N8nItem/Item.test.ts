import { fireEvent, render, screen } from '@testing-library/vue';
import { nextTick } from 'vue';

import N8nItem from './Item.vue';
import N8nItemGroup from './ItemGroup.vue';

describe('N8nItem', () => {
	it('renders the media, the content and the actions in the horizontal orientation by default', () => {
		const { container } = render(N8nItem, {
			props: { title: 'Title', description: 'Description' },
			slots: { media: '<span>icon</span>', actions: '<button>Do</button>' },
		});

		expect(container.querySelector('[data-orientation]')).toHaveAttribute(
			'data-orientation',
			'horizontal',
		);
		expect(screen.getByTestId('item-media')).toHaveTextContent('icon');
		expect(screen.getByTestId('item-title')).toHaveTextContent('Title');
		expect(screen.getByTestId('item-description')).toHaveTextContent('Description');
		expect(screen.getByTestId('item-actions')).toContainElement(screen.getByRole('button'));
	});

	it('renders the title prop as medium, bold, dark text', () => {
		render(N8nItem, { props: { title: 'Title' } });

		expect(screen.getByText('Title').closest('.n8n-text')).toHaveClass(
			'step-sm',
			'bold',
			'text-dark',
		);
	});

	it('renders the description prop as medium, regular, light text', () => {
		render(N8nItem, { props: { description: 'Description' } });

		const text = screen.getByText('Description').closest('.n8n-text');
		expect(text).toHaveClass('step-sm', 'regular', 'text-light');
		expect(text).not.toHaveClass('size-medium');
	});

	it('does not apply the default text style to slot content', () => {
		render(N8nItem, {
			slots: {
				title: '<em>Slot title</em>',
				description: '<em>Slot description</em>',
			},
		});

		expect(screen.getByText('Slot title').closest('.n8n-text')).toBeNull();
		expect(screen.getByText('Slot description').closest('.n8n-text')).toBeNull();
	});

	it('renders the vertical orientation', () => {
		const { container } = render(N8nItem, {
			props: { title: 'Title', orientation: 'vertical' },
			slots: { actions: '<button>Do</button>' },
		});

		expect(container.querySelector('[data-orientation]')).toHaveAttribute(
			'data-orientation',
			'vertical',
		);
	});

	it('renders the auto orientation', () => {
		const { container } = render(N8nItem, {
			props: { title: 'Title', orientation: 'auto' },
			slots: { actions: '<button>Do</button>' },
		});

		expect(container.querySelector('[data-orientation]')).toHaveAttribute(
			'data-orientation',
			'auto',
		);
		expect(container.querySelector('[data-stack-below]')).toHaveAttribute(
			'data-stack-below',
			'default',
		);
		expect(screen.getByTestId('item-actions')).toBeInTheDocument();
	});

	it('renders the compact stack threshold in auto orientation', () => {
		const { container } = render(N8nItem, {
			props: { title: 'Title', orientation: 'auto', stackBelow: 'compact' },
			slots: { actions: '<button>Do</button>' },
		});

		expect(container.querySelector('[data-stack-below]')).toHaveAttribute(
			'data-stack-below',
			'compact',
		);
	});

	it('does not render wrappers for empty slots and props', () => {
		render(N8nItem, { props: { title: 'Title' } });

		expect(screen.queryByTestId('item-media')).not.toBeInTheDocument();
		expect(screen.queryByTestId('item-description')).not.toBeInTheDocument();
		expect(screen.queryByTestId('item-actions')).not.toBeInTheDocument();
	});

	it('renders the title slot in place of the title prop', () => {
		render(N8nItem, {
			props: { title: 'Prop title' },
			slots: { title: '<em>Slot title</em>' },
		});

		expect(screen.getByTestId('item-title')).toHaveTextContent('Slot title');
		expect(screen.queryByText('Prop title')).not.toBeInTheDocument();
	});

	it('renders the description slot in place of the description prop', () => {
		render(N8nItem, {
			props: { description: 'Prop description' },
			slots: { description: '<em>Slot description</em>' },
		});

		expect(screen.getByTestId('item-description')).toHaveTextContent('Slot description');
		expect(screen.queryByText('Prop description')).not.toBeInTheDocument();
	});

	it('renders the content slot in place of the title and the description', () => {
		render(N8nItem, {
			props: { title: 'Title', description: 'Description' },
			slots: {
				content: '<div data-test-id="custom-content">Custom</div>',
				actions: '<button>Do</button>',
			},
		});

		expect(screen.getByTestId('item-content')).toContainElement(
			screen.getByTestId('custom-content'),
		);
		expect(screen.queryByTestId('item-title')).not.toBeInTheDocument();
		expect(screen.queryByTestId('item-description')).not.toBeInTheDocument();
		expect(screen.getByTestId('item-actions')).toBeInTheDocument();
	});

	it('does not treat a link in the content slot as the item target', () => {
		render(N8nItem, {
			slots: { content: '<a href="https://n8n.io">Learn more</a>' },
		});

		expect(
			screen.getByRole('link', { name: 'Learn more' }).closest('[data-item-title]'),
		).toBeNull();
	});

	it('renders only the default slot when it is filled', () => {
		render(N8nItem, {
			props: { title: 'Title', description: 'Description' },
			slots: {
				default: '<div data-test-id="custom-content">Custom</div>',
				media: '<span>icon</span>',
				actions: '<button>Do</button>',
			},
		});

		expect(screen.getByTestId('custom-content')).toBeInTheDocument();
		expect(screen.queryByTestId('item-media')).not.toBeInTheDocument();
		expect(screen.queryByTestId('item-title')).not.toBeInTheDocument();
		expect(screen.queryByTestId('item-description')).not.toBeInTheDocument();
		expect(screen.queryByTestId('item-actions')).not.toBeInTheDocument();
	});

	it('renders as a div outside a group', () => {
		const { container } = render(N8nItem, { props: { title: 'Title' } });

		expect(container.querySelector('[data-item]')?.tagName).toBe('DIV');
	});

	it('marks the actions for hover visibility', () => {
		render(N8nItem, {
			props: { title: 'Title', actionsVisibility: 'hover' },
			slots: { actions: '<button>Revoke</button>' },
		});

		expect(screen.getByTestId('item-actions')).toHaveAttribute('data-visibility', 'hover');
	});

	it('shows the actions always by default', () => {
		render(N8nItem, {
			props: { title: 'Title' },
			slots: { actions: '<button>Revoke</button>' },
		});

		expect(screen.getByTestId('item-actions')).toHaveAttribute('data-visibility', 'always');
	});

	it('clamps the description to at most 3 lines', () => {
		render(N8nItem, {
			props: { description: 'Description', descriptionLines: 5 as 3 },
		});

		expect(
			screen.getByTestId('item-description').style.getPropertyValue('--item--description-lines'),
		).toBe('3');
	});

	describe('interactive title', () => {
		it('activates the title button when it is clicked', async () => {
			const onOpen = vi.fn();
			render({
				components: { N8nItem },
				setup: () => ({ onOpen }),
				template: `
					<N8nItem>
						<template #title><button type="button" @click="onOpen">Open</button></template>
					</N8nItem>
				`,
			});

			await fireEvent.click(screen.getByRole('button', { name: 'Open' }));

			expect(onOpen).toHaveBeenCalledTimes(1);
		});

		it('does not activate the title control when an action is clicked', async () => {
			const onOpen = vi.fn();
			const onRevoke = vi.fn();
			render({
				components: { N8nItem },
				setup: () => ({ onOpen, onRevoke }),
				template: `
					<N8nItem>
						<template #title><button type="button" @click="onOpen">Open</button></template>
						<template #actions><button type="button" @click="onRevoke">Revoke</button></template>
					</N8nItem>
				`,
			});

			await fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));

			expect(onRevoke).toHaveBeenCalledTimes(1);
			expect(onOpen).not.toHaveBeenCalled();
		});

		it('does not add button semantics or key handling to the item', () => {
			const { container } = render(N8nItem, {
				slots: { title: '<a href="https://n8n.io">Open</a>' },
			});

			const item = container.querySelector('[data-item]');
			expect(item).not.toHaveAttribute('role');
			expect(item).not.toHaveAttribute('tabindex');
			expect(screen.getByRole('link', { name: 'Open' })).toBeInTheDocument();
		});
	});

	describe('description truncation tooltip', () => {
		/** Stub N8nTooltip to read its enabled state without the floating-tooltip internals. */
		const TooltipStub = {
			name: 'N8nTooltip',
			props: ['content', 'disabled', 'placement'],
			template:
				'<div data-test-id="description-tooltip" :data-disabled="String(disabled)" :data-content="content"><slot /></div>',
		};

		const originalScrollHeight = Object.getOwnPropertyDescriptor(
			HTMLElement.prototype,
			'scrollHeight',
		);
		const originalClientHeight = Object.getOwnPropertyDescriptor(
			HTMLElement.prototype,
			'clientHeight',
		);

		/** jsdom reports 0 for layout metrics, so fake a clamped or a fitting description. */
		const mockGeometry = (scrollHeight: number, clientHeight: number) => {
			Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
				configurable: true,
				get: () => scrollHeight,
			});
			Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
				configurable: true,
				get: () => clientHeight,
			});
		};

		const renderWithTooltip = async (options: {
			props?: Record<string, unknown>;
			slots?: Record<string, string>;
		}) => {
			const utils = render(N8nItem, {
				...options,
				global: { stubs: { N8nTooltip: TooltipStub } },
			});
			await nextTick();
			await nextTick();
			return utils;
		};

		afterEach(() => {
			const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
			if (originalScrollHeight) {
				Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
			} else {
				delete proto.scrollHeight;
			}
			if (originalClientHeight) {
				Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
			} else {
				delete proto.clientHeight;
			}
		});

		it('enables the tooltip with the full description when it is clamped', async () => {
			mockGeometry(80, 32);

			await renderWithTooltip({ props: { description: 'A long description.' } });

			const tooltip = screen.getByTestId('description-tooltip');
			expect(tooltip).toHaveAttribute('data-disabled', 'false');
			expect(tooltip).toHaveAttribute('data-content', 'A long description.');
		});

		it('uses the text of the description slot as the tooltip content', async () => {
			mockGeometry(80, 32);

			await renderWithTooltip({ slots: { description: '<em>Slot description</em>' } });

			expect(screen.getByTestId('description-tooltip')).toHaveAttribute(
				'data-content',
				'Slot description',
			);
		});

		it('disables the tooltip when the description fits', async () => {
			mockGeometry(32, 32);

			await renderWithTooltip({ props: { description: 'Short.' } });

			expect(screen.getByTestId('description-tooltip')).toHaveAttribute('data-disabled', 'true');
		});
	});
});

describe('N8nItemGroup', () => {
	it('renders items as list items in a ul group', () => {
		const { container } = render({
			components: { N8nItem, N8nItemGroup },
			template: `
				<N8nItemGroup as="ul">
					<N8nItem title="One" />
					<N8nItem title="Two" />
				</N8nItemGroup>
			`,
		});

		expect(screen.getByRole('list')).toBeInTheDocument();
		expect(screen.getAllByRole('listitem')).toHaveLength(2);
		expect(container.querySelectorAll('ul > li[data-item]')).toHaveLength(2);
	});

	it('renders a div group with div items by default', () => {
		const { container } = render({
			components: { N8nItem, N8nItemGroup },
			template: '<N8nItemGroup><N8nItem title="One" /></N8nItemGroup>',
		});

		expect(screen.queryByRole('list')).not.toBeInTheDocument();
		expect(container.querySelector('div > div[data-item]')).toBeInTheDocument();
	});

	it('draws dividers between items by default', () => {
		const { container } = render(N8nItemGroup);

		expect(container.firstElementChild).toHaveAttribute('data-divider', 'between');
	});

	it('turns dividers off', () => {
		const { container } = render(N8nItemGroup, { props: { divider: 'none' } });

		expect(container.firstElementChild).toHaveAttribute('data-divider', 'none');
	});

	it('draws a card surface by default', () => {
		const { container } = render(N8nItemGroup);

		expect(container.firstElementChild).toHaveAttribute('data-variant', 'card');
	});

	it('draws no surface when the variant is plain', () => {
		const { container } = render(N8nItemGroup, { props: { variant: 'plain' } });

		expect(container.firstElementChild).toHaveAttribute('data-variant', 'plain');
	});
});
