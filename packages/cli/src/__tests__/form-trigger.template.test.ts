import express from 'express';
import { parseHTML } from 'linkedom';
import request from 'supertest';

import { TEMPLATES_DIR } from '@/constants';
import { createHandlebarsEngine } from '@/utils/handlebars.util';

const renderFormTrigger = async (
	context: Record<string, unknown>,
	locals: Record<string, unknown> = {},
) => {
	const app = express();
	app.engine('handlebars', createHandlebarsEngine());
	app.set('view engine', 'handlebars');
	app.set('views', TEMPLATES_DIR);
	Object.assign(app.locals, locals);
	app.get('/form/test', (_req, res) => {
		res.render('form-trigger', context);
	});

	const response = await request(app).get('/form/test');
	return response.text;
};

type FetchResult = { status: number; body?: string } | Error;

async function runFormTrigger(options: {
	url?: string;
	useResponseData?: boolean;
	maxFormDataSize?: number;
	files?: Array<{ name: string; size: number }>;
}) {
	const html = await renderFormTrigger(
		{
			testRun: false,
			formTitle: 'Upload Form',
			formDescription: 'Upload your files',
			formSubmittedText: 'Your response has been recorded',
			n8nWebsiteLink: 'https://n8n.io/',
			useResponseData: options.useResponseData ?? false,
			buttonLabel: 'Submit',
			formFields: [
				{
					id: 'field-0',
					errorId: 'error-field-0',
					label: 'Files',
					inputRequired: '',
					defaultValue: '',
					isFileInput: true,
					multipleFiles: 'multiple',
				},
			],
		},
		options.maxFormDataSize !== undefined ? { maxFormDataSize: options.maxFormDataSize } : {},
	);

	const scriptStart = html.indexOf('<script>') + '<script>'.length;
	const scriptEnd = html.indexOf('</script>', scriptStart);
	const js = html.slice(scriptStart, scriptEnd);

	const { window, document } = parseHTML(html);
	Object.defineProperty(window, 'location', {
		value: new URL(options.url ?? 'https://example.n8n.cloud/form/test'),
		configurable: true,
	});

	const fileInput = document.querySelector('#field-0') as HTMLInputElement;
	Object.defineProperty(fileInput, 'files', {
		value: options.files ?? [],
		configurable: true,
	});

	const form = document.querySelector('#n8n-form') as HTMLFormElement;
	Object.defineProperty(form, 'elements', {
		value: [fileInput],
		configurable: true,
	});

	class MockFormData {
		entries: Array<[string, unknown]> = [];
		append(name: string, value: unknown) {
			this.entries.push([name, value]);
		}
	}

	const requests: Array<{ url: string; method: string; settle: (r: FetchResult) => void }> = [];
	const fetchMock = async (url: string, init?: { method?: string }) =>
		await new Promise<Response>((resolve, reject) => {
			requests.push({
				url,
				method: init?.method ?? 'GET',
				settle: (result) => {
					if (result instanceof Error) reject(result);
					else resolve(new Response(result.body ?? '', { status: result.status }));
				},
			});
		});

	const consoleError = vi.fn();

	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	new Function('window', 'document', 'fetch', 'FormData', 'console', js)(
		window,
		document,
		fetchMock,
		MockFormData,
		{ error: consoleError },
	);

	const submit = () => form.dispatchEvent(new window.Event('submit', { cancelable: true }));
	const flush = async () => await new Promise((resolve) => setImmediate(resolve));

	return {
		document,
		window,
		form,
		fileInput,
		requests,
		submit,
		flush,
		consoleError,
		submitError: () => document.querySelector('#submit-error')!,
		submitBtn: () => document.querySelector('#submit-btn') as HTMLButtonElement,
		submittedForm: () => document.querySelector('#submitted-form') as HTMLElement,
		submittedContent: () => document.querySelector('#submitted-content')!,
	};
}

