import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

export const workflowConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'A workflow with this source ID already exists in the destination project and `conflictPolicy` is `fail`.',
};

export const workflowLineageConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description: 'Multiple workflows in the destination project have the same source ID.',
};

export const workflowIdConflictFieldDocs = {
	existingProjectId: {
		description: 'Project that owns the existing workflow, or `null` if unknown.',
	},
	isArchived: { description: 'Whether the existing workflow is archived.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const workflowIdConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'Another workflow on this instance uses the package ID. This includes archived workflows and workflows in other projects.',
};

export const workflowFolderConflictFieldDocs = {
	existingParentFolderId: {
		description: 'Current folder, or `null` for the project root.',
	},
	targetFolderId: {
		description: 'Destination folder, or `null` for the project root.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const workflowFolderConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		"The matching workflow is in a different folder. The import can't move it during an update.",
};

export const workflowArchiveForbiddenFieldDocs = {
	projectId: { description: 'Project that owns the matched workflow.' },
	transition: {
		description: "Action needed to match the workflow's archive status to the package.",
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const workflowArchiveForbiddenIssueOpenApi: ZodOpenAPIMetadata = {
	description: 'You need `workflow:delete` to archive or restore the matching workflow.',
};

export const workflowWriteForbiddenFieldDocs = {
	existingWorkflowId: { description: 'Existing workflow for an `update`.' },
	projectId: { description: 'Destination project for the workflow.' },
	action: {
		description:
			'Creating a workflow requires `workflow:create`. Updating it requires `workflow:update`.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const workflowWriteForbiddenIssueOpenApi: ZodOpenAPIMetadata = {
	description: "Your role in the destination project doesn't allow this workflow change.",
};

export const credentialUnresolvedFieldDocs = {
	reason: {
		description:
			'For `not_found`, `used-in-several-projects` means multiple projects need to create the same credential ID. If you can read all credentials, you can also see `not-on-instance` (ID missing), `access-required` (credential not shared with the project), or `incompatible-usage-scope` (not a project credential).',
	},
	targetId: {
		description:
			'Destination credential ID from a missing explicit mapping (`not_found`) or a match with the wrong type (`type_mismatch`).',
	},
	expectedType: {
		description: 'Credential type the workflow node requires.',
	},
	actualType: {
		description: 'Credential type on the destination.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const credentialUnresolvedIssueOpenApi: ZodOpenAPIMetadata = {
	description: 'No compatible credential was found in the destination project.',
};

export const credentialConflictFieldDocs = {
	kind: {
		description:
			'`differs` means the package would change the credential under `fail`. `divergent` means multiple package credentials would give the same destination credential different names or values under `overwrite`.',
	},
	targetId: { description: 'Destination credential ID.' },
	sourceIds: {
		description:
			'Package credential IDs that match the destination credential. For `differs`, only IDs that would change it appear here.',
	},
	name: { description: 'Name of the destination credential.' },
	usedBy: { description: 'Workflows and Agents that use these credentials.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const credentialConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'The credential conflict policy blocks this change. The response omits credential values.',
};

export const credentialUpdateForbiddenFieldDocs = {
	targetId: { description: 'Destination credential ID.' },
	sourceIds: { description: 'Package credential IDs that match this credential.' },
	name: { description: 'Name of the destination credential.' },
	usedBy: { description: 'Workflows and Agents that use these credentials.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const credentialUpdateForbiddenIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'`overwrite` and `fail` require `credential:update` to compare stored values, even if they match. Use `keep-existing` to reuse the credential without comparing values.',
};

export const projectConflictFieldDocs = {
	name: { description: 'Project name in the package.' },
	kind: {
		description:
			'`fail-policy` means the project already exists. The import returns HTTP 403 for personal projects, missing permissions, or a license that excludes team projects.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const projectConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description: 'A project with this ID already exists and `projectConflictPolicy` is `fail`.',
};

export const folderConflictFieldDocs = {
	existingParentFolderId: {
		description: 'Current parent of the matching folder.',
	},
	expectedParentFolderId: {
		description: 'Parent of the folder in the package.',
	},
	existingProjectId: {
		description: 'Project that already uses this folder ID.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const folderConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'The folder has a different parent (`parent-mismatch`), belongs to another project (`id-in-other-project`), or already exists under `folderConflictPolicy=fail` (`fail-policy`).',
};

export const workflowRemovalForbiddenFieldDocs = {
	projectId: { description: 'Project that contains the workflow.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const workflowRemovalForbiddenIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'You need `workflow:delete` to remove this workflow with `folderConflictPolicy=overwrite` or `deletedWorkflowIds`.',
};

export const workflowRemovalConflictFieldDocs = {
	workflowId: { description: 'Destination ID of the selected workflow.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const workflowRemovalConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		"`deletedWorkflowIds` includes a selected workflow's destination ID. This blocks the import even with `conflictPolicy=skip`.",
};

export const folderRemovalForbiddenFieldDocs = {
	projectId: { description: 'Project that contains the folder.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const folderRemovalForbiddenIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'`folderConflictPolicy=overwrite` would remove this empty folder. You need `folder:delete` in the destination project.',
};

export const folderWriteForbiddenFieldDocs = {
	projectId: { description: 'Destination project for the folder.' },
	action: {
		description:
			'Creating a folder requires `folder:create`. Moving or renaming it requires `folder:update`.',
	},
	usedBy: {
		description: 'Workflows to import into this folder or its subfolders.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const folderWriteForbiddenIssueOpenApi: ZodOpenAPIMetadata = {
	description: "Your role in the destination project doesn't allow this folder change.",
};

export const dataTableUnresolvedFieldDocs = {
	sourceId: {
		description:
			'Omitted when `module-disabled` or `permission-denied` applies to the entire import.',
	},
	existingProjectId: {
		description: 'Project that owns the table with the same ID.',
	},
	missingColumns: {
		description: 'Package columns missing from the destination table.',
	},
	typeMismatches: {
		description: 'Columns with different types in the package and destination.',
	},
	extraColumns: {
		description: 'Extra destination columns that block the import under `fail`.',
	},
	overwriteChanges: {
		description: 'Changes that `overwrite` would make to the destination table.',
	},
	missingScope: {
		description: 'Missing project permission.',
	},
	conflictingTableId: {
		description: 'Other table that uses or requests this name.',
	},
	currentName: {
		description: 'Current table name before the requested rename.',
	},
	column: {
		description: 'Another table uses this column ID. The import returns an error.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const dataTableSchemaOperationOpenApi: ZodOpenAPIMetadata = {
	description:
		'A change to a table under `overwrite`. A destructive change deletes all values in the affected column.',
};

export const dataTableUnresolvedIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		"The import can't use this data table. Check the table, its columns, your permissions, and whether data tables are enabled.",
};

export const tagUnresolvedFieldDocs = {
	sourceId: { description: 'Tag ID in the package. Omitted for `permission-denied`.' },
	name: {
		description: 'Tag name without leading or trailing spaces. Omitted for `permission-denied`.',
	},
	missingScope: {
		description: 'Missing global permission.',
	},
	existingTagId: {
		description:
			'ID of the existing tag that uses the requested name. Omitted if the conflict is between package tags.',
	},
	existingName: {
		description: 'Current name of the tag with the same ID.',
	},
	usedBy: {
		description: 'Items in the package that use this tag, excluding skipped items.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const tagUnresolvedIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'`rename-drift` means the same ID has a different name. `name-collision` means two tags use the same name. `invalid-name` and `invalid-id` identify invalid tag data. `permission-denied` means you need `tag:create` or `tag:update`.',
};

export const variableUnresolvedFieldDocs = {
	name: { description: 'Variable name missing from both the project and the instance.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const variableUnresolvedIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'`variableMissingMode=must-preexist` requires this variable in the destination project or at the global level.',
};

export const variableConflictFieldDocs = {
	name: { description: 'Name of the variable whose value differs.' },
	projectId: {
		description: 'Project that owns the variable. Omitted for global variables.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const variableConflictIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'Under `fail`, the package value differs from the existing value. Under `overwrite`, different projects would set the same variable to different values. The response omits the values.',
};

export const variableLimitExceededFieldDocs = {
	limit: { description: 'Maximum number of variables on this instance.' },
	remaining: {
		description:
			'Number of variables you can still create. The import stops if `requested` exceeds this number.',
	},
	requested: {
		description:
			'Number of new variables the import would create, counting each destination variable once.',
	},
	names: { description: 'Unique names of the new variables.' },
	usedBy: {
		description: 'Items in the package that use these variables.',
	},
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const variableLimitExceededIssueOpenApi: ZodOpenAPIMetadata = {
	description: 'Creating the missing variables would exceed the instance limit.',
};

export const missingNodeTypeFieldDocs = {
	nodeType: { description: 'Full node type name in the package.' },
	typeVersion: { description: 'Node type version in the package.' },
	usedBy: { description: 'Items in the package that use this node type and version.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const missingNodeTypeIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'This instance lacks a required node type or version. With `missingNodeTypeMode=fail`, each missing combination blocks the import.',
};

export const policyViolationFieldDocs = {
	sourceWorkflowId: { description: 'Workflow ID in the package.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const policyCheckFailedIssueOpenApi: ZodOpenAPIMetadata = {
	description: "The import returns an error if n8n can't check a policy.",
};

export const policyViolationIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'A policy blocks this workflow. The entire import stops because other workflows can refer to it.',
};

export const credentialPolicyViolationFieldDocs = {
	sourceId: { description: 'Credential ID in the package.' },
	targetId: {
		description: 'Destination credential ID for a blocked update. Omitted for a new credential.',
	},
	usedBy: { description: 'Items in the package that use this credential.' },
} as const satisfies Record<string, ZodOpenAPIMetadata>;

export const credentialPolicyViolationIssueOpenApi: ZodOpenAPIMetadata = {
	description:
		'A policy blocks creation or update of this credential. The import stops before saving changes.',
};
