import type { ImpactMap } from './impact-map.js';
import type { DiscoveredSpec } from './types.js';

interface Profile {
	path: string;
	hits: number[];
	files: Set<string>;
}

/** Compare only specs that hit the same functions in the changed files. */
export function selectRepresentatives(
	specs: DiscoveredSpec[],
	map: ImpactMap,
	changed: string[],
): DiscoveredSpec[] {
	const profiles = new Map<string, Profile>();
	for (const { path } of specs) profiles.set(path, { path, hits: [], files: new Set() });

	let functionId = 0;
	for (const file of changed) {
		for (const paths of Object.values(map[file])) {
			for (const path of paths) profiles.get(path)?.hits.push(functionId);
			functionId++;
		}
	}

	const groups = new Map<string, Profile[]>();
	const keep = new Set<string>();
	for (const { path, capabilities, services, fixturePools } of specs) {
		const profile = profiles.get(path)!;
		if (!profile.hits.length) {
			keep.add(path);
			continue;
		}
		const key = JSON.stringify([profile.hits, capabilities, services, fixturePools]);
		const group = groups.get(key) ?? [];
		group.push(profile);
		groups.set(key, group);
	}
	const excluded = new Set(changed);
	for (const [file, functions] of Object.entries(map)) {
		if (excluded.has(file)) continue;
		for (const paths of Object.values(functions)) {
			for (const path of paths) profiles.get(path)?.files.add(file);
		}
	}
	for (const group of groups.values()) choose(group, keep);
	return specs.filter(({ path }) => keep.has(path));
}

// Give the first hit the full threshold so each group keeps coverage of every file.
// To limit overlap, a second hit counts for only a quarter as much. A spec
// needs four such hits to match one new file. Later hits count for even less.
const WEIGHTS = [16, 4, 2, 1];
const MIN_GAIN = 16;

function choose(group: Profile[], keep: Set<string>) {
	if (group.length === 1) {
		keep.add(group[0].path);
		return;
	}
	// Ignore files that cannot distinguish any two specs in this group.
	for (const file of group[0].files) {
		if (group.every((profile) => profile.files.has(file))) {
			for (const profile of group) profile.files.delete(file);
		}
	}

	// On equal gain, prefer the wider profile, then the first path.
	group.sort(
		(a, b) => b.files.size - a.files.size || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
	);
	const counts = new Map<string, number>();
	while (group.length) {
		let best = 0;
		let bestGain = 0;
		for (const [i, profile] of group.entries()) {
			let gain = 0;
			for (const file of profile.files) gain += WEIGHTS[counts.get(file) ?? 0] ?? 0;
			if (gain > bestGain) {
				best = i;
				bestGain = gain;
			}
		}
		// Keep one spec even if every profile is identical.
		if (counts.size && bestGain < MIN_GAIN) break;
		const [selected] = group.splice(best, 1);
		keep.add(selected.path);
		if (!bestGain) break;
		for (const file of selected.files) counts.set(file, (counts.get(file) ?? 0) + 1);
	}
}
