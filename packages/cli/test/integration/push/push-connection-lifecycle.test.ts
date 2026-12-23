import { createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';
import { Logger } from '@n8n/backend-common';
import { EventService, type Publisher } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { PersonRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type { AddressInfo } from 'node:net';
import { mock } from 'vitest-mock-extended';
import { WebSocket } from 'ws';

import { AuthService } from '@/auth/auth.service';
import { AUTH_COOKIE_NAME } from '@/constants';
import { Push } from '@/push';
import { MfaService } from '@/mfa/mfa.service';
import { PushConfig } from '@/push/push.config';

vi.unmock('@/push');

/** The browser id that the test server sets on each request. */
const BROWSER_ID = 'test-browser-id';

describe('Push connection lifecycle', () => {
	const testServer = utils.setupTestServer({ endpointGroups: ['auth'] });
	const clients: WebSocket[] = [];
	let owner: User;
	let push: Push;

	const open = async (pushRef: string, browserId?: string) => {
		const person = await Container.get(PersonRepository).findByIdWithRole(owner.id);
		const token = Container.get(AuthService).issueJWT(person!, false, browserId);
		const { port } = testServer.httpServer.address() as AddressInfo;
		const client = new WebSocket(`ws://127.0.0.1:${port}/rest/push?pushRef=${pushRef}`, {
			headers: { cookie: `${AUTH_COOKIE_NAME}=${token}` },
		});
		clients.push(client);
		return { client, token };
	};

	const connect = async (pushRef: string, browserId?: string) => {
		const { client } = await open(pushRef, browserId);
		await vi.waitFor(() => expect(push.hasPushRef(pushRef)).toBe(true));
		return client;
	};

	beforeAll(() => {
		// The test server registers a mock, so create the real service here.
		push = new Push(
			Container.get(PushConfig),
			Container.get(InstanceSettings),
			Container.get(Logger),
			Container.get(AuthService),
			mock<Publisher>(),
			Container.get(EventService),
		);
		push.setupPushHandler('rest', testServer.app);
		push.setupPushServer('rest', testServer.httpServer, testServer.app);
	});

	beforeEach(async () => {
		await testDb.truncate(['User']);
		owner = await createOwner();
	});

	afterEach(() => {
		for (const client of clients.splice(0)) client.terminate();
	});

	it('closes the connections of a browser when its session ends', async () => {
		const firstTab = await connect('first-tab', BROWSER_ID);
		const secondTab = await connect('second-tab', BROWSER_ID);
		const otherBrowser = await connect('other-browser', 'other-browser-id');

		await testServer.authAgentFor(owner).post('/logout').expect(200);

		await vi.waitFor(() => {
			expect(firstTab.readyState).toBe(WebSocket.CLOSED);
			expect(secondTab.readyState).toBe(WebSocket.CLOSED);
		});
		expect(push.hasPushRef('first-tab')).toBe(false);
		expect(push.hasPushRef('second-tab')).toBe(false);
		expect(otherBrowser.readyState).toBe(WebSocket.OPEN);
		expect(push.hasPushRef('other-browser')).toBe(true);
	});

	it('closes a connection that has no browser id when a session of the user ends', async () => {
		const client = await connect('no-browser-id');

		await testServer.authAgentFor(owner).post('/logout').expect(200);

		await vi.waitFor(() => expect(client.readyState).toBe(WebSocket.CLOSED));
		expect(push.hasPushRef('no-browser-id')).toBe(false);
	});

	it('closes all connections of the user when the ended session has no browser id', async () => {
		const client = await connect('with-browser-id', BROWSER_ID);
		const { token } = await open('without-browser-id');

		await testServer.authlessAgent
			.post('/logout')
			.set('Cookie', `${AUTH_COOKIE_NAME}=${token}`)
			.expect(200);

		await vi.waitFor(() => expect(client.readyState).toBe(WebSocket.CLOSED));
		expect(push.hasPushRef('with-browser-id')).toBe(false);
	});

	it('closes a connection when the session check fails', async () => {
		vi.spyOn(Container.get(AuthService), 'hasSessionEnded').mockRejectedValueOnce(
			new Error('Database is not available'),
		);

		const { client } = await open('failed-check', BROWSER_ID);

		await vi.waitFor(() => expect(client.readyState).toBe(WebSocket.CLOSED));
		expect(push.hasPushRef('failed-check')).toBe(false);
	});

	it('closes a connection when its session ends during the connection setup', async () => {
		let continueSetup!: () => void;
		const setupPaused = new Promise<void>((resolve) => (continueSetup = resolve));
		const isMFAEnforced = vi
			.spyOn(Container.get(MfaService), 'isMFAEnforced')
			.mockImplementationOnce(async () => {
				await setupPaused;
				return false;
			});
		const { client, token } = await open('early-end', BROWSER_ID);
		await vi.waitFor(() => expect(isMFAEnforced).toHaveBeenCalledTimes(1));

		await testServer.authlessAgent
			.post('/logout')
			.set('Cookie', `${AUTH_COOKIE_NAME}=${token}`)
			.expect(200);
		expect(client.readyState).toBe(WebSocket.OPEN);
		continueSetup();

		await vi.waitFor(() => expect(client.readyState).toBe(WebSocket.CLOSED));
		expect(push.hasPushRef('early-end')).toBe(false);
	});
});
