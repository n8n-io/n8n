import { z } from 'zod';

import { importBlockingIssueSchema } from './import-blocking-issue.schema';
import { importedSkillSummarySchema, skillImportCountsSchema } from './skill-import.schema';
import { Z } from '../../zod-class';

const importPackageSummarySchema = z.object({
	sourceN8nVersion: z.string(),
	sourceId: z.string(),
});

const publishingBlockedReasons = [
	'stub-credential',
	'incomplete-credential',
	'missing-node-type',
	'channel-setup-required',
] as const;

const publishingOutcomeSchema = z.object({
	state: z.enum(['published', 'unpublished', 'unchanged', 'blocked', 'failed']).meta({
		description:
			"`blocked` means no version is active. `unchanged` with `skippedPublishReason` means a previous version is still active. `failed` means n8n tried to publish or unpublish but couldn't.",
	}),
	error: z.string().optional().meta({
		description: 'Why n8n failed to publish or unpublish.',
	}),
	blockedReason: z.enum(publishingBlockedReasons).optional().meta({
		description: "Why n8n couldn't publish the imported version when no version was active.",
	}),
	skippedPublishReason: z.enum(publishingBlockedReasons).optional().meta({
		description: 'Why n8n kept the previous version active.',
	}),
});

const importedWorkflowSummarySchema = z.object({
	sourceWorkflowId: z.string().meta({ description: 'Workflow ID in the package.' }),
	localId: z.string().meta({
		description: 'Destination workflow ID. New workflows use the package ID.',
	}),
	name: z.string(),
	projectId: z.string(),
	parentFolderId: z.string().nullable(),
	activeVersionId: z.string().nullable().meta({
		description: 'Published workflow version after import, or `null` if unpublished.',
	}),
	isArchived: z.boolean().meta({
		description:
			"`new-version` uses the package's archive status. Skipped workflows keep their status.",
	}),
	publishing: publishingOutcomeSchema.meta({
		description: 'Publication result for this workflow.',
	}),
	status: z.enum(['created', 'updated', 'skipped']).meta({
		description: 'Import result for this workflow.',
	}),
});

const importedAgentChannelSchema = z.discriminatedUnion('status', [
	z
		.object({
			type: z.string().meta({ description: 'Channel type, for example `slack`.' }),
			status: z.literal('reused').meta({
				description: 'The Agent kept its existing channel connection.',
			}),
		})
		.meta({ id: 'ImportedAgentReusedChannel' }),
	z
		.object({
			type: z.string().meta({ description: 'Channel type, for example `slack`.' }),
			status: z.literal('setup-required').meta({
				description: 'Set up the imported channel before publishing the Agent.',
			}),
			reason: z.enum(['new-channel', 'destination-draft']).meta({
				description:
					'`new-channel` means the Agent had no connection. `destination-draft` means the existing channel still needs setup.',
			}),
			setupUrl: z.string().meta({
				description: 'Link to the Agent where you can set up the channel.',
			}),
		})
		.meta({ id: 'ImportedAgentSetupRequiredChannel' }),
]);

export type ImportedAgentChannel = z.infer<typeof importedAgentChannelSchema>;

const importedAgentSummarySchema = z.object({
	skillRefs: z
		.array(
			z.object({
				type: z.literal('skill'),
				id: z.string(),
				versionId: z.guid().optional(),
			}),
		)
		.optional(),
	sourceAgentId: z.string().meta({ description: 'Agent ID in the package.' }),
	localId: z.string().meta({
		description: 'Destination Agent ID. New Agents use the package ID.',
	}),
	name: z.string(),
	projectId: z.string(),
	activeVersionId: z.string().nullable().meta({
		description: 'Published Agent version after import, or `null` if unpublished.',
	}),
	status: z.enum(['created', 'updated', 'skipped']),
	publishing: publishingOutcomeSchema.meta({
		description: 'Publication result. A failure leaves the imported Agent in place.',
	}),
	channels: z.array(importedAgentChannelSchema).meta({
		description:
			"Channel results for this Agent. Package credentials can't connect channels. Empty for skipped Agents.",
	}),
});

const removedWorkflowSummarySchema = z.object({
	workflowId: z.string().meta({ description: 'ID of the removed workflow.' }),
	name: z.string(),
	projectId: z.string().meta({ description: 'Project that contained the workflow.' }),
	parentFolderId: z.string().nullable().meta({
		description: 'Previous folder, or `null` for the project root.',
	}),
	deletion: z.enum(['archived', 'deleted']).meta({
		description:
			"Actual result. If n8n can't delete a workflow immediately, `hard-delete` can return `archived`.",
	}),
});

const removedFolderSummarySchema = z.object({
	folderId: z.string(),
	name: z.string(),
	projectId: z.string(),
	parentFolderId: z.string().nullable().meta({
		description: 'Parent folder, or `null` for the project root.',
	}),
});

const importedFolderSummarySchema = z.object({
	sourceFolderId: z.string().meta({ description: 'Folder ID in the package.' }),
	localId: z.string().meta({
		description: 'Destination folder ID. Matches `sourceFolderId`.',
	}),
	name: z.string(),
	parentFolderId: z.string().nullable().meta({
		description: 'Destination parent folder, or `null` for the project root.',
	}),
	status: z.enum(['created', 'skipped']).meta({
		description: 'Import result for this folder.',
	}),
});

