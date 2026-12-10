import { CHANGE_DATA_TABLES_TOOL_NAME } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import {
	redactLangSmithTelemetrySpan,
	sanitizeTracePayload,
	sanitizeTraceValue,
} from '../trace-payloads';

describe('redactLangSmithTelemetrySpan', () => {
	it('scrubs row values nested in batch data table changes', () => {
		const span = {
			name: 'ai.toolCall',
			attributes: {
				'ai.operationId': 'ai.toolCall',
				'langsmith.span.kind': 'tool',
				'ai.toolCall.name': CHANGE_DATA_TABLES_TOOL_NAME,
				'ai.toolCall.id': 'toolu-batch',
				'ai.toolCall.args': JSON.stringify({
					changes: [
						{ action: 'insert-rows', table: 'leads', rows: [{ email: 'jane.doe@example.com' }] },
						{
							action: 'update-rows',
							table: 'leads',
							filter: { type: 'and', filters: [] },
							data: { email: 'john.roe@example.com' },
						},
					],
				}),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as { attributes: Record<string, unknown> };
		const args = String(redacted.attributes['ai.toolCall.args']);

		expect(args).not.toContain('jane.doe@example.com');
		expect(args).not.toContain('john.roe@example.com');
		expect(args).toContain('insert-rows');
	});

	it('keeps __proto__ keys as own properties and redacts inside them', () => {
		const span = {
			name: 'ai.toolCall',
			attributes: {
				'ai.operationId': 'ai.toolCall',
				'langsmith.span.kind': 'tool',
				'ai.toolCall.args': JSON.parse(
					'{"__proto__":{"password":"hunter2","note":"mail jane.doe@example.com"}}',
				) as unknown,
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as { attributes: Record<string, unknown> };
		const args = redacted.attributes['ai.toolCall.args'];

		expect(Object.getPrototypeOf(args)).toBe(Object.prototype);
		const serialized = JSON.stringify(args);
		expect(serialized).toContain('"__proto__":{"password":"[REDACTED:secret]"');
		expect(serialized).not.toContain('hunter2');
		expect(serialized).not.toContain('jane.doe@example.com');
	});
});

describe('sanitizeTraceValue and sanitizeTracePayload', () => {
	it('keep __proto__ keys as own properties', () => {
		const input: unknown = JSON.parse('{"__proto__":{"note":"hi"},"ok":1}');

		for (const result of [sanitizeTraceValue(input), sanitizeTracePayload(input)]) {
			expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
			expect(JSON.stringify(result)).toBe('{"__proto__":{"note":"hi"},"ok":1}');
		}
	});
});
