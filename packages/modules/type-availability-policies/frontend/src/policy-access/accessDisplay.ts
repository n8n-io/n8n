import type { PolicyAction } from '@n8n/api-types';
import type { IconName, TextColor } from '@n8n/design-system';
import type { BaseTextKey } from '@n8n/i18n';

/** The label of each access, as the instance policy table and its dialogs show it. */
export const ACCESS_LABEL_KEY: Record<PolicyAction, BaseTextKey> = {
	allow: 'typeAvailabilityPolicies.instancePolicy.table.access.allow',
	deny: 'typeAvailabilityPolicies.instancePolicy.table.access.deny',
	delegate: 'typeAvailabilityPolicies.instancePolicy.table.access.delegate',
};

/** The props of `N8nIcon` for each access. */
export const ACCESS_ICON: Record<PolicyAction, { icon: IconName; color: TextColor }> = {
	allow: { icon: 'check', color: 'success' },
	deny: { icon: 'lock', color: 'danger' },
	delegate: { icon: 'lock-unlocked', color: 'secondary' },
};
