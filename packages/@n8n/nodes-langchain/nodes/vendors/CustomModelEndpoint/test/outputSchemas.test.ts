import { loadOutputSchema } from 'n8n-core';
import path from 'node:path';

import {
	CHAT_COMPLETIONS_FORMAT,
	RESPONSES_FORMAT,
} from '@utils/custom-model-endpoint/descriptions';

const loadSchema = (parameters: Record<string, unknown> = {}) =>
	loadOutputSchema({
		nodeDir: path.join(__dirname, '..'),
		version: 1,
		versionFallback: true,
		parameters,
		parameterDefaults: { apiFormat: CHAT_COMPLETIONS_FORMAT },
	});

describe('Custom Model Endpoint output schemas', () => {
	it('describes the Chat Completions item by default', () => {
		expect(loadSchema()?.properties).toHaveProperty('finishReason');
	});

	it('describes the Responses item when API Format is Responses', () => {
		const properties = loadSchema({ apiFormat: RESPONSES_FORMAT })?.properties;

		expect(properties).toHaveProperty('status');
		expect(properties).not.toHaveProperty('finishReason');
	});
});
