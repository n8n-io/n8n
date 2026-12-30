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
import { confirmMissingDependenciesFlag } from './missing-dependencies';
import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentApplySelectionContinue extends PromotionApplyCommand {
	static override description =
		'Continue applying selected project changes\n\n' +
		'Resolve the reported issues. Repeat the same --workflow, --folder, and --credential flags. Use the environment ID, branch, and commit SHA from the blocked result.\n\n' +
		'Exit 3 means the source or preview changed. Exit 4 means issues or confirmations remain. In either case, n8n imports nothing.';

	static override examples = [
		'<%= config.bin %> promotion-environment apply-selection-continue proj-abc -w wf-1 --expected-environment-id=env-1 --expected-branch=main --expected-commit-sha=<full sha>',
		'<%= config.bin %> promotion-environment apply-selection-continue proj-abc -w wf-1 --expected-environment-id=env-1 --expected-branch=main --expected-commit-sha=<full sha> --confirm-missing-dependencies',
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
		...expectedSourceFlags({ required: true }),
		...expectedPreviewRevisionFlag('applySelection'),
		confirmDestructiveChanges: Flags.boolean({
			description:
				'Allow column removals and type changes. Both delete all values in the affected columns.',
			aliases: ['confirm-destructive-changes'],
		}),
		...confirmMissingDependenciesFlag('Apply'),
	};

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentApplySelectionContinue);
		const expectedSource = toExpectedSource(flags);
		// oclif enforces the required flags, so this only narrows the type.
		if (!expectedSource) this.error('Pass all three --expected-* flags');
		const selection = {
			workflowIds: flags.workflow,
			folderIds: flags.folder,
			credentialIds: flags.credential,
		};
		await this.execute(async () => {
			const result = await this.getClient(flags).continueApplyProjectSelection(
				args.projectId,
				selection,
				expectedSource,
				flags.confirmDestructiveChanges,
				flags.expectedPreviewRevision,
				flags.confirmMissingDependencies,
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
