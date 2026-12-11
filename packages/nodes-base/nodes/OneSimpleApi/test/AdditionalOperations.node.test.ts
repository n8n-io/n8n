import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { OneSimpleApi } from '../OneSimpleApi.node';

describe('One Simple API additional actions', () => {
	const node = new OneSimpleApi();

	function context(resource: string, operation: string, inputs: IDataObject[] = [{}]) {
		const ctx = mockDeep<IExecuteFunctions>();
		ctx.getCredentials.mockResolvedValue({ apiToken: 'test-token' });
		ctx.getInputData.mockReturnValue(inputs.map((json) => ({ json })));
		ctx.getNodeParameter.mockImplementation((key, index, fallback) => {
			if (key === 'resource') return resource;
			if (key === 'operation') return operation;
			return inputs[index]?.[key] ?? fallback;
		});
		ctx.helpers.httpRequest.mockResolvedValue(
			resource === 'imageTransformation'
				? { body: Buffer.from('{"ok":true}'), headers: { 'content-type': 'application/json' } }
				: { ok: true },
		);
		return ctx;
	}

	it.each([true, false, null])(
		'preserves the post-quantum certificate result %s',
		async (result) => {
			const url = 'https://example.com/';
			const ctx = context('pageStatus', 'checkPageStatus', [{ url }]);
			const certificate = {
				server_status: 200,
				certificate_post_quantum: result,
				certificate_signature_post_quantum: result,
				certificate_public_key_post_quantum: result,
				certificate_signature_oid: result === null ? null : 'signature-oid',
				certificate_public_key_oid: result === null ? null : 'public-key-oid',
			};
			ctx.helpers.httpRequest.mockResolvedValue(certificate);
			expect(await node.execute.call(ctx)).toEqual([
				[{ json: certificate, pairedItem: { item: 0 } }],
			]);
			expect(ctx.helpers.httpRequest).toHaveBeenCalledWith(
				expect.objectContaining({ qs: { url, output: 'json' } }),
			);
		},
	);

	it.each([
		['account', 'getAccount', 'GET', '/user', {}],
		[
			'cache',
			'cacheResponse',
			'POST',
			'/cache',
			{ url: 'https://example.com/', cache_duration: 10 },
		],
		['color', 'getColor', 'GET', '/color', { text: 'blue' }],
		[
			'countryDiscount',
			'calculateDiscount',
			'GET',
			'/discount_calculator',
			{ price: 50, origin_country_code: 'US' },
		],
		[
			'imageTransformation',
			'transformImage',
			'POST',
			'/image_manager',
			{ image: 'https://example.com/image.png' },
		],
		['pageStatus', 'checkPageStatus', 'GET', '/page_status', { url: 'https://example.com/' }],
		['readability', 'analyzeText', 'POST', '/readability', { text: 'Example text.' }],
		['shortLink', 'createShortLink', 'POST', '/shortener/new', { url: 'https://example.com/' }],
		['shortLink', 'listShortLinks', 'GET', '/shortener', {}],
		[
			'shortLink',
			'updateShortLink',
			'PATCH',
			'/shortener',
			{ url: 'https://example.com/a', destination_url: 'https://example.com/b' },
		],
		['shortLink', 'deleteShortLink', 'POST', '/shortener/delete', { url: 'https://example.com/a' }],
		['imageRecipe', 'listRecipes', 'GET', '/image-recipes', {}],
		[
			'imageRecipe',
			'saveRecipe',
			'PUT',
			'/image-recipes',
			{ name: 'thumb', options: '{"size":"100w"}' },
		],
		['imageRecipe', 'deleteRecipe', 'DELETE', '/image-recipes/thumb', { name: 'thumb' }],
		['fileManagement', 'listFiles', 'GET', '/files', {}],
		['fileManagement', 'deleteFile', 'DELETE', '/files', { url: 'https://example.com/file.pdf' }],
		[
			'fileManagement',
			'renewPrivateCaptureLink',
			'POST',
			'/files/capture-link',
			{ url: 'https://example.com/file.pdf' },
		],
		['pdfSigning', 'listDocuments', 'GET', '/pdf/signing', {}],
		['pdfSigning', 'getDocument', 'GET', '/pdf/signing/doc', { id: 'doc' }],
		[
			'pdfSigning',
			'updateDraft',
			'PATCH',
			'/pdf/signing/doc',
			{ id: 'doc', title: 'New title', recipients: '[]' },
		],
		['pdfSigning', 'cancelDocument', 'POST', '/pdf/signing/doc/cancel', { id: 'doc' }],
		['pdfSigning', 'sendDocument', 'POST', '/pdf/signing/doc/send', { id: 'doc' }],
		['pdfSigning', 'finalizeDocument', 'POST', '/pdf/signing/doc/finalize', { id: 'doc' }],
		[
			'pdfSigning',
			'resendInvitation',
			'POST',
			'/pdf/signing/doc/recipients/a%2Fb/resend',
			{ id: 'doc', recipientId: 'a/b' },
		],
		['pdfSigning', 'getAuditRecord', 'GET', '/pdf/signing/doc/files/audit', { id: 'doc' }],
	] satisfies Array<[string, string, string, string, IDataObject]>)(
		'routes %s / %s',
		async (resource, action, method, path, input) => {
			const ctx = context(resource, action, [input]);
			expect(await node.execute.call(ctx)).toEqual([
				[{ json: { ok: true }, pairedItem: { item: 0 } }],
			]);
			const request = ctx.helpers.httpRequest.mock.calls[0][0];
			expect(String(request.url)).toBe(`https://onesimpleapi.com/api${path}`);
			expect(request).toMatchObject({
				method,
				headers: { Authorization: 'Bearer test-token' },
				qs: { output: 'json' },
				disableFollowRedirect: true,
			});
		},
	);

	it('sends cache duration in minutes, without converting it to seconds', async () => {
		const url = 'https://example.com/';
		const ctx = context('cache', 'cacheResponse', [{ url, cache_duration: 15 }]);
		await node.execute.call(ctx);
		expect(ctx.helpers.httpRequest.mock.calls[0][0].body).toEqual({ url, cache_duration: 15 });
	});

	it('keeps item parameters and item links separate', async () => {
		const ctx = context('imageTransformation', 'transformImage', [
			{ image: 'first', options: { optimize: false, quality: 55 } },
			{ image: 'second' },
		]);
		const [output] = await node.execute.call(ctx);
		expect(output.map(({ pairedItem }) => pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
		expect(ctx.helpers.httpRequest.mock.calls.map(([request]) => request.body)).toEqual([
			{ image: 'first', optimize: false, quality: 55 },
			{ image: 'second' },
		]);
	});

	it('passes stored PDF signing data as JSON and the idempotency key as a header', async () => {
		const ctx = context('pdfSigning', 'createDraftFromStoredPdf', [
			{
				title: 'Contract',
				file_id: 42,
				idempotencyKey: 'workflow-test-id-01',
				recipients: '[{"id":"signer1","name":"Signer","email":"signer@example.com"}]',
				options: { append_signing_record: true },
			},
		]);
		await node.execute.call(ctx);
		expect(ctx.helpers.httpRequest.mock.calls[0][0]).toMatchObject({
			method: 'POST',
			headers: { 'Idempotency-Key': 'workflow-test-id-01' },
			body: {
				title: 'Contract',
				file_id: 42,
				append_signing_record: true,
				recipients: [{ id: 'signer1', name: 'Signer', email: 'signer@example.com' }],
			},
		});
	});

	it('uploads a binary PDF and flattens recipient details for multipart', async () => {
		const ctx = context('pdfSigning', 'createDraftFromBinaryPdf', [
			{
				title: 'Contract',
				pdf: 'source',
				idempotencyKey: 'workflow-test-id-02',
				recipients: [{ id: 'signer1', name: 'Signer', email: 'signer@example.com' }],
				options: { append_signing_record: true },
			},
		]);
		ctx.helpers.assertBinaryData.mockReturnValue({
			data: '',
			mimeType: 'application/pdf',
			fileName: 'input.pdf',
		});
		ctx.helpers.getBinaryDataBuffer.mockResolvedValue(Buffer.from('%PDF-1.7'));
		await node.execute.call(ctx);
		const req = ctx.helpers.httpRequest.mock.calls[0][0];
		expect(req.headers?.['content-type']).toMatch(/^multipart\/form-data; boundary=/);
		const body = (req.body as { getBuffer: () => Buffer }).getBuffer().toString();
		expect(body).toContain('name="pdf"; filename="input.pdf"');
		expect(body).toContain('name="recipients[0][email]"');
		expect(body).toContain('signer@example.com');
	});

	it.each([
		['downloadOriginalPdf', 'original', 'original.pdf'],
		['downloadFinalPdf', 'final', 'final.pdf'],
		['downloadSigningRecordPreview', 'record-preview', 'signing-record-preview.pdf'],
	])('returns a PDF as binary for %s', async (action, kind, fileName) => {
		const ctx = context('pdfSigning', action, [{ id: 'doc' }]);
		const bytes = Buffer.from('%PDF-1.7');
		ctx.helpers.httpRequest.mockResolvedValue(bytes);
		const file = { data: '', mimeType: 'application/pdf', fileName };
		ctx.helpers.prepareBinaryData.mockResolvedValue(file);
		expect(await node.execute.call(ctx)).toEqual([
			[{ json: {}, pairedItem: { item: 0 }, binary: { data: file } }],
		]);
		expect(ctx.helpers.prepareBinaryData).toHaveBeenCalledWith(bytes, fileName, 'application/pdf');
		const req = ctx.helpers.httpRequest.mock.calls[0][0];
		expect(req.encoding).toBe('arraybuffer');
		expect(String(req.url)).toBe(`https://onesimpleapi.com/api/pdf/signing/doc/files/${kind}`);
	});

	it('returns an inline image as binary with the API content type', async () => {
		const ctx = context('imageTransformation', 'transformImage', [
			{ image: 'first', options: { delivery: 'inline' } },
		]);
		const image = Buffer.from('test-image');
		ctx.helpers.httpRequest.mockResolvedValue({
			body: image,
			headers: { 'content-type': 'image/webp' },
		});
		const binary = { data: '', mimeType: 'image/webp' };
		ctx.helpers.prepareBinaryData.mockResolvedValue(binary);
		expect(await node.execute.call(ctx)).toEqual([
			[{ json: {}, pairedItem: { item: 0 }, binary: { data: binary } }],
		]);
		expect(ctx.helpers.prepareBinaryData).toHaveBeenCalledWith(image, undefined, 'image/webp');
	});

	it('does not call the API when JSON input is invalid', async () => {
		const ctx = context('imageRecipe', 'saveRecipe', [{ name: 'thumb', options: '{bad' }]);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'Transformation Options must contain valid JSON',
		);
		expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
	});
});
