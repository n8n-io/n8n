import type { GatewayCreditsBackupFailureReason, IRunData } from 'n8n-workflow';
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
		.flatMap((task) => task.metadata?.gatewayCreditsFallback?.failures ?? []);
}
