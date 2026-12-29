import type { UrlService } from '@n8n/backend-services';
import type { OAuth2FlowProxy } from '@n8n/backend-services/auth';
import type { GlobalConfig } from '@n8n/config';
import type { OperationContext } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { AppRepository } from '../../app.repository';
import type { AppsConfig } from '../../apps.config';
import { AppHostService } from '../../serving/app-host.service';
import type { AppAuthService } from '../app-auth.service';
import { AppGrantRevocation } from '../app-grant-revocation';

const appId = '11111111-1111-4111-8111-111111111111';
const otherAppId = '22222222-2222-4222-8222-222222222222';

function createRevocation() {
	const apps = mock<AppRepository>();
	const flow = mock<OAuth2FlowProxy>();
	const sessions = mock<AppAuthService>();
	const hosts = new AppHostService(
		mock<AppsConfig>({ baseUrl: 'https://apps.example.com' }),
		mock<GlobalConfig>({
			host: 'n8n.example.net',
			deployment: mock<GlobalConfig['deployment']>({ type: 'default' }),
		}),
		mock<UrlService>({
			getInstanceBaseUrl: () => 'https://n8n.example.net',
			getWebhookBaseUrl: () => 'https://hooks.example.net',
		}),
	);
	return {
		revocation: new AppGrantRevocation(apps, hosts, flow, sessions),
		apps,
		flow,
		hosts,
		sessions,
	};
}

describe('AppGrantRevocation', () => {
	const ctx = mock<OperationContext>();

	it('revokes the published and the preview client of each app', async () => {
		const { revocation, flow, hosts, sessions } = createRevocation();
		const app = { id: appId, namespace: 'sales' };

		await revocation.revokeApps([app], ctx);

		expect(flow.revokeClients).toHaveBeenCalledExactlyOnceWith(
			[hosts.callbackUrl(app, 'published'), hosts.callbackUrl(app, 'preview')],
			ctx,
		);
		expect(sessions.forgetNamespaces).toHaveBeenCalledExactlyOnceWith(['sales']);
	});

	it('revokes the clients of every app in a project', async () => {
		const { revocation, apps, flow, hosts, sessions } = createRevocation();
		const projectApps = [
			{ id: appId, namespace: 'sales' },
			{ id: otherAppId, namespace: 'support' },
		];
		apps.findHostsInProjects.mockResolvedValue(projectApps);

		await revocation.revokeProjects(['project-1'], ctx);

		expect(apps.findHostsInProjects).toHaveBeenCalledExactlyOnceWith(['project-1'], ctx);
		expect(flow.revokeClients).toHaveBeenCalledExactlyOnceWith(
			projectApps.flatMap((app) => [
				hosts.callbackUrl(app, 'published'),
				hosts.callbackUrl(app, 'preview'),
			]),
			ctx,
		);
		expect(sessions.forgetNamespaces).toHaveBeenCalledExactlyOnceWith(['sales', 'support']);
	});

	it('loads the hosts of every project in one query', async () => {
		const { revocation, apps, flow } = createRevocation();
		apps.findHostsInProjects.mockResolvedValue([
			{ id: appId, namespace: 'sales' },
			{ id: otherAppId, namespace: 'support' },
		]);

		await revocation.revokeProjects(['project-1', 'project-2'], ctx);

		expect(apps.findHostsInProjects).toHaveBeenCalledExactlyOnceWith(
			['project-1', 'project-2'],
			ctx,
		);
		expect(flow.revokeClients).toHaveBeenCalledOnce();
	});
});
