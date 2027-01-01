import { createTeamProject, testDb } from '@n8n/backend-test-utils';
import {
	type CredentialsEntity,
	Folder,
	TagEntity,
	WorkflowTagMapping,
	subscribers,
	SharedWorkflow,
	WorkflowDependency,
	WorkflowEntity,
	WorkflowHistory,
	WorkflowPublishHistory,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { Credentials, InstanceSettings } from 'n8n-core';
import { HttpHeaderAuth } from 'n8n-nodes-base/credentials/HttpHeaderAuth.credentials';
import { Code } from 'n8n-nodes-base/nodes/Code/Code.node';
import { DateTime } from 'n8n-nodes-base/nodes/DateTime/DateTime.node';
import { ExecutionData } from 'n8n-nodes-base/nodes/ExecutionData/ExecutionData.node';
import { Html } from 'n8n-nodes-base/nodes/Html/Html.node';
import { HttpRequest } from 'n8n-nodes-base/nodes/HttpRequest/HttpRequest.node';
import { If } from 'n8n-nodes-base/nodes/If/If.node';
import { Webhook } from 'n8n-nodes-base/nodes/Webhook/Webhook.node';
import { ManualTrigger } from 'n8n-nodes-base/nodes/ManualTrigger/ManualTrigger.node';
import { Markdown } from 'n8n-nodes-base/nodes/Markdown/Markdown.node';
import { Merge } from 'n8n-nodes-base/nodes/Merge/Merge.node';
import { NoOp } from 'n8n-nodes-base/nodes/NoOp/NoOp.node';
import { RenameKeys } from 'n8n-nodes-base/nodes/RenameKeys/RenameKeys.node';
import { Set as EditFields } from 'n8n-nodes-base/nodes/Set/Set.node';
import { Aggregate } from 'n8n-nodes-base/nodes/Transform/Aggregate/Aggregate.node';
import { Limit } from 'n8n-nodes-base/nodes/Transform/Limit/Limit.node';
import { RemoveDuplicates } from 'n8n-nodes-base/nodes/Transform/RemoveDuplicates/RemoveDuplicates.node';
import { Sort } from 'n8n-nodes-base/nodes/Transform/Sort/Sort.node';
import { SplitOut } from 'n8n-nodes-base/nodes/Transform/SplitOut/SplitOut.node';
import { Summarize } from 'n8n-nodes-base/nodes/Transform/Summarize/Summarize.node';
import { Xml } from 'n8n-nodes-base/nodes/Xml/Xml.node';
import type { INode, IConnections, INodeType, IVersionedNodeType } from 'n8n-workflow';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { v5 as uuid } from 'uuid';
import { onTestFinished } from 'vitest';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { WorkflowIndexService } from '@/modules/workflow-index';
import { createCredentials, shareCredentialWithProjects } from '@test-integration/db/credentials';
import { createOwnerWithApiKey } from '@test-integration/db/users';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';

import { setupPublicationRuntime } from './package-publication-runtime';

// N8N_PACKAGE_PUBLISH=stable keeps each webhook path. Use rotate to replace the routes.
const publication = process.env.N8N_PACKAGE_PUBLISH;

// The mixed case repeats this distribution. Each workflow has different node IDs and URLs.
const mixedWidths = [12, 20, 25, 30, 40, 50, 75, 100, 150, 250];

// N8N_PACKAGE_PROFILE=varied adds a different transform after each branch and rotates credentials.
const varied = process.env.N8N_PACKAGE_PROFILE === 'varied';
type Transform = [
	type: INodeType | IVersionedNodeType,
	version: number,
	parameters: INode['parameters'],
];
const transforms: Transform[] = varied
	? [
			[
				new Sort(),
				1,
				{ sortFieldsUi: { sortField: [{ fieldName: 'email', order: 'ascending' }] } },
			],
			[new Limit(), 1, { maxItems: 50, keep: 'firstItems' }],
			[new RenameKeys(), 1, { keys: { key: [{ currentKey: 'id', newKey: 'customerId' }] } }],
			[new DateTime(), 2, { operation: 'getCurrentDate', outputFieldName: 'syncedAt' }],
			[new RemoveDuplicates(), 2, { operation: 'removeDuplicateInputItems', compare: 'allFields' }],
			[new Aggregate(), 1, { aggregate: 'aggregateAllItemData', destinationFieldName: 'records' }],
			[new SplitOut(), 1.1, { fieldToSplitOut: 'records', include: 'allOtherFields' }],
			[
				new Summarize(),
				1.1,
				{ fieldsToSummarize: { values: [{ field: 'email', aggregation: 'count' }] } },
			],
			[new Html(), 1.3, { operation: 'generateHtmlTemplate', html: '=<p>{{ $json.email }}</p>' }],
			[
				new Markdown(),
				1,
				{ mode: 'htmlToMarkdown', html: '={{ $json.html }}', destinationKey: 'note' },
			],
			[
				new ExecutionData(),
				1.1,
				{ dataToSave: { values: [{ key: 'customer', value: '={{ $json.id }}' }] } },
			],
			[
				new Xml(),
				1,
				{ mode: 'jsonToxml', dataPropertyName: 'xml', options: { rootName: 'customer' } },
			],
		]
	: [];

function webhookPath(node: INode) {
	const { path } = node.parameters;
	if (typeof path !== 'string') throw new Error('Expected a webhook path');
	return path;
}

function buildWorkflow(index: number, width: number, credentials: CredentialsEntity[]) {
	const nodes: INode[] = [];
	const connections: IConnections = {};
	const add = (
		label: string,
		type: string,
		typeVersion: number,
		parameters: INode['parameters'],
		y = 0,
	) => {
		const id = uuid(index + '/' + nodes.length, uuid.URL);
		const node: INode = {
			id,
			name: label + ' ' + nodes.length,
			type: 'n8n-nodes-base.' + type,
			typeVersion,
			position: [nodes.length * 220, y],
			parameters,
		};
		nodes.push(node);
		return node;
	};
	const connect = (source: INode, target: INode, output = 0, input = 0) => {
		const main = (connections[source.name] ??= { main: [] }).main;
		main[output] = [{ node: target.name, type: 'main', index: input }];
	};
	const edit = (name: string, value: string, y = 0) =>
		add(
			'Map ' + name,
			'set',
			3.4,
			{
				assignments: {
					assignments: [
						{ id: uuid(index + '/field/' + nodes.length, uuid.URL), name, value, type: 'string' },
					],
				},
				includeOtherFields: true,
				options: {},
			},
			y,
		);

	let previous = publication
		? add('Start sync', 'webhook', 2, {
				httpMethod: 'GET',
				path: 'benchmark-' + index,
				responseMode: 'onReceived',
				options: {},
			})
		: add('Start sync', 'manualTrigger', 1, {});
	if (publication) previous.webhookId = uuid('hook' + index, uuid.URL);
	let batch = 0;
	while (nodes.length < width) {
		const step = nodes.length;
		const request = add('Fetch customer', 'httpRequest', 4.2, {
			url: 'https://example.invalid/accounts/' + index + '/customers/' + step,
			authentication: 'genericCredentialType',
			genericAuthType: 'httpHeaderAuth',
			sendQuery: true,
			queryParameters: { parameters: [{ name: 'cursor', value: '={{ $json.cursor ?? "" }}' }] },
			options: { timeout: 10000 },
		});
		if (varied && batch % 4 === 0) {
			request.parameters.method = 'POST';
			request.parameters.sendBody = true;
			request.parameters.specifyBody = 'json';
			request.parameters.jsonBody = JSON.stringify({
				customers: Array.from({ length: 48 }, (_, i) => ({
					id: uuid(request.id + '/' + i, uuid.URL),
					fields: ['email', 'status', 'updatedAt'],
				})),
			});
		}
		const credential = credentials[(index + batch) % credentials.length];
		request.credentials = { httpHeaderAuth: { id: credential.id, name: credential.name } };
		connect(previous, request);
		previous = request;
		if (width - nodes.length < 4) {
			while (nodes.length < width) {
				const next = edit('recordId' + nodes.length, '={{ $json.id }}');
				connect(previous, next);
				previous = next;
			}
			break;
		}
		const branch = add('Has email', 'if', 2.2, {
			conditions: {
				options: { caseSensitive: true, typeValidation: 'strict', version: 2 },
				conditions: [
					{
						id: uuid(request.id, uuid.URL),
						leftValue: '={{ $json.email }}',
						rightValue: '',
						operator: { type: 'string', operation: 'notEmpty', singleValue: true },
					},
				],
				combinator: 'and',
			},
			options: {},
		});
		const clean = add(
			'Normalize email',
			'code',
			2,
			{
				jsCode:
					'return $input.all().map(({ json }) => ({ json: { ...json, email: json.email.trim().toLowerCase() } }));',
			},
			-160,
		);
		const missing = edit('status', 'Needs review', 160);
		const merge = add('Collect results', 'merge', 3.2, { mode: 'append' });
		connect(request, branch);
		connect(branch, clean);
		connect(branch, missing, 1);
		connect(clean, merge);
		connect(missing, merge, 0, 1);
		previous = merge;
		if (varied && nodes.length < width) {
			const [type, version, parameters] = transforms[(index + batch) % transforms.length];
			const { displayName, name } = type.description;
			previous = add(displayName, name, version, structuredClone(parameters));
			connect(merge, previous);
		}
		batch++;
	}
	return { nodes, connections };
}

// N8N_PACKAGE_BENCH=100x100,500xmixed N8N_PACKAGE_RUNS=3 pnpm test:postgres n8n-packages.benchmark --maxWorkers=1 --silent=false
const simple = process.env.N8N_PACKAGE_PROFILE === 'noop';
// Re-import into an existing project. Change all graphs, every other graph or none.
const updateMode = process.env.N8N_PACKAGE_UPDATES;
if (updateMode && !['changed', 'parameters', 'mixed', 'identical'].includes(updateMode)) {
	throw new Error('Use changed, parameters, mixed or identical for N8N_PACKAGE_UPDATES');
}
if (
	publication &&
	(!['stable', 'rotate'].includes(publication) || simple || updateMode !== 'parameters')
)
	throw new Error('Use stable or rotate with parameter updates and HTTP workflows');
const cases = process.env.N8N_PACKAGE_BENCH?.split(',') ?? [];
const runs = Number(process.env.N8N_PACKAGE_RUNS ?? 3);
if (!Number.isSafeInteger(runs) || runs < 1)
	throw new Error('Use a positive integer for N8N_PACKAGE_RUNS');

function buildChain(width: number) {
	const nodes: INode[] = Array.from({ length: width }, (_, i) => ({
		id: uuid('node' + i, uuid.URL),
		name: 'NoOp ' + i,
		type: 'n8n-nodes-base.noOp',
		typeVersion: 1,
		position: [i * 200, 0],
		parameters: {},
	}));
	const connections: IConnections = {};
	for (let i = 1; i < width; ++i) {
		connections[nodes[i - 1].name] = {
			main: [[{ node: nodes[i].name, type: 'main', index: 0 }]],
		};
	}
	return { nodes, connections };
}

describe.runIf(cases.length > 0)('Package round trip via the public API', () => {
	let runtime: Awaited<ReturnType<typeof setupPublicationRuntime>> | undefined;
	const server = setupTestServer({ endpointGroups: ['publicApi'] });

	beforeAll(async () => {
		await initNodeTypes({
			'n8n-nodes-base.noOp': { type: new NoOp(), sourcePath: '' },
			// The test loader only accepts the legacy type. Keep the context API instance intact.
			'n8n-nodes-base.webhook': { type: new Webhook() as unknown as INodeType, sourcePath: '' },
			'n8n-nodes-base.manualTrigger': { type: new ManualTrigger(), sourcePath: '' },
			'n8n-nodes-base.httpRequest': { type: new HttpRequest(), sourcePath: '' },
			'n8n-nodes-base.if': { type: new If(), sourcePath: '' },
			'n8n-nodes-base.code': { type: new Code(), sourcePath: '' },
			'n8n-nodes-base.set': { type: new EditFields(), sourcePath: '' },
			'n8n-nodes-base.merge': { type: new Merge(), sourcePath: '' },
			...Object.fromEntries(
				transforms.map(([type]) => [
					'n8n-nodes-base.' + type.description.name,
					{ type, sourcePath: '' },
				]),
			),
		});
		Container.get(LoadNodesAndCredentials).loaded.credentials.httpHeaderAuth = {
			type: new HttpHeaderAuth(),
			sourcePath: '',
		};
		Container.get(InstanceSettings).markAsLeader();
		Container.get(WorkflowIndexService).init();
		if (publication) runtime = await setupPublicationRuntime();
	});

	afterAll(async () => await runtime?.close());

	it.each(cases)(
		'exports and restores %s',
		async (size) => {
			server.license.enable('feat:folders');
			server.license.enable('feat:sharing');
			const match = /^(\d+)x(\d+|mixed)$/.exec(size);
			if (!match) throw new Error('Use a size such as 100x200 or 1000xmixed');
			const [, amount, width] = match;
			const count = Number(amount);
			const widths = Array.from({ length: count }, (_, i) =>
				width === 'mixed' ? mixedWidths[i % mixedWidths.length] : Number(width),
			);
			const nodeCount = widths.reduce((a, b) => a + b, 0);
			expect(count).toBeGreaterThan(0);
			expect(Math.min(...widths)).toBeGreaterThan(0);
			await testDb.truncate(['SharedCredentials', 'CredentialsEntity', 'TagEntity']);
			const owner = await createOwnerWithApiKey();
			const agent = server.publicApiAgentFor(owner);
			const db = Container.get(DataSource);
			const source = await createTeamProject('Source', owner);
			const folder = await db.manager.save(Folder, {
				id: 'benchmarkFolder1',
				name: 'Benchmark',
				resourceType: 'workflow',
				homeProject: source,
			});
			const credentials: CredentialsEntity[] = [];
			const credentialCount = simple ? 0 : varied ? 16 : 1;
			for (let i = 1; i <= credentialCount; i++) {
				const id = 'benchmarkHeader' + i.toString(36);
				const name = varied ? 'Customer records ' + i : 'Customer records';
				const header = new Credentials({ id, name }, 'httpHeaderAuth');
				await header.setData({ name: 'X-Account', value: varied ? 'fixture' + i : 'fixture' });
				credentials.push(await createCredentials({ ...header.getDataToSave(), id }, source));
			}
			const tag = simple
				? undefined
				: await db.manager.save(TagEntity, { id: 'benchmarkTag0001', name: 'Customer sync' });
			const fixtures = widths.map((n, i) =>
				simple ? buildChain(n) : buildWorkflow(i, n, credentials),
			);
			const byId = new Map<string, (typeof fixtures)[number]>();
			for (let i = 0; i < count; i += 200) {
				const batch = Array.from({ length: Math.min(200, count - i) }, (_, j) => ({
					id: uuid('workflow' + (i + j), uuid.URL).slice(0, 16),
					name: 'Workflow ' + (i + j),
					versionId: uuid('version' + (i + j), uuid.URL),
					...fixtures[i + j],
					active: false,
					parentFolder: folder,
				}));
				for (const [j, { id }] of batch.entries()) byId.set(id, fixtures[i + j]);
				await db
					.createQueryBuilder()
					.insert()
					.into(WorkflowEntity)
					.values(batch)
					.updateEntity(false)
					.execute();
				if (tag) {
					await db.manager.insert(
						WorkflowTagMapping,
						batch.map(({ id }) => ({ workflowId: id, tagId: tag.id })),
					);
				}
				await db.manager.insert(
					SharedWorkflow,
					batch.map(({ id }) => ({
						workflowId: id,
						projectId: source.id,
						role: 'workflow:owner' as const,
					})),
				);
			}

			const expectedUses = new Set<string>();
			for (const [id, { nodes }] of byId) {
				for (const node of nodes) {
					if (node.type === 'n8n-nodes-base.webhook')
						expectedUses.add(
							[id, 'webhookPath', webhookPath(node), node.typeVersion, node.id].join('/'),
						);
					expectedUses.add([id, 'nodeType', node.type, node.typeVersion, node.id].join('/'));
					for (const credential of Object.values(node.credentials ?? {})) {
						expectedUses.add(
							[id, 'credentialId', credential.id, node.typeVersion, node.id].join('/'),
						);
					}
				}
			}

			async function measure<T>(op: () => Promise<T>) {
				let queries = 0;
				const original = db.logger;
				const logger = Object.create(original) as typeof original;
				logger.logQuery = () => {
					queries++;
				};
				db.logger = logger;
				try {
					const start = performance.now();
					const result = await op();
					return { result, start, ms: Math.round(performance.now() - start), queries };
				} finally {
					db.logger = original;
				}
			}

			const exportFolder = async () =>
				await agent
					.post('/n8n-packages/export')
					.buffer(true)
					.parse((res, callback) => {
						const chunks: Buffer[] = [];
						res.on('data', (chunk: Buffer) => chunks.push(chunk));
						res.on('end', () => callback(null, Buffer.concat(chunks)));
					})
					.send({ folderIds: [folder.id], includeVariableValues: false, includeTags: !simple });
			const clear = async () => {
				if (runtime) {
					await db
						.createQueryBuilder()
						.update(WorkflowEntity)
						.set({ activeVersionId: null })
						.execute();
					await testDb.truncate([
						'WorkflowPublicationTriggerStatus',
						'WorkflowPublicationOutbox',
						'WorkflowPublishedVersion',
						'WebhookEntity',
						'WorkflowPublishHistory',
					]);
				}
				await testDb.truncate(['SharedWorkflow', 'WorkflowHistory', 'WorkflowEntity', 'Folder']);
			};
			const verifyRuntime = async (graphs: typeof byId, versions: Map<string, string>) => {
				if (!runtime) return;
				await runtime.verify(
					[...graphs].map(([id, { nodes }]) => ({
						id,
						versionId: versions.get(id)!,
						path: webhookPath(nodes[0]),
						nodeName: nodes[0].name,
						nodeId: nodes[0].id,
						oldPath:
							publication === 'rotate' && graphs === byId
								? webhookPath(nodes[0]) + '-earlier'
								: undefined,
					})),
				);
			};
			const expectPublished = (entries: { publishing: { state: string; error?: string } }[]) => {
				expect(entries).toHaveLength(count);
				for (const { publishing } of entries)
					expect(publishing.state, publishing.error).toBe('published');
			};
			let archive: Buffer = Buffer.alloc(0);
			for (let run = 0; run <= runs; ++run) {
				const { result, ms, queries } = await measure(exportFolder);
				archive = result.body;
				expect(result.statusCode, archive.subarray(0, 300).toString()).toBe(200);
				expect(JSON.parse(result.headers['x-n8n-export-counts']).workflows).toBe(count);
				console.log(
					'PACKAGE',
					JSON.stringify({
						size,
						nodeCount,
						op: 'export',
						run,
						ms,
						queries,
						bytes: archive.length,
						sha256: createHash('sha256').update(archive).digest('hex'),
					}),
				);
			}
			// Export an earlier revision for the target. A changed node ID makes a stale index visible.
			const earlier = new Map(byId);
			let seed = archive;
			if (updateMode && updateMode !== 'identical') {
				let i = 0;
				for (const [id, graph] of byId) {
					if (updateMode === 'mixed' && i++ % 2 === 1) continue;
					const previous = structuredClone(graph);
					const last =
						previous.nodes.findLast((node) => node.credentials) ??
						previous.nodes[previous.nodes.length - 1];
					if (updateMode !== 'parameters') last.id = uuid(last.id + '/earlier', uuid.URL);
					if (last.credentials) last.parameters.url = 'https://example.invalid/previous/' + id;
					else last.parameters.message = 'Earlier';
					if (publication === 'rotate')
						previous.nodes[0].parameters.path = webhookPath(previous.nodes[0]) + '-earlier';
					earlier.set(id, previous);
					await db.manager.update(WorkflowEntity, id, { nodes: previous.nodes });
				}
				const result = await exportFolder();
				expect(result.statusCode).toBe(200);
				seed = result.body;
			}
			// The API retains the source IDs. Clear the isolated test database before each import.
			await clear();
			// The production subscriber is off during test fixture setup.
			const guard = new subscribers.WorkflowEntitySubscriber(true);
			db.subscribers.push(guard);
			onTestFinished(() => {
				db.subscribers.splice(db.subscribers.indexOf(guard), 1);
			});
			const waitForDraftIndex = async () => {
				await vi.waitFor(
					async () => {
						const indexed = await db.manager
							.createQueryBuilder(WorkflowDependency, 'dep')
							.innerJoin(
								WorkflowEntity,
								'wf',
								'wf.id = dep.workflowId AND wf.versionCounter = dep.workflowVersionId',
							)
							.select('COUNT(DISTINCT dep.workflowId)', 'total')
							.where('dep.dependencyType = :type', { type: 'nodeType' })
							.andWhere('dep.publishedVersionId IS NULL')
							.getRawOne<{ total: string | number }>();
						expect(Number(indexed?.total)).toBe(count);
					},
					{ interval: 5, timeout: 30_000 },
				);
			};
			for (let run = 0; run <= runs; ++run) {
				const project = await createTeamProject('Target ' + run, owner);
				for (const credential of credentials)
					await shareCredentialWithProjects(credential, [project]);
				const oldVersionIds = new Map<string, string>();
				if (updateMode) {
					const startCount = runtime?.processed ?? 0;
					const initial = await agent
						.post('/n8n-packages/import')
						.field('projectId', project.id)
						.field('conflictPolicy', 'skip')
						.field('idPolicy', 'source')
						.field('publishingPolicy', publication ? 'publish-all' : 'preserve-published-state')
						.attach('package', seed, 'seed.n8np');
					expect(initial.statusCode, initial.body.message).toBe(200);
					if (runtime) {
						expectPublished(initial.body.workflows);
						await runtime.waitForCompletions(startCount + count);
					}
					const existing = await db.manager.find(WorkflowEntity, {
						select: ['id', 'versionId', 'activeVersionId', 'nodes', 'connections'],
					});
					expect(existing).toHaveLength(count);
					for (const { id, versionId, activeVersionId, nodes, connections } of existing) {
						if (runtime) expect(activeVersionId).toBe(versionId);
						expect(isDeepStrictEqual({ nodes, connections }, earlier.get(id)), id).toBe(true);
						oldVersionIds.set(id, versionId);
					}
					await verifyRuntime(earlier, oldVersionIds);
					await waitForDraftIndex();
				}
				const prior = runtime?.processed ?? 0;
				const { result, start, ms, queries } = await measure(
					async () =>
						await agent
							.post('/n8n-packages/import')
							.field('projectId', project.id)
							.field('conflictPolicy', updateMode ? 'new-version' : 'skip')
							.field('idPolicy', 'source')
							.field('publishingPolicy', publication ? 'publish-all' : 'preserve-published-state')
							.attach('package', archive, 'export.n8np'),
				);
				expect(result.statusCode, result.body.message).toBe(200);
				const processedAtResponse = runtime ? runtime.processed - prior : undefined;
				if (runtime) await runtime.waitForCompletions(prior + count);
				const liveMs = runtime ? Math.round(performance.now() - start) : undefined;
				if (runtime) expectPublished(result.body.workflows);
				await waitForDraftIndex();
				const indexedMs = Math.round(performance.now() - start);
				expect(result.body.workflows).toHaveLength(count);
				expect(
					result.body.workflows.every(
						(w: { status: string; projectId: string; parentFolderId: string }) =>
							w.status === (updateMode ? 'updated' : 'created') &&
							w.projectId === project.id &&
							w.parentFolderId === folder.id,
					),
				).toBe(true);
				expect(
					await db.manager.countBy(SharedWorkflow, {
						projectId: project.id,
						role: 'workflow:owner',
					}),
				).toBe(count);
				const changed = updateMode
					? [...byId].filter(([id, graph]) => earlier.get(id) !== graph).length
					: 0;
				expect(await db.manager.count(WorkflowHistory)).toBe(count + changed);
				const missing = new Set(expectedUses);
				const publishedMissing = new Set(runtime ? expectedUses : []);
				const publishedIds = new Map<string, string>();
				const dependencies = await db.manager.find(WorkflowDependency, {
					select: [
						'workflowId',
						'publishedVersionId',
						'dependencyType',
						'dependencyKey',
						'dependencyInfo',
					],
				});
				for (const {
					workflowId,
					publishedVersionId,
					dependencyType,
					dependencyKey,
					dependencyInfo,
				} of dependencies) {
					if (publishedVersionId) {
						if (publishedIds.has(workflowId) && publishedIds.get(workflowId) !== publishedVersionId)
							throw new Error('Stale publication index');
						publishedIds.set(workflowId, publishedVersionId);
					}
					const { nodeId, nodeVersion } = dependencyInfo ?? {};
					const key = [workflowId, dependencyType, dependencyKey, nodeVersion, nodeId].join('/');
					if (!(publishedVersionId ? publishedMissing : missing).delete(key))
						throw new Error('Unexpected dependency ' + key);
				}
				expect(missing.size).toBe(0);
				expect(publishedMissing.size).toBe(0);
				if (tag)
					expect(await db.manager.countBy(WorkflowTagMapping, { tagId: tag.id })).toBe(count);
				const saved = await db.manager.find(WorkflowEntity, {
					select: [
						'id',
						'sourceWorkflowId',
						'versionId',
						'activeVersionId',
						'nodes',
						'connections',
					],
				});
				expect(saved).toHaveLength(count);
				const versionsById = new Map<string, string>();
				for (const {
					id,
					versionId,
					activeVersionId,
					sourceWorkflowId,
					nodes,
					connections,
				} of saved) {
					if (runtime) {
						expect(activeVersionId).toBe(versionId);
						expect(publishedIds.get(id)).toBe(versionId);
					}
					expect(sourceWorkflowId).toBe(id);
					versionsById.set(id, versionId);
					if (updateMode)
						expect(versionId !== oldVersionIds.get(id)).toBe(earlier.get(id) !== byId.get(id));
					expect(isDeepStrictEqual({ nodes, connections }, byId.get(id)), id).toBe(true);
				}
				await verifyRuntime(byId, versionsById);
				if (runtime) {
					const history = await db.manager.find(WorkflowPublishHistory);
					const events = new Set(
						history.map((h) => [h.workflowId, h.event, h.versionId].join('/')),
					);
					expect(history).toHaveLength(count * 3);
					for (const [id, version] of versionsById) {
						for (const event of ['activated', 'deactivated'])
							expect(events.has([id, event, oldVersionIds.get(id)].join('/'))).toBe(true);
						expect(events.has([id, 'activated', version].join('/'))).toBe(true);
					}
				}
				const versions = await db.manager.find(WorkflowHistory, {
					select: ['workflowId', 'versionId', 'nodes', 'connections'],
				});
				for (const { workflowId, versionId, nodes, connections } of versions) {
					const current = versionsById.get(workflowId) === versionId;
					if (!current) expect(versionId).toBe(oldVersionIds.get(workflowId));
					expect(
						isDeepStrictEqual({ nodes, connections }, (current ? byId : earlier).get(workflowId)),
						workflowId,
					).toBe(true);
				}
				console.log(
					'PACKAGE',
					JSON.stringify({
						size,
						nodeCount,
						op: 'import',
						publication,
						liveMs,
						processedAtResponse,
						concurrency: runtime?.concurrency,
						updateMode,
						changed,
						run,
						ms,
						indexedMs,
						queries,
						indexRows: dependencies.length,
					}),
				);
				await clear();
			}
		},
		600_000,
	);
});
