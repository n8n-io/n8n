import type { IDataObject, IWebhookFunctions } from 'n8n-workflow';

import { verifySignature as verifySignatureGeneric } from '../../utils/webhook-signature-verification';

/**
 * Verifies the handshake key that Formstack adds as `HandshakeKey` to each delivery.
 */
export function verifyHandshakeKey(this: IWebhookFunctions): boolean {
	const handshakeKey = this.getWorkflowStaticData('node').webhookHandshakeKey;
	const received = (this.getBodyData() as IDataObject).HandshakeKey;

	return verifySignatureGeneric({
		getExpectedSignature: () => (typeof handshakeKey === 'string' ? handshakeKey : null),
		getActualSignature: () => (typeof received === 'string' ? received : null),
	});
}
