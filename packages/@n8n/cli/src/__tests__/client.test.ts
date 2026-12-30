import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

import { ApiError, N8nClient } from '../client';

function jsonResponse(status: number, body: unknown): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: '',
		headers: new Headers([['content-type', 'application/json']]),
		json: vi.fn().mockResolvedValue(body),
		text: vi.fn().mockResolvedValue(JSON.stringify(body)),
		arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
	} as unknown as Response;
}

/** The method and URL of each request the client made, in order. */
function requestLines(mock: Mock): string[] {
	return (mock.mock.calls as Array<[string, RequestInit]>).map(
		([url, init]) => `${init.method} ${url}`,
	);
}

function binaryResponse(status: number, bytes: Uint8Array): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: '',
		headers: new Headers([['content-type', 'application/gzip']]),
		json: vi.fn().mockRejectedValue(new Error('not json')),
		text: vi.fn().mockResolvedValue(''),
		arrayBuffer: vi
			.fn()
			.mockResolvedValue(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
	} as unknown as Response;
}

describe('N8nClient', () => {
	const fetchMock = vi.fn();
	let client: N8nClient;

	beforeEach(() => {
		vi.stubGlobal('fetch', fetchMock);
		fetchMock.mockReset();
		fetchMock.mockResolvedValue(jsonResponse(200, {}));
		client = new N8nClient({ baseUrl: 'https://n8n.example.com', apiKey: 'test-key' });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	describe('request headers', () => {
		function getHeadersFromMockCall(): Headers {
			const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
			return init.headers as Headers;
		}

		it('sends the n8n CLI client header', async () => {
			await client.getWorkflow('workflow-1');

			expect(fetchMock).toHaveBeenCalledOnce();
			expect(getHeadersFromMockCall().get('x-n8n-client')).toBe('n8n-cli');
		});

		// The multi-part request code path adjusts the headers, so we assert the client remains.
		it('sends the n8n CLI client header with a multipart body', async () => {
			await client.importPackage(
				{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
				{ conflictPolicy: 'fail' },
			);

			expect(fetchMock).toHaveBeenCalledOnce();
			expect(getHeadersFromMockCall().get('x-n8n-client')).toBe('n8n-cli');
		});
	});

	// CONTEXT-699: instances can mount the public API under a custom
	// N8N_PUBLIC_API_ENDPOINT, so the client must not assume `/api/v1`.
	describe('public API endpoint', () => {
		it('sends requests to /api/v1 by default', async () => {
			await client.getWorkflow('workflow-1');

			expect(requestLines(fetchMock)).toEqual([
				'GET https://n8n.example.com/api/v1/workflows/workflow-1',
			]);
		});

		it('shows the instance URL without the custom API path when it cannot connect', async () => {
			fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
			const customClient = new N8nClient({
				baseUrl: 'https://n8n.example.com/custom-api/v1',
				apiKey: 'test-key',
				apiEndpoint: 'custom-api',
			});

			await expect(customClient.getWorkflow('workflow-1')).rejects.toMatchObject({
				message: 'Could not connect to n8n at https://n8n.example.com',
			});
		});

		it.each([
			['https://n8n.example.com', 'custom-api'],
			['https://n8n.example.com/', '/custom-api/'],
			['https://n8n.example.com/custom-api/v1', 'custom-api'],
			['https://n8n.example.com/custom-api/v1/', '/custom-api'],
		])('uses the API endpoint option with %s and %s', async (baseUrl, apiEndpoint) => {
			const customClient = new N8nClient({ baseUrl, apiKey: 'test-key', apiEndpoint });

			await customClient.getWorkflow('workflow-1');

			expect(requestLines(fetchMock)).toEqual([
				'GET https://n8n.example.com/custom-api/v1/workflows/workflow-1',
			]);
		});

		it.each([
			['https://n8n.example.com/api/v1', undefined],
			['https://n8n.example.com/api/v1', 'custom-api'],
		])('uses the full default API URL %s as is with endpoint %s', async (baseUrl, apiEndpoint) => {
			const customClient = new N8nClient({ baseUrl, apiKey: 'test-key', apiEndpoint });

			await customClient.getWorkflow('workflow-1');

			expect(requestLines(fetchMock)).toEqual([
				'GET https://n8n.example.com/api/v1/workflows/workflow-1',
			]);
		});

		it.each([
			['https://example.com/n8n/v1', 'https://example.com/n8n/v1/api/v1/workflows/workflow-1'],
			['https://n8n/v1', 'https://n8n/v1/api/v1/workflows/workflow-1'],
		])('appends the API path to the instance URL %s', async (baseUrl, expectedUrl) => {
			const customClient = new N8nClient({ baseUrl, apiKey: 'test-key' });

			await customClient.getWorkflow('workflow-1');

			expect(requestLines(fetchMock)).toEqual([`GET ${expectedUrl}`]);
		});

		it('keeps the instance path when it appends the API endpoint', async () => {
			const customClient = new N8nClient({
				baseUrl: 'https://example.com/n8n',
				apiKey: 'test-key',
				apiEndpoint: 'custom-api',
			});

			await customClient.getWorkflow('workflow-1');

			expect(requestLines(fetchMock)).toEqual([
				'GET https://example.com/n8n/custom-api/v1/workflows/workflow-1',
			]);
		});
	});

	describe('packages', () => {
		describe('Preference package fields', () => {
			it('sends export selection and collection inclusion', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));
				await client.exportPackage({
					projectIds: ['project'],
					preferenceIds: ['id'],
					includePreferences: true,
				});
				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(JSON.parse(init.body as string)).toMatchObject({
					preferenceIds: ['id'],
					includePreferences: true,
				});
			});
			it.each(['full', 'selection'])(
				'encodes explicit removal and replacement for %s import',
				async (mode) => {
					fetchMock.mockResolvedValue(jsonResponse(200, { workflows: [] }));
					const file = { buffer: Buffer.from('package'), filename: 'preferences.n8np' };
					if (mode === 'full')
						await client.importPackage(file, {
							conflictPolicy: 'fail',
							preferenceConflictPolicy: 'replace',
							deletedPreferenceIds: ['remove'],
						});
					else
						await client.importPackageSelection(file, {
							selectedProjectId: 'project',
							selectedWorkflowIds: [],
							selectedPreferenceIds: ['keep'],
							preferenceConflictPolicy: 'replace',
							deletedPreferenceIds: ['remove'],
						});
					const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
					const form = init.body as FormData;
					expect(form.get('preferenceConflictPolicy')).toBe('replace');
					expect(form.get('deletedPreferenceIds')).toBe('["remove"]');
					if (mode === 'selection') expect(form.get('selectedPreferenceIds')).toBe('["keep"]');
				},
			);
		});

		describe('promotions', () => {
			it('promotes and applies through the environment routes', async () => {
				const promoted = {
					environmentId: 'env-1',
					counts: {
						workflows: 2,
						folders: 0,
						credentials: 0,
						dataTables: 0,
						variables: 0,
						tags: 0,
					},
					git: { commitSha: 'abc123', branchName: 'main' },
				};
				fetchMock.mockResolvedValue(jsonResponse(200, promoted));

				await expect(
					client.promotePackage('env-1', { commitMessage: 'promote projects', force: true }),
				).resolves.toEqual(promoted);

				fetchMock.mockResolvedValue(jsonResponse(200, { environmentId: 'env-1' }));
				await client.applyPackage('env-1');

				expect(requestLines(fetchMock)).toEqual([
					'POST https://n8n.example.com/api/v1/promotions/environments/env-1/promote',
					'POST https://n8n.example.com/api/v1/promotions/environments/env-1/apply',
				]);

				const [, promoteInit] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(JSON.parse(promoteInit.body as string)).toEqual({
					commitMessage: 'promote projects',
					force: true,
				});
			});

			const expectedSource = {
				environmentId: 'env-1',
				branchName: 'release',
				commitSha: 'a'.repeat(40),
			};
			const expectedPreviewRevision = 'b'.repeat(64);

			it.each([
				{
					title: 'posts apply with an empty body when no expected source is given',
					send: async () => await client.applyPackage('env-1'),
					path: 'apply',
					body: {},
				},
				{
					title: 'posts apply with the expected source and the preview revision in the body',
					send: async () =>
						await client.applyPackage('env-1', expectedSource, expectedPreviewRevision),
					path: 'apply',
					body: { expectedSource, expectedPreviewRevision },
				},
				{
					title: 'posts continue to apply/continue with the expected source in the body',
					send: async () => await client.continueApplyPackage('env-1', expectedSource),
					path: 'apply/continue',
					body: { expectedSource },
				},
				{
					title: 'posts continue with the confirmation and the preview revision',
					send: async () =>
						await client.continueApplyPackage(
							'env-1',
							expectedSource,
							true,
							expectedPreviewRevision,
						),
					path: 'apply/continue',
					body: { expectedSource, confirmDestructiveChanges: true, expectedPreviewRevision },
				},
				{
					title: 'posts continue with the confirmation of the missing dependencies',
					send: async () =>
						await client.continueApplyPackage(
							'env-1',
							expectedSource,
							undefined,
							expectedPreviewRevision,
							true,
						),
					path: 'apply/continue',
					body: { expectedSource, expectedPreviewRevision, confirmMissingDependencies: true },
				},
			])('$title', async ({ send, path, body }) => {
				fetchMock.mockResolvedValue(jsonResponse(200, { status: 'applied' }));

				await send();

				expect(requestLines(fetchMock)).toEqual([
					`POST https://n8n.example.com/api/v1/promotions/environments/env-1/${path}`,
				]);
				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(typeof init.body === 'string' ? JSON.parse(init.body) : init.body).toEqual(body);
			});

			it.each([
				{
					title: 'applies a selection with only the workflow ids by default',
					send: async () =>
						await client.applyProjectSelection('proj-1', { workflowIds: ['wf-1', 'wf-2'] }),
					path: 'apply',
					body: { workflowIds: ['wf-1', 'wf-2'] },
				},
				{
					title: 'applies a selection with credential ids',
					send: async () =>
						await client.applyProjectSelection('proj-1', {
							workflowIds: ['wf-1'],
							credentialIds: ['c-1'],
						}),
					path: 'apply',
					body: { workflowIds: ['wf-1'], credentialIds: ['c-1'] },
				},
				{
					title: 'pins the reviewed source when applying a selection',
					send: async () =>
						await client.applyProjectSelection('proj-1', { workflowIds: ['wf-1'] }, expectedSource),
					path: 'apply',
					body: { workflowIds: ['wf-1'], expectedSource },
				},
				{
					title: 'continues a selection apply against the reviewed source',
					send: async () =>
						await client.continueApplyProjectSelection(
							'proj-1',
							{ workflowIds: ['wf-1'] },
							expectedSource,
						),
					path: 'apply/continue',
					body: { workflowIds: ['wf-1'], expectedSource },
				},
				{
					title:
						'continues a selection apply with the confirmation of destructive data table changes',
					send: async () =>
						await client.continueApplyProjectSelection(
							'proj-1',
							{ workflowIds: ['wf-1'] },
							expectedSource,
							true,
						),
					path: 'apply/continue',
					body: { workflowIds: ['wf-1'], expectedSource, confirmDestructiveChanges: true },
				},
				{
					title: 'continues a selection apply with the confirmation of the missing dependencies',
					send: async () =>
						await client.continueApplyProjectSelection(
							'proj-1',
							{ workflowIds: ['wf-1'] },
							expectedSource,
							undefined,
							undefined,
							true,
						),
					path: 'apply/continue',
					body: { workflowIds: ['wf-1'], expectedSource, confirmMissingDependencies: true },
				},
				{
					title: 'promotes a selection with the reviewed revision and the confirmation',
					send: async () =>
						await client.promoteProjectSelection(
							'proj-1',
							{ workflowIds: ['wf-1'] },
							'promote checkout flow',
							expectedPreviewRevision,
							true,
						),
					path: 'promote',
					body: {
						workflowIds: ['wf-1'],
						commitMessage: 'promote checkout flow',
						expectedPreviewRevision,
						confirmMissingDependencies: true,
					},
				},
				{
					title: 'promotes a selection without a confirmation by default',
					send: async () =>
						await client.promoteProjectSelection('proj-1', { workflowIds: ['wf-1'] }),
					path: 'promote',
					body: { workflowIds: ['wf-1'] },
				},
			])('$title', async ({ send, path, body }) => {
				fetchMock.mockResolvedValue(jsonResponse(200, { status: 'source-changed' }));

				await send();

				expect(requestLines(fetchMock)).toEqual([
					`POST https://n8n.example.com/api/v1/promotions/projects/proj-1/${path}`,
				]);
				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(JSON.parse(init.body as string)).toEqual(body);
			});

			it('promotes the instance with the reviewed revision and the confirmation', async () => {
				const refused = { status: 'missing-dependencies', environmentId: 'env-1' };
				fetchMock.mockResolvedValue(jsonResponse(200, refused));

				await expect(
					client.promotePackage('env-1', {
						expectedPreviewRevision,
						confirmMissingDependencies: true,
					}),
				).resolves.toEqual(refused);

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(JSON.parse(init.body as string)).toEqual({
					expectedPreviewRevision,
					confirmMissingDependencies: true,
				});
			});

			it.each([
				[422, { status: 'missing-dependencies', environmentId: 'env-1' }],
				[409, { status: 'preview-changed', environmentId: 'env-1' }],
			])('returns the result of a Promote that stopped with %i', async (httpStatus, result) => {
				fetchMock.mockResolvedValue(
					jsonResponse(httpStatus, {
						message: 'Nothing was promoted',
						meta: { code: 'promotions-not-completed', result },
					}),
				);

				await expect(client.promotePackage('env-1', {})).resolves.toEqual(result);
			});

			it('throws for a conflict that is not a stopped operation', async () => {
				fetchMock.mockResolvedValue(jsonResponse(409, { message: 'Already connected' }));

				await expect(client.applyPackage('env-1')).rejects.toMatchObject({
					statusCode: 409,
					message: 'Already connected',
				});
			});

			it('reads the check of an instance Promote', async () => {
				const check = { missingDependencies: [], warnings: [], revision: 'c'.repeat(64) };
				fetchMock.mockResolvedValue(jsonResponse(200, check));

				await expect(client.getPromoteCheck('env-1')).resolves.toEqual(check);

				expect(requestLines(fetchMock)).toEqual([
					'GET https://n8n.example.com/api/v1/promotions/environments/env-1/promote/check',
				]);
			});

			describe('list changes', () => {
				beforeEach(() => {
					fetchMock.mockResolvedValue(
						jsonResponse(200, { commitSha: null, resources: [], dependencies: [] }),
					);
				});

				it('requests the preview of the direction', async () => {
					await client.listProjectPromotionChanges('proj-1', 'apply');

					expect(requestLines(fetchMock)).toEqual([
						'GET https://n8n.example.com/api/v1/promotions/projects/proj-1/changes/apply',
					]);
				});
			});

			const settings = { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: true };

			it.each([
				{
					send: async () => await client.getPromotionEnvironment('env-1'),
					request: 'GET https://n8n.example.com/api/v1/promotions/environments/env-1',
					body: undefined,
				},
				{
					send: async () => await client.getPromotionReview('rev-1'),
					request: 'GET https://n8n.example.com/api/v1/promotions/reviews/rev-1',
					body: undefined,
				},
				{
					send: async () => await client.createPromotionEnvironment({ name: 'Production' }),
					request: 'POST https://n8n.example.com/api/v1/promotions/environments',
					body: { name: 'Production' },
				},
				{
					send: async () => await client.updatePromotionEnvironment('env-1', { settings }),
					request: 'PUT https://n8n.example.com/api/v1/promotions/environments/env-1',
					body: { settings },
				},
				{
					send: async () => await client.deletePromotionEnvironment('env-1'),
					request: 'DELETE https://n8n.example.com/api/v1/promotions/environments/env-1',
					body: undefined,
				},
				{
					send: async () => await client.listPromotionEnvironmentProjects('env-1'),
					request: 'GET https://n8n.example.com/api/v1/promotions/environments/env-1/projects',
					body: undefined,
				},
				{
					send: async () => await client.addProjectToPromotionEnvironment('env-1', 'proj-1'),
					request:
						'POST https://n8n.example.com/api/v1/promotions/environments/env-1/projects/proj-1',
					body: undefined,
				},
				{
					send: async () => await client.removeProjectFromPromotionEnvironment('env-1', 'proj-1'),
					request:
						'DELETE https://n8n.example.com/api/v1/promotions/environments/env-1/projects/proj-1',
					body: undefined,
				},
			])(
				'calls the promotion environment and review routes: $request',
				async ({ send, request, body }) => {
					fetchMock.mockResolvedValue(jsonResponse(200, {}));

					await send();

					expect(requestLines(fetchMock)).toEqual([request]);
					const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
					expect(typeof init.body === 'string' ? JSON.parse(init.body) : init.body).toEqual(body);
				},
			);

			it('connects and disconnects the checkout of an environment', async () => {
				const checkout = {
					environmentId: 'env-1',
					direction: 'promote',
					branchName: 'main',
					hasCheckout: true,
				};
				fetchMock.mockResolvedValue(jsonResponse(200, checkout));

				await expect(client.connectPromotionCheckout('env-1')).resolves.toEqual(checkout);

				fetchMock.mockResolvedValue(jsonResponse(200, { ...checkout, hasCheckout: false }));
				await client.disconnectPromotionCheckout('env-1');

				expect(requestLines(fetchMock)).toEqual([
					'POST https://n8n.example.com/api/v1/promotions/environments/env-1/connect',
					'POST https://n8n.example.com/api/v1/promotions/environments/env-1/disconnect',
				]);
			});

			it('follows the cursor to read every page of a list', async () => {
				fetchMock
					.mockResolvedValueOnce(
						jsonResponse(200, { data: [{ id: 'prov-1' }], nextCursor: 'page-2' }),
					)
					.mockResolvedValueOnce(jsonResponse(200, { data: [{ id: 'prov-2' }] }));

				await expect(client.listPromotionProviders()).resolves.toEqual([
					{ id: 'prov-1' },
					{ id: 'prov-2' },
				]);

				expect(requestLines(fetchMock)).toEqual([
					'GET https://n8n.example.com/api/v1/promotions/providers',
					'GET https://n8n.example.com/api/v1/promotions/providers?cursor=page-2',
				]);
			});

			it('stops at the requested number of results and asks only for what is missing', async () => {
				fetchMock
					.mockResolvedValueOnce(
						jsonResponse(200, { data: [{ id: 'p1' }, { id: 'p2' }], nextCursor: 'page-2' }),
					)
					.mockResolvedValueOnce(jsonResponse(200, { data: [{ id: 'p3' }, { id: 'p4' }] }));

				// A server may answer with more rows than asked for, so the extra is dropped.
				await expect(client.listPromotionProviders(3)).resolves.toEqual([
					{ id: 'p1' },
					{ id: 'p2' },
					{ id: 'p3' },
				]);

				expect(requestLines(fetchMock)).toEqual([
					'GET https://n8n.example.com/api/v1/promotions/providers?limit=3',
					'GET https://n8n.example.com/api/v1/promotions/providers?cursor=page-2&limit=1',
				]);
			});

			it('narrows the environment list by scope, direction, and provider', async () => {
				fetchMock.mockResolvedValue(jsonResponse(200, { data: [], nextCursor: null }));

				await client.listPromotionEnvironments({
					scope: 'instance',
					direction: 'promote',
					providerId: 'prov-1',
				});

				expect(requestLines(fetchMock)).toEqual([
					'GET https://n8n.example.com/api/v1/promotions/environments?scope=instance&direction=promote&providerId=prov-1',
				]);
			});

			it('asks for the closed promotion reviews', async () => {
				fetchMock.mockResolvedValue(jsonResponse(200, { data: [], nextCursor: null }));

				await client.listPromotionReviews('closed');

				// Without the state, the API answers with the open reviews.
				expect(requestLines(fetchMock)).toEqual([
					'GET https://n8n.example.com/api/v1/promotions/reviews?state=closed',
				]);
			});

			describe('repository discovery', () => {
				it('lists the repositories of a provider with search and limit', async () => {
					const repository = {
						id: '42',
						name: 'flows',
						fullPath: 'acme/flows',
						remoteUrl: 'https://gitlab.example.com/acme/flows.git',
						defaultBranch: 'main',
					};
					fetchMock.mockResolvedValue(jsonResponse(200, { data: [repository], nextCursor: null }));

					await expect(
						client.listPromotionProviderRepositories('prov-1', 'flows', 10),
					).resolves.toEqual([repository]);

					expect(requestLines(fetchMock)).toEqual([
						'GET https://n8n.example.com/api/v1/promotions/providers/prov-1/repositories?search=flows&limit=10',
					]);
				});

				it('follows the cursor when a page holds fewer rows than the limit', async () => {
					// GitLab can return a short page and still have more pages.
					fetchMock
						.mockResolvedValueOnce(jsonResponse(200, { data: [{ id: '1' }], nextCursor: 'page-2' }))
						.mockResolvedValueOnce(jsonResponse(200, { data: [{ id: '2' }], nextCursor: null }));

					await expect(
						client.listPromotionProviderRepositories('prov-1', undefined, 5),
					).resolves.toEqual([{ id: '1' }, { id: '2' }]);

					expect(requestLines(fetchMock)).toEqual([
						'GET https://n8n.example.com/api/v1/promotions/providers/prov-1/repositories?limit=5',
						'GET https://n8n.example.com/api/v1/promotions/providers/prov-1/repositories?cursor=page-2&limit=4',
					]);
				});

				it('encodes the full path of the repository as one path segment', async () => {
					const branches = [
						{ name: 'main', isDefault: true },
						{ name: 'release', isDefault: false },
					];
					fetchMock.mockResolvedValue(jsonResponse(200, { data: branches, nextCursor: null }));

					await expect(
						client.listPromotionProviderBranches('prov-1', 'acme/platform/flows', 'rel'),
					).resolves.toEqual(branches);

					expect(requestLines(fetchMock)).toEqual([
						'GET https://n8n.example.com/api/v1/promotions/providers/prov-1/repositories/acme%2Fplatform%2Fflows/branches?search=rel',
					]);
				});
			});
		});

		describe('exportPackage', () => {
			it.each([{ skillIds: ['skill-1'] }, { projectIds: ['project-1'], includeSkills: true }])(
				'forwards the Skill export options %j',
				async (fields) => {
					fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));
					await client.exportPackage(fields);
					const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
					expect(JSON.parse(init.body as string)).toEqual(fields);
				},
			);

			it('posts Agent and workflow IDs as JSON and returns the archive bytes', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1, 2, 3])));

				const result = await client.exportPackage({
					agentIds: ['agent-1', 'agent-2'],
					workflowIds: ['a', 'b'],
				});

				expect(Buffer.isBuffer(result.archive)).toBe(true);
				expect(result.archive.equals(Buffer.from([1, 2, 3]))).toBe(true);
				// Older servers omit the counts header.
				expect(result.counts).toBeUndefined();

				const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(url).toBe('https://n8n.example.com/api/v1/n8n-packages/export');
				expect(init.body).toBe(
					JSON.stringify({ agentIds: ['agent-1', 'agent-2'], workflowIds: ['a', 'b'] }),
				);
			});

			it('posts the project IDs as JSON and returns the archive bytes', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([4, 5, 6])));

				const result = await client.exportPackage({ projectIds: ['proj-1', 'proj-2'] });

				expect(Buffer.isBuffer(result.archive)).toBe(true);
				expect(result.archive.equals(Buffer.from([4, 5, 6]))).toBe(true);

				const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(url).toBe('https://n8n.example.com/api/v1/n8n-packages/export');
				expect(init.body).toBe(JSON.stringify({ projectIds: ['proj-1', 'proj-2'] }));
			});

			it('parses the X-N8n-Export-Counts header into counts when the server sends it', async () => {
				const counts = {
					agents: 3,
					workflows: 2,
					folders: 1,
					credentials: 0,
					dataTables: 0,
					variables: 0,
				};
				const response = binaryResponse(200, new Uint8Array([1, 2, 3]));
				response.headers.set('X-N8n-Export-Counts', JSON.stringify(counts));
				fetchMock.mockResolvedValue(response);

				const result = await client.exportPackage({ workflowIds: ['a'] });

				expect(result.counts).toEqual(counts);
				expect(result.archive.equals(Buffer.from([1, 2, 3]))).toBe(true);
			});

			it('includes folderIds in the body when provided', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({ workflowIds: ['a'], folderIds: ['f1'] });

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(JSON.stringify({ workflowIds: ['a'], folderIds: ['f1'] }));
			});

			it('includes the dependency policy when provided', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({
					projectIds: ['proj-1'],
					dependencyPolicy: 'include-in-package',
				});

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(
					JSON.stringify({
						projectIds: ['proj-1'],
						dependencyPolicy: 'include-in-package',
					}),
				);
			});

			it('includes the credential export policy when provided', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({
					workflowIds: ['a'],
					credentialExportPolicy: 'no-values',
				});

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(
					JSON.stringify({
						workflowIds: ['a'],
						credentialExportPolicy: 'no-values',
					}),
				);
			});

			it('omits an empty collection from the body', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({ workflowIds: [], skillIds: [], folderIds: ['f1'] });

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(JSON.stringify({ folderIds: ['f1'] }));
			});

			it('includes includeVariableValues=false in the body when provided', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({ workflowIds: ['a'], includeVariableValues: false });

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(
					JSON.stringify({ workflowIds: ['a'], includeVariableValues: false }),
				);
			});

			it('includes includeVariableValues=true in the body when provided', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({ workflowIds: ['a'], includeVariableValues: true });

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(JSON.stringify({ workflowIds: ['a'], includeVariableValues: true }));
			});

			it('omits includeVariableValues from the body when not provided', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({ workflowIds: ['a'] });

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(JSON.stringify({ workflowIds: ['a'] }));
			});

			it('includes includeTags=false in the body when provided', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({ workflowIds: ['a'], includeTags: false });

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(JSON.stringify({ workflowIds: ['a'], includeTags: false }));
			});

			it('includes the version policy when provided', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({
					workflowIds: ['a'],
					versionPolicy: 'published-strict',
				});

				const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(init.body).toBe(
					JSON.stringify({ workflowIds: ['a'], versionPolicy: 'published-strict' }),
				);
			});

			it('sends includeArchived only when true', async () => {
				fetchMock.mockResolvedValue(binaryResponse(200, new Uint8Array([1])));

				await client.exportPackage({ workflowIds: ['a'], includeArchived: false });
				await client.exportPackage({ workflowIds: ['a'], includeArchived: true });

				const [, first] = fetchMock.mock.calls[0] as [string, RequestInit];
				const [, second] = fetchMock.mock.calls[1] as [string, RequestInit];
				expect(first.body).toBe(JSON.stringify({ workflowIds: ['a'] }));
				expect(second.body).toBe(JSON.stringify({ workflowIds: ['a'], includeArchived: true }));
			});
		});

		describe('importPackageSelection', () => {
			it('sends the package, JSON ID arrays, and policies in a multipart request', async () => {
				fetchMock.mockResolvedValue(jsonResponse(200, { workflows: [] }));
				const buffer = Buffer.from([0, 1, 127, 128, 255]);

				await client.importPackageSelection(
					{ buffer, filename: 'project.n8np' },
					{
						selectedProjectId: 'project-1',
						selectedWorkflowIds: ['workflow-1', 'workflow-2'],
						deletedWorkflowIds: ['workflow-3', 'workflow-4'],
						conflictPolicy: 'skip',
						idPolicy: 'source',
						overwriteDeletionPolicy: 'hard-delete',
					},
				);

				expect(fetchMock).toHaveBeenCalledOnce();
				const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(url).toBe('https://n8n.example.com/api/v1/n8n-packages/import-selection');
				expect(init.method).toBe('POST');
				expect(init.body).toBeInstanceOf(FormData);

				const form = init.body as FormData;
				expect(form.get('selectedProjectId')).toBe('project-1');
				expect(form.get('selectedWorkflowIds')).toBe('["workflow-1","workflow-2"]');
				expect(form.get('deletedWorkflowIds')).toBe('["workflow-3","workflow-4"]');
				expect(form.get('conflictPolicy')).toBe('skip');
				expect(form.get('idPolicy')).toBe('source');
				expect(form.get('overwriteDeletionPolicy')).toBe('hard-delete');

				const pkg = form.get('package') as File;
				expect(pkg).toBeInstanceOf(Blob);
				expect(pkg.name).toBe('project.n8np');
				expect(Buffer.from(await pkg.arrayBuffer())).toEqual(buffer);
				// Let fetch set the multipart content type and boundary.
				expect((init.headers as Headers).get('content-type')).toBeNull();
			});

			it('sends Skill IDs, omits unspecified fields, and returns the Skill summary', async () => {
				const skill = {
					skillId: 'one',
					name: 'Guide',
					projectId: 'project-1',
					status: 'created',
					followingAgentCount: 0,
				};
				fetchMock.mockResolvedValue(jsonResponse(200, { workflows: [], skills: [skill] }));

				const result = await client.importPackageSelection(
					{ buffer: Buffer.from('package-bytes'), filename: 'project.n8np' },
					{
						selectedProjectId: 'project-1',
						selectedWorkflowIds: [],
						selectedSkillIds: ['one'],
						deletedSkillIds: [],
					},
				);

				expect(result.skills).toEqual([skill]);
				const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
				expect(form.get('selectedProjectId')).toBe('project-1');
				expect(form.get('selectedWorkflowIds')).toBe('[]');
				expect(form.get('selectedSkillIds')).toBe('["one"]');
				expect(form.get('deletedSkillIds')).toBe('[]');
				expect(form.has('deletedWorkflowIds')).toBe(false);
				expect(form.has('conflictPolicy')).toBe(false);
				expect(form.has('idPolicy')).toBe(false);
				expect(form.has('overwriteDeletionPolicy')).toBe(false);
			});

			it('preserves an explicit empty deletion list', async () => {
				fetchMock.mockResolvedValue(jsonResponse(200, { workflows: [] }));

				await client.importPackageSelection(
					{ buffer: Buffer.from('package-bytes'), filename: 'project.n8np' },
					{
						selectedProjectId: 'project-1',
						selectedWorkflowIds: [],
						deletedWorkflowIds: [],
					},
				);

				const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
				expect(form.get('selectedWorkflowIds')).toBe('[]');
				expect(form.get('deletedWorkflowIds')).toBe('[]');
			});
		});

		describe('importPackage', () => {
			it('sends a multipart body with the file and non-empty fields', async () => {
				fetchMock.mockResolvedValue(jsonResponse(200, { workflows: [], bindings: {} }));

				await client.importPackage(
					{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
					{
						conflictPolicy: 'fail',
						skillIds: ['one'],
						deletedSkillIds: ['two'],
						projectId: 'proj-1',
						folderId: '',
						idPolicy: 'source',
						publishingPolicy: 'match-source',
						bindings: '{"credentials":{"source":"target"}}',
						credentialMatchingMode: undefined,
						missingNodeTypeMode: undefined,
					},
				);

				const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
				expect(url).toBe('https://n8n.example.com/api/v1/n8n-packages/import');
				expect(init.body).toBeInstanceOf(FormData);

				const form = init.body as FormData;
				expect(form.get('conflictPolicy')).toBe('fail');
				expect(form.get('projectId')).toBe('proj-1');
				expect(form.get('skillIds')).toBe('["one"]');
				expect(form.get('deletedSkillIds')).toBe('["two"]');
				expect(form.get('idPolicy')).toBe('source');
				expect(form.get('publishingPolicy')).toBe('match-source');
				expect(form.get('bindings')).toBe('{"credentials":{"source":"target"}}');
				for (const oldField of [
					'workflowConflictPolicy',
					'workflowIdPolicy',
					'agentIdPolicy',
					'workflowPublishingPolicy',
					'agentPublishingPolicy',
				]) {
					expect(form.has(oldField)).toBe(false);
				}
				// Empty/undefined fields are omitted entirely (an omitted CLI flag
				// means the instance default decides).
				expect(form.has('folderId')).toBe(false);
				expect(form.has('credentialMatchingMode')).toBe(false);
				expect(form.has('missingNodeTypeMode')).toBe(false);

				const pkg = form.get('package');
				expect(pkg).toBeInstanceOf(Blob);
				expect((pkg as File).name).toBe('export.n8np');

				// Multipart requests must not carry the default JSON content type;
				// fetch fills in multipart/form-data with its own boundary.
				expect((init.headers as Headers).get('content-type')).toBeNull();
			});

			it('sends credentialMissingMode when provided', async () => {
				fetchMock.mockResolvedValue(
					jsonResponse(200, {
						workflows: [],
						bindings: {},
						credentials: { matched: [], stubbed: [] },
					}),
				);

				await client.importPackage(
					{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
					{
						conflictPolicy: 'fail',
						credentialMissingMode: 'create-stub',
					},
				);

				const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
				expect(form.get('credentialMissingMode')).toBe('create-stub');
			});

			it('sends credentialConflictPolicy when provided', async () => {
				fetchMock.mockResolvedValue(
					jsonResponse(200, {
						workflows: [],
						bindings: {},
						credentials: { matched: [], stubbed: [], updated: [] },
					}),
				);

				await client.importPackage(
					{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
					{
						conflictPolicy: 'fail',
						credentialConflictPolicy: 'overwrite',
					},
				);

				const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
				expect(form.get('credentialConflictPolicy')).toBe('overwrite');
			});

			it('sends missingNodeTypeMode when provided', async () => {
				fetchMock.mockResolvedValue(
					jsonResponse(200, {
						workflows: [],
						bindings: {},
						credentials: { matched: [], stubbed: [] },
					}),
				);

				await client.importPackage(
					{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
					{
						conflictPolicy: 'fail',
						missingNodeTypeMode: 'import-anyway',
					},
				);

				const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
				expect(form.get('missingNodeTypeMode')).toBe('import-anyway');
			});

			it('sends the data table modes when provided', async () => {
				fetchMock.mockResolvedValue(
					jsonResponse(200, {
						workflows: [],
						bindings: {},
						credentials: { matched: [], stubbed: [] },
					}),
				);

				await client.importPackage(
					{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
					{
						conflictPolicy: 'fail',
						dataTableMatchingMode: 'by-id',
						dataTableMissingMode: 'do-nothing',
						dataTableSchemaConflictPolicy: 'fail',
					},
				);

				const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
				expect(form.get('dataTableMatchingMode')).toBe('by-id');
				expect(form.get('dataTableMissingMode')).toBe('do-nothing');
				expect(form.get('dataTableSchemaConflictPolicy')).toBe('fail');
			});

			describe('variableMissingMode', () => {
				it.each(['do-nothing', 'must-preexist', 'create-stub', 'create-with-value'] as const)(
					'sends %s when provided',
					async (policy) => {
						fetchMock.mockResolvedValue(
							jsonResponse(200, {
								workflows: [],
								bindings: {},
								credentials: { matched: [], stubbed: [] },
								variables: { matched: [], missing: [], created: [], stubbed: [] },
							}),
						);

						await client.importPackage(
							{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
							{
								conflictPolicy: 'fail',
								variableMissingMode: policy,
							},
						);

						const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
						expect(form.get('variableMissingMode')).toBe(policy);
					},
				);
			});

			describe('variableConflictPolicy', () => {
				it.each(['keep-existing', 'overwrite', 'fail'] as const)(
					'sends %s when provided',
					async (policy) => {
						fetchMock.mockResolvedValue(
							jsonResponse(200, {
								workflows: [],
								bindings: {},
								credentials: { matched: [], stubbed: [] },
								variables: { matched: [], missing: [], created: [], stubbed: [], updated: [] },
							}),
						);

						await client.importPackage(
							{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
							{
								conflictPolicy: 'fail',
								variableConflictPolicy: policy,
							},
						);

						const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
						expect(form.get('variableConflictPolicy')).toBe(policy);
					},
				);
			});

			describe('variableParentPolicy', () => {
				it.each(['project', 'global'] as const)('sends %s when provided', async (policy) => {
					fetchMock.mockResolvedValue(
						jsonResponse(200, {
							workflows: [],
							bindings: {},
							credentials: { matched: [], stubbed: [] },
							variables: { matched: [], missing: [], created: [], stubbed: [] },
						}),
					);

					await client.importPackage(
						{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
						{
							conflictPolicy: 'fail',
							variableParentPolicy: policy,
						},
					);

					const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
					expect(form.get('variableParentPolicy')).toBe(policy);
				});
			});

			it('forwards bindings verbatim as a form field', async () => {
				fetchMock.mockResolvedValue(
					jsonResponse(200, {
						workflows: [],
						bindings: {},
						credentials: { matched: [], stubbed: [] },
					}),
				);

				const bindings = '{"credentials":{"source-cred":"target-cred"}}';
				await client.importPackage(
					{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
					{ conflictPolicy: 'fail', bindings },
				);

				const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
				expect(form.get('bindings')).toBe(bindings);
			});

			it('omits credentialMissingMode so the instance default applies', async () => {
				fetchMock.mockResolvedValue(
					jsonResponse(200, {
						workflows: [],
						bindings: {},
						credentials: { matched: [], stubbed: [] },
					}),
				);

				await client.importPackage(
					{ buffer: Buffer.from('package-bytes'), filename: 'export.n8np' },
					{ conflictPolicy: 'fail' },
				);

				const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
				expect(form.has('credentialMissingMode')).toBe(false);
				expect(form.has('credentialConflictPolicy')).toBe(false);
			});

			it('throws an ApiError that preserves the blocking-issue details', async () => {
				const body = {
					message: 'Import blocked',
					issues: [
						{
							type: 'workflow-conflict',
							name: 'Flow',
							sourceWorkflowId: 's1',
							existingWorkflowId: 'e1',
						},
					],
				};
				fetchMock.mockResolvedValue(jsonResponse(409, body));

				const error = await client
					.importPackage(
						{ buffer: Buffer.from('p'), filename: 'x.n8np' },
						{ conflictPolicy: 'fail' },
					)
					.catch((e: unknown) => e);

				expect(error).toBeInstanceOf(ApiError);
				expect((error as ApiError).statusCode).toBe(409);
				expect((error as ApiError).message).toBe('Import blocked');
				expect((error as ApiError).details).toEqual(body);
			});
		});
	});
});
