import type { PolicyAction } from '@n8n/api-types';

import { PROJECT_ACCESS_OPTIONS } from './accessOptions';
import type { TypeAccessScope } from './typeAccessScope';
import type { TypeAccessRow } from './typeAccessTable.types';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import type { PendingTypeAccess } from './usePendingTypeAccess';
import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

/** The rows and the change flow of one kind, as a tab of a policy page uses them. */
type KindAccess = {
	// A dialog reads a few types, so it does not build the rows of the whole kind.
	rowOf: (name: string) => (TypeAccessRow & { setBy?: TypeAccessSetBy }) | undefined;
	changeAccess: (name: string, access: PolicyAction, label: string) => Promise<void>;
};

/** The part of the policy access state that tells which access a dialog can trust. */
type AccessFreshness = {
	isCurrent: (kind: RestrictedTypeKind) => boolean;
	pendingAccess: Record<RestrictedTypeKind, PendingTypeAccess>;
};

/**
 * The access dialogs' view of a policy page, made from the rows of its tabs. A dialog changes
 * access as the table does, so it reviews, saves and reports a change in the same way.
 */
export function useTypeAccessScope(
	// Related types cross kinds, so a dialog needs the access of both.
	accessByKind: Record<RestrictedTypeKind, KindAccess>,
	source: Pick<TypeAccessScope, 'usageOf' | 'catalogNodeOf' | 'reload'>,
	state: AccessFreshness,
): TypeAccessScope {
	const { manageableKinds } = usePolicyAdminAccess();
	const rowOf = (kind: RestrictedTypeKind, name: string) => accessByKind[kind].rowOf(name);
	// An old lock can be lifted since.
	const shownRowOf = (kind: RestrictedTypeKind, name: string) =>
		state.isCurrent(kind) || state.pendingAccess[kind].pending.has(name)
			? rowOf(kind, name)
			: undefined;

	return {
		accessOf: (kind, name) => shownRowOf(kind, name)?.access,
		setByOf: (kind, name) => shownRowOf(kind, name)?.setBy,
		isLocked: (kind, name) => state.isCurrent(kind) && rowOf(kind, name)?.editable === false,
		// A type with no row yet shows only the access that every scope has.
		optionsOf: (kind, name) => rowOf(kind, name)?.options ?? PROJECT_ACCESS_OPTIONS,
		isChecking: (kind, name) => rowOf(kind, name)?.checking ?? false,
		canManage: (kind) => manageableKinds.value.includes(kind),
		setAccess: async (kind, name, action, label) =>
			await accessByKind[kind].changeAccess(name, action, label),
		...source,
	};
}
