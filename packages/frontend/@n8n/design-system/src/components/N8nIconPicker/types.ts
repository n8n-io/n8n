import { type IconName } from '../N8nIcon/icons';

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
