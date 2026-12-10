import type { IconColor, IconSize } from '../types/icon';
import { type IconName } from '../components/N8nIcon/icons';

export type IconOrEmoji =
	| {
			type: 'icon';
			/** Icon name — can be a registered IconName or any Lucide icon name */
			value: IconName | (string & {});
			/** Optional CSS variable name for icon color (e.g. '--node--icon--color--blue') */
			color?: string;
	  }
	| {
			type: 'emoji';
			/** Emoji unicode character (may include skin tone modifier) */
			value: string;
	  };

/**
 * Props for drawing an `IconOrEmoji`.
 * Size and stroke stay here. They describe the field that shows the glyph, not the glyph itself.
 */
export type IconOrEmojiGlyphProps = {
	/** An icon or an emoji. */
	icon: IconOrEmoji;
	/**
	 * Color used when the icon object does not set one.
	 * Omitted keeps the current text color.
	 */
	color?: IconColor | (string & {});
	/**
	 * Glyph box.
	 * Omitted follows the parent font size.
	 * A select or combobox row defaults this to `large`.
	 */
	size?: IconSize;
	/**
	 * Icon stroke width, in pixels.
	 * Omitted keeps the icon stroke.
	 * A select or combobox row defaults this to `1.5`.
	 */
	strokeWidth?: number;
	/**
	 * Lowers the emoji opacity. An emoji ignores the disabled text color.
	 * @default false
	 */
	disabled?: boolean;
};

export function isIconOrEmoji(icon: unknown): icon is IconOrEmoji {
	return (
		typeof icon === 'object' &&
		icon !== null &&
		'type' in icon &&
		(icon.type === 'icon' || icon.type === 'emoji') &&
		'value' in icon &&
		typeof icon.value === 'string'
	);
}

/** Older icon pickers saved this gray when the user picked the default color. */
const LEGACY_DEFAULT_ICON_COLOR = '--node--icon--color--neutral';

/**
 * Returns the color to draw a saved icon in, or `undefined` for the default color.
 * An icon saved with the old default gray draws in the default color.
 */
export function getIconColor(color: string | undefined): string | undefined {
	return color === LEGACY_DEFAULT_ICON_COLOR ? undefined : color;
}
