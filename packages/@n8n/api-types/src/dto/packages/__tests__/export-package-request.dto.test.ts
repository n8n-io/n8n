import { ExportPackageRequestDto } from '../export-package-request.dto';

describe('ExportPackageRequestDto', () => {
	describe.each(['workflowIds', 'agentIds', 'skillIds', 'folderIds', 'projectIds'] as const)(
		'%s',
		(field) => {
			it('accepts and trims up to 300 IDs', () => {
				const ids = Array.from({ length: 300 }, (_, index) => `id-${index}`);
				const parsed = ExportPackageRequestDto.parse({ [field]: ids.map((id) => ` ${id} `) });
				expect(parsed[field]).toEqual(ids);
			});

			it.each([
				{ name: 'empty array', ids: [] },
				{ name: 'empty ID', ids: [''] },
				{ name: 'whitespace ID', ids: ['   '] },
				{ name: 'non-string ID', ids: [123] },
				{ name: 'more than 300 IDs', ids: Array.from({ length: 301 }, (_, i) => `id-${i}`) },
			])('rejects $name', ({ ids }) => {
				expect(ExportPackageRequestDto.safeParse({ [field]: ids }).success).toBe(false);
			});
		},
	);

	it('applies the export defaults to a mixed selection', () => {
		const selection = { workflowIds: ['wf-1'], folderIds: ['fld-1'] };
		expect(ExportPackageRequestDto.parse(selection)).toEqual({
			...selection,
			includeVariableValues: true,
			includeTags: true,
			includeArchived: false,
			dependencyPolicy: 'fail',
			versionPolicy: 'latest',
			credentialExportPolicy: 'expression-values-only',
		});
	});

	it.each([
		{
			dependencyPolicy: 'reference-only',
			includeTags: true,
			includeVariableValues: false,
			versionPolicy: 'published-strict',
			credentialExportPolicy: 'no-values',
		},
		{
			dependencyPolicy: 'include-in-package',
			includeTags: false,
			includeVariableValues: true,
			versionPolicy: 'prefer-published',
			credentialExportPolicy: 'expressions-and-settings',
		},
		{
			dependencyPolicy: 'fail',
			includeTags: false,
			includeVariableValues: false,
			versionPolicy: 'ignore-unpublished',
			credentialExportPolicy: 'expression-values-only',
		},
	])('preserves explicit export options for $versionPolicy', (policies) => {
		const request = {
			projectIds: ['project-1'],
			...policies,
			includeArchived: true,
		};
		expect(ExportPackageRequestDto.parse(request)).toEqual(request);
	});

	it.each([
		{ dependencyPolicy: 'skip' },
		{ versionPolicy: 'published' },
		{ credentialExportPolicy: 'all-values' },
		{ includeVariableValues: 'false' },
		{ includeTags: 'false' },
		{ includeArchived: 'true' },
		{ unknown: true },
	])('rejects invalid options %o', (options) => {
		expect(ExportPackageRequestDto.safeParse({ workflowIds: ['wf-1'], ...options }).success).toBe(
			false,
		);
	});
});