describe('form-trigger.handlebars', () => {
	it('renders maxFormDataSize from Express app.locals', async () => {
		const html = await renderFormTrigger(
			{
				testRun: false,
				formTitle: 'Test',
				formFields: [],
				n8nWebsiteLink: 'https://n8n.io/',
			},
			{ maxFormDataSize: 200 },
		);

		expect(html).toContain('<input id="maxFormDataSize" style="display: none;" value="200" />');
	});

	it('blocks submission client-side with an inline error when files exceed maxFormDataSize', async () => {
		const view = await runFormTrigger({
			maxFormDataSize: 10,
			files: [
				{ name: 'a.pdf', size: 6 * 1024 * 1024 },
				{ name: 'b.pdf', size: 6 * 1024 * 1024 },
			],
		});

		view.submit();

		expect(view.requests).toHaveLength(0);
		expect(view.submitError().classList.contains('error-show')).toBe(true);
		expect(view.submitError().textContent).toBe(
			'The selected files are too large (12 MB total, maximum 10 MB). Remove or compress some files and try again.',
		);
		expect(view.submitBtn().disabled).toBe(false);
		expect(view.form.style.display).not.toBe('none');
	});

	it('shows an inline error on HTTP 413 even when useResponseData is true', async () => {
		const view = await runFormTrigger({
			useResponseData: true,
			maxFormDataSize: 200,
			files: [{ name: 'research.pdf', size: 12 * 1024 * 1024 }],
		});

		view.submit();
		expect(view.requests).toHaveLength(1);

		view.requests[0].settle({
			status: 413,
			body: JSON.stringify({
				code: 413,
				message: 'The submitted form data exceeds the allowed size.',
			}),
		});
		await view.flush();

		expect(view.submitError().classList.contains('error-show')).toBe(true);
		expect(view.submitError().textContent).toBe(
			"The selected files (12 MB total) exceed the server's upload limit. Remove or compress some files and try again.",
		);
		expect(view.document.body.innerHTML).not.toContain('exceeds the allowed size');
		expect(view.form.style.display).not.toBe('none');
		expect(view.submitBtn().disabled).toBe(false);
	});

	it('shows an upload-size hint instead of hiding the form when fetch rejects with files selected', async () => {
		const view = await runFormTrigger({
			useResponseData: true,
			maxFormDataSize: 200,
			files: [{ name: 'research.pdf', size: 12 * 1024 * 1024 }],
		});

		view.submit();
		expect(view.requests).toHaveLength(1);

		view.requests[0].settle(new TypeError('Failed to fetch'));
		await view.flush();

		expect(view.submitError().classList.contains('error-show')).toBe(true);
		expect(view.submitError().textContent).toBe(
			"The form couldn't be submitted. The uploaded files (12 MB total) may exceed the server's upload limit. Try removing or compressing files and check your connection.",
		);
		expect(view.form.style.display).not.toBe('none');
		expect(view.submittedForm().style.display).toBe('none');
		expect(view.submitBtn().disabled).toBe(false);
	});

	it('clears the inline error when oversized files are cleared', async () => {
		const view = await runFormTrigger({
			maxFormDataSize: 10,
			files: [{ name: 'huge.pdf', size: 15 * 1024 * 1024 }],
		});

		view.fileInput.dispatchEvent(new view.window.Event('change'));
		expect(view.submitError().classList.contains('error-show')).toBe(true);

		Object.defineProperty(view.fileInput, 'files', { value: [], configurable: true });
		const clearButton = view.fileInput.nextElementSibling as HTMLElement;
		clearButton.dispatchEvent(new view.window.Event('click', { cancelable: true }));

		expect(view.submitError().classList.contains('error-show')).toBe(false);
	});

	it('keeps the generic connection error screen when fetch rejects with no files selected', async () => {
		const view = await runFormTrigger({
			useResponseData: false,
			maxFormDataSize: 200,
			files: [],
		});

		view.submit();
		expect(view.requests).toHaveLength(1);

		view.requests[0].settle(new TypeError('Failed to fetch'));
		await view.flush();

		expect(view.form.style.display).toBe('none');
		expect(view.submittedForm().style.display).toBe('block');
		expect(view.submittedContent().textContent).toBe(
			'The form could not be submitted. Please check your connection and try again, or contact support if the problem persists.',
		);
	});

	it('does not poll execution status on a form-waiting page after HTTP 413', async () => {
		vi.useFakeTimers();
		try {
			const view = await runFormTrigger({
				url: 'https://example.n8n.cloud/form-waiting/123',
				useResponseData: true,
				maxFormDataSize: 200,
				files: [{ name: 'research.pdf', size: 12 * 1024 * 1024 }],
			});

			view.submit();
			expect(view.requests).toHaveLength(1);

			view.requests[0].settle({
				status: 413,
				body: JSON.stringify({
					code: 413,
					message: 'The submitted form data exceeds the allowed size.',
				}),
			});
			await vi.advanceTimersByTimeAsync(2000);

			expect(view.requests).toHaveLength(1);
			expect(view.submitError().classList.contains('error-show')).toBe(true);
			expect(view.form.style.display).not.toBe('none');
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not poll execution status on a form-waiting page when fetch rejects with files selected', async () => {
		vi.useFakeTimers();
		try {
			const view = await runFormTrigger({
				url: 'https://example.n8n.cloud/form-waiting/123',
				useResponseData: true,
				maxFormDataSize: 200,
				files: [{ name: 'research.pdf', size: 12 * 1024 * 1024 }],
			});

			view.submit();
			expect(view.requests).toHaveLength(1);

			view.requests[0].settle(new TypeError('Failed to fetch'));
			await vi.advanceTimersByTimeAsync(2000);

			expect(view.requests).toHaveLength(1);
			expect(view.submitError().classList.contains('error-show')).toBe(true);
			expect(view.form.style.display).not.toBe('none');
		} finally {
			vi.useRealTimers();
		}
	});
});
