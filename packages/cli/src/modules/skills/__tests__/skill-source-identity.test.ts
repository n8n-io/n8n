import {
	findBlockingSkillSource,
	skillSourceFolderKeyPrefix,
	skillSourceIdentityKey,
	skillSourcePathsOverlap,
} from '../sources/skill-source-client';

const repository = { type: 'github', host: 'github.com', owner: 'acme', repository: 'skills' };

describe('skill source identity', () => {
	it('keeps the existing identity for repository roots', async () => {
		expect(await skillSourceIdentityKey(repository)).toBe('github:github.com/acme/skills');
		expect(await skillSourceIdentityKey({ ...repository, path: '' })).toBe(
			await skillSourceIdentityKey(repository),
		);
	});

	it('normalizes repository names and preserves folder case', async () => {
		const lower = await skillSourceIdentityKey({ ...repository, path: 'skills/pdf' });
		expect(
			await skillSourceIdentityKey({
				...repository,
				owner: 'ACME',
				repository: 'SKILLS',
				path: 'skills/pdf',
			}),
		).toBe(lower);
		expect(await skillSourceIdentityKey({ ...repository, path: 'skills/PDF' })).not.toBe(lower);
		expect(await skillSourceIdentityKey({ ...repository, path: 'skills/docx' })).not.toBe(lower);
	});

	it('fits long folder identities in the existing column and groups them by repository', async () => {
		const identity = {
			...repository,
			owner: 'a'.repeat(100),
			repository: 'b'.repeat(100),
			path: 'long-folder/'.repeat(100),
		};
		const key = await skillSourceIdentityKey(identity);
		expect(key.length).toBeLessThanOrEqual(255);
		expect(key.startsWith(await skillSourceFolderKeyPrefix(identity))).toBe(true);
		expect(key.startsWith(await skillSourceFolderKeyPrefix(repository))).toBe(false);
	});

	it.each([
		['', '', true],
		['', 'skills/pdf', true],
		['skills/pdf', '', true],
		['skills/pdf', 'skills/pdf', true],
		['skills', 'skills/pdf', true],
		['skills/pdf', 'skills', true],
		['skills/pdf', 'skills/docx', false],
		['skills/pdf', 'skills/pdf-extra', false],
		['skills/pdf', 'skills/PDF', false],
	])('compares folder boundaries: %s and %s overlap: %s', (first, second, expected) => {
		expect(skillSourcePathsOverlap(first, second)).toBe(expected);
	});

	describe('findBlockingSkillSource', () => {
		it('returns undefined when overlapping candidates belong only to other projects', () => {
			expect(
				findBlockingSkillSource('skills', 'team-1', [
					{ id: 'src-other', projectId: 'team-2', path: 'skills/pdf' },
				]),
			).toBeUndefined();
		});

		it('prefers Global over the target project when both overlap', () => {
			const globalSource = { id: 'src-global', projectId: null, path: 'skills/pdf' };
			const projectSource = { id: 'src-project', projectId: 'team-1', path: 'skills' };

			expect(findBlockingSkillSource('skills', 'team-1', [projectSource, globalSource])).toEqual({
				source: globalSource,
				overlap: true,
			});
		});

		it('matches the target project when no Global source overlaps', () => {
			const projectSource = { id: 'src-project', projectId: 'team-1', path: 'skills/pdf' };
			const otherSource = { id: 'src-other', projectId: 'team-2', path: 'skills/docx' };

			expect(findBlockingSkillSource('skills', 'team-1', [otherSource, projectSource])).toEqual({
				source: projectSource,
				overlap: true,
			});
		});

		it('prefers an exact path match over an overlapping path in the same scope', () => {
			const exact = { id: 'src-exact', projectId: null, path: 'skills' };
			const child = { id: 'src-child', projectId: null, path: 'skills/docx' };

			expect(findBlockingSkillSource('skills', null, [child, exact])).toEqual({
				source: exact,
				overlap: false,
			});
		});

		it('breaks overlap ties deterministically by path and then id', () => {
			const laterPath = { id: 'src-1', projectId: null, path: 'skills/pdf' };
			const earlierPathHigherId = { id: 'src-3', projectId: null, path: 'skills/docx' };
			const earlierPathLowerId = { id: 'src-2', projectId: null, path: 'skills/docx' };

			expect(
				findBlockingSkillSource('', null, [laterPath, earlierPathHigherId, earlierPathLowerId]),
			).toEqual({ source: earlierPathLowerId, overlap: true });
		});
	});
});
