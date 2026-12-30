import type { AgentSseEvent, AppBinding } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import { NotFoundError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { App } from '../../app.entity';
import type { AppsConfig } from '../../apps.config';
import type { AppAuthService } from '../../auth/app-auth.service';
import type {
	AppAgentPort,
	AppDataTablePort,
	AppWorkflowPort,
} from '../../bindings/app-binding-ports';
import { AppRuntimeError } from '../../bindings/app-runtime.error';
import type { AppPreviewService } from '../../preview/app-preview.service';
import type { AppHostService } from '../../serving/app-host.service';
import type { AppVersion } from '../../versions/app-version.entity';
import type { AppVersionRepository } from '../../versions/app-version.repository';
import { AppAgentTurnLimiter } from '../app-agent-turn-limiter';
import { AppRuntimeController, type AppRuntimeRequest } from '../app-runtime.controller';

const ORIGIN = 'https://crm.apps.example.com';

const bindings: AppBinding[] = [
	{ key: 'tasks', kind: 'dataTable', dataTableId: 'table-1', permissions: ['read'] },
	{
		key: 'notes',
		kind: 'dataTable',
		dataTableId: 'table-2',
		permissions: ['read', 'insert', 'update', 'delete'],
	},
	{ key: 'inbox', kind: 'dataTable', dataTableId: 'table-3', permissions: ['update', 'delete'] },
	{ key: 'submit', kind: 'workflow', workflowId: 'workflow-1' },
	{ key: 'support', kind: 'agent', agentId: 'agent-1', permissions: ['chat'] },
];

const PUBLISHED_ID = 'version-published';
const DRAFT_ID = 'version-draft';
const PREVIEW_ORIGIN = 'https://crm--preview.apps.example.com';

const app = {
	id: 'app-1',
	namespace: 'crm',
	projectId: 'project-1',
	draftVersionId: DRAFT_ID,
	publishedVersionId: PUBLISHED_ID,
} as App;

/** The draft binds one more workflow than the published version. */
const draftBindings: AppBinding[] = [
	...bindings,
	{ key: 'draftOnly', kind: 'workflow', workflowId: 'workflow-2' },
];

const user = { id: 'user-1', email: 'a@b.c', firstName: 'Ada', lastName: undefined };
const editor = { id: 'editor-1', email: 'e@b.c', firstName: 'Eve', lastName: undefined };

function request(
	options: {
		method?: string;
		headers?: Record<string, string>;
		params?: Record<string, string>;
		query?: Record<string, string>;
		body?: unknown;
		runtime?: boolean;
	} = {},
) {
	const headers: Record<string, string> = { 'x-n8n-app-request': '1', ...options.headers };
	return {
		method: options.method ?? 'GET',
		headers,
		params: options.params ?? {},
		query: options.query ?? {},
		body: options.body,
		get: (name: string) => headers[name.toLowerCase()],
		// Like Express, `is` answers null for a request without a body.
		is: (type: string) =>
			options.body === undefined ? null : headers['content-type']?.startsWith(type) ? type : false,
		appRuntime:
			options.runtime === false
				? undefined
				: { app, bindings, user, versionId: PUBLISHED_ID, isPreview: false },
	} as unknown as AppRuntimeRequest<{ key: string; executionId: string }>;
}

function response() {
	const res = mock<Response>({
		statusCode: 200,
		headersSent: false,
		writableEnded: false,
		destroyed: false,
	});
	res.status.mockImplementation((code) => {
		res.statusCode = code;
		return res;
	});
	res.set.mockReturnValue(res);
	return res;
}

function setup({
	host = 'published',
	agentMaxConcurrentTurnsPerVisitor = 2,
	agentTurnsPerVisitorPerHour = 100,
}: {
	host?: 'published' | 'preview';
	agentMaxConcurrentTurnsPerVisitor?: number;
	agentTurnsPerVisitorPerHour?: number;
} = {}) {
	const auth = mock<AppAuthService>();
	auth.admit.mockResolvedValue({
		ok: true,
		app,
		security: { subject: user } as never,
		token: 'app-token',
	});
	auth.sealVisitor.mockResolvedValue('sealed-identity');
	const preview = mock<AppPreviewService>();
	preview.admit.mockResolvedValue({
		app,
		versionId: DRAFT_ID,
		security: { subject: editor } as never,
		token: 'preview-token',
	});
	const versions = mock<AppVersionRepository>();
	// Plain objects: `mock()` does not keep arrays such as `bindings`.
	versions.findVersionById.mockImplementation(async (id) =>
		id === PUBLISHED_ID || id === DRAFT_ID
			? ({
					id,
					appId: app.id,
					bindings: id === DRAFT_ID ? draftBindings : bindings,
				} as AppVersion)
			: null,
	);
	const hosts = mock<AppHostService>();
	hosts.previewNamespace.mockReturnValue(host === 'preview' ? 'crm' : undefined);
	hosts.namespace.mockReturnValue(host === 'published' ? 'crm' : undefined);
	hosts.origin.mockReturnValue(ORIGIN);
	hosts.previewOrigin.mockReturnValue(PREVIEW_ORIGIN);
	const dataTables = mock<AppDataTablePort>();
	const workflows = mock<AppWorkflowPort>();
	const agents = mock<AppAgentPort>();
	const events = mock<EventService>();
	const agentTurns = new AppAgentTurnLimiter(
		mock<AppsConfig>({
			agentMaxConcurrentTurns: 20,
			agentMaxConcurrentTurnsPerVisitor,
			agentTurnsPerVisitorPerHour,
		}),
	);
	const controller = new AppRuntimeController(
		auth,
		preview,
		versions,
		hosts,
		dataTables,
		workflows,
		agents,
		mock<Logger>(),
		events,
		agentTurns,
	);
	return { controller, auth, preview, versions, dataTables, workflows, agents, events };
}

describe('AppRuntimeController', () => {
	describe('prepare', () => {
		it.each([
			['the app request header is missing', { 'x-n8n-app-request': '' }],
			['the origin is another app', { origin: 'https://evil.apps.example.com' }],
			['the request comes from another site', { 'sec-fetch-site': 'same-site' }],
		])('rejects a request when %s', async (_, headers) => {
			const { controller, auth } = setup();
			const res = response();
			const next = vi.fn();

			await controller.prepare(request({ headers, runtime: false }), res, next);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'forbidden_origin' }));
			expect(auth.admit).not.toHaveBeenCalled();
			expect(next).not.toHaveBeenCalled();
		});

		it('rejects a body that is not JSON', async () => {
			const { controller } = setup();
			const res = response();

			await controller.prepare(
				request({
					method: 'POST',
					headers: { 'content-type': 'text/plain' },
					body: 'hello',
					runtime: false,
				}),
				res,
				vi.fn(),
			);

			expect(res.status).toHaveBeenCalledWith(415);
		});

		it('accepts a POST without a body', async () => {
			const { controller } = setup();
			const res = response();
			const next = vi.fn();

			await controller.prepare(
				request({
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					runtime: false,
				}),
				res,
				next,
			);

			expect(res.status).not.toHaveBeenCalledWith(415);
			expect(next).toHaveBeenCalled();
		});

		it.each([
			['unauthenticated', 401, 'unauthenticated'],
			['insufficient_scope', 403, 'forbidden'],
		] as const)('answers %s admission with %i', async (reason, status, code) => {
			const { controller, auth } = setup();
			auth.admit.mockResolvedValue({ ok: false, app, reason });
			const res = response();

			await controller.prepare(request({ runtime: false }), res, vi.fn());

			expect(res.status).toHaveBeenCalledWith(status);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code }));
		});

		it('answers 404 when the host has no published app', async () => {
			const { controller, auth } = setup();
			auth.admit.mockRejectedValue(new NotFoundError('App not found.'));
			const res = response();

			await controller.prepare(request({ runtime: false }), res, vi.fn());

			expect(res.status).toHaveBeenCalledWith(404);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'app_not_found' }));
		});

		it('identifies a signed-in visitor by user ID', async () => {
			const { controller } = setup();
			const req = request({
				headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
				runtime: false,
			});
			const next = vi.fn();

			await controller.prepare(req, response(), next);

			expect(next).toHaveBeenCalled();
			expect(req.appRuntime?.user).toEqual(user);
		});

		it('runs a bound workflow with the sealed identity of the visitor', async () => {
			const { controller, auth, workflows } = setup();
			workflows.run.mockResolvedValue({ executionId: '1', status: 'success', output: [] });
			const req = request({ method: 'POST', runtime: false });
			await controller.prepare(req, response(), vi.fn());

			await controller.runWorkflow(
				Object.assign(req, { params: { key: 'submit' }, body: {} }),
				response(),
			);

			expect(auth.sealVisitor).toHaveBeenCalledExactlyOnceWith(
				app,
				'app-token',
				user.id,
				'published',
			);
			expect(workflows.run).toHaveBeenCalledWith(
				expect.objectContaining({ userId: user.id, runnerIdentity: 'sealed-identity' }),
				'workflow-1',
				{},
			);
		});

		it('serves the bindings of the published version', async () => {
			const { controller, versions, preview } = setup();
			const req = request({ runtime: false });

			await controller.prepare(req, response(), vi.fn());

			expect(versions.findVersionById).toHaveBeenCalledWith(PUBLISHED_ID, {});
			expect(req.appRuntime?.bindings).toEqual(bindings);
			expect(preview.admit).not.toHaveBeenCalled();
		});

		it('answers 404 when the published version belongs to another app', async () => {
			const { controller, versions } = setup();
			versions.findVersionById.mockResolvedValue({
				id: PUBLISHED_ID,
				appId: 'app-2',
				bindings,
			} as AppVersion);
			const res = response();
			const next = vi.fn();

			await controller.prepare(request({ runtime: false }), res, next);

			expect(res.status).toHaveBeenCalledWith(404);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'app_not_found' }));
			expect(next).not.toHaveBeenCalled();
		});
	});

	describe('prepare on a preview host', () => {
		const sameOrigin = { origin: PREVIEW_ORIGIN, 'sec-fetch-site': 'same-origin' };

		it('serves the bindings of the previewed version to the preview user', async () => {
			const { controller, auth, versions } = setup({ host: 'preview' });
			const req = request({ headers: sameOrigin, runtime: false });
			const next = vi.fn();

			await controller.prepare(req, response(), next);

			expect(next).toHaveBeenCalled();
			expect(auth.admit).not.toHaveBeenCalled();
			expect(versions.findVersionById).toHaveBeenCalledWith(DRAFT_ID, {});
			expect(req.appRuntime?.bindings).toEqual(draftBindings);
			expect(req.appRuntime).toMatchObject({ versionId: DRAFT_ID, isPreview: true });
			expect(req.appRuntime?.user).toEqual(editor);
		});

		it('works for an app that was never published', async () => {
			const { controller, preview } = setup({ host: 'preview' });
			preview.admit.mockResolvedValue({
				app: { ...app, publishedVersionId: null } as App,
				versionId: DRAFT_ID,
				security: { subject: editor } as never,
				token: 'preview-token',
			});
			const req = request({ headers: sameOrigin, runtime: false });
			const next = vi.fn();

			await controller.prepare(req, response(), next);

			expect(next).toHaveBeenCalled();
			expect(req.appRuntime?.bindings).toEqual(draftBindings);
		});

		it('resolves a binding that only the previewed draft has', async () => {
			const { controller, workflows } = setup({ host: 'preview' });
			workflows.run.mockResolvedValue({ executionId: '1', status: 'success', output: [] });
			const req = request({ method: 'POST', headers: sameOrigin, runtime: false });
			await controller.prepare(req, response(), vi.fn());
			const res = response();

			await controller.runWorkflow(
				Object.assign(req, { params: { key: 'draftOnly' }, body: {} }),
				res,
			);

			expect(workflows.run).toHaveBeenCalledWith(
				expect.objectContaining({ bindingKey: 'draftOnly' }),
				'workflow-2',
				{},
			);
		});

		it('runs a bound workflow with the sealed identity of the preview user', async () => {
			const { controller, auth, workflows } = setup({ host: 'preview' });
			workflows.run.mockResolvedValue({ executionId: '1', status: 'success', output: [] });
			const req = request({ method: 'POST', headers: sameOrigin, runtime: false });
			await controller.prepare(req, response(), vi.fn());

			await controller.runWorkflow(
				Object.assign(req, { params: { key: 'submit' }, body: {} }),
				response(),
			);

			expect(auth.sealVisitor).toHaveBeenCalledExactlyOnceWith(
				app,
				'preview-token',
				editor.id,
				'preview',
			);
			expect(workflows.run).toHaveBeenCalledWith(
				expect.objectContaining({ userId: editor.id, runnerIdentity: 'sealed-identity' }),
				'workflow-1',
				{},
			);
		});

		it('rejects the origin of the published host', async () => {
			const { controller, preview } = setup({ host: 'preview' });
			const res = response();

			await controller.prepare(
				request({ headers: { origin: ORIGIN }, runtime: false }),
				res,
				vi.fn(),
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'forbidden_origin' }));
			expect(preview.admit).not.toHaveBeenCalled();
		});

		it('answers 404 when the preview host has no app', async () => {
			const { controller, preview } = setup({ host: 'preview' });
			preview.admit.mockRejectedValue(new NotFoundError('App not found.'));
			const res = response();

			await controller.prepare(request({ headers: sameOrigin, runtime: false }), res, vi.fn());

			expect(res.status).toHaveBeenCalledWith(404);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'app_not_found' }));
		});

		it('answers 401 when the preview session ended', async () => {
			const { controller, preview } = setup({ host: 'preview' });
			preview.admit.mockResolvedValue(null);
			const res = response();
			const next = vi.fn();

			await controller.prepare(request({ headers: sameOrigin, runtime: false }), res, next);

			expect(res.status).toHaveBeenCalledWith(401);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'unauthenticated' }));
			expect(next).not.toHaveBeenCalled();
		});
	});

	it('returns the signed-in user', async () => {
		const { controller } = setup();
		const res = response();

		await controller.me(request(), res);

		expect(res.json).toHaveBeenCalledWith({
			user: { id: 'user-1', email: 'a@b.c', firstName: 'Ada', lastName: null },
		});
	});

	it('lists bindings without resource IDs', async () => {
		const { controller } = setup();
		const res = response();

		await controller.bindings(request(), res);

		expect(res.json).toHaveBeenCalledWith([
			{ key: 'tasks', kind: 'dataTable', permissions: ['read'] },
			{ key: 'notes', kind: 'dataTable', permissions: ['read', 'insert', 'update', 'delete'] },
			{ key: 'inbox', kind: 'dataTable', permissions: ['update', 'delete'] },
			{ key: 'submit', kind: 'workflow' },
			{ key: 'support', kind: 'agent', permissions: ['chat'] },
		]);
	});

	describe('tables', () => {
		it('lists rows of the bound table with the parsed query', async () => {
			const { controller, dataTables } = setup();
			dataTables.listRows.mockResolvedValue({ count: 1, data: [{ id: 1 }] });
			const res = response();
			const filter = {
				type: 'and',
				filters: [{ columnName: 'done', condition: 'eq', value: false }],
			};

			await controller.listRows(
				request({ params: { key: 'tasks' }, query: { filter: JSON.stringify(filter), take: '5' } }),
				res,
			);

			expect(dataTables.listRows).toHaveBeenCalledWith(
				expect.objectContaining({ appId: 'app-1', projectId: 'project-1', bindingKey: 'tasks' }),
				'table-1',
				expect.objectContaining({ filter, take: 5 }),
			);
			expect(res.json).toHaveBeenCalledWith({ count: 1, data: [{ id: 1 }] });
		});

		it('rejects an unknown binding key', async () => {
			const { controller, dataTables } = setup();
			const res = response();

			await controller.listRows(request({ params: { key: 'submit' } }), res);

			expect(res.status).toHaveBeenCalledWith(404);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'binding_not_found' }));
			expect(dataTables.listRows).not.toHaveBeenCalled();
		});

		it('rejects a write that the binding does not allow', async () => {
			const { controller, dataTables } = setup();
			const res = response();

			await controller.insertRows(
				request({ method: 'POST', params: { key: 'tasks' }, body: { data: [{ title: 'x' }] } }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'permission_denied' }));
			expect(dataTables.insertRows).not.toHaveBeenCalled();
		});

		const filter = {
			type: 'and',
			filters: [{ columnName: 'id', condition: 'eq', value: 1 }],
		};

		it('inserts rows and answers 201', async () => {
			const { controller, dataTables } = setup();
			dataTables.insertRows.mockResolvedValue([{ id: 1, title: 'x' }]);
			const res = response();

			await controller.insertRows(
				request({ method: 'POST', params: { key: 'notes' }, body: { data: [{ title: 'x' }] } }),
				res,
			);

			expect(dataTables.insertRows).toHaveBeenCalledWith(
				expect.objectContaining({ bindingKey: 'notes' }),
				'table-2',
				[{ title: 'x' }],
			);
			expect(res.status).toHaveBeenCalledWith(201);
			expect(res.json).toHaveBeenCalledWith({ data: [{ id: 1, title: 'x' }] });
		});

		it('updates the rows that match the filter', async () => {
			const { controller, dataTables } = setup();
			dataTables.updateRows.mockResolvedValue([{ id: 1, done: true }]);
			const res = response();

			await controller.updateRows(
				request({
					method: 'PATCH',
					params: { key: 'notes' },
					body: { filter, data: { done: true } },
				}),
				res,
			);

			expect(dataTables.updateRows).toHaveBeenCalledWith(
				expect.anything(),
				'table-2',
				expect.objectContaining({ filters: filter.filters }),
				{ done: true },
			);
			expect(res.json).toHaveBeenCalledWith({ data: [{ id: 1, done: true }] });
		});

		it('deletes the rows that match the filter', async () => {
			const { controller, dataTables } = setup();
			dataTables.deleteRows.mockResolvedValue([{ id: 1 }]);
			const res = response();

			await controller.deleteRows(
				request({ method: 'POST', params: { key: 'notes' }, body: { filter } }),
				res,
			);

			expect(dataTables.deleteRows).toHaveBeenCalledWith(
				expect.anything(),
				'table-2',
				expect.objectContaining({ filters: filter.filters }),
			);
			expect(res.json).toHaveBeenCalledWith({ data: [{ id: 1 }] });
		});

		it.each([
			['an update without a filter', 'updateRows', { data: { done: true } }],
			['a delete without a filter', 'deleteRows', {}],
		] as const)('rejects %s', async (_, route, body) => {
			const { controller, dataTables } = setup();
			const res = response();

			await controller[route](request({ method: 'POST', params: { key: 'notes' }, body }), res);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_input' }));
			expect(dataTables.updateRows).not.toHaveBeenCalled();
			expect(dataTables.deleteRows).not.toHaveBeenCalled();
		});

		it.each([
			['updated', 'updateRows', { filter, data: { done: true } }],
			['deleted', 'deleteRows', { filter }],
		] as const)('returns no %s rows without the read permission', async (_, route, body) => {
			const { controller, dataTables } = setup();
			dataTables[route].mockResolvedValue([
				{ id: 1, title: 'Private', done: true },
				{ id: 2, title: 'Other', done: true },
			]);
			const res = response();

			await controller[route](request({ method: 'POST', params: { key: 'inbox' }, body }), res);

			expect(dataTables[route]).toHaveBeenCalledWith(
				expect.objectContaining({ bindingKey: 'inbox' }),
				'table-3',
				...(route === 'updateRows' ? [expect.anything(), { done: true }] : [expect.anything()]),
			);
			expect(res.status).toHaveBeenCalledWith(200);
			expect(res.json).toHaveBeenCalledWith({ data: [] });
		});

		it('requires the update permission to update rows', async () => {
			const { controller, dataTables } = setup();
			const res = response();

			await controller.updateRows(
				request({ method: 'PATCH', params: { key: 'tasks' }, body: { filter, data: {} } }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(dataTables.updateRows).not.toHaveBeenCalled();
		});
	});

	describe('workflows', () => {
		it('answers 202 while the run continues', async () => {
			const { controller, workflows } = setup();
			workflows.run.mockResolvedValue({ executionId: '7', status: 'running' });
			const res = response();

			await controller.runWorkflow(
				request({ method: 'POST', params: { key: 'submit' }, body: { email: 'a@b.c' } }),
				res,
			);

			expect(workflows.run).toHaveBeenCalledWith(expect.anything(), 'workflow-1', {
				email: 'a@b.c',
			});
			expect(res.status).toHaveBeenCalledWith(202);
			expect(res.json).toHaveBeenCalledWith({ executionId: '7', status: 'running' });
		});

		it('answers a poll of an unfinished run with 202', async () => {
			const { controller, workflows } = setup();
			workflows.getRun.mockResolvedValue({ executionId: '7', status: 'running' });
			const res = response();

			await controller.getRun(request({ params: { key: 'submit', executionId: '7' } }), res);

			expect(workflows.getRun).toHaveBeenCalledWith(
				expect.objectContaining({ bindingKey: 'submit' }),
				'workflow-1',
				'7',
			);
			expect(res.status).toHaveBeenCalledWith(202);
			expect(res.json).toHaveBeenCalledWith({ executionId: '7', status: 'running' });
		});

		it('answers a poll of a finished run with 200', async () => {
			const { controller, workflows } = setup();
			workflows.getRun.mockResolvedValue({ executionId: '7', status: 'success', output: [] });
			const res = response();

			await controller.getRun(request({ params: { key: 'submit', executionId: '7' } }), res);

			expect(res.status).toHaveBeenCalledWith(200);
			expect(res.json).toHaveBeenCalledWith({ executionId: '7', status: 'success', output: [] });
		});

		it('passes refusals from the port to the app', async () => {
			const { controller, workflows } = setup();
			workflows.run.mockRejectedValue(
				new AppRuntimeError(409, 'workflow_not_published', 'Publish it.'),
			);
			const res = response();

			await controller.runWorkflow(request({ method: 'POST', params: { key: 'submit' } }), res);

			expect(res.status).toHaveBeenCalledWith(409);
			expect(res.json).toHaveBeenCalledWith({
				code: 'workflow_not_published',
				message: 'Publish it.',
			});
		});

		it('reports a missing resource, not a missing app, when a port cannot find something', async () => {
			const { controller, workflows } = setup();
			workflows.run.mockRejectedValue(new NotFoundError('Workflow not found'));
			const res = response();

			await controller.runWorkflow(request({ method: 'POST', params: { key: 'submit' } }), res);

			expect(res.status).toHaveBeenCalledWith(404);
			expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'resource_missing' }));
		});

		it('hides unexpected errors', async () => {
			const { controller, workflows } = setup();
			workflows.run.mockRejectedValue(new Error('database password is hunter2'));
			const res = response();

			await controller.runWorkflow(request({ method: 'POST', params: { key: 'submit' } }), res);

			expect(res.status).toHaveBeenCalledWith(500);
			expect(res.json).toHaveBeenCalledWith({
				code: 'execution_failed',
				message: 'The request failed.',
			});
		});
	});

	describe('agents', () => {
		const sessionId = '0190a8d6-4a2e-4000-8000-000000000001';

		it('streams the turn as server-sent events', async () => {
			const { controller, agents } = setup();
			async function* events(): AsyncGenerator<AgentSseEvent> {
				yield { type: 'text-delta', id: '1', delta: 'Hi' };
				yield { type: 'done', sessionId };
			}
			agents.chat.mockResolvedValue({ events: events() });
			const res = response();

			await controller.chat(
				request({
					method: 'POST',
					params: { key: 'support' },
					body: { message: 'Hello', sessionId },
				}),
				res,
			);

			expect(res.set).toHaveBeenCalledWith(
				expect.objectContaining({ 'Content-Type': 'text/event-stream; charset=UTF-8' }),
			);
			expect(res.write).toHaveBeenCalledWith(
				`data: ${JSON.stringify({ type: 'text-delta', id: '1', delta: 'Hi' })}\n\n`,
			);
			expect(res.end).toHaveBeenCalled();
		});

		it('answers a refusal as JSON before the stream opens', async () => {
			const { controller, agents } = setup();
			const res = response();

			await controller.chat(
				request({ method: 'POST', params: { key: 'support' }, body: { message: '', sessionId } }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.flushHeaders).not.toHaveBeenCalled();
			expect(agents.chat).not.toHaveBeenCalled();
		});

		it('streams a resumed turn', async () => {
			const { controller, agents } = setup();
			async function* events(): AsyncGenerator<AgentSseEvent> {
				yield { type: 'done', sessionId };
			}
			agents.resume.mockResolvedValue({ events: events() });
			const res = response();
			const body = { sessionId, runId: 'r1', toolCallId: 't1', resumeData: { approved: true } };

			await controller.resume(request({ method: 'POST', params: { key: 'support' }, body }), res);

			expect(agents.resume).toHaveBeenCalledWith(
				expect.objectContaining({ bindingKey: 'support' }),
				'agent-1',
				expect.objectContaining({ runId: 'r1', toolCallId: 't1' }),
				expect.any(AbortSignal),
			);
			expect(res.write).toHaveBeenCalledWith(
				`data: ${JSON.stringify({ type: 'done', sessionId })}\n\n`,
			);
			expect(res.end).toHaveBeenCalled();
		});

		it('refuses an invalid resume request before the stream opens', async () => {
			const { controller, agents } = setup();
			const res = response();

			await controller.resume(
				request({ method: 'POST', params: { key: 'support' }, body: { sessionId } }),
				res,
			);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.flushHeaders).not.toHaveBeenCalled();
			expect(agents.resume).not.toHaveBeenCalled();
		});

		describe('turn limits', () => {
			const chatRequest = () =>
				request({ method: 'POST', params: { key: 'support' }, body: { message: 'Hi', sessionId } });

			it('refuses a turn above the visitor limit before the stream opens', async () => {
				const { controller, agents } = setup({ agentMaxConcurrentTurnsPerVisitor: 1 });
				let finish = () => {};
				const finished = new Promise<void>((resolve) => (finish = resolve));
				async function* longTurn(): AsyncGenerator<AgentSseEvent> {
					await finished;
					yield { type: 'done', sessionId };
				}
				agents.chat.mockResolvedValueOnce({ events: longTurn() });

				const first = controller.chat(chatRequest(), response());
				await vi.waitFor(() => expect(agents.chat).toHaveBeenCalledTimes(1));

				const refused = response();
				await controller.chat(chatRequest(), refused);
				expect(refused.status).toHaveBeenCalledWith(429);
				expect(refused.flushHeaders).not.toHaveBeenCalled();
				expect(agents.chat).toHaveBeenCalledTimes(1);

				finish();
				await first;
			});

			it('frees the slot when the stream ends', async () => {
				const { controller, agents } = setup({ agentMaxConcurrentTurnsPerVisitor: 1 });
				async function* turn(): AsyncGenerator<AgentSseEvent> {
					yield { type: 'done', sessionId };
				}
				agents.chat.mockImplementation(async () => ({ events: turn() }));

				await controller.chat(chatRequest(), response());
				const second = response();
				await controller.chat(chatRequest(), second);

				expect(second.status).not.toHaveBeenCalledWith(429);
				expect(agents.chat).toHaveBeenCalledTimes(2);
			});

			it('frees the slot when the turn is refused before it starts', async () => {
				const { controller, agents } = setup({ agentMaxConcurrentTurnsPerVisitor: 1 });
				agents.chat.mockRejectedValueOnce(
					new AppRuntimeError(409, 'run_in_progress', 'The agent is waiting for an answer.'),
				);
				async function* turn(): AsyncGenerator<AgentSseEvent> {
					yield { type: 'done', sessionId };
				}
				agents.chat.mockResolvedValueOnce({ events: turn() });

				const refused = response();
				await controller.chat(chatRequest(), refused);
				expect(refused.status).toHaveBeenCalledWith(409);

				const next = response();
				await controller.chat(chatRequest(), next);
				expect(next.flushHeaders).toHaveBeenCalled();
			});

			it('does not count a refused turn toward the hourly limit', async () => {
				const { controller, agents } = setup({ agentTurnsPerVisitorPerHour: 1 });
				agents.chat.mockRejectedValueOnce(
					new AppRuntimeError(409, 'run_in_progress', 'The agent is waiting for an answer.'),
				);
				async function* turn(): AsyncGenerator<AgentSseEvent> {
					yield { type: 'done', sessionId };
				}
				agents.chat.mockImplementation(async () => ({ events: turn() }));

				const refused = response();
				await controller.chat(chatRequest(), refused);
				expect(refused.status).toHaveBeenCalledWith(409);

				const accepted = response();
				await controller.chat(chatRequest(), accepted);
				expect(accepted.flushHeaders).toHaveBeenCalled();

				const overLimit = response();
				await controller.chat(chatRequest(), overLimit);
				expect(overLimit.status).toHaveBeenCalledWith(429);
			});

			it('does not count a turn that n8n refused after the stream opened toward the hourly limit', async () => {
				const { controller, agents } = setup({ agentTurnsPerVisitorPerHour: 1 });
				async function* busy(): AsyncGenerator<AgentSseEvent> {
					yield { type: 'error', message: 'n8n is busy right now.', retryAfterSeconds: 10 };
				}
				async function* turn(): AsyncGenerator<AgentSseEvent> {
					yield { type: 'done', sessionId };
				}
				agents.chat
					.mockResolvedValueOnce({ events: busy(), refused: () => true })
					.mockImplementation(async () => ({ events: turn(), refused: () => false }));

				await controller.chat(chatRequest(), response());

				const accepted = response();
				await controller.chat(chatRequest(), accepted);
				expect(accepted.status).not.toHaveBeenCalledWith(429);
				expect(accepted.flushHeaders).toHaveBeenCalled();

				const overLimit = response();
				await controller.chat(chatRequest(), overLimit);
				expect(overLimit.status).toHaveBeenCalledWith(429);
			});

			it('counts a resumed turn against the visitor limit', async () => {
				const { controller, agents } = setup({ agentMaxConcurrentTurnsPerVisitor: 1 });
				let finish = () => {};
				const finished = new Promise<void>((resolve) => (finish = resolve));
				async function* longTurn(): AsyncGenerator<AgentSseEvent> {
					await finished;
					yield { type: 'done', sessionId };
				}
				agents.chat.mockResolvedValueOnce({ events: longTurn() });

				const first = controller.chat(chatRequest(), response());
				await vi.waitFor(() => expect(agents.chat).toHaveBeenCalledTimes(1));

				const refused = response();
				const body = { sessionId, runId: 'r1', toolCallId: 't1', resumeData: { approved: true } };
				await controller.resume(
					request({ method: 'POST', params: { key: 'support' }, body }),
					refused,
				);
				expect(refused.status).toHaveBeenCalledWith(429);
				expect(agents.resume).not.toHaveBeenCalled();

				finish();
				await first;
			});
		});

		it('requires the history permission to read messages', async () => {
			const { controller, agents } = setup();
			const res = response();

			await controller.messages(request({ params: { key: 'support' }, query: { sessionId } }), res);

			expect(res.status).toHaveBeenCalledWith(403);
			expect(agents.messages).not.toHaveBeenCalled();
		});
	});
	describe('interaction telemetry', () => {
		const sessionId = '0190a8d6-4a2e-4000-8000-000000000001';
		const filter = { type: 'and', filters: [{ columnName: 'id', condition: 'eq', value: 1 }] };

		async function* noEvents(): AsyncGenerator<AgentSseEvent> {}

		it.each([
			{
				name: 'an insert',
				type: 'data_table_write',
				call: async ({ controller }: ReturnType<typeof setup>) =>
					await controller.insertRows(
						request({ method: 'POST', params: { key: 'notes' }, body: { data: [{ title: 'x' }] } }),
						response(),
					),
			},
			{
				name: 'an update',
				type: 'data_table_write',
				call: async ({ controller }: ReturnType<typeof setup>) =>
					await controller.updateRows(
						request({
							method: 'PATCH',
							params: { key: 'notes' },
							body: { filter, data: { done: true } },
						}),
						response(),
					),
			},
			{
				name: 'a delete',
				type: 'data_table_write',
				call: async ({ controller }: ReturnType<typeof setup>) =>
					await controller.deleteRows(
						request({ method: 'POST', params: { key: 'notes' }, body: { filter } }),
						response(),
					),
			},
			{
				name: 'a workflow run',
				type: 'workflow_run',
				call: async ({ controller, workflows }: ReturnType<typeof setup>) => {
					workflows.run.mockResolvedValue({ executionId: '7', status: 'running' });
					await controller.runWorkflow(
						request({ method: 'POST', params: { key: 'submit' } }),
						response(),
					);
				},
			},
			{
				name: 'an agent message',
				type: 'agent_message',
				call: async ({ controller, agents }: ReturnType<typeof setup>) => {
					agents.chat.mockResolvedValue({ events: noEvents() });
					await controller.chat(
						request({
							method: 'POST',
							params: { key: 'support' },
							body: { message: 'Hello', sessionId },
						}),
						response(),
					);
				},
			},
		])('emits app-interacted once for $name', async ({ type, call }) => {
			const context = setup();
			context.dataTables.insertRows.mockResolvedValue([]);
			context.dataTables.updateRows.mockResolvedValue([]);
			context.dataTables.deleteRows.mockResolvedValue([]);

			await call(context);

			expect(context.events.emit).toHaveBeenCalledExactlyOnceWith('app-interacted', {
				appId: 'app-1',
				versionId: PUBLISHED_ID,
				userId: 'user-1',
				interactionType: type,
				isPreview: false,
			});
		});

		it('reports the previewed draft and its editor for an interaction on a preview host', async () => {
			const { controller, dataTables, events } = setup({ host: 'preview' });
			dataTables.insertRows.mockResolvedValue([]);
			const req = request({
				method: 'POST',
				headers: {
					origin: PREVIEW_ORIGIN,
					'sec-fetch-site': 'same-origin',
					'content-type': 'application/json',
				},
				params: { key: 'notes' },
				body: { data: [{ title: 'x' }] },
				runtime: false,
			});
			await controller.prepare(req, response(), vi.fn());

			await controller.insertRows(req, response());

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('app-interacted', {
				appId: 'app-1',
				versionId: DRAFT_ID,
				userId: 'editor-1',
				interactionType: 'data_table_write',
				isPreview: true,
			});
		});

		it('emits nothing for reads, polls and resumed turns', async () => {
			const { controller, dataTables, workflows, agents, events } = setup();
			dataTables.listRows.mockResolvedValue({ count: 0, data: [] });
			workflows.getRun.mockResolvedValue({ executionId: '7', status: 'running' });
			agents.resume.mockResolvedValue({ events: noEvents() });

			await controller.listRows(request({ params: { key: 'tasks' } }), response());
			await controller.getRun(request({ params: { key: 'submit', executionId: '7' } }), response());
			await controller.resume(
				request({
					method: 'POST',
					params: { key: 'support' },
					body: { sessionId, runId: 'r1', toolCallId: 't1', resumeData: {} },
				}),
				response(),
			);

			expect(events.emit).not.toHaveBeenCalled();
		});

		it('emits nothing when the call fails', async () => {
			const { controller, workflows, events } = setup();
			workflows.run.mockRejectedValue(new AppRuntimeError(409, 'workflow_not_published', 'x'));

			await controller.runWorkflow(
				request({ method: 'POST', params: { key: 'submit' } }),
				response(),
			);

			expect(events.emit).not.toHaveBeenCalled();
		});
	});
});
