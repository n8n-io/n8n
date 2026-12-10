import type { BadgeVariant } from '../components/N8nBadge/Badge.type';

export type NodeCreatorTag = {
	text: string;
	type?: 'success' | 'info' | 'warning' | 'danger' | '';
	/** When true, renders as N8nBadge instead of ElTag. */
	pill?: boolean;
	/** Badge style of a pill. Without it, the pill follows `type`. */
	variant?: BadgeVariant;
	/** When true, renders as PreviewBadge instead of ElTag; `text` overrides the tag's default "Preview" label. */
	preview?: boolean;
};
