import type { BooleanLicenseFeature, NumericLicenseFeature } from '@n8n/constants';

export type FeatureReturnType = Partial<
	{
		planName: string;
	} & { [K in NumericLicenseFeature]: number } & { [K in BooleanLicenseFeature]: boolean }
>;

export type LicenseRenewalErrorKind = 'network' | 'tls' | 'refused' | 'server';

export interface LicenseProvider {
	/** Returns whether a feature is included in the user's license plan. */
	isLicensed(feature: BooleanLicenseFeature): boolean;

	/** Returns the value of a feature in the user's license plan, typically a boolean or integer. */
	getValue<T extends keyof FeatureReturnType>(feature: T): FeatureReturnType[T];

	isEnterprisePlan(): boolean;

	/** Registers a handler that runs when the license certificate changes. Returns an unsubscribe function. */
	onCertRefresh?(refreshCallback: (cert: string) => void): () => void;

	/** Returns the license certificate expiry date, or `null` when unlicensed. */
	getExpiryDate?(): Date | null;

	/** Registers a handler that runs when a background license renewal fails. Returns an unsubscribe function. */
	onRenewalFailure?(onFailure: (kind: LicenseRenewalErrorKind | undefined) => void): () => void;
}
