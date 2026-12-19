import type { IDataObject, IWebhookFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { verifyHandshakeKey } from '../FormstackTriggerHelpers';

describe('FormstackTriggerHelpers', () => {
	describe('verifyHandshakeKey', () => {
		const handshakeKey = 'a'.repeat(64);
		const context = mockDeep<IWebhookFunctions>();

		const verify = (staticData: IDataObject, body: IDataObject | null | undefined) => {
			context.getWorkflowStaticData.mockReturnValue(staticData);
			context.getBodyData.mockReturnValue(body as IDataObject);
			return verifyHandshakeKey.call(context);
		};

		it('should return true when no handshake key is stored', () => {
			expect(verify({ webhookSecret: 'unused' }, { FormID: '123' })).toBe(true);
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

		it.each([undefined, null])('should return false when the body is %s', (body) => {
			expect(verify({ webhookHandshakeKey: handshakeKey }, body)).toBe(false);
		});

		it('should return false when the handshake key in the body is not a string', () => {
			expect(verify({ webhookHandshakeKey: handshakeKey }, { HandshakeKey: [handshakeKey] })).toBe(
				false,
			);
		});
	});
});
