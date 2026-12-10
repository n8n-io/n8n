import type { BadgeVariant } from '@n8n/design-system';

import type { GenUiTone } from './genUiCatalog';

export function toneToBadgeVariant(tone?: GenUiTone): BadgeVariant {
	switch (tone) {
		case 'primary':
			return 'primary';
		case 'info':
			return 'info';
		case 'success':
			return 'success';
		case 'warning':
			return 'warning';
		case 'danger':
			return 'danger';
		default:
			return 'subtle';
	}
}
