import { z } from 'zod';

import {
	importPackageRequestFieldDocs,
	importPackageSelectionRequestFieldDocs,
} from './import-package-request.openapi';
import { publicApiUploadedFileSchema } from '../../schemas/public-api-uploaded-file.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const packageFileSchema = publicApiUploadedFileSchema.openapi(
	importPackageRequestFieldDocs.package,
);

/** Multipart text field names validated by {@link ImportPackageRequestDto}. */
export const IMPORT_PACKAGE_REQUEST_FORM_FIELDS = [
	'preferenceConflictPolicy',
	'deletedPreferenceIds',
	'skillIds',
	'deletedSkillIds',
	'projectId',
	'folderId',
	'credentialMatchingMode',
	'credentialMissingMode',
	'credentialConflictPolicy',
	'bindings',
	'conflictPolicy',
	'publishingPolicy',
	'idPolicy',
	'missingNodeTypeMode',
	'projectConflictPolicy',
	'folderConflictPolicy',
	'overwriteDeletionPolicy',
	'dataTableMatchingMode',
	'dataTableMissingMode',
	'dataTableSchemaConflictPolicy',
	'variableMissingMode',
	'variableConflictPolicy',
	'variableParentPolicy',
	'tagMissingMode',
	'tagConflictPolicy',
] as const;

/** Multipart text fields: empty / whitespace-only values become `undefined`. */
const optionalFormId = z
	.string()
	.optional()
	.transform((value) => {
		if (value === undefined) return undefined;
		const trimmed = value.trim();
		return trimmed.length > 0 ? trimmed : undefined;
	})
	.optional();

/**
 * Optional enum for multipart text fields. A blank ("" / whitespace-only) value —
 * how an omitted multipart field arrives — is coerced to `undefined` before the
 * enum runs, so it falls back to `defaultValue` instead of being rejected.
 */
