import type { ClaimMapping } from '../../trusted-source-config';

/**
 * A config document as a row stored it before the sub-identity settings existed: every other
 * field is present, so the type still catches a fixture that loses one.
 */
export type StoredBeforeSubIdentity<T extends { identity: { claimMapping: ClaimMapping } }> = Omit<
	T,
	'identity'
> & {
	identity: Omit<T['identity'], 'claimMapping' | 'missingSubIdentity'> & {
		claimMapping: Omit<ClaimMapping, 'subIdentity'>;
	};
};
