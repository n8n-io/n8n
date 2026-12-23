import type { ProviderDefinition } from '../core/provider';
import { gmailProvider } from './gmail';
import { googleCalendarProvider } from './google-calendar';
import { googleSheetsProvider } from './google-sheets';
import { linearProvider } from './linear';
import { slackProvider } from './slack';

/**
 * The providers of this package, in the order of the manifest. Each one loads the code of its
 * services on the first use, so this list costs only the declarations.
 */
export const BUILT_IN_PROVIDERS: readonly ProviderDefinition[] = [
	// Google Sheets stays before Google Calendar: with no service selected, the first provider of
	// a shared host (`www.googleapis.com`, the sign-in hosts) answers it.
	// Before Gmail: a handler with no selected services gives a shared Google host to Sheets.
	googleSheetsProvider,
	googleCalendarProvider,
	gmailProvider,
	linearProvider,
	slackProvider,
];

/**
 * The built-in providers with these IDs, in the order of the manifest. All of them when `ids` is
 * undefined. An ID that no built-in provider has is an error, so a typo does not turn a provider
 * off without a word.
 */
export function builtInProviders(ids?: readonly string[]): ProviderDefinition[] {
	if (ids === undefined) return [...BUILT_IN_PROVIDERS];
	const known = new Set(BUILT_IN_PROVIDERS.map((provider) => provider.id));
	const unknown = ids.filter((id) => !known.has(id));
	if (unknown.length > 0) {
		throw new Error(
			`The AI Gym has no provider ${unknown.join(', ')}. The providers are ${[...known].join(', ') || 'none'}.`,
		);
	}
	return BUILT_IN_PROVIDERS.filter((provider) => ids.includes(provider.id));
}
