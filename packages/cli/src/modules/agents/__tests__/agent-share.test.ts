import { DataTableNotFoundError } from '@n8n/backend-module-data-table';
import type { Request, Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { AgentSharePublicController } from '../agent-share.controller';
import { AGENT_SHARES_TABLE_NAME, AgentShareService } from '../agent-share.service';

type Dependencies = ConstructorParameters<typeof AgentShareService>;

const SHARE_ID = '3f2b1c4e-8a9d-4e6f-b1a2-0c3d4e5f6a7b';

function setup() {
	const dataTables = mock<Dependencies[0]>();
	const urls = mock<Dependencies[1]>();
	urls.getInstanceBaseUrl.mockReturnValue('http://localhost:5678/');
	dataTables.getManyAndCount.mockResolvedValue({
		count: 1,
		data: [{ id: 'table-1', name: AGENT_SHARES_TABLE_NAME }],
	} as never);
	return { dataTables, service: new AgentShareService(dataTables, urls) };
}

describe('AgentShareService', () => {
	it('stores a block in the share table and returns a public link', async () => {
		const { dataTables, service } = setup();

		const { url } = await service.create('project-1', { kind: 'json', content: '{"a":1}' });

		expect(dataTables.insertRows).toHaveBeenCalledWith('table-1', 'project-1', [
			expect.objectContaining({ kind: 'json', content: '{"a":1}' }),
		]);
		expect(url).toMatch(/^http:\/\/localhost:5678\/agent-shares\/table-1\/[0-9a-f-]{36}$/);
	});

	it('creates the share table when the project has none', async () => {
		const { dataTables, service } = setup();
		dataTables.getManyAndCount.mockResolvedValue({ count: 0, data: [] } as never);
		dataTables.createDataTable.mockResolvedValue({ id: 'table-2' } as never);

		const { url } = await service.create('project-1', { kind: 'html', content: '<p>Hi</p>' });

		expect(dataTables.createDataTable).toHaveBeenCalledOnce();
		expect(url).toContain('/agent-shares/table-2/');
	});

	it('does not read a data table that is not the share table', async () => {
		const { dataTables, service } = setup();
		dataTables.getProjectIdForDataTable.mockResolvedValue('project-1');

		expect(await service.find('other-table', SHARE_ID)).toBeUndefined();
		expect(dataTables.getManyRowsAndCount).not.toHaveBeenCalled();
	});

	it('returns undefined for an unknown data table', async () => {
		const { dataTables, service } = setup();
		dataTables.getProjectIdForDataTable.mockRejectedValue(new DataTableNotFoundError('x'));

		expect(await service.find('nope', SHARE_ID)).toBeUndefined();
	});
});

describe('AgentSharePublicController', () => {
	function respond(share: Awaited<ReturnType<AgentShareService['find']>>, shareId = SHARE_ID) {
		const shares = mock<AgentShareService>();
		shares.find.mockResolvedValue(share);
		const res = mock<Response>();
		res.status.mockReturnThis();
		res.type.mockReturnThis();
		void new AgentSharePublicController(shares).read(
			mock<Request<{ dataTableId: string; shareId: string }>>({
				params: { dataTableId: 'table-1', shareId },
			}),
			res,
		);
		return { res, shares };
	}

	it('sends a shared page with a sandbox policy that blocks script', async () => {
		const { res } = respond({ kind: 'html', content: '<p>Hi</p>' });
		await vi.waitFor(() => expect(res.send).toHaveBeenCalledWith('<p>Hi</p>'));

		const csp = res.setHeader.mock.calls.find(([name]) => name === 'Content-Security-Policy');
		expect(csp?.[1]).toMatch(/^sandbox;/);
		expect(csp?.[1]).not.toContain('allow-scripts');
		expect(res.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
	});

	it('sends shared json as application/json', async () => {
		const { res } = respond({ kind: 'json', content: '{"a":1}' });
		await vi.waitFor(() => expect(res.send).toHaveBeenCalledWith('{"a":1}'));
		expect(res.type).toHaveBeenCalledWith('application/json; charset=utf-8');
	});

	it('answers 404 for an unknown share', async () => {
		const { res } = respond(undefined);
		await vi.waitFor(() => expect(res.status).toHaveBeenCalledWith(404));
	});

	it('answers 404 for an id that is not a uuid without a lookup', async () => {
		const { res, shares } = respond({ kind: 'json', content: '{}' }, '../etc');
		await vi.waitFor(() => expect(res.status).toHaveBeenCalledWith(404));
		expect(shares.find).not.toHaveBeenCalled();
	});
});
