import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import type { TrustedSourceProvider } from '@n8n/inbound-auth';

/**
 * The derived trusted sources this instance offers. A provider registers at module init; the
 * store asks the registry before it reads a row, so a derived source needs no table and no
 * discovery run.
 */
@Service()
export class TrustedSourceProviderRegistry {
	private readonly providers = new Map<string, TrustedSourceProvider>();

	register(provider: TrustedSourceProvider) {
		if (this.providers.has(provider.sourceId)) {
			throw new UnexpectedError(
				`A trusted source provider for "${provider.sourceId}" is already registered`,
			);
		}
		this.providers.set(provider.sourceId, provider);
	}

	get(sourceId: string): TrustedSourceProvider | undefined {
		return this.providers.get(sourceId);
	}

	all(): TrustedSourceProvider[] {
		return [...this.providers.values()];
	}
}
