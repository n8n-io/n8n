import { join } from 'node:path';

import { editLines, repoRoot } from './scaffold.mjs';

/** `.github/scripts/owners/owners.mjs` reads a team with the same pattern. Keep the two the same. */
export const isTeamHandle = (owner) => /^@[\w.-]+\/[\w.-]+$/.test(owner);

/** `root` makes the file addressable in a test fixture. */
export const ownersFile = (root) => join(root, 'OWNERS');

/** OWNERS aligns the team of most lines at this column. */
const TEAM_COLUMN = 56;

/** The pattern and the team of one OWNERS line, or `undefined` for a comment or an empty line. */
const entryOf = (line) => {
	const [pattern, team] = line
		.replace(/(^|\s)#.*$/, '')
		.trim()
		.split(/\s+/);

	return pattern && team ? { pattern, team } : undefined;
};

/**
 * Adds `packages/modules/<name>/ <owner>` to OWNERS. One line covers the frontend half and the
 * backend half of the module.
 *
 * OWNERS uses the last line that matches a file, and `*` is its only pattern that is not a path.
 * The new line is the only line for its directory, so its position does not change the result.
 * The position only keeps the file in its sections: the line goes after the last module of the
 * team, or after the last line of the team. A team with no line gets the new line at the end of
 * the file, and `knownTeam` is `false`.
 *
 * A second run adds no second line. `ci-owners-validation.yml` rejects a pattern that occurs
 * twice.
 */
export const registerOwner = ({ name, owner, root = repoRoot }) => {
	const pattern = `packages/modules/${name}/`;
	const line = `${pattern.padEnd(TEAM_COLUMN - 1)} ${owner}`;
	let knownTeam = true;

	const edited = editLines(ownersFile(root), (lines) => {
		const entries = lines.map(entryOf);
		if (entries.some((entry) => entry?.pattern === pattern)) return undefined;

		const lastIndex = (matches) => entries.findLastIndex((entry) => entry && matches(entry));
		const ownedModule = lastIndex(
			(entry) => entry.team === owner && entry.pattern.startsWith('packages/modules/'),
		);
		const at = ownedModule === -1 ? lastIndex((entry) => entry.team === owner) : ownedModule;

		if (at === -1) {
			knownTeam = false;
			// Keep the newline at the end of the file as the last line.
			const end = lines.at(-1) === '' ? lines.length - 1 : lines.length;
			lines.splice(end, 0, '', line);
		} else {
			lines.splice(at + 1, 0, line);
		}

		return lines;
	});

	return { edited, knownTeam, line };
};
