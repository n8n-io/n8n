import { type ClassValue } from 'clsx';

import { type IconSize } from './icon';
import { type IconName } from '../components/N8nIcon/icons';

const BUTTON_VARIANT = ['solid', 'brand', 'ghost', 'outline', 'destructive', 'success'] as const;
export type ButtonVariant = (typeof BUTTON_VARIANT)[number];

const BUTTON_SIZE = ['mini', 'xmini', 'small', 'medium', 'large', 'xlarge', 'xsmall'] as const;
export type ButtonSize = (typeof BUTTON_SIZE)[number];

export interface ButtonProps {
	/** Determines the visual style of the button */
	variant?: ButtonVariant;
	/** Determines the size of the button */
	size?: ButtonSize;
	/** If passed, the button will be rendered as a link */
	href?: string;
	/** If true, the button will show a loading spinner */
	loading?: boolean;
	/** If true, button is fixed square size (for icon-only buttons) */
	iconOnly?: boolean;
	/** If true, the button will be disabled */
	disabled?: boolean;
	/**
	 * Keep a disabled button focusable for an explanation.
	 * Use N8nTooltip as-child and visible help text linked with aria-describedby.
	 * Does not apply to links or loading buttons.
	 */
	focusableWhenDisabled?: boolean;
	/** Additional classes to apply to the button (accepts string, object, or array) */
	class?: ClassValue;
	/** @deprecated Use slot instead */
	icon?: IconName;
	/** Icon to draw when no icon set has `icon` */
	fallbackIcon?: IconName;
	iconSize?: IconSize;
	/** @deprecated Use slot instead */
	label?: string;
}

/** Props for an icon-only button. Provide either the `icon` prop or the `#icon` slot. */
export interface IconButtonProps extends ButtonProps {
	/** Icon name to render when the `#icon` slot is not provided. */
	icon?: IconName;
}

export type IN8nButton = {
	attrs: ButtonProps & {
		// eslint-disable-next-line @typescript-eslint/naming-convention
		'data-test-id'?: string;
	};
	listeners?: Record<string, (event: Event) => void>;
};
