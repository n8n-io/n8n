import { beforeEach, describe, expect, it, vi } from 'vitest';

import { post, postWithFiles } from '@n8n/chat/api/generic';
import { PolicyRefusalError } from '@n8n/chat/utils/policyRefusal';

describe('postWithFiles', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('should properly serialize object metadata to JSON string in FormData', async () => {
		const mockResponse = {
			ok: true,
			status: 200,
			json: async () => await Promise.resolve({ success: true }),
			text: async () => await Promise.resolve('success'),
			clone: () => mockResponse,
		} as Response;

		const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(mockResponse);

		const testFile = new File(['test content'], 'test.txt', { type: 'text/plain' });
		const metadata = {
			userId: 'user-123',
			token: 'abc-def-ghi',
			nested: {
				prop: 'value',
				num: 42,
			},
		};

		await postWithFiles(
			'https://example.com/webhook',
			{
				action: 'sendMessage',
				sessionId: 'test-session',
				chatInput: 'test message',
				metadata,
			},
			[testFile],
		);

		expect(fetchSpy).toHaveBeenCalledWith('https://example.com/webhook', {
			method: 'POST',
			body: expect.any(FormData),
			mode: 'cors',
			cache: 'no-cache',
			headers: {},
		});

		// Get the FormData from the call
		const formData = fetchSpy.mock.calls[0][1]?.body as FormData;
		expect(formData).toBeInstanceOf(FormData);

		// Verify that metadata was properly serialized as JSON, not "[object Object]"
		const metadataValue = formData.get('metadata');
		expect(metadataValue).toBe(JSON.stringify(metadata));

		// Verify other fields are still strings
		expect(formData.get('action')).toBe('sendMessage');
		expect(formData.get('sessionId')).toBe('test-session');
		expect(formData.get('chatInput')).toBe('test message');

		// Verify file was included
		expect(formData.get('files')).toBe(testFile);
	});

	it('should handle primitive values correctly', async () => {
		const mockResponse = {
			ok: true,
			status: 200,
			json: async () => await Promise.resolve({ success: true }),
			text: async () => await Promise.resolve('success'),
			clone: () => mockResponse,
		} as Response;

		const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(mockResponse);

		await postWithFiles('https://example.com/webhook', {
			stringValue: 'test',
		});

		const formData = fetchSpy.mock.calls[0][1]?.body as FormData;

		expect(formData.get('stringValue')).toBe('test');
	});

	it('should handle arrays as JSON strings', async () => {
		const mockResponse = {
			ok: true,
			status: 200,
			json: async () => await Promise.resolve({ success: true }),
			text: async () => await Promise.resolve('success'),
			clone: () => mockResponse,
		} as Response;

		const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(mockResponse);

		const arrayValue = ['item1', 'item2', { nested: 'object' }];

		await postWithFiles('https://example.com/webhook', {
			arrayValue,
		});

		const formData = fetchSpy.mock.calls[0][1]?.body as FormData;
		expect(formData.get('arrayValue')).toBe(JSON.stringify(arrayValue));
	});

	it('should handle empty objects correctly', async () => {
		const mockResponse = {
			ok: true,
			status: 200,
			json: async () => await Promise.resolve({ success: true }),
			text: async () => await Promise.resolve('success'),
			clone: () => mockResponse,
		} as Response;

		const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(mockResponse);

		await postWithFiles('https://example.com/webhook', {
			emptyObject: {},
		});

		const formData = fetchSpy.mock.calls[0][1]?.body as FormData;
		expect(formData.get('emptyObject')).toBe('{}');
	});
});

describe('policy refusal handling', () => {
	const limitMessage =
		'The execution limit of this project is reached (1 of 1). It resets on 1 May 2026 at 00:00 UTC.';

	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it.each([403, 429, 503])(
		'throws PolicyRefusalError on HTTP %i with policy_refusal meta',
		async (status) => {
			vi.spyOn(global, 'fetch').mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						code: status,
						message: limitMessage,
						meta: { code: 'policy_refusal' },
					}),
					{
						status,
						headers: { 'Content-Type': 'application/json' },
					},
				),
			);

			await expect(post('https://example.com/webhook', { action: 'sendMessage' })).rejects.toThrow(
				new PolicyRefusalError(limitMessage),
			);
		},
	);

	it('throws PolicyRefusalError on file upload refusal', async () => {
		vi.spyOn(global, 'fetch').mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					code: 429,
					message: limitMessage,
					meta: { code: 'policy_refusal' },
				}),
				{
					status: 429,
					headers: { 'Content-Type': 'application/json' },
				},
			),
		);

		const testFile = new File(['hello'], 'hello.txt', { type: 'text/plain' });

		await expect(
			postWithFiles('https://example.com/webhook', { action: 'sendMessage' }, [testFile]),
		).rejects.toThrow(new PolicyRefusalError(limitMessage));
	});

	it.each([
		{
			label: 'HTTP 200 with policy_refusal meta',
			status: 200,
			body: { message: 'Normal reply', meta: { code: 'policy_refusal' } },
		},
		{
			label: 'HTTP 429 without policy_refusal meta',
			status: 429,
			body: { code: 429, message: 'Too many requests' },
		},
		{
			label: 'HTTP 429 policy_refusal with empty message',
			status: 429,
			body: { code: 429, message: '', meta: { code: 'policy_refusal' } },
		},
	])('returns parsed body without throwing on $label', async ({ status, body }) => {
		vi.spyOn(global, 'fetch').mockResolvedValueOnce(
			new Response(JSON.stringify(body), {
				status,
				headers: { 'Content-Type': 'application/json' },
			}),
		);

		await expect(post('https://example.com/webhook', { action: 'sendMessage' })).resolves.toEqual(
			body,
		);
	});

	it('returns plain-text body without throwing on non-JSON HTTP 429', async () => {
		vi.spyOn(global, 'fetch').mockResolvedValueOnce(
			new Response('Too Many Requests', {
				status: 429,
				headers: { 'Content-Type': 'text/plain' },
			}),
		);

		await expect(post('https://example.com/webhook', { action: 'sendMessage' })).resolves.toBe(
			'Too Many Requests',
		);
	});
});
