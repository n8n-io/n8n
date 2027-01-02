import type { ImportResultDto } from '@n8n/api-types';
import { Flags } from '@oclif/core';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { savedSkillResults, toPackagesError } from './package-error';
import { BaseCommand } from '../../base-command';

export default class PackageImport extends BaseCommand {
	static override description =
		'Import an n8n package (.n8np)\n\n' +
		'Check the publication results for Agents and workflows. A failed publication leaves the imported version in place.';

	static override examples = [
		'<%= config.bin %> package import --file=export.n8np',
		'<%= config.bin %> package import --file=export.n8np --project-id=<id> --conflict-policy=skip',
		'<%= config.bin %> package import --file=export.n8np --conflict-policy=fail --credential-missing-mode=must-preexist',
		'<%= config.bin %> package import --file=export.n8np --project-id=<id> --credential-conflict-policy=overwrite',
		'<%= config.bin %> package import --file=export.n8np --conflict-policy=fail --bindings=\'{"credentials":{"<sourceId>":"<targetId>"}}\'',
	];

	static override flags = {
		...BaseCommand.baseFlags,
		preferenceConflictPolicy: Flags.option({
			description:
				'If a Preference differs, fail stops the import (default), skip keeps the existing content, and replace updates it.',
			options: ['fail', 'skip', 'replace'] as const,
			aliases: ['preference-conflict-policy'],
		})(),
		deletedPreferenceIds: Flags.string({
			description: 'Destination Preference IDs to delete. Personal Preferences must belong to you.',
			multiple: true,
			delimiter: ',',
			aliases: ['deleted-preference-ids'],
		}),

		skillId: Flags.string({
			description:
				'Skill ID to import directly. Repeat for more. Imported Agents can add other Skills.',
			multiple: true,
			aliases: ['skill-id'],
		}),
		deleteSkillId: Flags.string({
			description: 'Destination Skill ID to delete. Repeat to delete more Skills.',
			multiple: true,
			aliases: ['delete-skill-id'],
		}),
		file: Flags.string({ description: 'Path to the .n8np package', required: true }),
		projectId: Flags.string({
			char: 'p',
			description: 'Destination project ID (defaults to your personal project)',
			aliases: ['project-id', 'project'],
		}),
		folderId: Flags.string({
			description: 'Destination folder ID (defaults to the project root)',
			aliases: ['folder-id', 'folder'],
		}),
		conflictPolicy: Flags.option({
			description:
				'For existing Agents, workflows, and Skills, new-version saves the imported version. It also archives or restores Agents and workflows to match the package. Use skip to keep the current version or fail to stop on conflict. A synced destination Skill always blocks import.',
			options: ['new-version', 'fail', 'skip'] as const,
			default: 'new-version',
			aliases: ['conflict-policy'],
		})(),
		publishingPolicy: Flags.option({
			description:
				'By default, keep new items unpublished. Republish active items only if the package includes the active source version. ' +
				'With match-source, publish that version if included. If omitted, keep the current status. If the source has no published version, unpublish the matching item. ' +
				'Use publish-all to publish all imports. Use unpublish-all to unpublish updates and keep new items unpublished. Skipped items keep their status. Archived items stay unpublished.',
			options: [
				'preserve-published-state',
				'match-source',
				'publish-all',
				'unpublish-all',
			] as const,
			aliases: ['publishing-policy'],
		})(),
		idPolicy: Flags.option({
			description: 'New Agents and workflows use package IDs. Existing ones keep their IDs.',
			options: ['source'] as const,
			aliases: ['id-policy'],
		})(),
		missingNodeTypeMode: Flags.option({
			description:
				'If a node type or version is missing, fail stops the import (default). Use import-anyway to save affected workflows and Agents without publishing them.',
			options: ['fail', 'import-anyway'] as const,
			aliases: ['missing-node-type-mode'],
		})(),
		projectConflictPolicy: Flags.option({
			description:
				'For existing projects, merge keeps project details (default), overwrite updates them, and fail stops the import. Overwrite also removes missing workflows unless you set --folder-conflict-policy=merge.',
			options: ['merge', 'fail', 'overwrite'] as const,
			aliases: ['project-conflict-policy'],
		})(),
		folderConflictPolicy: Flags.option({
			description:
				'Reuse existing folders (merge), stop on a match (fail), or also remove workflows missing from the package (overwrite). Defaults to --project-conflict-policy or merge for workflow packages. Overwrite requires --project-conflict-policy=overwrite.',
			options: ['merge', 'fail', 'overwrite'] as const,
			aliases: ['folder-conflict-policy'],
		})(),
		overwriteDeletionPolicy: Flags.option({
			description:
				'With --folder-conflict-policy=overwrite, archive removed workflows (default) or use hard-delete to permanently delete them and their execution history.',
			options: ['archive', 'hard-delete'] as const,
			aliases: ['overwrite-deletion-policy'],
		})(),
		credentialMatchingMode: Flags.option({
			description: 'Match credentials by ID (default), exact name and type, or type alone',
			options: ['id-only', 'name-and-type', 'type-only'] as const,
			aliases: ['credential-matching-mode'],
		})(),
		credentialMissingMode: Flags.option({
			description:
				'Create an empty credential (default), use available package values, or require an existing credential. Creation requires credential:create. Before publishing, complete credentials in credentials.stubbed and credentials.incomplete.',
			options: ['must-preexist', 'create-stub', 'create-with-values'] as const,
			aliases: ['credential-missing-mode'],
		})(),
		credentialConflictPolicy: Flags.option({
			description:
				'Keep existing credentials (default), overwrite names, descriptions, and expressions, or fail if they differ. Overwrite can clear descriptions but preserves secrets and OAuth connections. Both overwrite and fail require permission to update credentials to compare values.',
			options: ['keep-existing', 'overwrite', 'fail'] as const,
			aliases: ['credential-conflict-policy'],
		})(),
		dataTableMatchingMode: Flags.option({
			description: 'Match data tables by ID in the destination project',
			options: ['by-id'] as const,
			aliases: ['data-table-matching-mode'],
		})(),
		dataTableMissingMode: Flags.option({
			description:
				'Create an empty table with the package columns (default), skip missing tables, or require existing tables. The import never copies rows.',
			options: ['create', 'must-preexist', 'do-nothing'] as const,
			aliases: ['data-table-missing-mode'],
		})(),
		dataTableSchemaConflictPolicy: Flags.option({
			description:
				'By default, require matching column names and types but allow extra columns. Use fail to reject any difference. Overwrite deletes values in removed or retyped columns for all workflows using the table. Use overwrite-non-destructive to reject those changes.',
			options: ['keep-existing', 'fail', 'overwrite', 'overwrite-non-destructive'] as const,
			aliases: ['data-table-schema-conflict-policy'],
		})(),
		variableMissingMode: Flags.option({
			description:
				'Use the package value or an empty string (default). Alternatively, create an empty variable, report missing names, or require existing variables.',
			options: ['do-nothing', 'must-preexist', 'create-stub', 'create-with-value'] as const,
			aliases: ['variable-missing-mode'],
		})(),
		variableConflictPolicy: Flags.option({
			description:
				'Keep existing values (default), overwrite them, or fail if they differ. Overwriting a global variable affects every project that uses it.',
			options: ['keep-existing', 'overwrite', 'fail'] as const,
			aliases: ['variable-conflict-policy'],
		})(),
		variableParentPolicy: Flags.option({
			description:
				'Create variables in the destination project (default) or globally. Omit for project packages.',
			options: ['project', 'global'] as const,
			aliases: ['variable-parent-policy'],
		})(),
		skillParentPolicy: Flags.option({
			description:
				'Import Skills into the destination project (default) or the instance. Omit for project packages.',
			options: ['project', 'global'] as const,
			aliases: ['skill-parent-policy'],
		})(),
		tagMissingMode: Flags.option({
			description: 'Create missing tags with their package IDs and names (default) or skip them',
			options: ['create', 'do-nothing'] as const,
			aliases: ['tag-missing-mode'],
		})(),
		tagConflictPolicy: Flags.option({
			description:
				'Skip conflicting tags (default), fail the import, or use rename to match package names and IDs. If the ID and name match different tags, rename stops the import.',
			options: ['skip', 'fail', 'rename'] as const,
			aliases: ['tag-conflict-policy'],
		})(),
		bindings: Flags.string({
			description:
				'Map package credential IDs to destination IDs before automatic matching. For example, {"credentials":{"sourceId":"destinationId"}}',
		}),
	};

