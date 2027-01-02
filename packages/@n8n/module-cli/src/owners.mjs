import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { editLines, repoRoot, ScaffoldError } from './scaffold.mjs';

/** `root` makes the file addressable in a test fixture. */
export const ownersFile = (root) => join(root, 'OWNERS');

/** OWNERS aligns the team of most lines at this column. */
const TEAM_COLUMN = 56;

/** The pattern and the team of one OWNERS line. Both are `undefined` for a comment or an empty line. */
const parseLine = (line) => {
	const [pattern, team] = line
		.replace(/(^|\s)#.*$/, '')
		.trim()
		.split(/\s+/);
	return team ? { pattern, team } : {};
};

/** Each team that owns a path in OWNERS, in alphabetical order. */
export const ownerTeams = (root = repoRoot) => {
	const lines = readFileSync(ownersFile(root), 'utf8').split('\n');
	return [...new Set(lines.flatMap((line) => parseLine(line).team ?? []))].sort();
};

/**
 * Adds `packages/modules/<name>/ <owner>` to OWNERS. One line covers the frontend half and the
 * backend half.
 *
 * OWNERS has a section for each area, so the line goes after the last module of the team, or after
 * the last line of a team that owns no module. OWNERS uses the last line that matches a file. Only
 * `*`, the first line, is more general than the new line, so each of these places is after it.
 *
 * A team that is not in OWNERS is an error, because a typo there gives a module that nobody
 * reviews. A second run adds no second line.
 */
export const registerOwner = ({ name, owner, root = repoRoot }) => {
	const file = ownersFile(root);
	const pattern = `packages/modules/${name}/`;

	const edited = editLines(file, (lines) => {
		const entries = lines.map(parseLine);
		if (entries.some((entry) => entry.pattern === pattern)) return undefined;

		const lastModule = entries.findLastIndex(
			(entry) => entry.team === owner && entry.pattern.startsWith('packages/modules/'),
		);
		const at =
			lastModule === -1 ? entries.findLastIndex((entry) => entry.team === owner) : lastModule;
		if (at === -1) throw new ScaffoldError(`"${owner}" is not a team in OWNERS.`);

		lines.splice(at + 1, 0, `${pattern.padEnd(TEAM_COLUMN - 1)} ${owner}`);
		return lines;
	});

	return edited ? [{ path: file, note: `OWNERS (${pattern} ${owner})` }] : [];
};
