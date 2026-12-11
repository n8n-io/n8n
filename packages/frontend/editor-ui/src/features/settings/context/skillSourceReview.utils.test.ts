import { groupByFolder, resolveBlockedDuplicate } from './skillSourceReview.utils';

const at = (...locations: string[]) => locations.map((location) => ({ location }));

describe('groupByFolder', () => {
	it('puts skills with the same parent folder in one group, in the order of the source', () => {
		const groups = groupByFolder(at('skills/pdf', 'tools/lint', 'skills/docx'));

		expect(groups).toEqual([
			{ folder: 'skills', skills: at('skills/pdf', 'skills/docx') },
			{ folder: 'tools', skills: at('tools/lint') },
		]);
	});

	it('groups a skill at the root and a top-level skill folder under the root', () => {
		expect(groupByFolder(at('/', 'pdf'))).toEqual([{ folder: '/', skills: at('/', 'pdf') }]);
	});

	it('keeps nested folders apart', () => {
		expect(groupByFolder(at('a/b/one', 'a/two'))).toEqual([
			{ folder: 'a/b', skills: at('a/b/one') },
			{ folder: 'a', skills: at('a/two') },
		]);
	});

	it('gives no group for no skills', () => {
		expect(groupByFolder([])).toEqual([]);
	});
});

describe('resolveBlockedDuplicate', () => {
	const childSource = {
		id: 'src-child',
		label: 'n8n-io/skills / skills/n8n-workflow-lifecycle-official',
		ref: 'main',
		path: 'skills/n8n-workflow-lifecycle-official',
	};

	it('uses existingSource from the server even when knownSources is empty', () => {
		expect(
			resolveBlockedDuplicate(
				{
					kind: 'blocked',
					where: 'global',
					sourceId: childSource.id,
					overlap: true,
					existingSource: {
						label: childSource.label,
						ref: childSource.ref,
						path: childSource.path,
					},
				},
				{ path: 'skills' },
				[],
			),
		).toEqual({
			overlap: true,
			existingLine: 'n8n-io/skills / skills/n8n-workflow-lifecycle-official · main',
		});
	});

	it('detects an overlap from knownSources when the server omits overlap metadata', () => {
		expect(
			resolveBlockedDuplicate(
				{ kind: 'blocked', where: 'global', sourceId: childSource.id },
				{ path: '' },
				[childSource],
			),
		).toEqual({
			overlap: true,
			existingLine: 'n8n-io/skills / skills/n8n-workflow-lifecycle-official · main',
		});
	});

	it('treats an identical path as an exact duplicate rather than an overlap', () => {
		expect(
			resolveBlockedDuplicate(
				{ kind: 'blocked', where: 'global', sourceId: childSource.id },
				{ path: childSource.path },
				[childSource],
			),
		).toEqual({
			overlap: false,
			existingLine: 'n8n-io/skills / skills/n8n-workflow-lifecycle-official · main',
		});
	});

	it('keeps overlap true with no existingLine when the blocking source is not accessible', () => {
		expect(
			resolveBlockedDuplicate(
				{ kind: 'blocked', where: 'global', sourceId: null, overlap: true },
				{ path: 'skills' },
				[childSource],
			),
		).toEqual({
			overlap: true,
			existingLine: null,
		});
	});

	it('returns null existingLine when a matched known source has no label', () => {
		expect(
			resolveBlockedDuplicate(
				{ kind: 'blocked', where: 'scope', sourceId: 'src-partial' },
				{ path: 'skills' },
				[{ id: 'src-partial', label: '', ref: null, path: 'skills/child' }],
			),
		).toEqual({
			overlap: true,
			existingLine: null,
		});
	});

	it('reports no overlap when sourceId is not known and overlap is unset', () => {
		expect(
			resolveBlockedDuplicate(
				{ kind: 'blocked', where: 'scope', sourceId: 'missing' },
				{ path: '' },
				[childSource],
			),
		).toEqual({
			overlap: false,
			existingLine: null,
		});
	});
});
