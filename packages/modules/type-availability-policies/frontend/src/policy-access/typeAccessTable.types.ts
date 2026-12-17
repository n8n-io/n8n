import type { PolicyAction } from '@n8n/api-types';

import type { AccessOption } from './accessOptions';
import type { CommunityNodeInfo } from './communityNode';

/** The props of `N8nNodeIcon` for one row of the policy table. */
export type TypeIcon =
	| { type: 'file'; src: string }
	| { type: 'icon'; name: string; color?: string };

/** The access of one type, as a row of the policy table shows it. */
export type TypeAccessRow = {
	name: string;
	access: PolicyAction;
	/** The rule that decides the access, or `null` when the default action decides it. */
	matchedRuleId: string | null;
	/** `false` when this page cannot change the access, for example what the instance restricts. */
	editable: boolean;
	/** The access that the admin can pick on this page. The row names its access as they do. */
	options: readonly AccessOption[];
	/** A restriction of the type waits for its usage counts before it applies or asks. */
	checking: boolean;
	/** Set only for a node type from a community package. */
	community?: CommunityNodeInfo;
};
