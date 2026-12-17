import type { IDataObject, IWebhookFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { verifyHandshakeKey } from '../FormstackTriggerHelpers';

describe('FormstackTriggerHelpers', () => {
	describe('verifyHandshakeKey', () => {
		const handshakeKey = 'a'.repeat(64);
		const context = mockDeep<IWebhookFunctions>();

		const verify = (staticData: IDataObject, body: IDataObject) => {
			context.getWorkflowStaticData.mockReturnValue(staticData);
			context.getBodyData.mockReturnValue(body);
			return verifyHandshakeKey.call(context);
		};

		it('should return false when no handshake key is stored', () => {
			expect(verify({}, { FormID: '123', HandshakeKey: handshakeKey })).toBe(false);
		});

		it('should return true when the handshake key matches', () => {
			expect(verify({ webhookHandshakeKey: handshakeKey }, { HandshakeKey: handshakeKey })).toBe(
				true,
			);
		});

		it('should return false when the handshake key does not match', () => {
			expect(verify({ webhookHandshakeKey: handshakeKey }, { HandshakeKey: 'b'.repeat(64) })).toBe(
				false,
			);
		});

		it('should return false when the handshake key is missing from the body', () => {
			expect(verify({ webhookHandshakeKey: handshakeKey }, { FormID: '123' })).toBe(false);
		});

		it('should return false when the handshake key in the body is not a string', () => {
			expect(verify({ webhookHandshakeKey: handshakeKey }, { HandshakeKey: [handshakeKey] })).toBe(
				false,
			);
		});
	});
});
