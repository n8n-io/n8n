import type { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { JwtService, type UrlService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { GLOBAL_MEMBER_ROLE, type OperationContext, type User, type UserRepository } from '@n8n/db';
import type { ResourceAdmission } from '@n8n/inbound-auth';
import type { SecurityContext } from '@n8n/permissions';
import type { Request, Response } from 'express';
import { sign } from 'jsonwebtoken';
import { mock } from 'vitest-mock-extended';

import { InstanceAuthentication } from '../authentication';
import { McpAvailability } from '../availability';
import type { McpServerApiKeyService } from '../mcp-api-key.service';
import { McpProtectedResource } from '../mcp-protected-resource';
import { McpConfig } from '../mcp.config';
import type { McpSettingsService } from '../mcp.settings.service';

// The key strategy imports all public API controllers. These tests use an in-memory key grant.
vi.mock('../mcp-api-key.service', () => ({ McpServerApiKeyService: class {} }));

function setup(tokenScopes?: string[]) {
	const url = mock<UrlService>();
	url.getInstanceBaseUrl.mockReturnValue('https://n8n.test');
	const settings = mock<McpSettingsService>();
	settings.isEnabled.mockResolvedValue(true);
	const modules = mock<ModuleRegistry>();
	modules.isActive.mockReturnValue(true);
	const config = new GlobalConfig();
	const resource = new McpProtectedResource(
		url,
		settings,
		new McpConfig(),
		config,
		modules,
		mock<LicenseState>(),
	);
	resource.registerOperations([
		{ name: 'read', scope: 'workflow:read' },
		{ name: 'delete', scope: 'user:delete' },
		{ name: 'list_apps', scope: { editor: 'app:list' } },
		{ name: 'list_servers', scope: { editor: 'mcpServer:list' } },
		{ name: 'list_agents', scope: 'agent:list' },
		{ name: 'read_usage', scope: { editor: 'modelUsage:read' } },
		{ name: 'share_workflow', scope: { editor: 'workflow:share' } },
	]);
	const users = mock<UserRepository>();
	const user = mock<User>({ id: 'member', role: GLOBAL_MEMBER_ROLE, disabled: false });
	users.findByIdWithRole.mockResolvedValue(user);
	const keys = mock<McpServerApiKeyService>();
	const admission = mock<ResourceAdmission>();
	const context = { ...mock<SecurityContext>({ subject: { id: user.id } }), tokenScopes };
	admission.admit.mockResolvedValue({ ok: true, context });
	admission.refuse.mockImplementation(({ surface, resource }, reason) => ({
		ok: false,
		reason,
		advertised: { surface, resource },
	}));
	admission.challenge.mockImplementation(async ({ reason }) => `Bearer ${reason}`);
	const auth = new InstanceAuthentication(
		resource,
		keys,
		users,
		new JwtService(mock(), mock(), mock()),
		admission,
		new McpAvailability(modules, settings, mock(), resource),
	);
	const token = sign({ iss: 'https://n8n.test' }, 'test', { noTimestamp: true });
	const req = mock<Request & { ctx?: OperationContext }>({
		headers: { authorization: `Bearer ${token}` },
	});
	const res = mock<Response>();
	res.status.mockReturnThis();
	return { auth, req, res, settings, modules, admission, user, keys };
}

describe('InstanceAuthentication', () => {
	it.each([{ grants: undefined }, { grants: [] }, { grants: ['workflow:read', 'openid'] }])(
		'returns insufficient scope for $grants',
		async ({ grants }) => {
			const { auth, req, res } = setup(grants);

			expect(await auth.authenticate(req, res)).toBeUndefined();
			expect(res.status).toHaveBeenCalledWith(403);
			expect(res.setHeader).toHaveBeenCalledWith('WWW-Authenticate', 'Bearer insufficient_scope');
		},
	);

	it('keeps a key with only unavailable features authenticated but gives it no tool scopes', async () => {
		const { auth, req, res, modules, keys, user } = setup();
		modules.isActive.mockImplementation((name) => name === 'mcp');
		req.headers = { authorization: 'Bearer key' };
		req.body = { method: 'tools/list' };
		keys.authenticate.mockResolvedValue({ user, scopes: ['skill:list'], editorScopes: [] });

		expect(await auth.authenticate(req, res)).toMatchObject({ user, scopes: [], editorScopes: [] });
		expect(req.ctx?.security?.apiKeyScopes).toEqual([]);
	});

	it('answers a session-only request with the resource challenge', async () => {
		const { auth, req, res, admission } = setup();
		req.headers = { cookie: 'session=test' };
		admission.challenge.mockResolvedValue('Bearer resource_metadata="https://n8n.test/metadata"');

		expect(await auth.authenticate(req, res)).toBeUndefined();
		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.setHeader).toHaveBeenCalledWith(
			'WWW-Authenticate',
			'Bearer resource_metadata="https://n8n.test/metadata"',
		);
	});

	it('accepts a current instance key without an OAuth server and keeps its limits', async () => {
		const { auth, req, res, modules, keys, user } = setup();
		modules.isActive.mockImplementation((name) => name === 'mcp');
		req.headers = { authorization: 'Bearer key' };
		keys.authenticate.mockResolvedValue({
			user,
			scopes: ['workflow:read', 'user:delete'],
			editorScopes: ['app:list'],
		});

		expect(await auth.authenticate(req, res)).toEqual({
			user,
			scopes: ['workflow:read'],
			editorScopes: ['app:list'],
		});
		expect(req.ctx?.security?.apiKeyScopes).toEqual(['workflow:read']);
	});

	it.each(['revoked', 'source-not-accepted', 'audience-mismatch'] as const)(
		'keeps the refusal when the OAuth provider returns %s',
		async (reason) => {
			const { auth, req, res, admission, keys, user } = setup();
			keys.authenticate.mockResolvedValue({ user, scopes: ['workflow:read'], editorScopes: [] });
			admission.admit.mockResolvedValue({ ok: false, reason, advertised: mock() });

			expect(await auth.authenticate(req, res)).toBeUndefined();
			expect(res.status).toHaveBeenCalledWith(401);
			expect(res.setHeader).toHaveBeenCalledWith('WWW-Authenticate', `Bearer ${reason}`);
		},
	);

	it('rejects a user disabled after admission', async () => {
		const { auth, req, res, user } = setup(['instance:workflow:read']);
		user.disabled = true;

		expect(await auth.authenticate(req, res)).toBeUndefined();
		expect(res.status).toHaveBeenCalledWith(401);
	});

	it('does not advertise a disabled OAuth module', async () => {
		const { auth, req, res, modules } = setup(['instance:workflow:read']);
		modules.isActive.mockImplementation((name) => name !== 'oauth-server');

		expect(await auth.authenticate(req, res)).toBeUndefined();
		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.setHeader).toHaveBeenCalledWith('WWW-Authenticate', 'Bearer');
	});

	it('hides the endpoint when access is disabled', async () => {
		const { auth, req, res, settings } = setup(['instance:workflow:read']);
		settings.isEnabled.mockResolvedValue(false);

		expect(await auth.authenticate(req, res)).toBeUndefined();
		expect(res.status).toHaveBeenCalledWith(404);
	});

	it('narrows both OAuth scope sets without changing the original token grants', async () => {
		const { auth, req, res, modules, user } = setup([
			'instance:workflow:read',
			'instance:agent:list',
			'instance:mcpServer:list',
		]);
		modules.isActive.mockImplementation((name) => name !== 'agents' && name !== 'mcp-servers');
		req.body = { method: 'tools/call', params: { name: 'discover_operations' } };

		expect(await auth.authenticate(req, res)).toMatchObject({
			user,
			scopes: ['workflow:read'],
			editorScopes: [],
		});
		expect(req.ctx?.security?.apiKeyScopes).toEqual(['workflow:read']);
		expect(req.ctx?.security?.tokenScopes).toEqual([
			'instance:workflow:read',
			'instance:agent:list',
			'instance:mcpServer:list',
		]);
	});

	it('accepts explicit editor-only OAuth grants without adding public permissions', async () => {
		const { auth, req, res, user } = setup([
			'instance:app:list',
			'workflow:share',
			'instance:app:create',
			'instance:modelUsage:read',
		]);

		expect(await auth.authenticate(req, res)).toEqual({
			user,
			scopes: [],
			editorScopes: ['app:list'],
		});
		expect(req.ctx?.security?.apiKeyScopes).toEqual([]);
	});

	it('keeps only explicit instance grants for registered operations that the role permits', async () => {
		const { auth, req, res, user } = setup([
			'instance:workflow:read',
			'workflow:update',
			'instance:workflow:delete',
			'instance:user:delete',
		]);

		expect(await auth.authenticate(req, res)).toEqual({
			user,
			scopes: ['workflow:read'],
			editorScopes: [],
		});
	});
});
