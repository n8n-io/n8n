import { SandboxClient } from '@n8n/sandbox-client';
import { taskApiV1Contract, type TaskApiClient } from '@n8n/sandbox-contract-tests/v1';

function createClient(): TaskApiClient {
	const apiKey = process.env.SANDBOX_API_KEY;
	if (!apiKey) throw new Error('Set SANDBOX_API_KEY for the disposable sandbox service');

	const client = new SandboxClient({
		baseUrl: process.env.SANDBOX_URL ?? 'http://localhost:8080',
		apiKey,
	});

	return {
		createSandbox: async (request) => await client.createCodeSandbox(request),
		deleteByName: async (name, gracePeriodSeconds) =>
			await client.deleteCodeSandboxByName(name, { gracePeriodSeconds }),
		submit: async (id, { taskId, timeoutMs, code }) =>
			await client.runCodeTask(id, {
				spec: { taskId, timeoutMs },
				taskInput: Buffer.from(JSON.stringify({ code })),
			}),
		cancel: async (id, taskId) => await client.cancelCodeTask(id, taskId),
	};
}

taskApiV1Contract(createClient, process.env.SANDBOX_RUNTIME_VERSION ?? '0.0.0-e2e');
