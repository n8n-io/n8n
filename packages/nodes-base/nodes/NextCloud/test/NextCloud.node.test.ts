import type {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeType,
} from 'n8n-workflow';

import { NextCloud } from '../NextCloud.node';

const ocsSuccessResponse = `<?xml version="1.0"?>
<ocs>
  <meta><status>ok</status></meta>
  <data><id>123</id></data>
</ocs>`;

type ParameterValue = string | number | boolean | IDataObject;

function buildExecuteFunctions(parameters: Record<string, ParameterValue>) {
	const requestWithAuthentication = jest.fn().mockResolvedValue(ocsSuccessResponse);

	const executeFunctions = {
		continueOnFail: jest.fn(() => false),
		getCredentials: jest.fn(async () => ({
			webDavUrl: 'https://nextcloud.example.com/remote.php/webdav',
		})),
		getInputData: jest.fn(() => [{ json: {} }]),
		getNode: jest.fn(
			() =>
				({
					id: 'nextcloud-node',
					name: 'Nextcloud',
					type: 'n8n-nodes-base.nextCloud',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				}) as INode,
		),
		getNodeParameter: jest.fn((parameterName: string) =>
			parameterName === 'authentication' ? 'accessToken' : parameters[parameterName],
		),
		helpers: {
			constructExecutionMetaData: jest.fn((data: INodeExecutionData[]) => data),
			requestWithAuthentication,
		},
	} as unknown as IExecuteFunctions;

	return { executeFunctions, requestWithAuthentication };
}

async function sentBody(parameters: Record<string, ParameterValue>) {
	const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions(parameters);

	await (new NextCloud() as INodeType).execute!.call(executeFunctions);

	return (requestWithAuthentication.mock.calls[0][1] as IDataObject).body as string;
}

describe('NextCloud Node > user', () => {
	it('creates a user', async () => {
		const body = await sentBody({
			resource: 'user',
			operation: 'create',
			userId: 'alice',
			email: 'alice@example.com',
			additionalFields: { displayName: 'Alice' },
		});

		expect(body).toBe('userid=alice&email=alice%40example.com&displayName=Alice');
	});

	it('sends &, =, + and % in every create value unchanged', async () => {
		const body = await sentBody({
			resource: 'user',
			operation: 'create',
			userId: '1+1=2 & 100%',
			email: 'r=d+1%20&100%@example.com',
			additionalFields: { displayName: 'R&D = 100% + 1' },
		});

		expect([...new URLSearchParams(body)]).toEqual([
			['userid', '1+1=2 & 100%'],
			['email', 'r=d+1%20&100%@example.com'],
			['displayName', 'R&D = 100% + 1'],
		]);
	});

	it('updates a user', async () => {
		const body = await sentBody({
			resource: 'user',
			operation: 'update',
			userId: 'alice',
			updateFields: { field: { key: 'email', value: 'alice.updated@example.com' } },
		});

		expect(body).toBe('key=email&value=alice.updated%40example.com');
	});

	it('sends &, =, + and % in the update key and value unchanged', async () => {
		const body = await sentBody({
			resource: 'user',
			operation: 'update',
			userId: 'alice',
			updateFields: {
				field: { key: 'web=site+1&100%', value: 'https://example.com/?q=100%20+ R&D' },
			},
		});

		expect([...new URLSearchParams(body)]).toEqual([
			['key', 'web=site+1&100%'],
			['value', 'https://example.com/?q=100%20+ R&D'],
		]);
	});

	it('sends +, & and % in a website value unchanged', async () => {
		const body = await sentBody({
			resource: 'user',
			operation: 'update',
			userId: 'alice',
			updateFields: { field: { key: 'website', value: 'https://example.com/R+D & 100%' } },
		});

		expect(body).toBe('key=website&value=https%3A%2F%2Fexample.com%2FR%2BD+%26+100%25');
	});
});
