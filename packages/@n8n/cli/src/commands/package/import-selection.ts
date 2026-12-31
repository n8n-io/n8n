import type { ImportResultDto } from '@n8n/api-types';
import { Flags } from '@oclif/core';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { savedSkillResults, toPackagesError } from './package-error';
import { BaseCommand } from '../../base-command';

export default class PackageImportSelection extends BaseCommand {
	static override description =
		'Import selected workflows, Skills, and Preferences from a project package\n\n' +
		"Use the project ID from the package. n8n creates the project if it's missing. With new-version, selected workflows keep the archive status from the package. Use package import for packages with Agents.";

	static override examples = [
		'<%= config.bin %> package import-selection --file=export.n8np --selected-project-id=<id> --selected-workflow-ids=<id1>,<id2>',
		'<%= config.bin %> package import-selection --file=export.n8np --selected-project-id=<id> --selected-workflow-ids=<id1> --deleted-workflow-ids=<id3>',
		'<%= config.bin %> package import-selection --file=export.n8np --selected-project-id=<id> --selected-workflow-ids=<id1> --conflict-policy=skip',
	];

	static override flags = {
		...BaseCommand.baseFlags,
		selectedPreferenceIds: Flags.string({
			description: 'Preference UUIDs to import',
			multiple: true,
			delimiter: ',',
			aliases: ['selected-preference-ids'],
		}),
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

		selectedSkillIds: Flags.string({
			description: 'Source Skill IDs to import',
			multiple: true,
			delimiter: ',',
			aliases: ['selected-skill-ids'],
		}),
		deletedSkillIds: Flags.string({
			description: 'Destination Skill IDs to remove',
			multiple: true,
			delimiter: ',',
			aliases: ['deleted-skill-ids'],
		}),
		file: Flags.string({ description: 'Path to the .n8np project package', required: true }),
		selectedProjectId: Flags.string({
			description: 'Project ID in the package',
			required: true,
			aliases: ['selected-project-id'],
		}),
		selectedWorkflowIds: Flags.string({
			description:
				'Workflow IDs to import from this project. Separate IDs with commas or repeat the flag.',
			multiple: true,
			delimiter: ',',
			aliases: ['selected-workflow-ids'],
		}),
		deletedWorkflowIds: Flags.string({
			description:
				"Destination workflow IDs to remove. Separate IDs with commas or repeat the flag. Including a selected workflow's destination ID stops the entire import, even with skip.",
			multiple: true,
			delimiter: ',',
			aliases: ['deleted-workflow-ids'],
		}),
		conflictPolicy: Flags.option({
			description:
				'For existing workflows and Skills, new-version saves the imported version, skip keeps the current version, and fail stops the import on conflict.',
			options: ['new-version', 'fail', 'skip'] as const,
			default: 'new-version',
			aliases: ['conflict-policy'],
		})(),
		idPolicy: Flags.option({
			description: 'New workflows use package IDs. Existing workflows keep their IDs.',
			options: ['source'] as const,
			aliases: ['id-policy'],
		})(),
		overwriteDeletionPolicy: Flags.option({
			description:
				'Archive removed workflows (default) or use hard-delete to permanently delete them and their execution history.',
			options: ['archive', 'hard-delete'] as const,
			aliases: ['overwrite-deletion-policy'],
		})(),
	};

	async run(): Promise<void> {
		const { flags } = await this.parse(PackageImportSelection);

		if (!fs.existsSync(flags.file)) {
			this.error(`File not found: ${flags.file}`);
		}

		await this.execute(async () => {
			const buffer = fs.readFileSync(flags.file);
			const client = this.getClient(flags);
			let result: ImportResultDto;
			try {
				result = await client.importPackageSelection(
					{ buffer, filename: path.basename(flags.file) },
					{
						selectedProjectId: flags.selectedProjectId,
						selectedWorkflowIds: flags.selectedWorkflowIds ?? [],
						selectedPreferenceIds: flags.selectedPreferenceIds,
						selectedSkillIds: flags.selectedSkillIds,
						deletedSkillIds: flags.deletedSkillIds,
						deletedWorkflowIds: flags.deletedWorkflowIds,
						conflictPolicy: flags.conflictPolicy,
						preferenceConflictPolicy: flags.preferenceConflictPolicy,
						deletedPreferenceIds: flags.deletedPreferenceIds,
						idPolicy: flags.idPolicy,
						overwriteDeletionPolicy: flags.overwriteDeletionPolicy,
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
