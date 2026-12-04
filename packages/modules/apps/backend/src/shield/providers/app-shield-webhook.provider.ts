import { appShieldFindingSchema } from '@n8n/api-types';
import { OutboundHttp, type HttpRequestClient } from '@n8n/backend-network';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { z } from 'zod';

import { AppShieldConfig } from '../app-shield.config';
import {
	AppShieldProvider,
	type AppShieldScanInput,
	type AppShieldScanResult,
} from '../app-shield-provider';

const MAX_RESPONSE_BYTES = 1024 * 1024;

/** The response that a webhook scanner sends back. An empty list means the version passes. */
const webhookResponseSchema = z.object({
	findings: z.array(appShieldFindingSchema).max(1000),
	/** The tools that the scanner ran, for example `["Semgrep", "npm audit"]`. */
	tools: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
});

export type AppShieldWebhookFile = { path: string; encoding: 'utf8' | 'base64'; content: string };

/** The request that n8n sends to a webhook scanner for each app version. */
export type AppShieldWebhookRequest = {
	schemaVersion: 1;
	app: { id: string; versionId: string };
	files: AppShieldWebhookFile[];
	dependencies: Array<{ name: string; version: string; dev: boolean; direct: boolean }>;
};

/**
 * Sends the app version to a URL that the admin sets and reads the findings from the
 * response. Any scanner, or an n8n workflow, can answer it.
 */
@Service()
export class AppShieldWebhookProvider extends AppShieldProvider {
	readonly name = 'webhook';

	private readonly http: HttpRequestClient;

	constructor(
		private readonly config: AppShieldConfig,
		outboundHttp: OutboundHttp,
	) {
		super();
		this.http = outboundHttp.requests();
	}

	async scan(input: AppShieldScanInput, signal: AbortSignal): Promise<AppShieldScanResult> {
		const { webhookUrl, webhookToken, webhookMaxRequestBytes, timeoutMs } = this.config;
		if (!webhookUrl) {
			throw new OperationalError(
				'The webhook URL is not set. Ask your admin to set N8N_APPS_SHIELD_WEBHOOK_URL.',
			);
		}

		const body = JSON.stringify(toWebhookRequest(input));
		const size = Buffer.byteLength(body);
		if (size > webhookMaxRequestBytes) {
			throw new OperationalError(
				`This app version is ${size} bytes. The webhook accepts at most ${webhookMaxRequestBytes} bytes.`,
			);
		}

		const response = await this.http.request<unknown>({
			method: 'POST',
			url: webhookUrl,
			body,
			headers: {
				'Content-Type': 'application/json',
				...(webhookToken ? { Authorization: `Bearer ${webhookToken}` } : {}),
			},
			json: true,
			timeout: timeoutMs,
			abortSignal: signal,
			maxResponseBodyBytes: MAX_RESPONSE_BYTES,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		});

		if (response.statusCode < 200 || response.statusCode >= 300) {
			throw new OperationalError(`The webhook returned status ${response.statusCode}.`);
		}

		const parsed = webhookResponseSchema.safeParse(parseBody(response.body));
		if (!parsed.success) {
			const issue = parsed.error.issues[0];
			const where = issue.path.length > 0 ? ` at "${issue.path.join('.')}"` : '';
			throw new OperationalError(
				`The webhook response is not in the expected format${where}: ${issue.message}`,
			);
		}
		return parsed.data;
	}
}

/** Sends only the source and the dependency list. Bindings, credentials and data stay in n8n. */
export function toWebhookRequest(input: AppShieldScanInput): AppShieldWebhookRequest {
	const files = [...input.files.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([path, content]): AppShieldWebhookFile => {
			const text = content.toString('utf8');
			// Text files go as text so scanners can read them. Images and other binary files go as base64.
			return isText(content, text)
				? { path, encoding: 'utf8', content: text }
				: { path, encoding: 'base64', content: content.toString('base64') };
		});
	return {
		schemaVersion: 1,
		app: { id: input.appId, versionId: input.versionId },
		files,
		dependencies: input.dependencies.map(({ name, version, dev, direct }) => ({
			name,
			version,
			dev,
			direct,
		})),
	};
}

function isText(content: Buffer, decoded: string) {
	return !decoded.includes('\u0000') && Buffer.from(decoded, 'utf8').equals(content);
}

/** Some servers answer JSON with a text content type, so a string body is parsed here. */
function parseBody(body: unknown): unknown {
	if (typeof body !== 'string') return body;
	try {
		return JSON.parse(body);
	} catch {
		return body;
	}
}
