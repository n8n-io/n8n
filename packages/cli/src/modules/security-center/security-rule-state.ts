import type { SecurityRuleItemState } from '@n8n/api-types';

import type { SecurityRuleState } from './database/entities/security-rule-state.entity';

/** The state that the Security Center shows for a rule, from its stored row. */
export function toItemState(row: SecurityRuleState | undefined | null): SecurityRuleItemState {
	if (!row) return 'pending';
	if (row.override === 'resolved') return 'resolvedByOwner';
	return row.decision === 'resolved' ? 'resolvedAutomatically' : 'actionRecommended';
}

/** The editor route of a rule's item in the Security Center. */
export const securityCenterItemPath = (ruleId: string) => `/settings/security-center/${ruleId}`;
