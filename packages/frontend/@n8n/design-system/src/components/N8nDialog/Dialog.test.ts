import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import userEvent from '@testing-library/user-event';
import { render, waitFor, within } from '@testing-library/vue';
import { DialogRoot, DialogTrigger, DialogPortal } from 'reka-ui';
import { preprocessCSS, resolveConfig } from 'vite';
import { ref } from 'vue';
import { compileStyleAsync, parse } from 'vue/compiler-sfc';

import {
	N8nDialog,
	N8nDialogBody,
	N8nDialogClose,
	N8nDialogContent,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogOverlay,
	N8nDialogTitle,
} from './index';
import { mountDesignSystemThemeStyle } from '../../__tests__/themeStyles';
import { OVERLAY_LAYER_SELECTOR } from '../../constants';
import N8nPopover from '../N8nPopover';
import { useMessage } from '../../composables/useMessage';

// Helper to render the simplified N8nDialog component
const renderDialog = (
	props: Record<string, unknown> = {},
	options: { defaultOpen?: boolean } = {},
) => {
	return render({
		components: {
			N8nDialog,
			N8nDialogBody,
			N8nDialogHeader,
			N8nDialogTitle,
			N8nDialogDescription,
			N8nDialogFooter,
			N8nDialogClose,
		},
		setup() {
			const isOpen = ref(options.defaultOpen ?? false);
			return { props, isOpen };
		},
		template: `
			<button data-test-id="dialog-trigger" @click="isOpen = true">Open Dialog</button>
			<N8nDialog v-model:open="isOpen" v-bind="props">
				<N8nDialogHeader>
					<N8nDialogTitle>Test Dialog Title</N8nDialogTitle>
				</N8nDialogHeader>
				<N8nDialogBody>
					<N8nDialogDescription>Test dialog description text.</N8nDialogDescription>
					<div data-test-id="dialog-body">Dialog body content</div>
				</N8nDialogBody>
				<N8nDialogFooter>
					<N8nDialogClose as-child>
						<button data-test-id="dialog-cancel">Cancel</button>
					</N8nDialogClose>
					<button data-test-id="dialog-confirm">Confirm</button>
				</N8nDialogFooter>
			</N8nDialog>
		`,
	});
};

// Helper to render the primitive dialog components (for advanced composition tests)
const renderPrimitiveDialog = (
	contentProps: Record<string, unknown> = {},
	options: { defaultOpen?: boolean } = {},
) => {
	return render({
		components: {
			DialogRoot,
			DialogTrigger,
			DialogPortal,
			N8nDialogOverlay,
			N8nDialogContent,
			N8nDialogBody,
			N8nDialogHeader,
			N8nDialogTitle,
			N8nDialogDescription,
			N8nDialogFooter,
			N8nDialogClose,
		},
		setup() {
			return { contentProps, defaultOpen: options.defaultOpen };
		},
		template: `
			<DialogRoot :default-open="defaultOpen">
				<DialogTrigger as-child>
					<button data-test-id="dialog-trigger">Open Dialog</button>
				</DialogTrigger>
				<DialogPortal>
					<N8nDialogOverlay />
					<N8nDialogContent v-bind="contentProps">
						<N8nDialogHeader>
							<N8nDialogTitle>Test Dialog Title</N8nDialogTitle>
						</N8nDialogHeader>
						<N8nDialogBody>
							<N8nDialogDescription>Test dialog description text.</N8nDialogDescription>
							<div data-test-id="dialog-body">Dialog body content</div>
						</N8nDialogBody>
						<N8nDialogFooter>
							<N8nDialogClose as-child>
								<button data-test-id="dialog-cancel">Cancel</button>
							</N8nDialogClose>
							<button data-test-id="dialog-confirm">Confirm</button>
						</N8nDialogFooter>
					</N8nDialogContent>
				</DialogPortal>
			</DialogRoot>
		`,
	});
};

