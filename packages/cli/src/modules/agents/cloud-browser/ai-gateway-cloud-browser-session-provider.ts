import { Service } from '@n8n/di';

import { AiGatewayBrowserUseService } from '@/services/ai-gateway-browser-use.service';

import type {
	CloudBrowserSession,
	CloudBrowserSessionOptions,
	CloudBrowserSessionProvider,
	CloudBrowserSessionScope,
} from './cloud-browser-session-provider';

/** Browserbase sessions through the AI gateway. The gateway bills them by the attribution of the scope. */
@Service()
export class AiGatewayCloudBrowserSessionProvider implements CloudBrowserSessionProvider {
	constructor(private readonly aiGateway: AiGatewayBrowserUseService) {}

	isAvailable(): boolean {
		return this.aiGateway.isGatewayBrowserUseEnabled();
	}

	async createSession(
		{ userId, attribution }: CloudBrowserSessionScope,
		options?: CloudBrowserSessionOptions,
	) {
		const proxyCountry = options?.proxyCountry;
		const { id, connectUrl, region, regionCountry } = await this.aiGateway.createSession({
			userId,
			attribution,
			proxyCountry,
		});
		const session: CloudBrowserSession = {
			id,
			regionId: region,
			...(regionCountry && { regionCountry }),
			...(proxyCountry && { proxyCountry }),
		};
		return { session, connectUrl };
	}

	async releaseSession({ userId, attribution }: CloudBrowserSessionScope, sessionId: string) {
		await this.aiGateway.releaseSession({ userId, attribution, sessionId });
	}

	async getLiveViewUrl(
		{ userId, attribution }: CloudBrowserSessionScope,
		sessionId: string,
		targetId?: string,
	) {
		const { debuggerFullscreenUrl, pages } = await this.aiGateway.getLiveView({
			userId,
			attribution,
			sessionId,
		});
		const page = targetId ? pages?.find(({ id }) => id === targetId) : undefined;
		return page?.debuggerFullscreenUrl ?? debuggerFullscreenUrl;
	}
}
