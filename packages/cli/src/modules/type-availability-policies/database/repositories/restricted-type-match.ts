import difference from 'lodash/difference';
import mapValues from 'lodash/mapValues';
import partition from 'lodash/partition';

/** Binds a list of strings as one parameter, so the statement does not grow with the list. */
export const bindStringList = (isPostgres: boolean, values: string[]) =>
	isPostgres ? values : JSON.stringify(values);

export const inBoundStringList = (isPostgres: boolean, parameter: string) =>
	isPostgres
		? `= ANY(CAST(:${parameter} AS text[]))`
		: `IN (SELECT value FROM json_each(:${parameter}))`;

export interface TypesInProjects {
	projectIds: string[];
	types: string[];
}

/** The node or credential types that the policies deny, for the types that workflows use. */
export interface RestrictedTypes {
	shared: string[];
	byProjects: TypesInProjects[];
	typesInUse: string[];
}

export interface RestrictedTypeMatchOptions {
	isPostgres: boolean;
	/** The column of the project that owns the workflow. */
	projectColumn: string;
	/** The column of the type to judge. */
	typeColumn: string;
	/** Starts every parameter name, so two matches can share one query. */
	parameterPrefix: string;
}

const projectTypeKeys = (projectIds: string[], types: string[]) =>
	projectIds.flatMap((projectId) => types.map((type) => `${projectId} ${type}`));

export function keyProjectOutcomes({ byProjects, typesInUse }: RestrictedTypes) {
	const [allowlists, denylists] = partition(
		byProjects,
		({ types }) => types.length * 2 > typesInUse.length,
	);

	return {
		exceptProjectIds: byProjects.flatMap(({ projectIds }) => projectIds),
		deniedKeys: denylists.flatMap(({ projectIds, types }) => projectTypeKeys(projectIds, types)),
		allowlistProjectIds: allowlists.flatMap(({ projectIds }) => projectIds),
		allowedKeys: allowlists.flatMap(({ projectIds, types }) =>
			projectTypeKeys(projectIds, difference(typesInUse, types)),
		),
	};
}

export function restrictedTypeMatch(
	restricted: RestrictedTypes,
	{ isPostgres, projectColumn, typeColumn, parameterPrefix }: RestrictedTypeMatchOptions,
) {
	const parameter = (name: string) => `${parameterPrefix}${name}`;
	const inList = (name: string) => inBoundStringList(isPostgres, parameter(name));
	const { exceptProjectIds, deniedKeys, allowlistProjectIds, allowedKeys } =
		keyProjectOutcomes(restricted);
	const projectType = `(${projectColumn} || ' ' || ${typeColumn})`;

	const deniedByDefault = `${typeColumn} ${inList('Shared')} AND NOT (${projectColumn} ${inList('ExceptProjectIds')})`;
	const deniedInOwnProject = `${projectType} ${inList('DeniedKeys')}`;
	const notInOwnAllowlist = `${projectColumn} ${inList('AllowlistProjectIds')} AND NOT (${projectType} ${inList('AllowedKeys')})`;

	return {
		condition: `((${deniedByDefault}) OR ${deniedInOwnProject} OR (${notInOwnAllowlist}))`,
		parameters: mapValues(
			{
				[parameter('Shared')]: restricted.shared,
				[parameter('ExceptProjectIds')]: exceptProjectIds,
				[parameter('DeniedKeys')]: deniedKeys,
				[parameter('AllowlistProjectIds')]: allowlistProjectIds,
				[parameter('AllowedKeys')]: allowedKeys,
			},
			(values) => bindStringList(isPostgres, values),
		),
	};
}
