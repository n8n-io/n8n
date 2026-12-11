import { shellQuote, type ReportFlags } from './apply-command';
import { promoteDependencyLines } from './missing-dependencies';
import { BaseCommand, EXIT_BLOCKED, EXIT_SOURCE_CHANGED, EXIT_SUCCESS } from '../../base-command';
import type { PromotePackageResult } from '../../client';

type RefusedResult = Extract<PromotePackageResult, { status: 'missing-dependencies' }>;

interface PromoteReport {
	promoted: string;
	previewChanged: string;
	confirmCommand: string;
}

export abstract class PromotionPromoteCommand extends BaseCommand {
	protected reportPromoteResult(
		result: PromotePackageResult,
		flags: ReportFlags,
		report: PromoteReport,
	): void {
		// `succeed()` ignores --jq, so JSON output for every status goes through `output()`.
		if (this.isJsonMode(flags)) {
			this.output(result, flags);
			this.exit(exitCodeFor(result));
			return;
		}

		if (result.status === 'preview-changed' || result.status === 'missing-dependencies') {
			if (!flags.quiet) {
				this.logToStderr(
					result.status === 'preview-changed'
						? report.previewChanged
						: refusedMessage(result, report.confirmCommand),
				);
			}
			this.exit(exitCodeFor(result));
			return;
		}

		const leftOut = promoteDependencyLines(result.missingDependencies, [], {
			descriptions: false,
		});
		// On stderr, so stdout holds only the success line.
		if (leftOut.length > 0 && !flags.quiet) {
			this.logToStderr(
				['The branch does not hold these dependencies:', '', ...leftOut, ''].join('\n'),
			);
		}
		this.succeed(
			`${report.promoted} to ${result.git.branchName} as commit ${result.git.commitSha}.`,
			flags,
			result,
		);
	}
}

function exitCodeFor(result: PromotePackageResult): number {
	if (result.status === 'preview-changed') return EXIT_SOURCE_CHANGED;
	return result.status === 'missing-dependencies' ? EXIT_BLOCKED : EXIT_SUCCESS;
}

function refusedMessage(result: RefusedResult, confirmCommand: string): string {
	return [
		'Promote needs a confirmation. Nothing was pushed.',
		'',
		...promoteDependencyLines(result.missingDependencies, result.dependencyWarnings),
		'',
		'To promote without the missing dependencies, run:',
		`  ${confirmCommand}`,
	].join('\n');
}

export function promoteConfirmCommand(
	command: string,
	flags: { message?: string; expectedPreviewRevision?: string },
): string {
	return (
		`n8n-cli promotion-environment ${command}` +
		(flags.message === undefined ? '' : ` -m ${shellQuote(flags.message)}`) +
		(flags.expectedPreviewRevision === undefined
			? ''
			: ` --expected-preview-revision=${shellQuote(flags.expectedPreviewRevision)}`) +
		' --confirm-missing-dependencies'
	);
}
