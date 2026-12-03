import type { CommunityCatalogNode, PolicyAction, TypeUsage } from '@n8n/api-types';

import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

/**
 * The access of single types in one policy scope, for the access dialogs. Each policy page gives
 * the dialogs its own scope, so a dialog reads and changes only the policy of that page.
 */
export type TypeAccessScope = {
	/** `undefined` while the access is not loaded. Shows a change that is still saving. */
	accessOf: (kind: RestrictedTypeKind, name: string) => PolicyAction | undefined;
	isLocked: (kind: RestrictedTypeKind, name: string) => boolean;
	isChecking: (kind: RestrictedTypeKind, name: string) => boolean;
	canManage: (kind: RestrictedTypeKind) => boolean;
	/** `null` while the counts are not loaded, or when they do not load. */
	usageOf: (kind: RestrictedTypeKind, name: string) => TypeUsage | null;
	/** Only a scope below another one has a "Set by". */
	setByOf?: (kind: RestrictedTypeKind, name: string) => TypeAccessSetBy | undefined;
	/** `label` names the type in the review that asks before a type in use is restricted. */
	setAccess: (
		kind: RestrictedTypeKind,
		name: string,
		action: PolicyAction,
		label: string,
	) => Promise<void>;
	/** A verified community node that is not installed, which only the catalog describes. */
	catalogNodeOf: (name: string) => CommunityCatalogNode | undefined;
	/** Each open dialog reads again what an earlier read could not load. */
	reload: () => void;
};
