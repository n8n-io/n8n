import type { IDataObject, IWebhookFunctions } from 'n8n-workflow';

import { verifySignature as verifySignatureGeneric } from '../../utils/webhook-signature-verification';

/**
 * Verifies the handshake key that Formstack adds as `HandshakeKey` to each delivery.
 * Webhooks registered without a handshake key are accepted until the workflow is published again.
 */
export function verifyHandshakeKey(this: IWebhookFunctions): boolean {
	const handshakeKey = this.getWorkflowStaticData('node').webhookHandshakeKey;
	const body = this.getBodyData() as IDataObject | null | undefined;
	const received = body && typeof body === 'object' ? body.HandshakeKey : undefined;

	return verifySignatureGeneric({
		getExpectedSignature: () => (typeof handshakeKey === 'string' ? handshakeKey : null),
		getActualSignature: () => (typeof received === 'string' ? received : null),
		skipIfNoExpectedSignature: true,
	});
}
