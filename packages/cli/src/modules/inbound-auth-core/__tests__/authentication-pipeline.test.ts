import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type {
	AuthenticationService,
	Extracted,
	IdentityService,
	Reject,
	TrustedSource,
	TrustedSourceStore,
	Verified,
} from '@n8n/inbound-auth';
import type { Principal, SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { InboundAuthPipeline } from '../authentication-pipeline';

const RESOURCE = 'https://n8n.example/mcp';
const TOKEN = 'secret.bearer.token';
const SOURCE_ID = 'source-1';

const extracted: Extracted = {
	surface: 'instance-mcp',
	resource: { url: RESOURCE, acceptedAudiences: [RESOURCE] },
	request: {
		method: 'POST',
		url: '/mcp',
		headers: { authorization: `Bearer ${TOKEN}` },
		ip: '203.0.113.7',
	},
	receivedAt: new Date('2026-10-12T10:00:00.000Z'),
	credential: { kind: 'bearer', token: TOKEN },
};

const verified: Verified = {
	surface: extracted.surface,
	resource: extracted.resource,
	request: { method: 'POST', url: '/mcp', ip: '203.0.113.7' },
	receivedAt: extracted.receivedAt,
	credentialKind: 'bearer',
	source: { id: SOURCE_ID, issuer: 'https://idp.example', managedBy: 'admin' } as TrustedSource,
	claims: { sub: 'alice' },
	expiresAt: new Date('2026-10-12T11:00:00.000Z'),
};

const context: SecurityContext = {
	subject: {
		id: 'user-1',
		type: 'person',
		email: 'alice@example.com',
		role: { slug: 'global:member' },
	} as Principal,
	authMethod: 'oauth-access-token',
	subjectClaim: { sourceId: SOURCE_ID, issuer: 'https://idp.example', subject: 'alice' },
};

const logger = mock<Logger>();
const authentication = mock<AuthenticationService>();
const identity = mock<IdentityService>();
const store = mock<TrustedSourceStore>();
const eventService = mock<EventService>();

let pipeline: InboundAuthPipeline;

beforeEach(() => {
	vi.clearAllMocks();
	store.recordFirstAuthentication.mockResolvedValue(false);
	pipeline = new InboundAuthPipeline(logger, authentication, identity, store, eventService);
});

describe('InboundAuthPipeline', () => {
	it('returns the identity result when both steps pass, without a warning', async () => {
		authentication.authenticate.mockResolvedValue({ ok: true, value: verified });
		identity.identify.mockResolvedValue({ ok: true, value: context });

		const result = await pipeline.run(extracted);

		expect(result).toEqual({ ok: true, value: context });
		expect(authentication.authenticate).toHaveBeenCalledWith(extracted);
		expect(identity.identify).toHaveBeenCalledWith(verified);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	describe('accept log line', () => {
		beforeEach(() => {
			authentication.authenticate.mockResolvedValue({ ok: true, value: verified });
			identity.identify.mockResolvedValue({ ok: true, value: context });
		});

		it('logs one debug line with surface, resource, source, auth method and user id', async () => {
			await pipeline.run(extracted);

			expect(logger.info).not.toHaveBeenCalled();
			expect(logger.debug).toHaveBeenCalledTimes(1);
			expect(logger.debug).toHaveBeenCalledWith(expect.any(String), {
				surface: 'instance-mcp',
				resource: RESOURCE,
				sourceId: SOURCE_ID,
				authMethod: 'oauth-access-token',
				userId: 'user-1',
			});
		});

		it('never writes the bearer token, the external subject or the email', async () => {
			await pipeline.run(extracted);

			const written = JSON.stringify(logger.debug.mock.calls);
			expect(written).not.toContain(TOKEN);
			expect(written).not.toContain('alice');
		});
	});

	it('returns the authentication reject and skips the identity step', async () => {
		const reject: Reject = { ok: false, reason: 'signature-invalid', detail: 'bad sig' };
		authentication.authenticate.mockResolvedValue(reject);

		const result = await pipeline.run(extracted);

		expect(result).toEqual(reject);
		expect(identity.identify).not.toHaveBeenCalled();
	});

	it('returns the identity reject unchanged', async () => {
		const reject: Reject = { ok: false, reason: 'binding-inactive' };
		authentication.authenticate.mockResolvedValue({ ok: true, value: verified });
		identity.identify.mockResolvedValue(reject);

		const result = await pipeline.run(extracted);

		expect(result).toEqual(reject);
	});

	it('rejects an agent account, which acts only inside its own runs', async () => {
		authentication.authenticate.mockResolvedValue({ ok: true, value: verified });
		identity.identify.mockResolvedValue({
			ok: true,
			value: {
				...context,
				subject: { ...context.subject, role: { slug: 'global:agent' } } as Principal,
			},
		});

		const result = await pipeline.run(extracted);

		expect(result).toMatchObject({ ok: false, reason: 'link-refused' });
		expect(store.recordFirstAuthentication).not.toHaveBeenCalled();
	});

	describe('first authentication', () => {
		beforeEach(() => {
			authentication.authenticate.mockResolvedValue({ ok: true, value: verified });
			identity.identify.mockResolvedValue({ ok: true, value: context });
		});

		it('records the first use after identity passes and emits the event with the surface', async () => {
			store.recordFirstAuthentication.mockResolvedValue(true);

			const result = await pipeline.run(extracted);

			expect(result).toEqual({ ok: true, value: context });
			expect(store.recordFirstAuthentication).toHaveBeenCalledWith(verified.source);
			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('trusted-source-first-authenticated', {
				sourceId: SOURCE_ID,
				surface: 'instance-mcp',
			});
		});

		it('emits nothing when the source was used before', async () => {
			store.recordFirstAuthentication.mockResolvedValue(false);

			await pipeline.run(extracted);

			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('neither records nor emits for a system-managed source', async () => {
			authentication.authenticate.mockResolvedValue({
				ok: true,
				value: { ...verified, source: { ...verified.source, managedBy: 'system' } },
			});

			await pipeline.run(extracted);

			expect(store.recordFirstAuthentication).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('neither records nor emits when the identity step rejects', async () => {
			identity.identify.mockResolvedValue({ ok: false, reason: 'binding-inactive' });

			await pipeline.run(extracted);

			expect(store.recordFirstAuthentication).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('still accepts the request and warns when the record fails', async () => {
			store.recordFirstAuthentication.mockRejectedValue(new Error('database unavailable'));

			const result = await pipeline.run(extracted);

			expect(result).toEqual({ ok: true, value: context });
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				'Could not record the first authentication of a trusted source',
				expect.objectContaining({ sourceId: SOURCE_ID }),
			);
			expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(TOKEN);
		});
	});

	describe('reject log line', () => {
		const cases: {
			step: string;
			arrange: (reject: Reject) => void;
			reject: Reject;
			sourceId?: string;
		}[] = [
			{
				step: 'authentication',
				reject: { ok: false, reason: 'signature-invalid', detail: 'bad sig' },
				arrange(reject) {
					authentication.authenticate.mockResolvedValue(reject);
				},
			},
			{
				step: 'identity',
				reject: { ok: false, reason: 'binding-inactive', detail: 'suspended' },
				sourceId: SOURCE_ID,
				arrange(reject) {
					authentication.authenticate.mockResolvedValue({ ok: true, value: verified });
					identity.identify.mockResolvedValue(reject);
				},
			},
		];

		it.each(cases)(
			'logs one warn line for an $step reject with surface, resource, reason and detail',
			async ({ arrange, reject, sourceId }) => {
				arrange(reject);

				await pipeline.run(extracted);

				expect(logger.warn).toHaveBeenCalledTimes(1);
				expect(logger.warn).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						surface: 'instance-mcp',
						resource: RESOURCE,
						reason: reject.reason,
						detail: reject.detail,
						sourceId,
					}),
				);
			},
		);

		it.each(cases)(
			'never writes the bearer token on an $step reject',
			async ({ arrange, reject }) => {
				arrange(reject);

				await pipeline.run(extracted);

				expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(TOKEN);
			},
		);

		it.each(cases)('writes no accept line on an $step reject', async ({ arrange, reject }) => {
			arrange(reject);

			await pipeline.run(extracted);

			expect(logger.debug).not.toHaveBeenCalled();
		});
	});
});
