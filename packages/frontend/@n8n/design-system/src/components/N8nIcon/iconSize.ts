import type { IconSize } from '../../types/icon';

/** Pixel box for each named icon size. Emoji glyphs use this same map. */
export const iconSizesInPixels: Record<IconSize, number> = {
	xsmall: 10,
	small: 12,
	medium: 14,
	large: 16,
	xlarge: 20,
	xxlarge: 40,
};

/**
 * Return a CSS length for an icon or an emoji.
 * An omitted size uses `1em`, so the glyph follows the parent font size.
 */
export function resolveIconSize(size: IconSize | number | undefined): string {
	if (!size) return '1em';
	const pixels = typeof size === 'number' ? size : iconSizesInPixels[size];
	return `${pixels}px`;
}
