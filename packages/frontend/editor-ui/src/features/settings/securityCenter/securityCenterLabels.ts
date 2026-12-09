import type { SecurityRuleItemState, SecurityRuleSeverity } from '@n8n/api-types';
import type { BadgeVariant } from '@n8n/design-system';
import type { BaseTextKey } from '@n8n/i18n';

export const SEVERITY_LABEL_KEYS: Record<SecurityRuleSeverity, BaseTextKey> = {
	critical: 'settings.securityCenter.severity.critical',
	high: 'settings.securityCenter.severity.high',
	medium: 'settings.securityCenter.severity.medium',
	low: 'settings.securityCenter.severity.low',
};

// Danger for the severities that need action soon, warning for the others.
export const SEVERITY_BADGE_VARIANTS: Record<SecurityRuleSeverity, BadgeVariant> = {
	critical: 'danger',
	high: 'danger',
	medium: 'warning',
	low: 'outline',
};

export const STATE_LABEL_KEYS: Record<SecurityRuleItemState, BaseTextKey> = {
	pending: 'settings.securityCenter.state.pending',
	resolvedAutomatically: 'settings.securityCenter.state.resolvedAutomatically',
	actionRecommended: 'settings.securityCenter.state.actionRecommended',
	resolvedByOwner: 'settings.securityCenter.state.resolvedByOwner',
	keptByNodesInclude: 'settings.securityCenter.state.keptByNodesInclude',
};
