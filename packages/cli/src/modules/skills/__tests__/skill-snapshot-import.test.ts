import { UserError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import { skillRow, versionRow } from './test-utils/skill-services';
import { rowContent, toSkillContent } from '../utils/skill-content';
import { skillContentHash } from '../utils/skill-content-hash';
import {
	planSkillSnapshotWrites,
	prepareSkillSnapshotImport,
	type SkillSnapshotImportInput,
} from '../utils/skill-snapshot-import';

const first = randomUUID();
const second = randomUUID();
const skill = skillRow('skill_import');
const latest = versionRow(skill, 7, { id: randomUUID() });
const source = {
	name: 'Brand voice',
	description: 'A guide',
	instructions: 'Imported instructions.',
};
const sameContent = versionRow(skill, 7, source);
const input = {
	skillId: skill.id,
	target: { projectId: null },
	expectedVersionId: latest.version.id,
	current: 'keep',
	snapshots: [first, second].map((originVersionId) => ({
		originVersionId,
		skill: source,
		frontmatter: null,
	})),
} satisfies SkillSnapshotImportInput;
const mappings = new Map(
	[first, second].map((id, index) => [
		id,
		{
			versionId: randomUUID(),
			version: index + 2,
			contentHash: skillContentHash(toSkillContent(source)),
		},
	]),
);

it.each([
	['keep current', 'keep', false, latest, [first, second, null]],
	['put the selected new snapshot last', first, false, undefined, [second, first]],
	['copy the selected saved snapshot', first, true, latest, [null]],
	['reuse mappings on retry', 'keep', true, latest, []],
	['keep distinct identities with equal content', 'keep', false, sameContent, [first, second]],
] as const)('plans writes to %s', (_label, selected, reuse, current, identities) => {
	const prepared = prepareSkillSnapshotImport({
		...input,
		current: selected === 'keep' ? 'keep' : { originVersionId: selected },
	});
	const { chosen, writes } = planSkillSnapshotWrites(
		prepared,
		current,
		reuse ? mappings : new Map(),
	);
	expect(writes.map((write) => write.originVersionId)).toEqual(identities);
	expect(writes.map((write) => write.version)).toEqual(
		identities.map((_, i) => (current?.version.version ?? 0) + i + 1),
	);
	expect(chosen).toEqual(selected === 'keep' ? rowContent(current!) : toSkillContent(source));
	if (writes.length) expect(writes.at(-1)?.content).toEqual(chosen);
	const copy = writes.find((write) => write.originVersionId === null);
	if (copy)
		expect(copy.versionNote.system).toEqual({
			type: 'import-kept-current',
			previousVersion: reuse ? 2 : 7,
		});
});

it.each([
	{ snapshots: [{ ...input.snapshots[0], originVersionId: 'invalid' }] },
	{ expectedVersionId: 'invalid' },
	{ current: { originVersionId: 'invalid' } },
	{ current: { originVersionId: randomUUID() } },
	{ expectedVersionId: null, current: 'keep' },
	{
		snapshots: [
			input.snapshots[0],
			{ ...input.snapshots[0], originVersionId: first.toUpperCase() },
		],
	},
	...[' Padded ', ' ', ''].map((name) => ({
		snapshots: [{ ...input.snapshots[0], skill: { ...source, name } }],
	})),
	{ snapshots: [{ ...input.snapshots[0], skill: { ...source, instructions: ' ' } }] },
])('rejects invalid snapshot input: %j', (overrides) => {
	expect(() =>
		prepareSkillSnapshotImport({ ...input, ...overrides } as SkillSnapshotImportInput),
	).toThrow(UserError);
});
