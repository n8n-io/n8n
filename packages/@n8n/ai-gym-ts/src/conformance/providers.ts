import { GOOGLE_SHEETS_ALLOWED } from '../providers/google-sheets/conformance-allowed';
import { GOOGLE_SHEETS_CASES } from '../providers/google-sheets/conformance';
import { LINEAR_ALLOWED } from '../providers/linear/conformance-allowed';
import { LINEAR_CASES } from '../providers/linear/conformance';
import { SLACK_ALLOWED } from '../providers/slack/conformance-allowed';
import { SLACK_CASES } from '../providers/slack/conformance';
import type { ProviderConformance } from './conformance';

/** The conformance cases of each provider, by the name of its folder in `src/providers`. */
export const PROVIDER_CONFORMANCE: Readonly<Record<string, ProviderConformance>> = {
	slack: { services: ['slack'], cases: SLACK_CASES, allowed: SLACK_ALLOWED },
	linear: { services: ['linear'], cases: LINEAR_CASES, allowed: LINEAR_ALLOWED },
	'google-sheets': {
		services: ['google', 'google-sheets'],
		cases: GOOGLE_SHEETS_CASES,
		allowed: GOOGLE_SHEETS_ALLOWED,
	},
};
