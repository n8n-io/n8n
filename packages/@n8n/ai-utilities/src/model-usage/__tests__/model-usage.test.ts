import type {
	INodeCredentials,
	ModelUsageNodeContext,
	ModelUsageNodeRecord,
	ModelUsageNodeSink,
} from 'n8n-workflow';

import {
	createModelUsageRecord,
	credentialFromNode,
	enrichModelCallContext,
	getModelCallContext,
	isModelUsageCredential,
	normalizeProvider,
	providerFromCredential,
	reportModelUsage,
	runWithModelCallContext,
	setModelUsageSink,
	type ModelCallContext,
	type ModelUsage,
	type ModelUsageRecord,
	type ModelUsageSink,
} from '..';

const FINISHED_AT = new Date('2026-12-10T10:00:00.000Z');
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const usage = (overrides: Partial<ModelUsage> = {}): ModelUsage => ({
	provider: 'openai',
	model: 'gpt-x',
	inputTokens: 10,
	outputTokens: 5,
	finishedAt: FINISHED_AT,
	...overrides,
});

const nodeContext: ModelCallContext = { callerType: 'node', workflowId: 'wf-1', nodeName: 'Agent' };

describe('model-usage', () => {
	let records: ModelUsageRecord[];

	const useCollectingSink = () => setModelUsageSink({ write: (record) => records.push(record) });

	beforeEach(() => {
		records = [];
	});

	afterEach(() => {
		setModelUsageSink(undefined);
	});

	describe('reportModelUsage', () => {
		it('reports nothing without a sink', () => {
			reportModelUsage(usage());

			expect(records).toEqual([]);
		});

		it('gives the same provider call the same ID, and a call with other tokens another one', async () => {
			useCollectingSink();

			await runWithModelCallContext(nodeContext, async () => {
				reportModelUsage(usage({ providerResponseId: 'chatcmpl-1' }));
				reportModelUsage(usage({ providerResponseId: 'chatcmpl-1' }));
				// Local servers such as Ollama reuse response IDs across calls.
				reportModelUsage(usage({ providerResponseId: 'chatcmpl-1', outputTokens: 6 }));
			});

			expect(records.map((record) => record.id)).toEqual([
				'fe1556deb04c754d9062249d52344176ccd93673c8f8275be3c9be76d450d319',
				'fe1556deb04c754d9062249d52344176ccd93673c8f8275be3c9be76d450d319',
				'f73c222b381e3ee18a1e12af99d3dda6ce15d6922887bdc04c4c2bc716559faf',
			]);
			expect(records[0].context).toEqual(nodeContext);
		});

		it('gives a reused response ID in another execution another ID', async () => {
			useCollectingSink();
			const call = usage({ providerResponseId: 'chatcmpl-1' });

			for (const executionId of ['exec-1', 'exec-1', 'exec-2']) {
				await runWithModelCallContext({ ...nodeContext, executionId }, async () => {
					reportModelUsage(call);
				});
			}

			const [first, sameExecution, otherExecution] = records.map((record) => record.id);
			expect(sameExecution).toBe(first);
			expect(otherExecution).not.toBe(first);
		});

		it('gives different IDs to calls whose fields only differ in where a colon falls', () => {
			useCollectingSink();

			// Model IDs can hold colons, for example `amazon.nova-lite-v1:0` or `llama3:8b`.
			reportModelUsage(usage({ providerResponseId: 'resp:1', model: 'm' }));
			reportModelUsage(usage({ providerResponseId: 'resp', model: '1:m' }));

			expect(records[0].id).not.toBe(records[1].id);
		});

		it('drops IDs that client libraries make up and gives each such call its own ID', () => {
			useCollectingSink();

			reportModelUsage(usage({ providerResponseId: 'run-abc' }));
			reportModelUsage(usage({ providerResponseId: 'aitxt-abc' }));
			reportModelUsage(usage({ providerResponseId: 'aitxt-abc' }));

			expect(records.map((record) => record.providerResponseId)).toEqual([
				undefined,
				undefined,
				undefined,
			]);
			for (const record of records) expect(record.id).toMatch(UUID_V7);
			expect(new Set(records.map((record) => record.id)).size).toBe(3);
			expect(records[0].context).toEqual({ callerType: 'unknown' });
		});

		it('counts malformed token counts as 0 and rounds fractions', () => {
			useCollectingSink();

			reportModelUsage(
				usage({
					inputTokens: Number.NaN,
					outputTokens: 2.6,
					reasoningTokens: 1.4,
					cacheReadTokens: -1,
					cacheWriteTokens: Number.POSITIVE_INFINITY,
					cacheWriteLongTtlTokens: 2.4,
				}),
			);

			expect(records[0]).toMatchObject({
				inputTokens: 0,
				outputTokens: 3,
				reasoningTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				cacheWriteLongTtlTokens: 2,
			});
		});

		it('keeps the estimated flag only when it is true, so a bad value cannot fail a write', () => {
			useCollectingSink();

			reportModelUsage(usage({ usageEstimated: true }));
			reportModelUsage(usage({ usageEstimated: 'yes' as unknown as boolean }));

			expect(records[0].usageEstimated).toBe(true);
			expect(records[1].usageEstimated).toBeUndefined();
		});

		it('leaves out an invalid start and takes the report time for an invalid finish', () => {
			useCollectingSink();
			vi.useFakeTimers({ now: FINISHED_AT });

			reportModelUsage(
				usage({ startedAt: new Date(Number.NaN), finishedAt: new Date('not a date') }),
			);
			vi.useRealTimers();

			expect(records[0].startedAt).toBeUndefined();
			expect(records[0].finishedAt).toEqual(FINISHED_AT);
		});

		it('keeps known units, counts malformed quantities as 0 and does not round them', () => {
			useCollectingSink();

			reportModelUsage(
				usage({
					units: {
						webSearchCall: 2,
						fileSearchCall: Number.NaN,
						codeExecutionCall: 1.5,
						// @ts-expect-error A unit name that the storage does not know.
						unknownUnit: 4,
					},
				}),
			);
			reportModelUsage(usage());

			expect(records[0].units).toEqual({
				webSearchCall: 2,
				fileSearchCall: 0,
				codeExecutionCall: 1.5,
			});
			expect(records[1]).not.toHaveProperty('units');
		});

		it('records the credential of the call, else the credential of the scope', async () => {
			useCollectingSink();

			await runWithModelCallContext(
				{ callerType: 'instance-ai', credential: { managedBy: 'assistant' } },
				async () => {
					reportModelUsage(usage());
					reportModelUsage(usage({ credential: { id: 'cred-1' } }));
				},
			);
			reportModelUsage(usage());

			expect(records.map((record) => record.credential)).toEqual([
				{ managedBy: 'assistant' },
				{ id: 'cred-1' },
				undefined,
			]);
		});

		it('does not throw when the sink throws', () => {
			setModelUsageSink({
				write: () => {
					throw new Error('sink failed');
				},
			});

			expect(() => reportModelUsage(usage())).not.toThrow();
		});

		it('returns at once, without waiting for an async sink', () => {
			const write = vi.fn(async () => await new Promise<void>(() => {}));
			setModelUsageSink({ write });

			reportModelUsage(usage());

			// Synchronous: the call has returned, and the sink still has not settled.
			expect(write).toHaveBeenCalledTimes(1);
		});

		it('does not let an async sink reject into the process', async () => {
			const unhandled = vi.fn();
			process.on('unhandledRejection', unhandled);
			setModelUsageSink({
				write: async () => {
					throw new Error('sink failed');
				},
			});

			reportModelUsage(usage());
			await new Promise((resolve) => setImmediate(resolve));
			process.off('unhandledRejection', unhandled);

			expect(unhandled).not.toHaveBeenCalled();
		});

		it('takes an explicit context over the scope context', async () => {
			useCollectingSink();

			await runWithModelCallContext(nodeContext, async () => {
				reportModelUsage(usage(), { callerType: 'agent', agentId: 'agent-1' });
			});

			expect(records[0].context).toEqual({ callerType: 'agent', agentId: 'agent-1' });
		});
	});

	describe('createModelUsageRecord', () => {
		it('builds the record that reportModelUsage sends', () => {
			useCollectingSink();
			const input = usage({ provider: 'vertexai', providerResponseId: 'resp-1' });

			reportModelUsage(input, nodeContext);

			expect(createModelUsageRecord(input, nodeContext)).toEqual(records[0]);
			expect(records[0]).toMatchObject({ provider: 'google-vertex', context: nodeContext });
		});

		it('returns undefined for usage it cannot read', () => {
			// @ts-expect-error A library can report a provider that is not a string.
			const malformed = usage({ provider: 42 });

			expect(createModelUsageRecord(malformed, nodeContext)).toBeUndefined();
		});
	});

	describe('call context', () => {
		it('uses the inner context in nested scopes and keeps parallel scopes apart', async () => {
			useCollectingSink();
			const inner: ModelCallContext = { callerType: 'node', workflowId: 'wf-child' };
			const other: ModelCallContext = { callerType: 'agent', agentId: 'agent-1' };

			await Promise.all([
				runWithModelCallContext(nodeContext, async () => {
					await runWithModelCallContext(inner, async () => reportModelUsage(usage({ model: 'a' })));
					await new Promise((resolve) => setTimeout(resolve, 5));
					reportModelUsage(usage({ model: 'b' }));
				}),
				runWithModelCallContext(other, async () => reportModelUsage(usage({ model: 'c' }))),
			]);

			const contextByModel = Object.fromEntries(
				records.map((record) => [record.model, record.context]),
			);
			expect(contextByModel).toEqual({ a: inner, b: nodeContext, c: other });
		});

		it('keeps the scope when no sink is set yet, so a sink set later gets the caller', async () => {
			await runWithModelCallContext(nodeContext, async () => {
				await Promise.resolve();
				expect(getModelCallContext()).toEqual(nodeContext);

				useCollectingSink();
				reportModelUsage(usage());
			});

			expect(records.map((record) => record.context)).toEqual([nodeContext]);
		});

		it('accepts the node context of n8n-workflow as a call context', () => {
			// n8n-workflow keeps its own copy of the type. The type check fails when the two differ.
			expectTypeOf<ModelUsageNodeContext>().toExtend<ModelCallContext>();
		});

		it('keeps the record and the sink of n8n-workflow the same as its own', () => {
			// n8n-workflow keeps its own copy, so nodes can report without this package.
			expectTypeOf<ModelUsageNodeRecord>().toEqualTypeOf<ModelUsageRecord>();
			expectTypeOf<ModelUsageSink>().toExtend<ModelUsageNodeSink>();
		});

		it('adds fields to the current scope, so later reports carry them', async () => {
			useCollectingSink();

			await runWithModelCallContext({ callerType: 'instance-ai', threadId: 't-1' }, async () => {
				enrichModelCallContext({ projectId: 'project-1' });
				reportModelUsage(usage());
			});
			// Outside a scope there is nothing to add to.
			enrichModelCallContext({ projectId: 'outside' });
			reportModelUsage(usage());

			expect(records.map((record) => record.context)).toEqual([
				{ callerType: 'instance-ai', threadId: 't-1', projectId: 'project-1' },
				{ callerType: 'unknown' },
			]);
		});

		it('keeps a field of the scope when enrichment gives it as undefined', async () => {
			useCollectingSink();

			await runWithModelCallContext({ callerType: 'instance-ai', threadId: 't-1' }, async () => {
				enrichModelCallContext({ threadId: undefined, projectId: 'project-1' });
				reportModelUsage(usage());
			});

			expect(records.map((record) => record.context)).toEqual([
				{ callerType: 'instance-ai', threadId: 't-1', projectId: 'project-1' },
			]);
		});

		it('keeps the caller object and earlier records unchanged when the scope is enriched', async () => {
			useCollectingSink();
			const shared: ModelCallContext = { callerType: 'instance-ai' };

			await runWithModelCallContext(shared, async () => {
				reportModelUsage(usage({ model: 'before' }));
				enrichModelCallContext({ threadId: 't-1' });
				reportModelUsage(usage({ model: 'after' }));
			});
			await runWithModelCallContext(shared, async () =>
				reportModelUsage(usage({ model: 'reused' })),
			);

			expect(shared).toEqual({ callerType: 'instance-ai' });
			expect(records.map((record) => record.context)).toEqual([
				{ callerType: 'instance-ai' },
				{ callerType: 'instance-ai', threadId: 't-1' },
				{ callerType: 'instance-ai' },
			]);
		});

		it('shares the sink and the scope with a second copy of the module', async () => {
			useCollectingSink();

			// A process can load the ES and the CommonJS build. Each is a new copy of the module.
			vi.resetModules();
			const copy = await import('../index.js');

			copy.reportModelUsage(usage({ model: 'from-copy' }));
			const scopeSeen = await copy.runWithModelCallContext(nodeContext, async () =>
				getModelCallContext(),
			);

			expect(records.map((record) => record.model)).toEqual(['from-copy']);
			expect(scopeSeen).toEqual(nodeContext);
		});
	});

	describe('providers', () => {
		it.each([
			['google_genai', 'google'],
			['vertexai', 'google-vertex'],
			['google_vertexai', 'google-vertex'],
			['google-vertex-anthropic', 'google-vertex-anthropic'],
			['azure', 'azure-openai'],
			['azure_openai', 'azure-openai'],
			['amazon_bedrock', 'aws-bedrock'],
			['amazon-bedrock', 'aws-bedrock'],
			['moonshot', 'moonshotai'],
			['DashScope', 'alibaba'],
			['openai.responses', 'openai'],
			['constructor', 'constructor'],
		])('maps the provider %s to the catalog host %s', (name, host) => {
			expect(normalizeProvider(name)).toBe(host);
		});

		it.each([
			['googleVertexAiApi', 'google-vertex'],
			['azureOpenAiApi', 'azure-openai'],
			['moonshotApi', 'moonshotai'],
			['deepSeekApi', 'deepseek'],
			// Both nodes use the OpenAI client, so LangChain would name `openai`.
			['databricksOAuth2Api', 'databricks'],
			['customModelEndpointApi', 'custom-endpoint'],
			['httpHeaderAuth', undefined],
			['toString', undefined],
			[undefined, undefined],
		])('maps the credential type %s to the host %s', (credentialType, host) => {
			expect(providerFromCredential(credentialType)).toBe(host);
		});
	});

	describe('credentialFromNode', () => {
		const openAiAndHeader: INodeCredentials = {
			openAiApi: { id: 'cred-openai', name: 'OpenAI' },
			httpHeaderAuth: { id: 'cred-header', name: 'Header' },
		};

		it('picks the slot of the given credential type', () => {
			expect(credentialFromNode(openAiAndHeader, 'httpHeaderAuth')).toEqual({ id: 'cred-header' });
		});

		it('picks the only model credential when no type is given', () => {
			expect(credentialFromNode(openAiAndHeader)).toEqual({ id: 'cred-openai' });
		});

		it('picks the only credential of a node without a model credential, such as Bedrock or Vertex', () => {
			expect(credentialFromNode({ aws: { id: 'cred-aws', name: 'AWS' } })).toEqual({
				id: 'cred-aws',
			});
			expect(credentialFromNode({ googleApi: { id: 'cred-google', name: 'Google' } })).toEqual({
				id: 'cred-google',
			});
		});

		it('leaves the credential out when the choice is not clear', () => {
			const twoModelCredentials: INodeCredentials = {
				openAiApi: { id: 'cred-openai', name: 'OpenAI' },
				anthropicApi: { id: 'cred-anthropic', name: 'Anthropic' },
			};

			expect(credentialFromNode(twoModelCredentials)).toBeUndefined();
			expect(credentialFromNode(openAiAndHeader, 'toString')).toBeUndefined();
			expect(credentialFromNode(undefined)).toBeUndefined();
			// Two credentials and none of them a model credential.
			expect(
				credentialFromNode({
					aws: { id: 'cred-aws', name: 'AWS' },
					httpHeaderAuth: { id: 'cred-header', name: 'Header' },
				}),
			).toBeUndefined();
		});

		it('marks a slot that Gateway credits pay for, without an ID', () => {
			const gateway: INodeCredentials = {
				openAiApi: { id: null, name: 'Gateway', __aiGatewayManaged: true },
			};

			expect(credentialFromNode(gateway)).toEqual({ managedBy: 'aiGateway' });
		});
	});

	it.each([
		[{ id: 'cred-1' }, true],
		[{ managedBy: 'aiGateway' }, true],
		[{ managedBy: 'assistant' }, true],
		[{ managedBy: 'other' }, false],
		[{ id: 1 }, false],
		['cred-1', false],
		[undefined, false],
	])('accepts only known credential shapes: %o is %s', (value, expected) => {
		expect(isModelUsageCredential(value)).toBe(expected);
	});
});
