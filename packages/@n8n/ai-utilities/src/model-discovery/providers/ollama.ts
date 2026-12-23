import { z } from 'zod/v3';

import { baseUrl, bearerHeaders, byName, getJson, ModelDiscoveryHttpError } from '../request';
import type { ListModelsFn, ProviderModel } from '../types';

const REQUEST_TIMEOUT_MS = 10_000;
const METADATA_TIMEOUT_MS = 30_000;
const METADATA_CONCURRENCY = 4;

const tagsSchema = z.object({ models: z.array(z.unknown()) });
const modelSchema = z.object({ name: z.string().min(1) });
const showSchema = z.object({
	capabilities: z.array(z.string()).optional(),
	model_info: z.record(z.string(), z.unknown()).optional(),
});

/** Discover the server's installed models. Enrich them with native Ollama metadata. */
export const listOllamaModels: ListModelsFn = async (options) => {
	const base = baseUrl(options, 'http://localhost:11434');
	const headers = options.apiKey ? bearerHeaders(options) : {};
	const data = tagsSchema.parse(
		await getJson(`${base}/api/tags`, headers, options, 'ollama', {
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		}),
	);
	const names = new Set<string>();
	for (const entry of data.models) {
		const parsed = modelSchema.safeParse(entry);
		if (parsed.success) names.add(parsed.data.name);
	}

	const models: ProviderModel[] = [];
	const modelNames = [...names];
	const metadataDeadline = AbortSignal.timeout(METADATA_TIMEOUT_MS);
	// Limit concurrent metadata requests to avoid overloading a local server.
	for (let offset = 0; offset < modelNames.length; offset += METADATA_CONCURRENCY) {
		const batch = await Promise.all(
			modelNames
				.slice(offset, offset + METADATA_CONCURRENCY)
				.map(async (name): Promise<ProviderModel | undefined> => {
					const model: ProviderModel = { id: name, name };
					try {
						const details = showSchema.parse(
							await getJson(
								`${base}/api/show`,
								{ ...headers, 'Content-Type': 'application/json' },
								options,
								'ollama',
								{
									method: 'POST',
									body: JSON.stringify({ model: name }),
									signal: AbortSignal.any([
										metadataDeadline,
										AbortSignal.timeout(REQUEST_TIMEOUT_MS),
									]),
								},
							),
						);
						const { capabilities, model_info: info } = details;
						// Embedding-only models cannot answer chat requests.
						if (capabilities && !capabilities.includes('completion')) return undefined;
						const architecture = info?.['general.architecture'];
						const context =
							typeof architecture === 'string'
								? info?.[`${architecture}.context_length`]
								: undefined;
						model.metadata = {
							...(capabilities
								? {
										toolCall: capabilities.includes('tools'),
										reasoning: capabilities.includes('thinking'),
									}
								: {}),
							...(typeof context === 'number' && Number.isFinite(context) && context > 0
								? { limits: { context } }
								: {}),
						};
					} catch (error) {
						// Some proxies expose the model list but not the metadata endpoint.
						if (!(error instanceof ModelDiscoveryHttpError) || error.status !== 404) throw error;
					}
					return model;
				}),
		);
		metadataDeadline.throwIfAborted();
		for (const model of batch) {
			if (model) models.push(model);
		}
	}
	return models.sort(byName);
};
