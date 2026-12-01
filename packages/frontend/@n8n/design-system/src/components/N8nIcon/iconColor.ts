import type { IconColor } from '../../types/icon';

// @TODO Tech debt - property value should be updated to match token names (text-shade-2 instead of text-dark for example)
const colorMap: Record<IconColor, string> = {
	primary: '--color--primary',
	secondary: '--color--secondary--accent',
	'text-dark': '--text-color',
	'text-base': '--text-color--subtle',
	'text-light': '--text-color--subtler',
	'text-xlight': '--text-color--subtler',
	danger: '--color--danger--accent',
	success: '--color--success--accent',
	warning: '--color--warning--accent',
	'foreground-dark': '--color--foreground--shade-1',
	'foreground-xdark': '--color--foreground--shade-2',
};

/**
 * Resolve an icon color to a CSS `color` value.
 *
 * Named `IconColor` tokens map to their design-system CSS variable; a raw CSS custom
 * property (e.g. `--node--icon--color--blue`) is used directly. Anything else (no color,
 * or an unknown non-variable value) yields `undefined` so no inline color is applied.
 */
export function resolveIconColor(color: IconColor | (string & {}) | undefined): string | undefined {
	if (!color) return undefined;
	if (color in colorMap) return `var(${colorMap[color as IconColor]})`;
	if (color.startsWith('--')) return `var(${color})`;
	return undefined;
}
