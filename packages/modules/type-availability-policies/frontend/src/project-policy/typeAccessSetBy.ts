import type { PolicyAction, ProjectTypeAccess } from '@n8n/api-types';

import {
	OPT_IN_ACCESS_OPTIONS,
	PROJECT_ACCESS_OPTIONS,
	type AccessOption,
} from '../policy-access/accessOptions';
import type { TypeAccessSetBy } from '../type-availability-policies.constants';

/** The instance leaves the type to projects. */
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
 * Who decides the access of a type in a project. `picked` is an access that the admin chose and
 * the server has not confirmed yet. The server places a project rule when the other project
 * rules, composed with the instance policy, give another verdict. The label guesses from the
 * instance access alone until the server answers.
 */
export function setByOf(type: ProjectTypeAccess, picked?: PolicyAction): TypeAccessSetBy {
	if (picked !== undefined) return (picked === 'allow') === isOptIn(type) ? 'project' : 'instance';
	if (isLockedByInstance(type)) return 'lockedByInstance';
	return type.scope === 'project' ? 'project' : 'instance';
}