const importedProjectSummarySchema = z.object({
	sourceProjectId: z.string().meta({ description: 'Project ID in the package.' }),
	localId: z.string().meta({
		description: 'Destination project ID. Matches `sourceProjectId`.',
	}),
	name: z.string().meta({
		description: 'Project name after import. `merge` keeps the existing name.',
	}),
	status: z.enum(['created', 'updated', 'skipped']).meta({
		description:
			"`skipped` means the project details didn't change. n8n still imported the contents.",
	}),
});

const importCredentialSummarySchema = z
	.object({
		matched: z.array(z.string()).meta({
			description: 'Package IDs of matching credentials that stayed unchanged.',
		}),
		stubbed: z.array(z.string()).meta({
			description: 'Package IDs of credentials created without values.',
		}),
		seeded: z.array(z.string()).meta({
			description: 'Package IDs of credentials created with all source values.',
		}),
		incomplete: z.array(z.string()).meta({
			description:
				'Package IDs of new credentials that may lack values. Complete them before publishing workflows or Agents that use them.',
		}),
		updated: z.array(z.string()).meta({
			description:
				'Package IDs of credentials updated under `overwrite`. Excludes unchanged matches.',
		}),
	})
	.meta({
		description:
			'Credential results by package ID. See `bindings.credentials` for destination IDs.',
	});

const importDataTableSummarySchema = z.object({
	matched: z.number().int().nonnegative(),
	created: z.number().int().nonnegative(),
	updated: z.number().int().nonnegative(),
});

const importVariableSummarySchema = z
	.object({
		matched: z.array(z.string()).meta({
			description: 'Existing variables that kept their values.',
		}),
		missing: z.array(z.string()).meta({
			description:
				'Variables still missing after import. With `do-nothing`, the import can succeed without them.',
		}),
		created: z.array(z.string()).meta({
			description: 'Variables created with values from the package.',
		}),
		stubbed: z.array(z.string()).meta({
			description: 'Variables created with empty values.',
		}),
		updated: z.array(z.string()).meta({
			description: 'Variables whose values the import replaced.',
		}),
	})
	.meta({
		description:
			'Variable names by result. The same name can have different results in different projects. The response omits values.',
	});

const importTagSummarySchema = z
	.object({
		matched: z.array(z.string()).meta({
			description: 'Tags with matching IDs and names.',
		}),
		created: z.array(z.string()).meta({
			description: 'Names of new tags.',
		}),
		renamed: z.array(z.string()).meta({
			description: 'New names of existing tags.',
		}),
		reconciled: z.array(z.string()).meta({
			description: 'Tags that kept their names and assignments but took the package IDs.',
		}),
		skipped: z.array(z.string()).meta({
			description: 'Tags the import skipped because they were missing or conflicted.',
		}),
	})
	.meta({
		description: 'Tag names by import result.',
	});

const serializedBindingsSchema = z
	.object({
		agents: z.record(z.string(), z.string()).meta({
			description: 'Package Agent IDs mapped to destination IDs, including skipped Agents.',
		}),
		workflows: z.record(z.string(), z.string()),
		credentials: z.record(z.string(), z.string()).meta({
			description: 'Package credential IDs mapped to existing or new destination credentials.',
		}),
	})
	.meta({
		description: 'Package IDs mapped to destination IDs by type.',
	});

export const importResultSchema = z.object({
	package: importPackageSummarySchema,
	skills: z.array(importedSkillSummarySchema).optional(),
	agents: z.array(importedAgentSummarySchema),
	preferences: z
		.array(
			z.discriminatedUnion('scope', [
				z
					.object({
						id: z.guid(),
						scope: z.literal('project'),
						projectId: z.string().min(1),
						status: z.enum(['created', 'updated', 'deleted', 'skipped']),
					})
					.meta({ id: 'ImportedProjectPreference' }),
				z
					.object({
						id: z.guid(),
						scope: z.enum(['instance', 'user']),
						status: z.enum(['created', 'updated', 'deleted', 'skipped']),
					})
					.meta({ id: 'ImportedInstanceOrUserPreference' }),
			]),
		)
		.optional(),
	counts: z.object({
		preferences: z
			.object({
				created: z.number(),
				updated: z.number(),
				removed: z.number(),
				skipped: z.number(),
			})
			.optional(),
		skills: skillImportCountsSchema.optional(),
		agents: z.object({
			created: z.number().int().nonnegative(),
			updated: z.number().int().nonnegative(),
			skipped: z.number().int().nonnegative(),
		}),
	}),
	workflows: z.array(importedWorkflowSummarySchema),
	removedWorkflows: z.array(removedWorkflowSummarySchema).meta({
		description: 'Workflows removed from the destination.',
	}),
	removedFolders: z.array(removedFolderSummarySchema).meta({
		description: 'Empty folders removed under `folderConflictPolicy=overwrite`.',
	}),
	folders: z.array(importedFolderSummarySchema).meta({
		description: 'Folders the import created or skipped.',
	}),
	projects: z.array(importedProjectSummarySchema).meta({
		description: 'Project results. Empty for packages without projects.',
	}),
	bindings: serializedBindingsSchema,
	credentials: importCredentialSummarySchema,
	dataTables: importDataTableSummarySchema,
	variables: importVariableSummarySchema,
	tags: importTagSummarySchema,
});

export class ImportResultDto extends Z.class(importResultSchema.shape) {}

/** Completed Preference and Skill changes remain saved when an import fails. */
export class ImportBlockedErrorDto extends Z.class({
	message: z.string(),
	issues: z.array(importBlockingIssueSchema).optional(),
	preferences: importResultSchema.shape.preferences,
	skills: z.array(importedSkillSummarySchema).optional(),
	counts: importResultSchema.shape.counts.pick({ preferences: true, skills: true }).optional(),
}) {}
