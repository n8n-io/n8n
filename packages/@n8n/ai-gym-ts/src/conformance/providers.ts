import { LINEAR_ALLOWED } from '../providers/linear/conformance-allowed';
import { LINEAR_CASES } from '../providers/linear/conformance';
import type { ProviderConformance } from './conformance';

/**
 * The conformance cases of each built-in provider, by the name of its folder in `src/providers`.
 * `scripts/record-golden.mjs` records a golden file for each entry.
 */
export const PROVIDER_CONFORMANCE: Readonly<Record<string, ProviderConformance>> = {
	linear: { services: ['linear'], cases: LINEAR_CASES, allowed: LINEAR_ALLOWED },
};
