import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { ProtectedResource, ProtectedResourceResolver } from '../protected-resource.registry';
import { ProtectedResourceRegistry } from '../protected-resource.registry';
import type { UrlService } from '../url.service';

const makeRegistry = (
	logger = mock<Logger>(),
	urlService = mock<UrlService>(),
): ProtectedResourceRegistry => new ProtectedResourceRegistry(logger, urlService);
import { ProtectedResourceRegistry, advertisedScopesOf } from '../protected-resource.registry';

const resourceA: ProtectedResource = {
	id: 'instance-mcp',
	surface: 'instance-mcp',
	getResourceUrl: () => 'https://n8n.example.com/mcp-server/http',
	getAudiences: () => ['https://n8n.example.com/mcp-server/http', 'mcp-server-api'],
	scopes: ['tool:listWorkflows', 'tool:getWorkflowDetails'],
	authorize: async () => true,
	isDefault: true,
};

const resourceB: ProtectedResource = {
	id: 'workflow-trigger',
	surface: 'trigger',
	getResourceUrl: () => 'https://n8n.example.com/webhook/wf-1/mcp',
	getAudiences: () => ['https://n8n.example.com/webhook/wf-1/mcp'],
	authorize: async () => true,
	scopes: ['tool:listWorkflows', 'workflow:execute'],
};

