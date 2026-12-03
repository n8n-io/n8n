import type {
	PolicyAction,
	PolicyRule,
	PolicySelector,
	ProjectTypeAccess,
	TypeAccessChange,
} from '@n8n/api-types';

import {
	OPT_IN_ACCESS_OPTIONS,
	PROJECT_ACCESS_OPTIONS,
	type AccessOption,
} from '../policy-access/accessOptions';
import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

/** What a project write sends for one type: a rule of the project, or no rule. */
export type ProjectAccessChange = Exclude<TypeAccessChange['access'], 'delegate'>;

/** The instance leaves the type to projects: it is restricted until the project allows it. */
const isOptIn = ({ instanceAccess }: ProjectTypeAccess) => instanceAccess === 'delegate';

/** A project can only restrict more, so it cannot lift what the instance restricts. */
export function isLockedByInstance(type: ProjectTypeAccess): boolean {
	return type.scope === 'instance' && type.access === 'deny' && !isOptIn(type);
}

/**
 * The access that the admin can pick for the type in the project. A type that the instance leaves
 * to projects is restricted by default, unless a rule of the project restricts it.
 */
export function accessOptionsOf(type: ProjectTypeAccess): readonly AccessOption[] {
	const restrictedByProject = type.access === 'deny' && type.scope === 'project';
	return isOptIn(type) && !restrictedByProject ? OPT_IN_ACCESS_OPTIONS : PROJECT_ACCESS_OPTIONS;
}

/**
 * True when the selector can match the type on the server. The page cannot resolve the package
 * of a credential type or what it extends, so those selectors count as a match.
 */
function canMatch(selector: PolicySelector, kind: RestrictedTypeKind, typeName: string): boolean {
	switch (selector.kind) {
		case 'name':
			// The server also matches a tool variant by its base node, as `stripToolSuffix` in the CLI.
			return (
				selector.value === typeName ||
				selector.value === typeName.replace(/HitlTool$/, '').replace(/Tool$/, '')
			);
		case 'package':
			return kind === 'credential' || typeName.split('.')[0] === selector.value;
		case 'extends':
			return true;
	}
}

/**
 * The change that gives the type the picked access in the project. Allowed removes the rule of
 * the project, unless the instance leaves the type to projects: then only an `allow` rule lifts it.
 * `rules` are the rules of the project.
 */
export function projectChangeOf(
	type: ProjectTypeAccess,
	picked: PolicyAction,
	kind: RestrictedTypeKind,
	rules: readonly PolicyRule[] | undefined,
): ProjectAccessChange {
	if (!isOptIn(type)) return picked === 'allow' ? 'inherit' : 'deny';
	if (picked === 'allow') return 'allow';
	if (type.access === 'deny') return 'inherit';

	// `inherit` removes only the rules that name the type, so it restricts the type only when no
	// other allow rule of the project can match it.
	const deciding = rules?.find(({ id }) => id === type.matchedRuleId);
	const namesType = deciding?.selector.kind === 'name' && deciding.selector.value === type.name;
	const otherAllowMatches = (rules ?? []).some(
		({ id, action, selector }) =>
			id !== deciding?.id && action === 'allow' && canMatch(selector, kind, type.name),
	);
	return namesType && !otherAllowMatches ? 'inherit' : 'deny';
}

/**
 * Who decides the access of a type in a project. `picked` is a change that the admin chose and
 * the server has not confirmed yet: it shows who will set it.
 */
export function setByOf(type: ProjectTypeAccess, picked?: ProjectAccessChange): TypeAccessSetBy {
	if (picked !== undefined) return picked === 'inherit' ? 'instance' : 'project';
	if (isLockedByInstance(type)) return 'lockedByInstance';
	return type.scope === 'project' ? 'project' : 'instance';
}
