import { getOwnCredentialType, isSuggestibleChatModel } from './modelSuggestions';

describe('modelSuggestions', () => {
	it.each([
		['@n8n/n8n-nodes-langchain.lmChatOpenAi', true],
		['@n8n/n8n-nodes-langchain.lmChatAnthropic', true],
		['@n8n/n8n-nodes-langchain.lmChatMoonshot', false],
		['@n8n/n8n-nodes-langchain.lmChatAlibabaCloud', false],
		['@n8n/n8n-nodes-langchain.embeddingsOpenAi', false],
		['n8n-nodes-base.httpRequest', false],
	])('isSuggestibleChatModel(%s) is %s', (nodeType, expected) => {
		expect(isSuggestibleChatModel(nodeType)).toBe(expected);
	});

	it('returns the type of the first own credential', () => {
		expect(
			getOwnCredentialType({
				a: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
				openAiApi: { id: '1', name: 'My key' },
			}),
		).toBe('openAiApi');
		expect(
			getOwnCredentialType({ a: { id: null, name: '', __aiGatewayManaged: true } }),
		).toBeUndefined();
		expect(getOwnCredentialType(undefined)).toBeUndefined();
	});
});
