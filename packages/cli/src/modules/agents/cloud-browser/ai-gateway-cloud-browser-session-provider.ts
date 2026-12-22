import { Service } from '@n8n/di';

import { AiGatewayBrowserUseService } from '@/services/ai-gateway-browser-use.service';

import type {
	CloudBrowserLoginProfile,
	CloudBrowserSession,
	CloudBrowserSessionLocation,
	CloudBrowserSessionOptions,
	CloudBrowserSessionProvider,
	CloudBrowserSessionScope,
	CloudBrowserUserScope,
} from './cloud-browser-session-provider';

/**
 * Browserbase sessions through the AI gateway. The gateway bills them by the attribution of the
 * scope. A login profile is a Browserbase context.
 */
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
		const { proxyCountry, regionId, loginProfileId } = options ?? {};
		// A city without a country means nothing to the provider.
		const proxyCity = proxyCountry ? options?.proxyCity : undefined;
		const { id, connectUrl, region, regionCountry } = await this.aiGateway.createSession({
			userId,
			attribution,
			proxyCountry,
			proxyCity,
			region: regionId,
			contextId: loginProfileId,
		});
		const session: CloudBrowserSession = {
			id,
			regionId: region,
			...(regionCountry && { regionCountry }),
			...(proxyCountry && { proxyCountry }),
			...(proxyCity && { proxyCity }),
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

	async createLoginProfile({ userId, attribution }: CloudBrowserSessionScope) {
		const { id } = await this.aiGateway.createContext({ userId, attribution });
		return id;
	}

	async saveLoginProfile(
		{ userId, attribution }: CloudBrowserSessionScope,
		{ id, domain, location }: { id: string; domain: string; location: CloudBrowserSessionLocation },
	) {
		await this.aiGateway.saveContext({
			userId,
			attribution,
			contextId: id,
			domain,
			region: location.regionId,
			proxyCountry: location.proxyCountry,
			proxyCity: location.proxyCity,
		});
	}

	async deleteLoginProfile({ userId }: CloudBrowserUserScope, id: string) {
		await this.aiGateway.deleteContext({ userId, contextId: id });
	}

	async listSavedLoginProfiles(
		{ userId }: CloudBrowserUserScope,
		domain: string,
	): Promise<CloudBrowserLoginProfile[]> {
		const contexts = await this.aiGateway.listSavedContexts({ userId, domain });
		return contexts.map(({ id, domain, region, proxyCountry, proxyCity, savedAt }) => ({
			id,
			domain,
			savedAt,
			savedLocation: {
				regionId: region,
				...(proxyCountry && { proxyCountry }),
				...(proxyCity && { proxyCity }),
			},
		}));
	}
}