const optionalEnum = <const T extends [string, ...string[]]>(values: T, defaultValue: T[number]) =>
	z.preprocess(
		(value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
		z.enum(values).prefault(defaultValue),
	);

/**
 * Like {@link optionalEnum} but without a default, so an omitted field arrives as `undefined`
 * and stays tellable from an explicit value — for fields only some requests may carry.
 */
const optionalEnumNoDefault = <const T extends [string, ...string[]]>(values: T) =>
	z.preprocess(
		(value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
		z.enum(values).optional(),
	);

const BINDINGS_ERROR_MESSAGE =
	'bindings must be a JSON object, e.g. {"credentials":{"<sourceId>":"<targetId>"}}';

const bindingMapSchema = z.record(z.string().min(1), z.string().min(1));
const bindingsObjectSchema = z.object({ credentials: bindingMapSchema }).partial().strict();

type BindingsInput = z.infer<typeof bindingsObjectSchema>;

const bindingsSchema = z
	.string()
	.optional()
	.transform((value, ctx): BindingsInput => {
		if (value === undefined || value.trim().length === 0) return {};

		let parsed: unknown;
		try {
			parsed = JSON.parse(value);
		} catch {
			ctx.addIssue({ code: 'custom', message: BINDINGS_ERROR_MESSAGE });
			return z.NEVER;
		}

		const result = bindingsObjectSchema.safeParse(parsed);
		if (!result.success) {
			for (const issue of result.error.issues) {
				ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
			}
			return z.NEVER;
		}

		return result.data;
	});

function preferenceIdArray() {
	return z
		.string()
		.optional()
		.transform((value, ctx) => {
			if (value === undefined || !value.trim()) return undefined;
			return parseIdArray(value, ctx, 'Preference IDs must be a JSON array of UUIDs.');
		})
		.pipe(z.array(z.guid()).max(ARRAY_MAX_LENGTH).optional());
}

export class ImportPackageRequestDto extends Z.class(
	{
		preferenceConflictPolicy: optionalEnumNoDefault(['fail', 'skip', 'replace']).openapi(
			importPackageRequestFieldDocs.preferenceConflictPolicy,
		),
		deletedPreferenceIds: preferenceIdArray().openapi(
			importPackageRequestFieldDocs.deletedPreferenceIds,
		),
		package: packageFileSchema,
		skillIds: optionalJsonStringIdArray('skillIds must be a JSON array of Skill IDs').openapi(
			importPackageRequestFieldDocs.skillIds,
		),
		deletedSkillIds: optionalJsonStringIdArray(
			'deletedSkillIds must be a JSON array of Skill IDs',
		).openapi(importPackageRequestFieldDocs.deletedSkillIds),
		projectId: optionalFormId.openapi(importPackageRequestFieldDocs.projectId),
		folderId: optionalFormId.openapi(importPackageRequestFieldDocs.folderId),
		credentialMatchingMode: optionalEnum(
			['id-only', 'name-and-type', 'type-only'],
			'id-only',
		).openapi(importPackageRequestFieldDocs.credentialMatchingMode),
		credentialMissingMode: optionalEnum(
			['must-preexist', 'create-stub', 'create-with-values'],
			'create-stub',
		).openapi(importPackageRequestFieldDocs.credentialMissingMode),
		credentialConflictPolicy: optionalEnum(
			['keep-existing', 'overwrite', 'fail'],
			'keep-existing',
		).openapi(importPackageRequestFieldDocs.credentialConflictPolicy),
		bindings: bindingsSchema.openapi(importPackageRequestFieldDocs.bindings),
		// Required (unlike every other mode/policy field here), matching the legacy handler, which
		// required it even though this schema alone would otherwise default it to `new-version`.
		conflictPolicy: z
			.enum(['new-version', 'fail', 'skip'])
			.openapi(importPackageRequestFieldDocs.conflictPolicy),
		publishingPolicy: optionalEnum(
			['preserve-published-state', 'match-source', 'publish-all', 'unpublish-all'],
			'preserve-published-state',
		).openapi(importPackageRequestFieldDocs.publishingPolicy),
		idPolicy: optionalEnum(['source'], 'source').openapi(importPackageRequestFieldDocs.idPolicy),
		missingNodeTypeMode: optionalEnum(['fail', 'import-anyway'], 'fail').openapi(
			importPackageRequestFieldDocs.missingNodeTypeMode,
		),
		projectConflictPolicy: optionalEnum(['merge', 'fail', 'overwrite'], 'merge').openapi(
			importPackageRequestFieldDocs.projectConflictPolicy,
		),
		folderConflictPolicy: optionalEnumNoDefault(['merge', 'fail', 'overwrite']).openapi(
			importPackageRequestFieldDocs.folderConflictPolicy,
		),
		overwriteDeletionPolicy: optionalEnum(['archive', 'hard-delete'], 'archive').openapi(
			importPackageRequestFieldDocs.overwriteDeletionPolicy,
		),
		dataTableMatchingMode: optionalEnum(['by-id'], 'by-id').openapi(
			importPackageRequestFieldDocs.dataTableMatchingMode,
		),
		dataTableMissingMode: optionalEnum(['create', 'must-preexist', 'do-nothing'], 'create').openapi(
			importPackageRequestFieldDocs.dataTableMissingMode,
		),
		dataTableSchemaConflictPolicy: optionalEnum(
			['keep-existing', 'fail', 'overwrite', 'overwrite-non-destructive'],
			'keep-existing',
		).openapi(importPackageRequestFieldDocs.dataTableSchemaConflictPolicy),
		variableMissingMode: optionalEnum(
			['do-nothing', 'must-preexist', 'create-stub', 'create-with-value'],
			'create-with-value',
		).openapi(importPackageRequestFieldDocs.variableMissingMode),
		variableConflictPolicy: optionalEnum(
			['keep-existing', 'overwrite', 'fail'],
			'keep-existing',
		).openapi(importPackageRequestFieldDocs.variableConflictPolicy),
		variableParentPolicy: optionalEnumNoDefault(['project', 'global']).openapi(
			importPackageRequestFieldDocs.variableParentPolicy,
		),
		tagMissingMode: optionalEnum(['create', 'do-nothing'], 'create').openapi(
			importPackageRequestFieldDocs.tagMissingMode,
		),
		tagConflictPolicy: optionalEnum(['skip', 'fail', 'rename'], 'skip').openapi(
			importPackageRequestFieldDocs.tagConflictPolicy,
		),
	},
	{ strict: true },
) {}

/** Multipart text field names validated by {@link ImportPackageSelectionRequestDto}. */
export const IMPORT_PACKAGE_SELECTION_REQUEST_FORM_FIELDS = [
	'preferenceConflictPolicy',
	'selectedPreferenceIds',
	'deletedPreferenceIds',
	'selectedSkillIds',
	'deletedSkillIds',
	'selectedProjectId',
	'selectedWorkflowIds',
	'deletedWorkflowIds',
	'conflictPolicy',
	'idPolicy',
	'overwriteDeletionPolicy',
] as const;

const SELECTED_WORKFLOW_IDS_ERROR_MESSAGE =
	'selectedWorkflowIds must be a JSON array of non-empty strings, e.g. ["id1","id2"]';
const DELETED_WORKFLOW_IDS_ERROR_MESSAGE =
	'deletedWorkflowIds must be a JSON array of non-empty strings, e.g. ["id1","id2"]';

const idArraySchema = z.array(z.string().trim().min(1)).max(ARRAY_MAX_LENGTH);

function parseIdArray(value: string, ctx: z.RefinementCtx, errorMessage: string): string[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		ctx.addIssue({ code: 'custom', message: errorMessage });
		return z.NEVER;
	}

	const result = idArraySchema.safeParse(parsed);
	if (!result.success) {
		ctx.addIssue({ code: 'custom', message: errorMessage });
		return z.NEVER;
	}

	return result.data;
}

/** Multipart fields carry arrays as JSON text. Reject a blank value, but accept `[]`. */
const requiredJsonStringIdArray = (errorMessage: string) =>
	z.string().transform((value, ctx): string[] => {
		if (value.trim().length === 0) {
			ctx.addIssue({ code: 'custom', message: errorMessage });
			return z.NEVER;
		}
		return parseIdArray(value, ctx, errorMessage);
	});

/** Treat blank or omitted fields as `undefined`. */
function optionalJsonStringIdArray(errorMessage: string) {
	return z
		.string()
		.optional()
		.transform((value, ctx): string[] | undefined => {
			if (value === undefined || value.trim().length === 0) return undefined;
			return parseIdArray(value, ctx, errorMessage);
		})
		.optional();
}

export class ImportPackageSelectionRequestDto extends Z.class(
	{
		preferenceConflictPolicy: optionalEnumNoDefault(['fail', 'skip', 'replace']).openapi(
			importPackageRequestFieldDocs.preferenceConflictPolicy,
		),
		deletedPreferenceIds: preferenceIdArray().openapi(
			importPackageRequestFieldDocs.deletedPreferenceIds,
		),
		package: packageFileSchema,
		selectedPreferenceIds: preferenceIdArray().openapi(
			importPackageSelectionRequestFieldDocs.selectedPreferenceIds,
		),
		selectedSkillIds: optionalJsonStringIdArray(
			'selectedSkillIds must be a JSON array of Skill IDs',
		).openapi(importPackageSelectionRequestFieldDocs.selectedSkillIds),
		deletedSkillIds: optionalJsonStringIdArray(
			'deletedSkillIds must be a JSON array of Skill IDs',
		).openapi(importPackageSelectionRequestFieldDocs.deletedSkillIds),
		selectedProjectId: z
			.string()
			.trim()
			.min(1)
			.openapi(importPackageSelectionRequestFieldDocs.selectedProjectId),
		selectedWorkflowIds: requiredJsonStringIdArray(SELECTED_WORKFLOW_IDS_ERROR_MESSAGE).openapi(
			importPackageSelectionRequestFieldDocs.selectedWorkflowIds,
		),
		deletedWorkflowIds: optionalJsonStringIdArray(DELETED_WORKFLOW_IDS_ERROR_MESSAGE).openapi(
			importPackageSelectionRequestFieldDocs.deletedWorkflowIds,
		),
		conflictPolicy: optionalEnum(['new-version', 'fail', 'skip'], 'new-version').openapi(
			importPackageSelectionRequestFieldDocs.conflictPolicy,
		),
		idPolicy: optionalEnum(['source'], 'source').openapi(
			importPackageSelectionRequestFieldDocs.idPolicy,
		),
		overwriteDeletionPolicy: optionalEnum(['archive', 'hard-delete'], 'archive').openapi(
			importPackageSelectionRequestFieldDocs.overwriteDeletionPolicy,
		),
	},
	{ strict: true },
) {}