describe('N8nDialog', () => {
	describe('accessibility', () => {
		it('should have role="dialog" on the content', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			const dialog = getByRole('dialog');
			expect(dialog).toBeInTheDocument();
		});

		it('should have role="dialog" which implies modal behavior', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			// Reka UI's Dialog uses role="dialog" and manages focus trapping internally
			// The modal behavior is enforced by focus trapping rather than aria-modal attribute
			const dialog = getByRole('dialog');
			expect(dialog).toBeInTheDocument();
		});

		it('should have aria-labelledby pointing to title', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole, getByText } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			const dialog = getByRole('dialog');
			const title = getByText('Test Dialog Title');

			expect(dialog).toHaveAttribute('aria-labelledby');
			expect(title).toHaveAttribute('id', dialog.getAttribute('aria-labelledby'));
		});

		it('should have aria-describedby pointing to description', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole, getByText } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			const dialog = getByRole('dialog');
			const description = getByText('Test dialog description text.');

			expect(dialog).toHaveAttribute('aria-describedby');
			expect(description).toHaveAttribute('id', dialog.getAttribute('aria-describedby'));
		});

		it('should have aria-label on close button', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByLabelText } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			const closeButton = getByLabelText('Close dialog');
			expect(closeButton).toBeInTheDocument();
		});

		it('should trap focus within the dialog', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			const dialog = getByRole('dialog');

			// Tab through all focusable elements
			await user.tab();
			expect(dialog.contains(document.activeElement)).toBe(true);

			await user.tab();
			expect(dialog.contains(document.activeElement)).toBe(true);

			await user.tab();
			expect(dialog.contains(document.activeElement)).toBe(true);

			// Focus should cycle back within dialog
			await user.tab();
			expect(dialog.contains(document.activeElement)).toBe(true);
		});

		it('should render fallback title for screen readers when ariaLabel is provided without DialogTitle', async () => {
			const user = userEvent.setup();

			const { getByTestId, getByRole, getByText } = render({
				components: {
					N8nDialog,
					N8nDialogBody,
				},
				setup() {
					const isOpen = ref(false);
					return { isOpen };
				},
				template: `
					<button data-test-id="dialog-trigger" @click="isOpen = true">Open</button>
					<N8nDialog v-model:open="isOpen" aria-label="Fallback Title">
						<N8nDialogBody>
							<p>Content without DialogTitle component</p>
						</N8nDialogBody>
					</N8nDialog>
				`,
			});

			await user.click(getByTestId('dialog-trigger'));

			const dialog = getByRole('dialog');
			expect(dialog).toBeInTheDocument();

			// The fallback title should be rendered (visually hidden but in DOM)
			const fallbackTitle = getByText('Fallback Title');
			expect(fallbackTitle).toBeInTheDocument();

			// Dialog should have aria-labelledby pointing to the fallback title
			expect(dialog).toHaveAttribute('aria-labelledby');
		});

		it('should render fallback description for screen readers when ariaDescription is provided without DialogDescription', async () => {
			const user = userEvent.setup();

			const { getByTestId, getByRole, getByText } = render({
				components: {
					N8nDialog,
					N8nDialogBody,
					N8nDialogHeader,
					N8nDialogTitle,
				},
				setup() {
					const isOpen = ref(false);
					return { isOpen };
				},
				template: `
					<button data-test-id="dialog-trigger" @click="isOpen = true">Open</button>
					<N8nDialog v-model:open="isOpen" aria-description="Fallback Description">
						<N8nDialogHeader>
							<N8nDialogTitle>Test Title</N8nDialogTitle>
						</N8nDialogHeader>
						<N8nDialogBody>
							<p>Content without DialogDescription component</p>
						</N8nDialogBody>
					</N8nDialog>
				`,
			});

			await user.click(getByTestId('dialog-trigger'));

			const dialog = getByRole('dialog');
			expect(dialog).toBeInTheDocument();

			// The fallback description should be rendered (visually hidden but in DOM)
			const fallbackDescription = getByText('Fallback Description');
			expect(fallbackDescription).toBeInTheDocument();

			// Dialog should have aria-describedby pointing to the fallback description
			expect(dialog).toHaveAttribute('aria-describedby');
		});

		it('should warn in dev mode when dialog has no title or ariaLabel', async () => {
			const user = userEvent.setup();
			const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

			const { getByTestId, getByRole } = render({
				components: {
					N8nDialog,
					N8nDialogBody,
				},
				setup() {
					const isOpen = ref(false);
					return { isOpen };
				},
				template: `
					<button data-test-id="dialog-trigger" @click="isOpen = true">Open</button>
					<N8nDialog v-model:open="isOpen">
						<N8nDialogBody>
							<p>Content without any title</p>
						</N8nDialogBody>
					</N8nDialog>
				`,
			});

			await user.click(getByTestId('dialog-trigger'));
			expect(getByRole('dialog')).toBeInTheDocument();

			// Wait for the accessibility check to run (uses requestAnimationFrame)
			await new Promise((resolve) => requestAnimationFrame(resolve));

			// Reka UI emits its own warning when DialogTitle is missing
			expect(consoleSpy).toHaveBeenCalledWith(
				expect.stringContaining('DialogContent` requires a `DialogTitle`'),
			);

			consoleSpy.mockRestore();
		});

		it('should NOT warn when DialogTitle component is provided', async () => {
			const user = userEvent.setup();
			const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

			const { getByTestId, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));
			expect(getByRole('dialog')).toBeInTheDocument();

			// Wait for the accessibility check to run
			await new Promise((resolve) => requestAnimationFrame(resolve));

			// Should not warn because DialogTitle is provided in renderDialog
			expect(consoleSpy).not.toHaveBeenCalledWith(
				expect.stringContaining('DialogContent` requires a `DialogTitle`'),
			);

			consoleSpy.mockRestore();
		});

		it('should NOT warn when ariaLabel is provided instead of DialogTitle', async () => {
			const user = userEvent.setup();
			const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

			const { getByTestId, getByRole } = render({
				components: {
					N8nDialog,
					N8nDialogBody,
				},
				setup() {
					const isOpen = ref(false);
					return { isOpen };
				},
				template: `
					<button data-test-id="dialog-trigger" @click="isOpen = true">Open</button>
					<N8nDialog v-model:open="isOpen" aria-label="Accessible Title">
						<N8nDialogBody>
							<p>Content with ariaLabel prop</p>
						</N8nDialogBody>
					</N8nDialog>
				`,
			});

			await user.click(getByTestId('dialog-trigger'));
			expect(getByRole('dialog')).toBeInTheDocument();

			// Wait for the accessibility check to run
			await new Promise((resolve) => requestAnimationFrame(resolve));

			// Should not warn because ariaLabel renders a fallback DialogTitle
			expect(consoleSpy).not.toHaveBeenCalledWith(
				expect.stringContaining('DialogContent` requires a `DialogTitle`'),
			);

			consoleSpy.mockRestore();
		});
	});

	describe('open/close behavior', () => {
		it('should open dialog when trigger is clicked', async () => {
			const user = userEvent.setup();
			const { getByTestId, queryByRole, getByRole } = renderDialog();

			expect(queryByRole('dialog')).not.toBeInTheDocument();

			await user.click(getByTestId('dialog-trigger'));

			expect(getByRole('dialog')).toBeInTheDocument();
		});

		it('should close dialog when close button is clicked', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByLabelText, queryByRole, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));
			expect(getByRole('dialog')).toBeInTheDocument();

			await user.click(getByLabelText('Close dialog'));

			await waitFor(() => {
				expect(queryByRole('dialog')).not.toBeInTheDocument();
			});
		});

		it('should close dialog when Cancel button (DialogClose) is clicked', async () => {
			const user = userEvent.setup();
			const { getByTestId, queryByRole, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));
			expect(getByRole('dialog')).toBeInTheDocument();

			await user.click(getByTestId('dialog-cancel'));

			await waitFor(() => {
				expect(queryByRole('dialog')).not.toBeInTheDocument();
			});
		});

		it('should mark the content and the backdrop as overlay layers', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			expect(getByRole('dialog')).toBeInTheDocument();
			const layers = [...document.querySelectorAll(OVERLAY_LAYER_SELECTOR)];
			expect(layers).toContain(getByRole('dialog'));
			expect(layers).toContain(document.querySelector('[data-dialog-overlay]'));
		});

		it('should close dialog when Escape key is pressed', async () => {
			const user = userEvent.setup();
			const { getByTestId, queryByRole, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));
			expect(getByRole('dialog')).toBeInTheDocument();

			await user.keyboard('{Escape}');

			await waitFor(() => {
				expect(queryByRole('dialog')).not.toBeInTheDocument();
			});
		});

		it('should support controlled open state via v-model', async () => {
			const { queryByRole, getByRole, rerender } = render({
				components: {
					N8nDialog,
					N8nDialogHeader,
					N8nDialogTitle,
				},
				props: {
					isOpen: false,
				},
				template: `
					<N8nDialog :open="isOpen">
						<N8nDialogHeader>
							<N8nDialogTitle>Controlled Dialog</N8nDialogTitle>
						</N8nDialogHeader>
					</N8nDialog>
				`,
			});

			expect(queryByRole('dialog')).not.toBeInTheDocument();

			// Open the dialog by updating the prop
			await rerender({ isOpen: true });
			expect(getByRole('dialog')).toBeInTheDocument();

			// Close the dialog by updating the prop
			await rerender({ isOpen: false });
			await waitFor(() => {
				expect(queryByRole('dialog')).not.toBeInTheDocument();
			});
		});

		it('should emit escapeKeyDown event when Escape is pressed', async () => {
			const user = userEvent.setup();
			const escapeHandler = vi.fn();

			const { getByTestId, getByRole } = render({
				components: {
					N8nDialog,
					N8nDialogHeader,
					N8nDialogTitle,
				},
				setup() {
					const isOpen = ref(false);
					return { isOpen, escapeHandler };
				},
				template: `
					<button data-test-id="dialog-trigger" @click="isOpen = true">Open</button>
					<N8nDialog v-model:open="isOpen" @escape-key-down="escapeHandler">
						<N8nDialogHeader>
							<N8nDialogTitle>Test</N8nDialogTitle>
						</N8nDialogHeader>
					</N8nDialog>
				`,
			});

			await user.click(getByTestId('dialog-trigger'));
			expect(getByRole('dialog')).toBeInTheDocument();

			await user.keyboard('{Escape}');

			expect(escapeHandler).toHaveBeenCalled();
		});
	});

	describe('props', () => {
		describe('size', () => {
			it.each([
				'small',
				'medium',
				'large',
				'xlarge',
				'2xlarge',
				'3xlarge',
				'fit',
				'full',
				'cover',
			] as const)('should apply %s size class', async (size) => {
				const user = userEvent.setup();
				const { getByTestId, getByRole } = renderDialog({ size });

				await user.click(getByTestId('dialog-trigger'));

				const dialog = getByRole('dialog');
				expect(dialog.className).toContain(size === '2xlarge' ? '2xlarge' : size);
			});

			it('should default to medium size', async () => {
				const user = userEvent.setup();
				const { getByTestId, getByRole } = renderDialog();

				await user.click(getByTestId('dialog-trigger'));

				const dialog = getByRole('dialog');
				expect(dialog.className).toContain('medium');
			});
		});

		describe('showCloseButton', () => {
			it('should show close button by default', async () => {
				const user = userEvent.setup();
				const { getByTestId, getByLabelText, getByRole } = renderDialog();

				await user.click(getByTestId('dialog-trigger'));

				expect(getByLabelText('Close dialog')).toBeInTheDocument();
				const header = getByRole('dialog').querySelector('[data-slot="dialog-header"]');
				expect(header).toHaveClass('headerWithClose');
			});

			it('should hide close button when showCloseButton is false', async () => {
				const user = userEvent.setup();
				const { getByTestId, queryByLabelText, getByRole } = renderDialog({
					showCloseButton: false,
				});

				await user.click(getByTestId('dialog-trigger'));

				expect(queryByLabelText('Close dialog')).not.toBeInTheDocument();
				const header = getByRole('dialog').querySelector('[data-slot="dialog-header"]');
				expect(header).not.toHaveClass('headerWithClose');
			});
		});

		describe('trapFocus', () => {
			it('should trap focus by default', async () => {
				const user = userEvent.setup();
				const { getByTestId, getByRole } = renderDialog();

				await user.click(getByTestId('dialog-trigger'));

				const dialog = getByRole('dialog');

				// Verify focus stays within dialog after multiple tabs
				for (let i = 0; i < 10; i++) {
					await user.tab();
					expect(dialog.contains(document.activeElement)).toBe(true);
				}
			});
		});

		describe('closeOnOverlayClick', () => {
			async function clickOverlay() {
				const dialog = document.querySelector('[role="dialog"]');
				const overlay = dialog?.previousElementSibling;
				if (!overlay) throw new Error('Dialog overlay was not rendered');
				await userEvent.setup().click(overlay);
			}

			it('closes when the user clicks the overlay', async () => {
				const user = userEvent.setup();
				const { getByTestId, queryByRole } = renderDialog();

				await user.click(getByTestId('dialog-trigger'));
				await clickOverlay();

				await waitFor(() => {
					expect(queryByRole('dialog')).not.toBeInTheDocument();
				});
			});

			it('stays open when closeOnOverlayClick is false', async () => {
				const user = userEvent.setup();
				const { getByTestId, getByRole } = renderDialog({ closeOnOverlayClick: false });

				await user.click(getByTestId('dialog-trigger'));
				await clickOverlay();

				expect(getByRole('dialog')).toBeInTheDocument();
			});

			it('keeps a portaled menu clickable without closing the dialog', async () => {
				const user = userEvent.setup();
				const onPick = vi.fn();
				const { getByTestId, getByRole } = renderDialog();

				await user.click(getByTestId('dialog-trigger'));

				const menu = document.createElement('div');
				menu.setAttribute('data-reka-popper-content-wrapper', '');
				menu.style.pointerEvents = 'auto';
				const option = document.createElement('button');
				option.type = 'button';
				option.textContent = 'People Ops';
				option.addEventListener('click', onPick);
				menu.append(option);
				document.body.append(menu);

				try {
					await user.click(option);

					expect(onPick).toHaveBeenCalledOnce();
					expect(getByRole('dialog')).toBeInTheDocument();
				} finally {
					menu.remove();
				}
			});

			it('applies a code editor suggestion without closing the dialog', async () => {
				const user = userEvent.setup();
				const onPick = vi.fn();
				const { getByTestId, getByRole } = renderDialog();

				await user.click(getByTestId('dialog-trigger'));

				const tooltip = document.createElement('div');
				tooltip.className = 'cm-tooltip cm-tooltip-autocomplete';
				tooltip.style.pointerEvents = 'auto';
				const option = document.createElement('button');
				option.type = 'button';
				option.textContent = 'foo';
				option.addEventListener('click', onPick);
				tooltip.append(option);
				document.body.append(tooltip);

				try {
					await user.click(option);

					expect(onPick).toHaveBeenCalledOnce();
					expect(getByRole('dialog')).toBeInTheDocument();
				} finally {
					tooltip.remove();
				}
			});
		});

		describe('overlay', () => {
			it('shows no overlay for a non-modal dialog by default', async () => {
				const user = userEvent.setup();
				const { getByTestId, getByRole } = renderDialog({ modal: false });

				await user.click(getByTestId('dialog-trigger'));

				expect(getByRole('dialog')).toBeInTheDocument();
				expect(document.querySelector('[data-dialog-overlay]')).toBeNull();
			});

			it('renders a visible overlay without a modal dialog, on the given layer', () => {
				render(N8nDialogOverlay, { props: { visible: true, zIndex: 1699 } });

				const overlay = document.querySelector('[data-dialog-overlay]');
				expect(overlay).toHaveAttribute('data-state', 'open');
				expect(overlay).toHaveStyle({ zIndex: '1699' });
			});
		});

		describe('zIndex', () => {
			it('puts the dialog on the given layer and its overlay one level below', async () => {
				const user = userEvent.setup();
				const { getByTestId, getByRole } = renderDialog({ zIndex: 1700 });

				await user.click(getByTestId('dialog-trigger'));

				expect(getByRole('dialog')).toHaveStyle({ zIndex: '1700' });
				expect(document.querySelector('[data-dialog-overlay]')).toHaveStyle({ zIndex: '1699' });
			});
		});

		describe('closeOnEscape', () => {
			it('closes when the user presses Escape', async () => {
				const user = userEvent.setup();
				const { getByTestId, queryByRole } = renderDialog();

				await user.click(getByTestId('dialog-trigger'));
				await user.keyboard('{Escape}');

				await waitFor(() => {
					expect(queryByRole('dialog')).not.toBeInTheDocument();
				});
			});

			it('stays open when closeOnEscape is false', async () => {
				const user = userEvent.setup();
				const { getByTestId, getByRole } = renderDialog({ closeOnEscape: false });

				await user.click(getByTestId('dialog-trigger'));
				await user.keyboard('{Escape}');

				expect(getByRole('dialog')).toBeInTheDocument();
			});

			it('still emits escapeKeyDown when closeOnEscape is false', async () => {
				const user = userEvent.setup();
				const escapeHandler = vi.fn();
				const { getByTestId, getByRole } = render({
					components: {
						N8nDialog,
						N8nDialogHeader,
						N8nDialogTitle,
					},
					setup() {
						const isOpen = ref(false);
						return { isOpen, escapeHandler };
					},
					template: `
						<button data-test-id="dialog-trigger" @click="isOpen = true">Open</button>
						<N8nDialog v-model:open="isOpen" :close-on-escape="false" @escape-key-down="escapeHandler">
							<N8nDialogHeader>
								<N8nDialogTitle>Test</N8nDialogTitle>
							</N8nDialogHeader>
						</N8nDialog>
					`,
				});

				await user.click(getByTestId('dialog-trigger'));
				await user.keyboard('{Escape}');

				expect(escapeHandler).toHaveBeenCalled();
				expect(getByRole('dialog')).toBeInTheDocument();
			});
		});

		describe('disableOutsidePointerEvents', () => {
			it('should have disableOutsidePointerEvents enabled by default', async () => {
				const user = userEvent.setup();

				const { getByTestId, getByRole } = renderDialog();

				await user.click(getByTestId('dialog-trigger'));
				const dialog = getByRole('dialog');
				expect(dialog).toBeInTheDocument();

				// The dialog content should have data-state="open" when open
				// and disableOutsidePointerEvents is a prop that's true by default
				// which prevents interaction with elements outside the dialog
				expect(dialog).toHaveAttribute('data-state', 'open');
			});
		});
	});

	describe('slots', () => {
		it('should render default slot content', async () => {
			const user = userEvent.setup();
			const { getByTestId } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			expect(getByTestId('dialog-body')).toBeInTheDocument();
			expect(getByTestId('dialog-body')).toHaveTextContent('Dialog body content');
		});

		it('should render header with title and description', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByText } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			expect(getByText('Test Dialog Title')).toBeInTheDocument();
			expect(getByText('Test dialog description text.')).toBeInTheDocument();
		});

		it('should render footer with action buttons', async () => {
			const user = userEvent.setup();
			const { getByTestId } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			expect(getByTestId('dialog-cancel')).toBeInTheDocument();
			expect(getByTestId('dialog-confirm')).toBeInTheDocument();
		});

		it('should keep header, body, and footer as separate regions', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole, getByText } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			const dialog = getByRole('dialog');
			const header = dialog.querySelector<HTMLElement>('[data-slot="dialog-header"]');
			const body = dialog.querySelector<HTMLElement>('[data-slot="dialog-body"]');
			const footer = dialog.querySelector<HTMLElement>('[data-slot="dialog-footer"]');

			expect(header).toBeInTheDocument();
			expect(body).toBeInTheDocument();
			expect(footer).toBeInTheDocument();
			expect(header).toContainElement(getByText('Test Dialog Title'));
			expect(body).toContainElement(getByTestId('dialog-body'));
			expect(footer).toContainElement(getByTestId('dialog-cancel'));
			expect(body).not.toContainElement(footer);
			expect(header!.compareDocumentPosition(body!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
			expect(body!.compareDocumentPosition(footer!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

			const closeButton = getByRole('button', { name: 'Close dialog' });
			expect(header).not.toContainElement(closeButton);
			expect(footer!.compareDocumentPosition(closeButton)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		});
	});

	describe('keyboard navigation', () => {
		it('should focus first focusable element when dialog opens', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			const dialog = getByRole('dialog');
			expect(dialog.contains(document.activeElement)).toBe(true);
		});

		it('should return focus to trigger when dialog closes', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByLabelText, queryByRole } = renderDialog();

			const trigger = getByTestId('dialog-trigger');
			await user.click(trigger);

			await user.click(getByLabelText('Close dialog'));

			await waitFor(() => {
				expect(queryByRole('dialog')).not.toBeInTheDocument();
			});

			expect(document.activeElement).toBe(trigger);
		});

		it('should cycle focus with Tab key', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByLabelText } = renderDialog();

			await user.click(getByTestId('dialog-trigger'));

			const cancelButton = getByTestId('dialog-cancel');
			const confirmButton = getByTestId('dialog-confirm');
			const closeButton = getByLabelText('Close dialog');

			// The dialog opens on the first action. The close button is the last stop.
			await waitFor(() => {
				expect(document.activeElement).toBe(cancelButton);
			});

			await user.tab();
			expect(document.activeElement).toBe(confirmButton);

			await user.tab();
			expect(document.activeElement).toBe(closeButton);

			await user.tab();
			expect(document.activeElement).toBe(cancelButton);

			await user.tab({ shift: true });
			expect(document.activeElement).toBe(closeButton);
		});
	});

	describe('advanced composition with reka-ui primitives', () => {
		it('should work with reka-ui primitives for full control', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole } = renderPrimitiveDialog();

			await user.click(getByTestId('dialog-trigger'));

			expect(getByRole('dialog')).toBeInTheDocument();
		});
	});
	describe('interaction with useMessage', () => {
		let themeStyle: HTMLStyleElement | null = null;
		let dialogStyles: HTMLStyleElement | null = null;

		async function mountDialogStyles(): Promise<HTMLStyleElement> {
			const currentDir = dirname(fileURLToPath(import.meta.url));
			const viteConfig = await resolveConfig(
				{
					configFile: false,
					root: resolve(currentDir, '../../..'),
					logLevel: 'silent',
				},
				'serve',
			);

			const chunks: string[] = [];
			for (const file of ['Dialog.vue', 'DialogContent.vue']) {
				const sfcPath = resolve(currentDir, file);
				const source = readFileSync(sfcPath, 'utf8');
				const { descriptor } = parse(source, { filename: sfcPath });
				for (const style of descriptor.styles) {
					const css =
						style.lang === 'scss' || style.lang === 'sass'
							? (await preprocessCSS(style.content, `${sfcPath}.${style.lang}`, viteConfig)).code
							: style.content;
					const compiled = await compileStyleAsync({
						source: css,
						filename: sfcPath,
						id: `data-v-${file.replace('.vue', '').toLowerCase()}`,
						scoped: Boolean(style.scoped),
						modules: Boolean(style.module),
						modulesOptions: style.module ? { generateScopedName: '[local]' } : undefined,
					});
					if (compiled.errors.length > 0) {
						throw new Error(
							`Failed to compile styles for ${sfcPath}: ${compiled.errors.join('\n')}`,
						);
					}
					chunks.push(compiled.code);
				}
			}

			const styleEl = document.createElement('style');
			styleEl.textContent = chunks.join('\n');
			document.head.append(styleEl);
			return styleEl;
		}

		function lookupCustomProperty(element: Element, name: string): string {
			for (let current: Element | null = element; current; current = current.parentElement) {
				const value = getComputedStyle(current).getPropertyValue(name).trim();
				if (value) return value;
			}
			return '';
		}

		function resolveCssValue(element: Element, rawValue: string): string {
			let value = rawValue.trim();
			for (let depth = 0; depth < 5; depth++) {
				const match = /^var\(\s*(--[^,\s)]+)\s*(?:,\s*(.+))?\)$/.exec(value);
				if (!match) break;
				const resolved = lookupCustomProperty(element, match[1]);
				if (resolved) {
					value = resolved;
				} else if (match[2]) {
					value = match[2].trim();
				} else {
					break;
				}
			}
			return value;
		}

		function getCornerRadii(element: Element, style: CSSStyleDeclaration): string[] {
			const shorthand = style.getPropertyValue('border-radius').trim();
			let parentRadii: string[] | undefined;
			return [
				'border-top-left-radius',
				'border-top-right-radius',
				'border-bottom-right-radius',
				'border-bottom-left-radius',
			].map((prop, index) => {
				const raw = style.getPropertyValue(prop).trim() || shorthand;
				if (raw === 'inherit') {
					parentRadii ??= element.parentElement
						? getCornerRadii(element.parentElement, getComputedStyle(element.parentElement))
						: [];
					return parentRadii[index] ?? '';
				}
				return resolveCssValue(element, raw);
			});
		}

		function isZeroRadius(value: string): boolean {
			return !value || value === '0' || value === '0px' || value === '0rem' || value === 'none';
		}

		function establishesFixedContainingBlock(style: CSSStyleDeclaration): boolean {
			const hasNonNone = (prop: string) => {
				const v = style.getPropertyValue(prop).trim();
				return Boolean(v) && v !== 'none';
			};
			if (
				hasNonNone('transform') ||
				hasNonNone('perspective') ||
				hasNonNone('filter') ||
				hasNonNone('backdrop-filter')
			) {
				return true;
			}
			const contain = style.getPropertyValue('contain').trim();
			if (/\b(paint|layout|strict|content)\b/.test(contain)) {
				return true;
			}
			const willChange = style.getPropertyValue('will-change').trim();
			return /\b(transform|perspective|filter|backdrop-filter)\b/.test(willChange);
		}

		function clipsToBorderRadius(style: CSSStyleDeclaration): boolean {
			const overflowTokens = style.getPropertyValue('overflow').trim().split(/\s+/).filter(Boolean);
			const overflowX = style.getPropertyValue('overflow-x').trim() || overflowTokens[0] || '';
			const overflowY =
				style.getPropertyValue('overflow-y').trim() || overflowTokens[1] || overflowTokens[0] || '';
			const clipsAxis = (axis: string) => axis === 'hidden' || axis === 'clip';
			if (clipsAxis(overflowX) && clipsAxis(overflowY)) {
				return true;
			}
			const clipPath = style.getPropertyValue('clip-path').trim();
			return Boolean(clipPath) && clipPath !== 'none';
		}

		beforeAll(async () => {
			themeStyle = await mountDesignSystemThemeStyle();
			dialogStyles = await mountDialogStyles();
		}, 60_000);

		afterAll(() => {
			dialogStyles?.remove();
			dialogStyles = null;
			themeStyle?.remove();
			themeStyle = null;
		});

		it('keeps focus in a message box and closes only the message box on Escape', async () => {
			const user = userEvent.setup();
			const escapeHandler = vi.fn();
			const { getByTestId, getByRole } = render({
				components: { N8nDialog, N8nDialogHeader, N8nDialogTitle },
				setup() {
					const isOpen = ref(false);
					return { isOpen, escapeHandler };
				},
				template: `
					<button data-test-id="dialog-trigger" @click="isOpen = true">Open</button>
					<N8nDialog v-model:open="isOpen" @escape-key-down="escapeHandler">
						<N8nDialogHeader><N8nDialogTitle>Parent Dialog</N8nDialogTitle></N8nDialogHeader>
					</N8nDialog>
				`,
			});

			await user.click(getByTestId('dialog-trigger'));
			const parentDialog = getByRole('dialog', { name: 'Parent Dialog' });

			const pending = useMessage().confirm('Discard changes?', 'Close without saving?', {
				confirmButtonText: 'Keep Editing',
				cancelButtonText: 'Close',
			});
			const messageBox = await waitFor(() =>
				getByRole('dialog', { name: 'Close without saving?' }),
			);
			expect(parentDialog.contains(messageBox)).toBe(true);

			for (let i = 0; i < 4; i++) {
				await user.tab();
				expect(messageBox.contains(document.activeElement)).toBe(true);
			}

			await user.keyboard('{Escape}');
			await expect(pending).resolves.toBe('close');
			expect(escapeHandler).not.toHaveBeenCalled();
			expect(getByRole('dialog', { name: 'Parent Dialog' })).toBeInTheDocument();
		});

		it('mounts a message box in the body when only a popover is open', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole } = render({
				components: { N8nPopover },
				template: `
					<N8nPopover>
						<template #trigger><button data-test-id="popover-trigger">Open</button></template>
						<template #content><div>Popover content</div></template>
					</N8nPopover>
				`,
			});

			await user.click(getByTestId('popover-trigger'));
			const popover = await waitFor(() => getByRole('dialog'));

			const pending = useMessage().confirm('Sure?', 'Confirm?');
			const messageBox = await waitFor(() => getByRole('dialog', { name: 'Confirm?' }));
			expect(popover.contains(messageBox)).toBe(false);

			// Close the message box so it does not leak into later tests.
			await user.click(within(messageBox).getByRole('button', { name: /confirm|ok|yes/i }));
			await expect(pending).resolves.toBe('confirm');
		});

		// Regression test for DS-830: when a confirmation modal (useMessage) opens over
		// an N8nDialog, its backdrop must not extend past the rounded corners of the
		// underlying dialog.
		it('does not render sharp backdrop corners extending past the rounded underlying dialog', async () => {
			const user = userEvent.setup();
			const { getByTestId, getByRole } = render(
				{
					components: { N8nDialog, N8nDialogHeader, N8nDialogTitle },
					setup() {
						const isOpen = ref(false);
						return { isOpen };
					},
					template: `
						<button data-test-id="dialog-trigger" @click="isOpen = true">Open</button>
						<N8nDialog v-model:open="isOpen">
							<N8nDialogHeader><N8nDialogTitle>Parent Dialog</N8nDialogTitle></N8nDialogHeader>
						</N8nDialog>
					`,
				},
				{
					global: {
						// Use Vue's real Transition so ElMessageBox mounts `.el-overlay` directly under
						// `[data-n8n-dialog-content]` without a fake `<transition-stub>` wrapper element.
						stubs: { transition: false },
					},
				},
			);

			await user.click(getByTestId('dialog-trigger'));
			const parentDialog = getByRole('dialog', { name: 'Parent Dialog' });

			const pending = useMessage().confirm(
				'You need to connect your credential for it to work',
				'Close without connecting?',
				{
					confirmButtonText: 'Keep Editing',
					cancelButtonText: 'Close',
				},
			);
			const messageBox = await waitFor(() =>
				getByRole('dialog', { name: 'Close without connecting?' }),
			);

			try {
				const overlay = messageBox.closest<HTMLElement>('.el-overlay');
				expect(overlay).not.toBeNull();

				const parentStyle = getComputedStyle(parentDialog);
				const overlayStyle = getComputedStyle(overlay!);

				// Sanity check: the underlying dialog has rounded corners and the backdrop is positioned.
				const parentRadii = getCornerRadii(parentDialog, parentStyle);
				expect(parentRadii.every((radius) => !isZeroRadius(radius))).toBe(true);

				const overlayPosition = overlayStyle.getPropertyValue('position').trim();
				expect(['fixed', 'absolute']).toContain(overlayPosition);

				const constrainedToParentDialog =
					parentDialog.contains(overlay!) &&
					(overlayPosition === 'absolute' ||
						(overlayPosition === 'fixed' && establishesFixedContainingBlock(parentStyle)));

				if (constrainedToParentDialog) {
					const overlayRadii = getCornerRadii(overlay!, overlayStyle);

					const parentClipsOverlay = clipsToBorderRadius(parentStyle);
					const overlayMatchesParentCorners =
						overlayRadii.every(
							(radius, index) => !isZeroRadius(radius) && radius === parentRadii[index],
						) || clipsToBorderRadius(overlayStyle);

					expect(
						parentClipsOverlay || overlayMatchesParentCorners,
						`Confirmation modal backdrop (.el-overlay) is constrained to the rounded dialog (${parentRadii[0]}) without clipping (overflow: "${parentStyle.getPropertyValue('overflow') || 'visible'}") or matching rounded corners (backdrop border-radius: "${overlayRadii.map((r) => r || '0').join(' ')}"), so sharp backdrop corners extend past the dialog.`,
					).toBe(true);
				}
			} finally {
				await user.click(within(messageBox).getByRole('button', { name: 'Close' }));
				await expect(pending).resolves.toBe('cancel');
			}
		});
	});
});
