// Experiment cleanup (171_gateway_credits_adoption_nudges)
/** Why Gateway credits cannot be the backup of a user's own credential. */
export type GatewayCreditsBackupUnavailableReason =
	| 'unsupportedType'
	| 'customUrl'
	| 'customHeader'
	| 'region';

export interface GatewayCreditsBackupAvailability {
	/** `null` when the backup is available. */
	unavailableReason: GatewayCreditsBackupUnavailableReason | null;
}
