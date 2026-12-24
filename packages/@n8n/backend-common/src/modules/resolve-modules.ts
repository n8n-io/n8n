import { UnexpectedError } from '@n8n/errors';

import type { ModuleSpec } from './module-manifest';

type Manifest<Name extends string> = Readonly<Record<Name, ModuleSpec<Name>>>;

export interface ResolvedModules<Name extends string> {
	/** The modules to load, with each dependency before its dependents. */
	modules: Name[];
	/** Modules that the environment disables, but that an enabled module requires. */
	keptByRequirement: Array<{ module: Name; requiredBy: Name }>;
}

/** Sorts modules so that each dependency comes first. Otherwise keeps the order of the manifest. */
export function sortModules<Name extends string>(
	manifest: Manifest<Name>,
	selected: ReadonlySet<Name>,
): Name[] {
	const sorted = new Set<Name>();
	const path: Name[] = [];

	const visit = (name: Name) => {
		if (!selected.has(name) || sorted.has(name)) return;
		if (path.includes(name)) {
			const cycle = [...path.slice(path.indexOf(name)), name].join(' -> ');
			throw new UnexpectedError(`Backend modules depend on each other: ${cycle}`);
		}

		path.push(name);
		const { requires = [], optional = [] } = manifest[name];
		for (const dependency of [...requires, ...optional]) visit(dependency);
		path.pop();
		sorted.add(name);
	};

	for (const name of Object.keys(manifest) as Name[]) visit(name);

	return [...sorted];
}

/** Applies the environment to the manifest: which modules load, and in which order. */
export function resolveModules<Name extends string>(
	manifest: Manifest<Name>,
	{ enabled, disabled }: { enabled: readonly Name[]; disabled: readonly Name[] },
): ResolvedModules<Name> {
	const names = Object.keys(manifest) as Name[];
	const selected = new Set(
		names.filter(
			(name) => (manifest[name].default || enabled.includes(name)) && !disabled.includes(name),
		),
	);

	const keptByRequirement: ResolvedModules<Name>['keptByRequirement'] = [];
	// The set grows during the loop, so requirements of requirements are included.
	for (const name of selected) {
		for (const required of manifest[name].requires ?? []) {
			if (selected.has(required)) continue;
			selected.add(required);
			if (disabled.includes(required)) {
				keptByRequirement.push({ module: required, requiredBy: name });
			}
		}
	}

	return { modules: sortModules(manifest, selected), keptByRequirement };
}
