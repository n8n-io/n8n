import {
	ImportPackageSelectionRequestDto,
	IMPORT_PACKAGE_SELECTION_REQUEST_FORM_FIELDS,
} from '../import-package-request.dto';
import { withPackageFile } from './with-package-file';

describe('ImportPackageSelectionRequestDto', () => {
	const base = withPackageFile({
		selectedProjectId: 'P1',
		selectedWorkflowIds: '["WFA","WFB"]',
	});

	it.each([
		{ name: 'omitted', fields: {} },
		{
			name: 'blank',
			fields: {
				deletedWorkflowIds: '  ',
				conflictPolicy: '',
				idPolicy: '   ',
				overwriteDeletionPolicy: '',
			},
		},
	])('parses workflow IDs and uses defaults for $name fields', ({ fields }) => {
		expect(ImportPackageSelectionRequestDto.parse({ ...base, ...fields })).toEqual({
			...base,
			selectedWorkflowIds: ['WFA', 'WFB'],
			deletedWorkflowIds: undefined,
			conflictPolicy: 'new-version',
			idPolicy: 'source',
			overwriteDeletionPolicy: 'archive',
		});
	});

	// The length of the list limits the upload, so a request that sends each field needs all of them.
	it('lists every text field of the request', () => {
		const { package: _package, ...textFields } = ImportPackageSelectionRequestDto.schema.shape;
		expect([...IMPORT_PACKAGE_SELECTION_REQUEST_FORM_FIELDS].sort()).toEqual(
			Object.keys(textFields).sort(),
		);
	});

	it('accepts a deletion-only selection with explicit policies', () => {
		const fields = {
			...base,
			selectedWorkflowIds: '[]',
			deletedWorkflowIds: '["WFC"]',
			conflictPolicy: 'skip',
			idPolicy: 'source',
			overwriteDeletionPolicy: 'hard-delete',
		};
		expect(ImportPackageSelectionRequestDto.parse(fields)).toEqual({
			...fields,
			selectedWorkflowIds: [],
			deletedWorkflowIds: ['WFC'],
		});
	});

	it('rejects a missing package', () => {
		const { package: _package, ...rest } = base;
		expect(ImportPackageSelectionRequestDto.safeParse(rest).success).toBe(false);
	});

	it.each([
		{ field: 'allowUnresolvedCredentialIds', value: '["credential-1"]' },
		{ field: 'projectId', value: 'proj-1' },
		{ field: 'folderId', value: 'fld-1' },
		{ field: 'folderConflictPolicy', value: 'overwrite' },
		{ field: 'tagConflictPolicy', value: 'fail' },
		{ field: 'projectConflictPolicy', value: 'overwrite' },
		{ field: 'bindings', value: '{"credentials":{"a":"b"}}' },
		{ field: 'workflowConflictPolicy', value: 'new-version' },
		{ field: 'workflowIdPolicy', value: 'source' },
		{ field: 'agentIdPolicy', value: 'source' },
		{ field: 'workflowPublishingPolicy', value: 'publish-all' },
		{ field: 'agentPublishingPolicy', value: 'publish-all' },
		{ field: 'publishingPolicy', value: 'publish-all' },
	])('rejects $field in selection imports', ({ field, value }) => {
		const result = ImportPackageSelectionRequestDto.safeParse({ ...base, [field]: value });
		expect(result.error?.issues).toMatchObject([{ code: 'unrecognized_keys', keys: [field] }]);
	});

	it.each([
		{ selectedProjectId: undefined },
		{ selectedProjectId: '' },
		{ selectedProjectId: '   ' },
		{ selectedWorkflowIds: undefined },
		{ selectedWorkflowIds: '' },
		{ selectedWorkflowIds: '   ' },
		{ selectedWorkflowIds: 'not json' },
		{ selectedWorkflowIds: '{"a":"b"}' },
		{ selectedWorkflowIds: '["WFA",1]' },
		{ selectedWorkflowIds: '["WFA",""]' },
		{ selectedWorkflowIds: '["WFA","   "]' },
		{ deletedWorkflowIds: 'not json' },
		{ deletedWorkflowIds: '[1]' },
		{ deletedWorkflowIds: '["   "]' },
		{ conflictPolicy: 'overwrite' },
		{ idPolicy: 'reuse' },
		{ overwriteDeletionPolicy: 'purge' },
	])('rejects invalid selection fields %j', (fields) => {
		expect(ImportPackageSelectionRequestDto.safeParse({ ...base, ...fields }).success).toBe(false);
	});

	it('validates Preference UUID arrays and replacement for selection imports', () => {
		const id = '7dfb1649-a8b9-49bf-bbed-5a3c933584b2';
		const fields = {
			...base,
			selectedWorkflowIds: '[]',
			selectedPreferenceIds: JSON.stringify([id]),
			deletedPreferenceIds: '[]',
			preferenceConflictPolicy: 'replace',
		};
		expect(ImportPackageSelectionRequestDto.parse(fields)).toMatchObject({
			selectedPreferenceIds: [id],
			deletedPreferenceIds: [],
			preferenceConflictPolicy: 'replace',
		});
		expect(
			ImportPackageSelectionRequestDto.safeParse({
				...fields,
				selectedPreferenceIds: '["invalid"]',
			}).success,
		).toBe(false);
	});
});
