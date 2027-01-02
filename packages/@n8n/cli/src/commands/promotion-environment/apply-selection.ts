import { Args, Flags } from '@oclif/core';

import {
	PromotionApplyCommand,
	selectionContinueCommand,
	selectionPreviewCommand,
} from './apply-command';
import {
	expectedPreviewRevisionFlag,
	expectedSourceFlags,
	toExpectedSource,
} from './expected-source';
import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentApplySelection extends PromotionApplyCommand {
	static override description =
		'Apply selected workflows, folders, and credentials from Git\n\n' +
		'Project details always update. Selecting a workflow missing from the branch removes it from the project. Selected folders and workflows include their parent folders. Selected credentials must already exist. Their secrets and settings stay unchanged.\n\n' +
		'Use --expected-environment-id, --expected-branch, and --expected-commit-sha together to apply only the reviewed commit. Add --expected-preview-revision to check for local changes.\n\n' +
		'Exit 3 means the source or preview changed. Exit 4 means the import is blocked. Resolve the issues and run apply-selection-continue.';

	static override examples = [
		'<%= config.bin %> promotion-environment apply-selection proj-abc -w wf-1 -w wf-2',
		'<%= config.bin %> promotion-environment apply-selection proj-abc --folder folder-1',
		'<%= config.bin %> promotion-environment apply-selection proj-abc --credential cred-1',
		'<%= config.bin %> promotion-environment apply-selection proj-abc',
		'<%= config.bin %> promotion-environment apply-selection proj-abc -w wf-1 --expected-environment-id=env-1 --expected-branch=main --expected-commit-sha=<full sha>',
	];

	static override args = { projectId: Args.string({ description: 'Project ID', required: true }) };

	static override flags = {
		...BaseCommand.baseFlags,
		workflow: Flags.string({
			char: 'w',
			description: 'Workflow ID to apply (repeat to select more)',
			multiple: true,
		}),
		folder: Flags.string({
			description: 'Folder ID to apply (repeat to select more)',
			multiple: true,
		}),
		credential: Flags.string({
			description: 'Credential ID to apply (repeat to select more)',
			multiple: true,
		}),
		...expectedSourceFlags({ required: false }),
		...expectedPreviewRevisionFlag('applySelection'),
	};

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentApplySelection);
		const selection = {
			workflowIds: flags.workflow,
			folderIds: flags.folder,
			credentialIds: flags.credential,
		};
		await this.execute(async () => {
			const result = await this.getClient(flags).applyProjectSelection(
				args.projectId,
				selection,
				toExpectedSource(flags),
				flags.expectedPreviewRevision,
			);
			this.reportApplyResult(
				result,
				flags,
				selectionContinueCommand(args.projectId, selection),
				selectionPreviewCommand(args.projectId),
			);
		});
	}
}
