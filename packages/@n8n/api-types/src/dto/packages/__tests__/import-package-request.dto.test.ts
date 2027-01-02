import { randomUUID } from 'node:crypto';
import {
	ImportPackageRequestDto,
	IMPORT_PACKAGE_REQUEST_FORM_FIELDS,
} from '../import-package-request.dto';
import { withPackageFile } from './with-package-file';

describe('ImportPackageRequestDto', () => {
	const defaults = {
		credentialMatchingMode: 'id-only',
		credentialMissingMode: 'create-stub',
		credentialConflictPolicy: 'keep-existing',
		publishingPolicy: 'preserve-published-state',
		idPolicy: 'source',
		missingNodeTypeMode: 'fail',
		projectConflictPolicy: 'merge',
		overwriteDeletionPolicy: 'archive',
		dataTableMatchingMode: 'by-id',
		dataTableMissingMode: 'create',
		dataTableSchemaConflictPolicy: 'keep-existing',
		variableMissingMode: 'create-with-value',
		variableConflictPolicy: 'keep-existing',
		tagMissingMode: 'create',
		tagConflictPolicy: 'skip',
	};
	const request = withPackageFile({ conflictPolicy: 'fail' });

	it.each([
		{ name: 'omitted', fields: {} },
		{ name: 'explicit default', fields: defaults },
		{
			name: 'blank',
			fields: {
				...Object.fromEntries(Object.keys(defaults).map((field) => [field, ''])),
				credentialMatchingMode: '   ',
				projectId: '',
				folderId: '   ',
				folderConflictPolicy: '',
				variableParentPolicy: ' ',
				skillParentPolicy: ' ',
			},
		},
	])('uses import defaults for $name fields', ({ fields }) => {
		expect(ImportPackageRequestDto.parse({ ...request, ...fields })).toEqual({
			...request,
			...defaults,
			bindings: {},
		});
	});

	// The length of the list limits the upload, so a request that sends each field needs all of them.
	it('lists every text field of the request', () => {
		const { package: _package, ...textFields } = ImportPackageRequestDto.schema.shape;
		expect([...IMPORT_PACKAGE_REQUEST_FORM_FIELDS].sort()).toEqual(Object.keys(textFields).sort());
	});

	it('trims project and folder IDs', () => {
		expect(
			ImportPackageRequestDto.parse({ ...request, projectId: '  proj-1  ', folderId: ' fld-1 ' }),
		).toMatchObject({ projectId: 'proj-1', folderId: 'fld-1' });
	});

	it('rejects a request missing the package file', () => {
		expect(
			ImportPackageRequestDto.safeParse({
				projectId: 'proj-1',
				conflictPolicy: 'skip',
			}).success,
		).toBe(false);
	});

	it.each([
		['workflowConflictPolicy', 'skip'],
		['workflowIdPolicy', 'source'],
		['agentIdPolicy', 'source'],
		['workflowPublishingPolicy', 'publish-all'],
		['agentPublishingPolicy', 'publish-all'],
	])('rejects the old %s field', (field, value) => {
		expect(
			ImportPackageRequestDto.safeParse(
				withPackageFile({
					projectId: 'proj-1',
					conflictPolicy: 'skip',
					[field]: value,
				}),
			).success,
		).toBe(false);
	});

	it('rejects the promotion-only allowUnresolvedCredentialIds field', () => {
		const result = ImportPackageRequestDto.safeParse(
			withPackageFile({
				conflictPolicy: 'skip',
				allowUnresolvedCredentialIds: '["credential-1"]',
			}),
		);

		expect(result.success).toBe(false);
		expect(result.error?.issues).toEqual([
			expect.objectContaining({
				code: 'unrecognized_keys',
				keys: ['allowUnresolvedCredentialIds'],
			}),
		]);
	});

	it('requires conflictPolicy (no default)', () => {
		expect(ImportPackageRequestDto.safeParse(withPackageFile({})).success).toBe(false);
	});

	it('parses credential bindings from a JSON form field', () => {
		const result = ImportPackageRequestDto.parse({
			...request,
			bindings: '{"credentials":{"source-cred":"target-cred"}}',
		});
		expect(result.bindings).toEqual({ credentials: { 'source-cred': 'target-cred' } });
	});

	it.each([
		{ name: 'invalid JSON', bindings: 'not json' },
		{ name: 'array JSON', bindings: '[]' },
		{ name: 'non-object credentials map', bindings: '{"credentials":"nope"}' },
		{ name: 'non-string target id', bindings: '{"credentials":{"source":1}}' },
		{ name: 'empty source id', bindings: '{"credentials":{"":"target"}}' },
		{ name: 'empty target id', bindings: '{"credentials":{"source":""}}' },
		{ name: 'an unsupported workflows key', bindings: '{"workflows":{"source":"target"}}' },
		{ name: 'an unsupported agents key', bindings: '{"agents":{"source":"target"}}' },
		{
			name: 'a mix of known and unknown keys',
			bindings: '{"credentials":{"source":"target"},"nope":{"a":"b"}}',
		},
	])('rejects bindings with $name', ({ bindings }) => {
		expect(ImportPackageRequestDto.safeParse({ ...request, bindings }).success).toBe(false);
	});

	it('names the offending key when bindings use an unknown entity type', () => {
		const result = ImportPackageRequestDto.safeParse({
			...request,
			bindings: '{"credential":{"source":"target"}}',
		});
		expect(result.error?.issues[0].message).toContain('"credential"');
	});

	it.each([
		{ projectId: 1 },
		{ folderId: false },
		{ conflictPolicy: 'overwrite' },
		{ conflictPolicy: '' },
	])('rejects invalid routing or conflict options %o', (fields) => {
		expect(ImportPackageRequestDto.safeParse({ ...request, ...fields }).success).toBe(false);
	});

	it.each([
		{ field: 'credentialMatchingMode', values: ['name-and-type', 'type-only'] },
		{ field: 'credentialMissingMode', values: ['must-preexist', 'create-with-values'] },
		{ field: 'credentialConflictPolicy', values: ['overwrite', 'fail'] },
		{ field: 'publishingPolicy', values: ['match-source', 'publish-all', 'unpublish-all'] },
		{ field: 'idPolicy', values: ['source'] },
		{ field: 'missingNodeTypeMode', values: ['import-anyway'] },
		{ field: 'projectConflictPolicy', values: ['fail', 'overwrite'] },
		{ field: 'folderConflictPolicy', values: ['merge', 'fail', 'overwrite'] },
		{ field: 'overwriteDeletionPolicy', values: ['hard-delete'] },
		{ field: 'dataTableMatchingMode', values: ['by-id'] },
		{ field: 'dataTableMissingMode', values: ['must-preexist', 'do-nothing'] },
		{
			field: 'dataTableSchemaConflictPolicy',
			values: ['fail', 'overwrite', 'overwrite-non-destructive'],
		},
		{ field: 'variableMissingMode', values: ['do-nothing', 'must-preexist', 'create-stub'] },
		{ field: 'variableConflictPolicy', values: ['overwrite', 'fail'] },
		{ field: 'variableParentPolicy', values: ['project', 'global'] },
		{ field: 'skillParentPolicy', values: ['project', 'global'] },
		{ field: 'tagMissingMode', values: ['do-nothing'] },
		{ field: 'tagConflictPolicy', values: ['fail', 'rename'] },
	] as const)('validates explicit $field values', ({ field, values }) => {
		for (const value of values) {
			expect(ImportPackageRequestDto.parse({ ...request, [field]: value })[field]).toBe(value);
		}
		expect(ImportPackageRequestDto.safeParse({ ...request, [field]: 'unknown' }).success).toBe(
			false,
		);
	});
});

