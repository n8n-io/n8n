#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Usage:
 * pnpm add -D -w @anthropic-ai/sdk        # the SDK is not a root dependency; do not commit this
 * export ANTHROPIC_API_KEY=<your key>
 * node scripts/i18n/translate-catalog-claude/translate-catalog-claude.mjs <untranslated.json path> <lang-code, e.g. "es">
 */

const USAGE =
	'Usage: node scripts/i18n/translate-catalog/translate-catalog.mjs <source.json> [targetLang] [output.json]\n';

const MODEL = 'claude-sonnet-5-5';
const BATCH_SIZE = 50;
const CONCURRENCY = 3;
// The model can return the wrong number of strings. A new request usually fixes this.
const MAX_ATTEMPTS = 3;

const TRANSLATION_SCHEMA = {
	type: 'object',
	properties: {
		translations: {
			type: 'array',
			items: { type: 'string' },
		},
	},
	required: ['translations'],
	additionalProperties: false,
};

function systemPrompt(targetLang) {
	return [
		`Translate each UI string in the provided JSON array to the language with ISO 639-1 code "${targetLang}".`,
		'The strings come from the editor of n8n, a workflow automation product.',
		'Return exactly one translation for each input string, in the same order.',
		'The strings use the vue-i18n message syntax. Keep this syntax exactly:',
		'- Placeholders such as {name} and {count}. Do not translate the name in the braces.',
		'- The | character that separates plural forms. Keep the same number of forms.',
		'- Linked messages such as @:key.path and @:{key.path}.',
		'- HTML tags, Markdown, code in backticks, URLs and line breaks.',
		'Do not translate product names, for example n8n.',
		'Keep each translation short, in the tone of UI labels, buttons and messages.',
		'Translate an empty string to an empty string.',
	].join('\n');
}

function collectLeaves(node, pathPrefix = [], out = []) {
	for (const [key, value] of Object.entries(node)) {
		const leafPath = [...pathPrefix, key];
		if (typeof value === 'string') {
			out.push({ path: leafPath, value });
		} else if (value && typeof value === 'object' && !Array.isArray(value)) {
			collectLeaves(value, leafPath, out);
		}
	}
	return out;
}

function getIn(object, leafPath) {
	return leafPath.reduce((node, key) => (node == null ? undefined : node[key]), object);
}

function setIn(object, leafPath, value) {
	let node = object;
	for (const key of leafPath.slice(0, -1)) node = node[key];
	node[leafPath.at(-1)] = value;
}

function makeBatches(items, size) {
	const batches = [];
	for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
	return batches;
}

async function translateBatch(client, texts, targetLang) {
	const response = await client.beta.messages.create({
		model: MODEL,
		max_tokens: 16000,
		// The API runs the request again on a different model if this model declines it.
		betas: ['server-side-fallback-2026-07-01'],
		fallbacks: 'default',
		output_config: {
			effort: 'low',
			format: { type: 'json_schema', schema: TRANSLATION_SCHEMA },
		},
		system: systemPrompt(targetLang),
		messages: [{ role: 'user', content: JSON.stringify(texts) }],
	});

	if (response.stop_reason !== 'end_turn') {
		throw new Error(`The model stopped with "${response.stop_reason}"`);
	}
	const textBlock = response.content.find((block) => block.type === 'text');
	const { translations } = JSON.parse(textBlock.text);
	if (translations.length !== texts.length) {
		throw new Error(`Expected ${texts.length} translations, got ${translations.length}`);
	}
	return translations;
}

// The SDK already retries rate limits and server errors. This loop repeats a request for a
// bad answer only, so that an error such as an invalid API key stops the script.
async function translateBatchWithRetry(client, texts, targetLang, stderr) {
	for (let attempt = 1; ; attempt++) {
		try {
			return await translateBatch(client, texts, targetLang);
		} catch (error) {
			if (typeof error.status === 'number' || attempt === MAX_ATTEMPTS) throw error;
			stderr.write(`Batch failed (attempt ${attempt}): ${error.message}. Trying again.\n`);
		}
	}
}