describe('ProtectedResourceRegistry', () => {
	let registry: ProtectedResourceRegistry;

	beforeEach(() => {
		registry = makeRegistry();
		registry.register(resourceA);
		registry.register(resourceB);
	});

	describe('lookups', () => {
		it('matches virtual client URL shapes without resolving their resources', () => {
			const resolver = mock<ProtectedResourceResolver>({
				matchesVirtualClientUrl: (url) => url === 'https://apps.example.com/callback',
			});
			registry.registerResolver(resolver);
			expect(registry.matchesVirtualClientUrl('https://apps.example.com/callback')).toBe(true);
			expect(registry.matchesVirtualClientUrl('https://other.example.com/callback')).toBe(false);
			expect(resolver.resolveByUrl).not.toHaveBeenCalled();
		});

		it('should resolve resources by id', () => {
			expect(registry.getById('instance-mcp')).toBe(resourceA);
			expect(registry.getById('workflow-trigger')).toBe(resourceB);
			expect(registry.getById('unknown')).toBeUndefined();
		});

		it('should resolve a resource by any of its declared resource URLs', async () => {
			const multiUrlResource: ProtectedResource = {
				id: 'instance-mcp-multi',
				surface: 'instance-mcp',
				getResourceUrl: () => 'https://n8n-mcp.example.com/mcp-server/http',
				getResourceUrls: () => [
					'https://n8n-mcp.example.com/mcp-server/http',
					'https://n8n.example.com/mcp-server/http',
				],
				getAudiences: () => [
					'https://n8n-mcp.example.com/mcp-server/http',
					'https://n8n.example.com/mcp-server/http',
				],
				authorize: async () => true,
				scopes: [],
			};
			const multiRegistry = makeRegistry();
			multiRegistry.register(multiUrlResource);

			expect(
				await multiRegistry.getByResourceUrl('https://n8n-mcp.example.com/mcp-server/http'),
			).toBe(multiUrlResource);
			expect(await multiRegistry.getByResourceUrl('https://n8n.example.com/mcp-server/http/')).toBe(
				multiUrlResource,
			);
			expect(
				await multiRegistry.getByResourceUrl('https://other.example.com/mcp-server/http'),
			).toBeUndefined();
			expect(await multiRegistry.getByResourcePath('/mcp-server/http')).toBe(multiUrlResource);
		});

		it('should resolve resources by resource URL, ignoring trailing slashes', async () => {
			expect(await registry.getByResourceUrl('https://n8n.example.com/mcp-server/http')).toBe(
				resourceA,
			);
			expect(await registry.getByResourceUrl('https://n8n.example.com/mcp-server/http/')).toBe(
				resourceA,
			);
			expect(await registry.getByResourceUrl('https://n8n.example.com/webhook/wf-1/mcp')).toBe(
				resourceB,
			);
			expect(
				await registry.getByResourceUrl('https://evil.example.com/mcp-server/http'),
			).toBeUndefined();
		});

		it('should resolve resources by URL path', async () => {
			expect(await registry.getByResourcePath('/mcp-server/http')).toBe(resourceA);
			expect(await registry.getByResourcePath('/webhook/wf-1/mcp')).toBe(resourceB);
			expect(await registry.getByResourcePath('/unknown')).toBeUndefined();
		});

		it('should resolve a static resource with or without the public base path', async () => {
			const urlService = mock<UrlService>();
			urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com/somepath');
			const prefixedRegistry = makeRegistry(mock<Logger>(), urlService);
			const prefixedResource: ProtectedResource = {
				...resourceA,
				getResourceUrl: () => 'https://n8n.example.com/somepath/mcp-server/http',
			};
			prefixedRegistry.register(prefixedResource);

			expect(await prefixedRegistry.getByResourcePath('/mcp-server/http')).toBe(prefixedResource);
			expect(await prefixedRegistry.getByResourcePath('/somepath/mcp-server/http')).toBe(
				prefixedResource,
			);
		});

		it('should match a static resource on the path, ignoring a query component', async () => {
			// a resource that doesn't use a query selector must not be missed because of one
			expect(await registry.getByResourcePath('/mcp-server/http?method=GET')).toBe(resourceA);
			expect(await registry.getByResourcePath('/mcp-server/http/?foo=bar')).toBe(resourceA);
		});

		it('should resolve the default resource', () => {
			expect(registry.getDefaultResource()).toBe(resourceA);
		});

		it('should return undefined as default when no resource is marked default', () => {
			const emptyDefault = makeRegistry();
			emptyDefault.register(resourceB);
			expect(emptyDefault.getDefaultResource()).toBeUndefined();
		});

		it('should replace a resource registered with the same id', () => {
			const replacement: ProtectedResource = { ...resourceA, scopes: [] };
			registry.register(replacement);
			expect(registry.getById('instance-mcp')).toBe(replacement);
			expect(registry.getAll()).toHaveLength(2);
		});
	});

	describe('audiences and scopes for multiple resources', () => {
		it('should union audiences across all registered resources, deduplicated', () => {
			expect(registry.getAllAudiences()).toEqual([
				'https://n8n.example.com/mcp-server/http',
				'mcp-server-api',
				'https://n8n.example.com/webhook/wf-1/mcp',
			]);
		});

		it('should keep per-resource audiences isolated', async () => {
			// The legacy audience belongs to the instance resource only — resolving
			// audiences through a specific resource must not leak it to others.
			expect((await registry.getByResourceUrl(resourceB.getResourceUrl()))?.getAudiences()).toEqual(
				['https://n8n.example.com/webhook/wf-1/mcp'],
			);
		});

		it('should union scopes across all registered resources, deduplicated', async () => {
			await expect(registry.getAllAdvertisedScopes()).resolves.toEqual([
				'tool:listWorkflows',
				'tool:getWorkflowDetails',
				'workflow:execute',
			]);
		});

		it('should prefer getAdvertisedScopes when resolving async advertised scopes', async () => {
			const asyncRegistry = new ProtectedResourceRegistry(mock<Logger>());
			asyncRegistry.register({
				...resourceA,
				scopes: ['tool:listWorkflows', 'flag:hidden'],
				getAdvertisedScopes: async () => ['tool:listWorkflows'],
			});
			asyncRegistry.register(resourceB);

			await expect(asyncRegistry.getAllAdvertisedScopes()).resolves.toEqual([
				'tool:listWorkflows',
				'workflow:execute',
			]);
		});
	});

	describe('resolvers', () => {
		it('should hand resolvers the path and the query component separately', async () => {
			const resolverRegistry = makeRegistry();
			const resolver = mock<ProtectedResourceResolver>({ id: 'webhook', scopes: [] });
			resolver.resolveByPath.mockResolvedValue(undefined);
			resolverRegistry.registerResolver(resolver);

			await resolverRegistry.getByResourcePath('/webhook/orders/?method=GET');

			expect(resolver.resolveByPath).toHaveBeenCalledWith('/webhook/orders', '?method=GET');
		});

		it('should pass an empty query when the path carries none', async () => {
			const resolverRegistry = makeRegistry();
			const resolver = mock<ProtectedResourceResolver>({ id: 'webhook', scopes: [] });
			resolver.resolveByPath.mockResolvedValue(undefined);
			resolverRegistry.registerResolver(resolver);

			await resolverRegistry.getByResourcePath('/webhook/orders');

			expect(resolver.resolveByPath).toHaveBeenCalledWith('/webhook/orders', '');
		});
	});

	describe('resolver failures', () => {
		it('should treat a throwing resolver as a non-match and log a warning', async () => {
			const logger = mock<Logger>();
			const failingRegistry = makeRegistry(logger);
			const resolver = mock<ProtectedResourceResolver>({ id: 'boom', scopes: [] });
			resolver.resolveByUrl.mockRejectedValue(new Error('backing store unavailable'));
			resolver.resolveByPath.mockRejectedValue(new Error('backing store unavailable'));
			failingRegistry.registerResolver(resolver);

			expect(await failingRegistry.getByResourceUrl('https://n8n.example.com/x')).toBeUndefined();
			expect(await failingRegistry.getByResourcePath('/x')).toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'Protected resource resolver "boom" failed to resolve',
				{ error: 'backing store unavailable' },
			);
		});
	});
});

describe('advertisedScopesOf', () => {
	const scopes = ['tool:listWorkflows', 'flag:hidden'];

	it('returns the static scopes when the resource has no getAdvertisedScopes', async () => {
		const resource = { scopes } as ProtectedResource;

		await expect(advertisedScopesOf(resource)).resolves.toEqual(scopes);
	});

	it('prefers getAdvertisedScopes when the resource implements it', async () => {
		const resource = {
			scopes,
			getAdvertisedScopes: async () => ['tool:listWorkflows'],
		} as ProtectedResource;

		await expect(advertisedScopesOf(resource)).resolves.toEqual(['tool:listWorkflows']);
	});
});
