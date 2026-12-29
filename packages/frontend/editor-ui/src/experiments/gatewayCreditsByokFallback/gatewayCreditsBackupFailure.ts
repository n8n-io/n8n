import type { GatewayCreditsBackupFailureReason, IRunData, ITaskData } from 'n8n-workflow';
import type { BaseTextKey } from '@n8n/i18n';

type BackupFailure = { node: string; reason: GatewayCreditsBackupFailureReason };

export const FAILURE_REASON_TEXTS: Record<GatewayCreditsBackupFailureReason, BaseTextKey> = {
	unsupportedType: 'experiments.gatewayCreditsByokFallback.notUsed.reason.unsupportedType',
	customUrl: 'experiments.gatewayCreditsByokFallback.notUsed.reason.customUrl',
	customHeader: 'experiments.gatewayCreditsByokFallback.notUsed.reason.customHeader',
	region: 'experiments.gatewayCreditsByokFallback.notUsed.reason.region',
	noCredits: 'experiments.gatewayCreditsByokFallback.notUsed.reason.noCredits',
	planLimit: 'experiments.gatewayCreditsByokFallback.notUsed.reason.planLimit',
	unsupportedRequest: 'experiments.gatewayCreditsByokFallback.notUsed.reason.unsupportedRequest',
	requestFailed: 'experiments.gatewayCreditsByokFallback.notUsed.reason.requestFailed',
};

const failuresOf = (task: ITaskData): BackupFailure[] =>
	task.metadata?.gatewayCreditsFallback?.failures ?? [];

/**
 * The nodes for which the backup did not help in this run. Give `startedAt`, the start of this
 * execution, so that tasks of an earlier run that a partial run gets again do not count.
 */
export function getGatewayCreditsBackupFailures(
	runData: IRunData | undefined,
	startedAt = 0,
): BackupFailure[] {
	return Object.values(runData ?? {})
		.flat()
		.filter((task) => task.startTime >= startedAt)
		.flatMap(failuresOf);
}

/**
 * Why the backup did not help in one run of a node. The task of the root node has the failures
 * of its sub-nodes. Thus a sub-node, which has its own task, shows them only when it failed.
 */
export function getGatewayCreditsBackupFailureReason(
	runData: IRunData | null,
	nodeName: string,
	runIndex: number,
): GatewayCreditsBackupFailureReason | undefined {
	const task = runData?.[nodeName]?.[runIndex];
	if (!runData || !task) return undefined;

	const isThisNode = ({ node }: BackupFailure) => node === nodeName;
	const own = failuresOf(task).find(isThisNode);
	if (own) return own.reason;
	if (!task.error && !task.redactedError) return undefined;
	return getGatewayCreditsBackupFailures(runData).findLast(isThisNode)?.reason;
}