/**
 * Translates the string values of `source`. A value of `existing` that differs from the source
 * value counts as translated, so that a second run continues where the first run stopped.
 */
export async function translateCatalog({
	client,
	source,
	existing = {},
	targetLang,
	stderr,
	onProgress = () => {},
	batchSize = BATCH_SIZE,
}) {
	const output = structuredClone(source);
	const leaves = collectLeaves(source);

	const pending = [];
	for (const leaf of leaves) {
		const existingValue = getIn(existing, leaf.path);
		if (typeof existingValue === 'string' && existingValue !== leaf.value) {
			setIn(output, leaf.path, existingValue);
		} else {
			pending.push(leaf);
		}
	}

	let done = leaves.length - pending.length;
	stderr.write(`${done}/${leaves.length} already translated; ${pending.length} remaining.\n`);

	const batches = makeBatches(pending, batchSize);
	const errors = [];
	for (let i = 0; i < batches.length && errors.length === 0; i += CONCURRENCY) {
		const group = batches.slice(i, i + CONCURRENCY);
		const results = await Promise.allSettled(
			group.map(
				async (batch) =>
					await translateBatchWithRetry(
						client,
						batch.map((leaf) => leaf.value),
						targetLang,
						stderr,
					),
			),
		);

		results.forEach((result, batchIndex) => {
			if (result.status === 'rejected') {
				errors.push(result.reason);
				return;
			}
			const batch = group[batchIndex];
			batch.forEach((leaf, leafIndex) => setIn(output, leaf.path, result.value[leafIndex]));
			done += batch.length;
		});

		onProgress(output);
		stderr.write(`Translated ${done}/${leaves.length}\n`);
	}

	return { output, total: leaves.length, done, errors };
}

function readJsonObject(filePath) {
	let value;
	try {
		value = JSON.parse(readFileSync(filePath, 'utf8'));
	} catch (error) {
		throw new Error(`Cannot read ${filePath}: ${error.message}`);
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error(`${filePath} must contain a JSON object.`);
	}
	return value;
}

export async function run({ argv, client, stderr }) {
	if (argv.length < 1 || argv.length > 3 || argv.some((argument) => argument.startsWith('-'))) {
		stderr.write(USAGE);
		return 1;
	}

	const [inputPath, targetLang = 'es'] = argv;
	const { dir, ext } = path.parse(inputPath);
	const outputPath = argv[2] ?? path.join(dir, `${targetLang}${ext}`);
	if (path.resolve(outputPath) === path.resolve(inputPath)) {
		stderr.write('The output file must not be the source file.\n');
		return 1;
	}

	let source;
	let existing;
	try {
		source = readJsonObject(inputPath);
		existing = existsSync(outputPath) ? readJsonObject(outputPath) : {};
	} catch (error) {
		stderr.write(`${error.message}\n`);
		return 1;
	}

	const write = (output) =>
		writeFileSync(outputPath, `${JSON.stringify(output, null, '\t')}\n`, 'utf8');

	const { total, done, errors } = await translateCatalog({
		client,
		source,
		existing,
		targetLang,
		stderr,
		onProgress: write,
	});

	if (errors.length > 0) {
		for (const error of errors) stderr.write(`${error.message}\n`);
		stderr.write(
			`Stopped with ${done} of ${total} strings in ${outputPath}. Run the command again to continue.\n`,
		);
		return 1;
	}

	stderr.write(`Wrote ${total} strings to ${outputPath}\n`);
	return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	let Anthropic;
	try {
		({ default: Anthropic } = await import('@anthropic-ai/sdk'));
	} catch {
		process.stderr.write(
			'Cannot load @anthropic-ai/sdk. Install it at the workspace root: pnpm add -D -w @anthropic-ai/sdk\n',
		);
		process.exit(1);
	}
	process.exitCode = await run({
		argv: process.argv.slice(2),
		// The client reads ANTHROPIC_API_KEY from the environment.
		client: new Anthropic({ maxRetries: 5 }),
		stderr: process.stderr,
	});
}