it('accepts a removal selection across more than six full Preference scopes', () => {
	const ids = Array.from({ length: 350 }, () => randomUUID());
	const parsed = ImportPackageRequestDto.parse(
		withPackageFile({
			conflictPolicy: 'fail',
			deletedPreferenceIds: JSON.stringify(ids),
		}),
	);
	expect(parsed.deletedPreferenceIds).toEqual(ids);
});

it('still requires UUIDs in a large Preference removal selection', () => {
	const ids = [...Array.from({ length: 350 }, () => randomUUID()), 'invalid'];
	expect(
		ImportPackageRequestDto.safeParse(
			withPackageFile({
				conflictPolicy: 'fail',
				deletedPreferenceIds: JSON.stringify(ids),
			}),
		).success,
	).toBe(false);
});

describe('Skill selection', () => {
	it('parses explicit IDs and preserves empty selection', () => {
		expect(
			ImportPackageRequestDto.parse(
				withPackageFile({
					conflictPolicy: 'new-version',
					skillIds: '[]',
					deletedSkillIds: '["one"]',
				}),
			),
		).toMatchObject({ skillIds: [], deletedSkillIds: ['one'] });
	});
	it.each(['one', '{}', '[42]'])('rejects malformed IDs: %s', (skillIds) => {
		expect(
			ImportPackageRequestDto.safeParse(
				withPackageFile({ conflictPolicy: 'new-version', skillIds }),
			).success,
		).toBe(false);
	});
});
