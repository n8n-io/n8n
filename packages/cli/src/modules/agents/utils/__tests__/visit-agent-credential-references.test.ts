import { findChangedCredentialReferences } from '../visit-agent-credential-references';

describe('findChangedCredentialReferences', () => {
	const modelNode = {
		nodeType: 'n8n-nodes-eurouter.eUrouterChatModel',
		nodeTypeVersion: 1,
		nodeParameters: { model: 'mistral-small' },
	};
	const stored = { model: 'eurouter/mistral-small', credential: 'cred-1', modelNode };

	it('leaves out the credential of an unchanged model node', () => {
		expect(findChangedCredentialReferences(structuredClone(stored), stored)).toEqual(new Set());
	});

	it('reports a new credential of the agent', () => {
		expect(findChangedCredentialReferences({ ...stored, credential: 'cred-2' }, stored)).toEqual(
			new Set(['cred-2']),
		);
	});

	it.each([
		['its parameters', { ...modelNode, nodeParameters: { model: 'mistral-large' } }],
		['its type', { ...modelNode, nodeType: 'n8n-nodes-other.otherChatModel' }],
		['its removal', undefined],
	])('reports the same credential when the model node changes %s', (_, nextModelNode) => {
		expect(
			findChangedCredentialReferences({ ...stored, modelNode: nextModelNode }, stored),
		).toEqual(new Set(['cred-1']));
	});

	it('reports the credential when a model node is added', () => {
		const { modelNode: _, ...withoutNode } = stored;

		expect(findChangedCredentialReferences(stored, withoutNode)).toEqual(new Set(['cred-1']));
	});
});
