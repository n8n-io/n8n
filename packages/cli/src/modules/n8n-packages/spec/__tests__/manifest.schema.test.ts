import { manifestEntrySchema, packageManifestSchema } from '../manifest.schema';

const validManifest = {
	packageFormatVersion: '1',
	sourceN8nVersion: '1.0.0',
	sourceId: 'instance-abc',
	workflows: [{ id: 'wf-abc', name: 'My workflow', target: 'workflows/my-workflow-abc' }],
};

describe('packageManifestSchema', () => {
	it.each([
		['projects/team/workflows/entry', true],
		['folders/parent/folders/child/workflows/entry', true],
		['agents/support', true],
		['projects/team/agents/support', true],
		['/workflows/entry', false],
		['C:/workflows/entry', false],
		['workflows\\entry', false],
		['workflows//entry', false],
		['./workflows/entry', false],
		['../workflows/entry', false],
		['workflows/./entry', false],
		['workflows/../entry', false],
		['workflows/entry/', false],
		['workflows/entry/.', false],
		['workflows/entry/..', false],
	])('validates target "%s": %s', (target, valid) => {
		const entry = { ...validManifest.workflows[0], target };
		expect(manifestEntrySchema.safeParse(entry).success).toBe(valid);
	});

	it.each(['__proto__', 'constructor', 'prototype'])('rejects the reserved entry id "%s"', (id) => {
		const entry = { ...validManifest.workflows[0], id };
		expect(manifestEntrySchema.safeParse(entry).success).toBe(false);
	});

	it('keeps the archive flag of a workflow entry and reads an entry without it as active', () => {
		const archived = { ...validManifest.workflows[0], isArchived: true };
		const older = { id: 'wf-def', name: 'Older package', target: 'workflows/older-def' };
		expect(
			packageManifestSchema.parse({ ...validManifest, workflows: [archived, older] }).workflows,
		).toEqual([archived, { ...older, isArchived: false }]);
	});

	it.each([
		{ section: 'workflows', label: 'workflow' },
		{ section: 'agents', label: 'Agent' },
		{ section: 'skills', label: 'skill', selectedSkillIds: ['same-id'] },
		{ section: 'folders', label: 'folder' },
		{ section: 'variables', label: 'variable' },
		{ section: 'tags', label: 'tag' },
	])('rejects duplicate ids in $section', ({ section, label, ...selection }) => {
		const manifest = {
			...validManifest,
			...selection,
			[section]: [
				{ id: 'same-id', name: 'First', target: `${section}/first` },
				{ id: 'same-id', name: 'Second', target: `projects/team/${section}/second` },
			],
		};

		expect(() => packageManifestSchema.parse(manifest)).toThrow(
			`Duplicate ${label} id in manifest: same-id`,
		);
	});

	it.each([
		{ section: 'dataTables', label: 'data table' },
		{ section: 'workflows', label: 'workflow' },
	])('rejects duplicate ids in requirements.$section', ({ section, label }) => {
		const usedBy = [{ kind: 'workflow', id: 'wf-abc' }];
		const manifest = {
			...validManifest,
			requirements: {
				[section]: [
					{ id: 'same-id', name: 'First', usedBy },
					{ id: 'same-id', name: 'Second', usedBy },
				],
			},
		};

		expect(() => packageManifestSchema.parse(manifest)).toThrow(`Duplicate ${label} id: same-id`);
	});
});

describe('Preference package compatibility', () => {
	const preferences = [
		{ id: '7dfb1649-a8b9-49bf-bbed-5a3c933584b2', name: 'Preference', target: 'preferences/rule' },
	];
	const skills = [{ id: 'skill-1', name: 'Skill', target: 'skills/skill-1' }];

	it('accepts Preferences, including an empty collection', () => {
		for (const entries of [preferences, []]) {
			expect(
				packageManifestSchema.safeParse({
					...validManifest,
					preferences: entries,
				}).success,
			).toBe(true);
		}
	});

	it('accepts Agent Skill dependencies, with or without Preferences', () => {
		const agents = [{ id: 'agent-1', name: 'Agent', target: 'agents/agent-1' }];
		for (const manifest of [
			{ ...validManifest, agents, skills },
			{ ...validManifest, preferences, agents, skills },
		]) {
			expect(packageManifestSchema.parse(manifest)).toEqual({
				...manifest,
				workflows: [{ ...validManifest.workflows[0], isArchived: false }],
			});
		}
	});

	it('accepts explicit Skill selections with or without Preferences', () => {
		for (const collections of [{ skills }, { preferences, skills }]) {
			expect(
				packageManifestSchema.safeParse({
					packageFormatVersion: '1',
					sourceId: validManifest.sourceId,
					sourceN8nVersion: validManifest.sourceN8nVersion,
					...collections,
					selectedSkillIds: ['skill-1'],
				}).success,
			).toBe(true);
		}
	});

	it.each([undefined, ['missing']])(
		'rejects a missing or invalid Skill selection: %s',
		(selectedSkillIds) => {
			expect(
				packageManifestSchema.safeParse({
					...validManifest,
					skills,
					selectedSkillIds,
				}).success,
			).toBe(false);
		},
	);

	it('accepts an empty Skill selection without importing bundled Skills', () => {
		expect(
			packageManifestSchema.parse({
				...validManifest,
				preferences,
				skills,
				selectedSkillIds: [],
			}).selectedSkillIds,
		).toEqual([]);
	});

	it('rejects unknown manifest fields', () => {
		expect(
			packageManifestSchema.safeParse({
				...validManifest,
				preferences,
				unknownEntities: [],
			}).success,
		).toBe(false);
	});

	it('rejects duplicate or invalid Preference identities', () => {
		for (const entries of [
			[...preferences, ...preferences],
			[{ ...preferences[0], id: 'invalid' }],
		]) {
			expect(
				packageManifestSchema.safeParse({
					...validManifest,
					preferences: entries,
				}).success,
			).toBe(false);
		}
	});
});
