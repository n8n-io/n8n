import type { McpServerFileDto } from '@n8n/api-types';
import { NotFoundError } from '@n8n/errors';
import type { Request } from 'express';
import { mock } from 'vitest-mock-extended';

import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import type { McpServerFilePort } from '../ports/file.port';
import { McpServerFilesService } from '../services/mcp-server-files.service';
import {
	fileUri,
	parseFileUri,
	servedMimeType,
	servedText,
	toFileResource,
	toListCursor,
} from '../utils/mcp-server-resource-tools';

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';

const file = (overrides: Partial<McpServerFileDto> = {}): McpServerFileDto => ({
	id: 'file1',
	fileName: 'refund-policy.md',
	mimeType: 'text/markdown',
	fileSizeBytes: 95,
	createdAt: '2026-12-11T10:00:00.000Z',
	...overrides,
});

describe('file resources', () => {
	it('reads back the file id of a file URI', () => {
		expect(parseFileUri(fileUri('aBc_12-x'))).toBe('aBc_12-x');
	});

	it.each([
		'collection://c1/f1',
		'file:///etc/passwd',
		'n8n://files/',
		'n8n://files/a/b',
		'n8n://files/../x',
		'n8n://other/f1',
	])('refuses %s', (uri) => {
		expect(parseFileUri(uri)).toBeNull();
	});

	it('serves a PDF as text and leaves out the size of the upload', () => {
		const resource = toFileResource(
			file({ fileName: 'warranty.pdf', mimeType: 'application/pdf' }),
		);

		expect(resource).toEqual({
			uri: 'n8n://files/file1',
			name: 'warranty.pdf',
			mimeType: 'text/plain',
		});
	});

	it.each([
		['policy.md', 'text/markdown'],
		['guide.MARKDOWN', 'text/markdown'],
		['prices.csv', 'text/csv'],
		['notes.txt', 'text/plain'],
		['warranty.pdf', 'text/plain'],
	])('serves %s as %s, from the extension', (fileName, mimeType) => {
		expect(servedMimeType(fileName)).toBe(mimeType);
	});

	it('tells the model when the text is only the first part of the file', () => {
		expect(servedText({ content: 'abc', truncated: false })).toBe('abc');
		expect(servedText({ content: 'abc', truncated: true })).toMatch(/^abc\n\n\[n8n: .*first part/);
	});

	it.each([
		[undefined, 0],
		['100', 100],
		['-5', 0],
		['1.5', 0],
		['abc', 0],
	])('reads the list cursor %s as %s', (cursor, offset) => {
		expect(toListCursor(cursor)).toBe(offset);
	});
});

describe('McpServerFilesService', () => {
	function setup({ available = true, server = true } = {}) {
		const servers = mock<McpServerRepository>();
		const files = mock<McpServerFilePort>();
		files.isAvailable.mockReturnValue(available);
		servers.findInProject.mockResolvedValue(server ? mock<McpServer>({ id: SERVER_ID }) : null);
		return { service: new McpServerFilesService(servers, files), servers, files };
	}

	it('lists the files of a server of the project', async () => {
		const { service, servers, files } = setup();
		files.list.mockResolvedValue([file()]);

		await expect(service.list(PROJECT_ID, SERVER_ID)).resolves.toEqual([file()]);

		expect(servers.findInProject).toHaveBeenCalledWith(PROJECT_ID, SERVER_ID);
		expect(files.list).toHaveBeenCalledWith({ projectId: PROJECT_ID, serverId: SERVER_ID });
	});

	it('answers not found for a server of another project, and does not touch its files', async () => {
		const { service, files } = setup({ server: false });

		await expect(service.list(PROJECT_ID, SERVER_ID)).rejects.toThrow(McpServerNotFoundError);
		await expect(service.delete(PROJECT_ID, SERVER_ID, 'file1')).rejects.toThrow(
			McpServerNotFoundError,
		);
		expect(files.list).not.toHaveBeenCalled();
		expect(files.delete).not.toHaveBeenCalled();
	});

	it('answers not found for an id that is not a server id, without a query', async () => {
		const { service, servers } = setup();

		await expect(service.list(PROJECT_ID, 'not-a-uuid')).rejects.toThrow(McpServerNotFoundError);
		expect(servers.findInProject).not.toHaveBeenCalled();
	});

	it('answers not found while the knowledge module is off', async () => {
		const { service, servers, files } = setup({ available: false });

		await expect(service.upload(PROJECT_ID, SERVER_ID, 'user-1', mock<Request>())).rejects.toThrow(
			NotFoundError,
		);
		expect(servers.findInProject).not.toHaveBeenCalled();
		expect(files.upload).not.toHaveBeenCalled();
	});

	it('passes the uploader to the store', async () => {
		const { service, files } = setup();
		const req = mock<Request>();
		files.upload.mockResolvedValue([file()]);

		await service.upload(PROJECT_ID, SERVER_ID, 'user-1', req);

		expect(files.upload).toHaveBeenCalledWith(
			{ projectId: PROJECT_ID, serverId: SERVER_ID, userId: 'user-1' },
			req,
		);
	});

	it('removes the files of an upload that a server delete missed', async () => {
		const { service, servers, files } = setup();
		files.upload.mockResolvedValue([file()]);
		servers.findInProject
			.mockResolvedValueOnce(mock<McpServer>({ id: SERVER_ID }))
			.mockResolvedValueOnce(null);

		await expect(service.upload(PROJECT_ID, SERVER_ID, 'user-1', mock<Request>())).rejects.toThrow(
			McpServerNotFoundError,
		);

		expect(files.deleteAll).toHaveBeenCalledWith({ projectId: PROJECT_ID, serverId: SERVER_ID });
	});

	it('answers not found for a file that the server does not have', async () => {
		const { service, files } = setup();
		files.read.mockResolvedValue(null);

		await expect(service.read(PROJECT_ID, SERVER_ID, 'other')).rejects.toThrow(NotFoundError);
	});
});
