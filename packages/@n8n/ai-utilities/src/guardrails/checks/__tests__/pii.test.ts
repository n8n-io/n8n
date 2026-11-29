import type { PIIConfig } from '../pii';
import { PIIEntity, createPiiCheckFn } from '../pii';

describe('pii guardrail', () => {
	it('masks detected PII and triggers tripwire', async () => {
		const config: PIIConfig = {
			entities: [PIIEntity.EMAIL_ADDRESS, PIIEntity.US_SSN],
		};
		const text = 'Contact john@example.com SSN: 111-22-3333';

		const result = await createPiiCheckFn(config)(text);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.EMAIL_ADDRESS).toEqual(['john@example.com']);
		expect(result.info?.maskEntities?.US_SSN).toEqual(['111-22-3333']);
	});

	it('detects card numbers of varying lengths that pass Luhn', async () => {
		const check = createPiiCheckFn({ entities: [PIIEntity.CREDIT_CARD] });
		for (const card of [
			'378282246310005',
			'3782 822463 10005',
			'3056 930902 5904',
			'4222222222222',
			'4242 4242 4242 4242',
		]) {
			const result = await check(`Please charge ${card} for order #7781`);
			expect(result.tripwireTriggered).toBe(true);
			expect(result.info?.maskEntities?.CREDIT_CARD).toContain(card);
		}
	});

	it('does not flag 16-digit references that fail Luhn', async () => {
		const result = await createPiiCheckFn({ entities: [PIIEntity.CREDIT_CARD] })(
			'Order reference 1234 5678 9012 3456',
		);
		expect(result.tripwireTriggered).toBe(false);
	});

	it('returns no findings on empty input', async () => {
		const config: PIIConfig = {
			entities: [PIIEntity.EMAIL_ADDRESS],
		};

		const result = await createPiiCheckFn(config)('');
		expect(result.tripwireTriggered).toBe(false);
		expect(result.info?.maskEntities).toEqual({});
		expect(result.info?.analyzerResults).toEqual([]);
	});

	it('uses custom regex patterns to detect configured entities', async () => {
		const result = await createPiiCheckFn({
			entities: [],
			customRegex: [{ name: 'ORDER_ID', value: '/ORD-\\d{4}/g' }],
		})('Process ORD-1234 and ORD-5678');

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.ORDER_ID).toEqual(['ORD-1234', 'ORD-5678']);
	});

	it('does not throw on a null or undefined custom regex value', async () => {
		for (const value of [null, undefined]) {
			const result = await createPiiCheckFn({
				entities: [],
				customRegex: [{ name: 'BROKEN', value: value as unknown as string }],
			})('some text');

			expect(result.tripwireTriggered).toBe(true);
			expect(Object.keys(result.info?.maskEntities ?? {})).toContain('BROKEN');
		}
	});
});
