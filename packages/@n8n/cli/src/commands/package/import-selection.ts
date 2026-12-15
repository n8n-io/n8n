import type { ImportResultDto } from '@n8n/api-types';
import { Flags } from '@oclif/core';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { savedSkillResults, toPackagesError } from './package-error';
import { BaseCommand } from '../../base-command';

export default class PackageImportSelection extends BaseCommand {
	static override description =
		'Import a chosen subset of workflows and Skills from an n8n project package (.n8np)';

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
				'How to handle changed Preferences. Use replace to replace their content explicitly',
			options: ['fail', 'skip', 'replace'] as const,
			aliases: ['preference-conflict-policy'],
		})(),
		deletedPreferenceIds: Flags.string({
			description:
				'Destination Preference UUIDs to remove. Personal Preferences must belong to you',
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
		file: Flags.string({ description: 'Path to the .n8np project package file', required: true }),
		selectedProjectId: Flags.string({
			description: 'Source project ID the selection is scoped to',
			required: true,
			aliases: ['selected-project-id'],
		}),
		selectedWorkflowIds: Flags.string({
			description:
				'Source workflow IDs to import (comma-separated, or repeat the flag). Only these are imported',
			multiple: true,
			delimiter: ',',
			aliases: ['selected-workflow-ids'],
		}),
		deletedWorkflowIds: Flags.string({
			description:
				'Target workflow IDs to archive (comma-separated, or repeat the flag). Already absent or archived workflows are ignored.',
			multiple: true,
			delimiter: ',',
			aliases: ['deleted-workflow-ids'],
		}),
		conflictPolicy: Flags.option({
			description: 'What to do when a workflow already exists in the target project',
			options: ['new-version', 'fail', 'skip'] as const,
			default: 'new-version',
			aliases: ['conflict-policy'],
		})(),
		idPolicy: Flags.option({
			description:
				'IDs for newly created workflows. Only source is supported. New workflows use the package IDs. Matched workflows keep their destination IDs.',
			options: ['source'] as const,
			aliases: ['id-policy'],
		})(),
		overwriteDeletionPolicy: Flags.option({
			description:
				'How --deleted-workflow-ids removes each target workflow (default: archive). archive keeps it recoverable; hard-delete also drops the workflow and its execution history',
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