	async run(): Promise<void> {
		const { flags } = await this.parse(PackageImport);

		if (!fs.existsSync(flags.file)) {
			this.error(`File not found: ${flags.file}`);
		}

		await this.execute(async () => {
			const buffer = fs.readFileSync(flags.file);
			const client = this.getClient(flags);
			let result: ImportResultDto;
			try {
				result = await client.importPackage(
					{ buffer, filename: path.basename(flags.file) },
					{
						projectId: flags.projectId,
						...(flags.skillId ? { skillIds: flags.skillId } : {}),
						...(flags.deleteSkillId ? { deletedSkillIds: flags.deleteSkillId } : {}),
						folderId: flags.folderId,
						conflictPolicy: flags.conflictPolicy,
						preferenceConflictPolicy: flags.preferenceConflictPolicy,
						deletedPreferenceIds: flags.deletedPreferenceIds,
						publishingPolicy: flags.publishingPolicy,
						idPolicy: flags.idPolicy,
						missingNodeTypeMode: flags.missingNodeTypeMode,
						projectConflictPolicy: flags.projectConflictPolicy,
						folderConflictPolicy: flags.folderConflictPolicy,
						overwriteDeletionPolicy: flags.overwriteDeletionPolicy,
						credentialMatchingMode: flags.credentialMatchingMode,
						credentialMissingMode: flags.credentialMissingMode,
						credentialConflictPolicy: flags.credentialConflictPolicy,
						dataTableMatchingMode: flags.dataTableMatchingMode,
						dataTableMissingMode: flags.dataTableMissingMode,
						dataTableSchemaConflictPolicy: flags.dataTableSchemaConflictPolicy,
						variableMissingMode: flags.variableMissingMode,
						variableConflictPolicy: flags.variableConflictPolicy,
						variableParentPolicy: flags.variableParentPolicy,
						skillParentPolicy: flags.skillParentPolicy,
						tagMissingMode: flags.tagMissingMode,
						tagConflictPolicy: flags.tagConflictPolicy,
						bindings: flags.bindings,
					},
				);
			} catch (error) {
				const saved = savedSkillResults(error);
				if (saved && this.isJsonMode(flags)) this.output(saved, flags);
				throw toPackagesError(error);
			}
			this.output(result, flags);
		});
	}
}
