import { compareFiles } from '../check';

describe('compareFiles', () => {
	it('should name the files that are out of date, missing or extra', () => {
		const committed = new Map([
			['properties.generated.ts', 'entry'],
			['tag.generated.ts', 'old tag'],
			['folder.generated.ts', 'folder'],
		]);
		const generated = new Map([
			['properties.generated.ts', 'entry'],
			['tag.generated.ts', 'new tag'],
			['workflow.generated.ts', 'workflow'],
		]);

		expect(compareFiles(committed, generated)).toEqual({
			outOfDate: ['tag.generated.ts'],
			missing: ['workflow.generated.ts'],
			extra: ['folder.generated.ts'],
		});
	});

	it('should name no files when the committed files are the generated files', () => {
		const files = new Map([['properties.generated.ts', 'entry']]);

		expect(compareFiles(files, new Map(files))).toEqual({ outOfDate: [], missing: [], extra: [] });
	});
});
