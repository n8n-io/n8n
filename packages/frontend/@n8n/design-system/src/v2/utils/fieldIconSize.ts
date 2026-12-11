import type { IconSize } from '../../types/icon';
import type { InputSize } from '../../types/input';

/**
 * Chevron, clear, and tag-remove icon.
 * Mini, small, and medium are 10px. Large and extra large are 12px.
 */
export const fieldControlIconSize = {
	mini: 'xsmall',
	small: 'xsmall',
	medium: 'xsmall',
	large: 'small',
	xlarge: 'small',
} as const satisfies Record<InputSize, IconSize>;

/**
 * Leading icon or emoji in a select or a combobox.
 * One field size uses one glyph size in both components.
 */
export const fieldLeadingIconSize = {
	mini: 'small',
	small: 'small',
	medium: 'medium',
	large: 'large',
	xlarge: 'xlarge',
} as const satisfies Record<InputSize, IconSize>;

/** Leading glyph size when a row does not receive one. This matches a large field. */
export const defaultLeadingIconSize = 'large' satisfies IconSize;

/** Leading glyph stroke when a row does not receive one. This matches a large field. */
export const defaultLeadingIconStrokeWidth = 1.5;

/** Stroke width for a leading icon. Mini and small use a lighter stroke. */
export function fieldIconStrokeWidth(size: InputSize): number {
	return size === 'mini' || size === 'small' ? 1 : defaultLeadingIconStrokeWidth;
}
