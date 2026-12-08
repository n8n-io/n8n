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
		"Apply a chosen set of a project's workflow, folder and credential changes from its Apply branch. The project's name, icon, description and telemetry tags always come from the branch, so a call without --workflow, --folder and --credential applies only the project. Selected IDs on the branch are imported, and a selected workflow that this project owns but the branch does not hold is removed. A selected credential that this project owns gets its name, description and expression values from the branch. Its secrets and settings stay. A selected credential that this instance does not have blocks the Apply. Unselected content stays unchanged. A selected workflow moves within the project to match the branch, together with the folders that hold it, and those folders take the name on the branch. A selected workflow, or a folder that the branch holds in this project, that the branch and this instance hold in different projects is refused before any write. Pass the three --expected-environment-id, --expected-branch and --expected-commit-sha flags to apply only the reviewed commit, and --expected-preview-revision to apply only when this instance still matches the reviewed preview. Exits 3 when the reviewed source or preview no longer matches and 4 when bindings must be set up first or missing dependencies need a confirmation; nothing is imported in either case. On exit 4, the output lists the missing dependencies of the workflows by group, but only when the Apply has missing dependencies and you do not pass --quiet. Uses the project's Apply environment, otherwise the instance Apply environment.";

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
			description: 'Workflow ID to apply (repeat for more than one)',
			multiple: true,
		}),
		folder: Flags.string({
			description: 'Folder ID to apply (repeat for more than one)',
			multiple: true,
		}),
		credential: Flags.string({
			description: 'Credential ID to apply (repeat for more than one)',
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
