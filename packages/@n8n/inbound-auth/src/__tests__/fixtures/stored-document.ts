import type { ClaimMapping } from '../../trusted-source-config';

/**
 * A config document as a row stored it before the sub-identity settings and the provisioning of
 * service accounts existed: every other field is present, so the type still catches a fixture that
 * loses one.
 */
export type StoredBeforeSubIdentity<
	T extends { identity: { claimMapping: ClaimMapping; provision: object } },
> = Omit<T, 'identity'> & {
	identity: Omit<T['identity'], 'claimMapping' | 'missingSubIdentity' | 'provision'> & {
		claimMapping: Omit<ClaimMapping, 'subIdentity'>;
		provision: Omit<T['identity']['provision'], 'service'>;
	};
};
