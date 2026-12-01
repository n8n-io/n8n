import express from 'express';
import request from 'supertest';

import { TEMPLATES_DIR } from '@/constants';
import { createHandlebarsEngine } from '@/utils/handlebars.util';

// Rendered through the same view engine `AbstractServer` sets up.
const renderFormPage = async (context: Record<string, unknown>) => {
	const app = express();
	app.engine('handlebars', createHandlebarsEngine());
	app.set('view engine', 'handlebars');
	app.set('views', TEMPLATES_DIR);
	app.get('/form/:path', (_req, res) => {
		res.render('form-trigger', context);
	});

	const response = await request(app).get('/form/test');

	return response.text;
};

const functionBody = (html: string, name: string) => {
	const start = html.indexOf(`function ${name}(`);
	if (start === -1) return undefined;
	const end = html.indexOf('\n\t\t\t}\n', start);
	return html.slice(start, end);
};

describe('form-trigger template', () => {
	const formContext = { formTitle: 'Feedback', formFields: [], useResponseData: true };

	it('shows the JSON message of a refused, rate-limited or unverifiable submission', async () => {
		const html = await renderFormPage(formContext);

		expect(html).toContain(
			'response.status === 403 || response.status === 429 || response.status === 503',
		);
		expect(html).toContain("showFormError('Problem submitting response', errorBody.message)");
		// Handled before the branch that paints the raw body over the page.
		expect(html.indexOf('response.status === 429')).toBeLessThan(
			html.indexOf('document.body.innerHTML = text'),
		);
	});

	it('writes the message as text, so the server message cannot inject markup', async () => {
		const html = await renderFormPage(formContext);
		const body = functionBody(html, 'showFormError');

		expect(body).toBeDefined();
		expect(body).toContain('content.textContent = message');
		expect(body).not.toContain('innerHTML');
	});

	it('creates the message paragraph when the form has no completion text', async () => {
		const html = await renderFormPage(formContext);
		const body = functionBody(html, 'showFormError');

		expect(html).not.toContain("<p id='submitted-content'>");
		expect(body).toContain("content.id = 'submitted-content'");
	});
});
