import { describe, it, expect } from 'vitest';

import { i18n } from '@n8n/i18n';

import { getAccessSummary, getClientBrand, isFullAccessGrant, scopeLabel } from './clients.utils';
import { MCP_SCOPE_GROUPS } from './mcp.constants';

describe('getClientBrand', () => {
	it.each([
		['Claude Code', 'cli'],
		['Claude', 'assistant'],
		['Cursor', 'ide'],
		['Visual Studio Code', 'editor'],
		['Codex CLI', 'cli'],
		['ChatGPT', 'assistant'],
		['Mistral Vibe', 'assistant'],
		['Vibe', 'assistant'],
		['Nod', 'assistant'],
		['Node.js MCP client', null],
		['Some Unknown Client', null],
	])('derives the type of %s as %s', (name, type) => {
		expect(getClientBrand(name).type).toBe(type);
	});

	it('resolves a logo for recognized brands and none for unknown clients', () => {
		expect(getClientBrand('Claude Code').icon).not.toBeNull();
		expect(getClientBrand('Cursor').icon).not.toBeNull();
		expect(getClientBrand('Mistral Vibe').icon).not.toBeNull();
		expect(getClientBrand('Some Unknown Client').icon).toBeNull();
	});

	// CONTEXT-714
	it('resolves a logo for a Nod client', () => {
		expect(getClientBrand('Nod').icon).not.toBeNull();
	});
});

describe('isFullAccessGrant', () => {
	const offeredScopes = ['instance:workflow:list', 'instance:execution:read'];

	it('does not infer full access when the server omits the offered scopes', () => {
		expect(isFullAccessGrant(offeredScopes)).toBe(false);
		expect(isFullAccessGrant(offeredScopes, [])).toBe(false);
	});

	it('treats an empty or partial grant as not full access', () => {
		expect(isFullAccessGrant([])).toBe(false);
		expect(isFullAccessGrant(['workflow:read'])).toBe(false);
	});

	it('counts a grant as full access when it covers every scope the instance offers', () => {
		expect(isFullAccessGrant(offeredScopes, offeredScopes)).toBe(true);
	});

	it('still reports missing scopes that the instance does offer', () => {
		expect(isFullAccessGrant(['instance:workflow:list'], offeredScopes)).toBe(false);
	});
});

describe('instance consent scopes', () => {
	it.each([
		['app', 'apps', 'create read update delete list'],
		['knowledge', 'knowledge', 'create read update delete list'],
		['mcpServer', 'mcpServers', 'create read update delete list publish'],
		['workflow', 'workflows', 'share unshare'],
		['credential', 'credentials', 'read share unshare connect'],
		['modelUsage', 'administration', 'read'],
		['workersView', 'administration', 'manage'],
		['breakingChanges', 'migrationReport', 'list migrate'],
	])('shows labels and a consent group for %s', (resource, group, actions) => {
		expect(MCP_SCOPE_GROUPS.find(({ resources }) => resources.includes(resource))?.key).toBe(group);
		for (const action of actions.split(' ')) {
			const scope = `instance:${resource}:${action}`;
			expect(scopeLabel(i18n, scope)).not.toBe(scope);
		}
	});
});

describe('getAccessSummary', () => {
	it('reports a grant with no scopes as no access', () => {
		expect(getAccessSummary(i18n, { scopes: [] })).toBe('No access');
	});

	it('reports a grant covering every offered scope as full access', () => {
		expect(
			getAccessSummary(i18n, { scopes: ['workflow:read', 'execution:read'] }, [
				'workflow:read',
				'execution:read',
			]),
		).toBe('Full access');
	});

	it('lists up to two scope labels verbatim', () => {
		expect(getAccessSummary(i18n, { scopes: ['workflow:read'] })).toBe('List workflows');
		expect(getAccessSummary(i18n, { scopes: ['workflow:read', 'execution:read'] })).toBe(
			'List workflows, Get execution details',
		);
	});

	it('collapses the remaining scopes into a +N overflow', () => {
		expect(
			getAccessSummary(i18n, {
				scopes: ['workflow:read', 'execution:read', 'workflow:write', 'workflow:execute'],
			}),
		).toBe('List workflows, Get execution details +2');
	});

	it('labels atomic instance scopes without combining separate permissions', () => {
		expect(
			getAccessSummary(i18n, { scopes: ['instance:workflow:update', 'instance:user:changeRole'] }),
		).toBe('Update workflows, Change user roles');
		expect(getAccessSummary(i18n, { scopes: ['instance:custom:thing'] })).toBe(
			'instance:custom:thing',
		);
	});

	it('renders unknown scopes verbatim', () => {
		expect(getAccessSummary(i18n, { scopes: ['custom:thing'] })).toBe('custom:thing');
	});
});
