/**
 * Live compatibility check of the Assistant model path against a REAL
 * OpenAI-compatible endpoint. It runs the settings model resolution, one
 * streamed tool-calling turn, and the settings-page Verify call.
 *
 * The check is skipped unless these environment variables are set:
 * - N8N_LIVE_COMPAT_BASE_URL: the base URL, for example `https://api.example.com/v1`
 * - N8N_LIVE_COMPAT_API_KEY: the API key of that endpoint
 * - N8N_LIVE_COMPAT_MODEL: the model name, as an admin types it in the settings
 *
 * Run it with:
 * `pnpm test src/modules/instance-ai/__tests__/openai-compatible-endpoint.live.test.ts --silent=false`
 *
 * Each run makes a few model calls. With `--silent=false` the test logs the
 * routes it used. It never logs headers or keys.
 */
import type { StreamChunk } from '@n8n/agents';
import type { User } from '@n8n/db';
import { hasCustomModelDefaults, modelConfigId } from '@n8n/instance-ai';
import { mock } from 'vitest-mock-extended';

import {
	createSettingsService,
	createToolAgent,
	createVerificationService,
	TOOL_TURN_PROMPT,
} from './assistant-model-path.harness';

const baseUrl = process.env.N8N_LIVE_COMPAT_BASE_URL ?? '';
const apiKey = process.env.N8N_LIVE_COMPAT_API_KEY ?? '';
const modelName = process.env.N8N_LIVE_COMPAT_MODEL ?? '';
const isConfigured = Boolean(baseUrl && apiKey && modelName);

const LIVE_TIMEOUT_MS = 120_000;

/** Wraps the real `fetch` and records the path and status of each request to the endpoint. */
function recordingFetch() {
	const routes: string[] = [];
	const endpointHost = new URL(baseUrl).host;
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input.toString());
		const response = await globalThis.fetch(input, init);
		// The runtime also reads a public model catalog. Only endpoint requests are recorded.
		if (url.host === endpointHost) {
			routes.push(`${init?.method ?? 'GET'} ${url.pathname} -> ${response.status}`);
		}
		return response;
	};
	return { fetch, routes };
}

async function collectChunks(stream: ReadableStream<StreamChunk>): Promise<StreamChunk[]> {
	const chunks: StreamChunk[] = [];
	for await (const chunk of stream) chunks.push(chunk);
	return chunks;
}

describe.skipIf(!isConfigured)('Assistant on a live OpenAI-compatible endpoint', () => {
	const settingsService = createSettingsService();
	const connection = { type: 'openAiApi', data: { apiKey, url: baseUrl } };
	// Models in the known custom-model map keep the chat-only `custom/` route.
	const triesResponsesFirst = !hasCustomModelDefaults(modelName);

	it('resolves the model to the route that tries /responses first', () => {
		const modelConfig = settingsService.buildModelConfigForConnection(connection, modelName);

		expect(modelConfigId(modelConfig)).toBe(
			`${triesResponsesFirst ? 'openai' : 'custom'}/${modelName}`,
		);
	});

	it(
		'streams a tool-calling turn',
		async () => {
			const modelConfig = settingsService.buildModelConfigForConnection(connection, modelName);
			const { fetch, routes } = recordingFetch();
			const agent = createToolAgent(modelConfig, fetch);

			const result = await agent.stream(TOOL_TURN_PROMPT, { maxIterations: 3 });
			const chunks = await collectChunks(result.stream);

			console.info('model config id:', modelConfigId(modelConfig));
			console.info('tool turn routes:', routes);
			expect(chunks.filter((chunk) => chunk.type === 'error')).toEqual([]);
			expect(chunks).toContainEqual(
				expect.objectContaining({ type: 'tool-call', toolName: 'list_workflows' }),
			);
			if (triesResponsesFirst) expect(routes[0]).toMatch(/^POST \S*\/responses -> /);
		},
		LIVE_TIMEOUT_MS,
	);

	it(
		'passes the settings-page Verify call',
		async () => {
			const { fetch, routes } = recordingFetch();
			const verification = createVerificationService(settingsService, fetch);

			const result = await verification.verifyModel(mock<User>(), { connection, modelName });

			console.info('verify routes:', routes);
			expect(result).toEqual({ ok: true, latencyMs: expect.any(Number) });
		},
		LIVE_TIMEOUT_MS,
	);
});
