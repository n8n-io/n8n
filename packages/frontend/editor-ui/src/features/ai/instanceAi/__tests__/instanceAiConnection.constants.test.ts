import { searchProviderForCredentialType } from '../instanceAiConnection.constants';

describe('searchProviderForCredentialType', () => {
	it.each([
		['instanceAiBraveSearchApi', 'brave'],
		['braveSearchApi', 'brave'],
		['searXngApi', 'searxng'],
		['openAiApi', undefined],
		[undefined, undefined],
	])('maps %s to %s', (credentialType, provider) => {
		expect(searchProviderForCredentialType(credentialType)).toBe(provider);
	});
});
