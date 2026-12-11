import type {
	NodeTypeAvailability,
	TeamProjectTypeAccess,
	TeamProjectTypeAccessSource,
} from '@n8n/api-types';

import type { ComposedVerdict } from './policy-evaluator';
import type { ComposedTypeVerdict } from './type-availability-policy.service';

/**
 * The backend decides the source, so the UI only maps it to text. An unsatisfied instance
 * `delegate` is `instance`, not `instance-lock`: the project can still opt in.
 */
function teamProjectTypeAccessSource(verdict: ComposedVerdict): TeamProjectTypeAccessSource {
	if (verdict.scope === 'project') return 'project';
	if (verdict.action === 'deny' && !verdict.optInAvailable) return 'instance-lock';

	return 'instance';
}

export function toTeamProjectTypeAccess(
	projectId: string,
	verdict: ComposedVerdict,
): TeamProjectTypeAccess {
	return { projectId, access: verdict.action, source: teamProjectTypeAccessSource(verdict) };
}

/**
 * Only unavailable entries carry a reason, so a response for every type stays small on the
 * common path. The node and credential availability shapes are the same.
 */
export function toAvailabilityEntry(verdict: ComposedTypeVerdict): NodeTypeAvailability {
	if (verdict.action === 'allow') return { name: verdict.name, available: true };

	return {
		name: verdict.name,
		available: false,
		scope: verdict.scope,
		...(verdict.matchedRuleId !== null && { matchedRuleId: verdict.matchedRuleId }),
		...(verdict.optInAvailable && { optInAvailable: true }),
	};
}
