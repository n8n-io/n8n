import { UnexpectedError } from '@n8n/errors';

import type { LegacyRequirement, ModuleSpec } from './module-manifest';

type Manifest<Name extends string> = Readonly<Record<Name, ModuleSpec<Name>>>;

interface Requirement<Name extends string> {
	module: Name;
	requiredBy: Name;
}

export interface ResolvedModules<Name extends string> {
	/** The modules to load, with each dependency before its dependents. */
	modules: Name[];
	/** Requirements that are off, although the dependent module is on. n8n must not start. */
	missing: Array<Requirement<Name>>;
	/** Disabled modules that a legacy requirement keeps on. */
	kept: Array<Requirement<Name>>;
	/** Disabled modules that a dependent module runs without, because of a legacy requirement. */
	ignored: Array<Requirement<Name>>;
}

/** Gives each requirement one shape. `legacy` is absent for a requirement that must be met. */
export function requirementsOf<Name extends string>(
	spec: ModuleSpec<Name>,
): Array<{ module: Name; legacy?: LegacyRequirement['legacy'] }> {
	return (spec.requires ?? []).map((entry) =>
		typeof entry === 'string' ? { module: entry } : entry,
	);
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
		for (const { module } of requirementsOf(manifest[name])) visit(module);
		for (const module of manifest[name].optional ?? []) visit(module);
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

	const missing: Array<Requirement<Name>> = [];
	const kept: Array<Requirement<Name>> = [];
	const ignored: Array<Requirement<Name>> = [];

	// The set grows during the loop, so the requirements of a kept module are included.
	for (const requiredBy of selected) {
		for (const { module, legacy } of requirementsOf(manifest[requiredBy])) {
			if (legacy !== 'keep' || selected.has(module)) continue;
			selected.add(module);
			if (disabled.includes(module)) kept.push({ module, requiredBy });
		}
	}

	for (const requiredBy of selected) {
		for (const { module, legacy } of requirementsOf(manifest[requiredBy])) {
			if (selected.has(module)) continue;
			if (!legacy) missing.push({ module, requiredBy });
			// A module that is off by default was already off, so its absence is not news.
			else if (manifest[module].default) ignored.push({ module, requiredBy });
		}
	}

	return { modules: sortModules(manifest, selected), missing, kept, ignored };
}
