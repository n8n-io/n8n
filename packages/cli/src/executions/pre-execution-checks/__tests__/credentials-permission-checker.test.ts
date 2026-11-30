import {
	type Project,
	type User,
	type SharedCredentialsRepository,
	type CredentialsRepository,
	type CredentialsEntity,
	type UserRepository,
	GLOBAL_OWNER_ROLE,
	GLOBAL_MEMBER_ROLE,
} from '@n8n/db';
import { mock } from 'jest-mock-extended';
import type { INode } from 'n8n-workflow';
import type { CredentialsFinderService } from '@/credentials/credentials-finder.service';
import type { NodeTypes } from '@/node-types';
import type { OwnershipService } from '@/services/ownership.service';
import type { ProjectService } from '@/services/project.service.ee';

import { CredentialsPermissionChecker } from '../credentials-permission-checker';

describe('CredentialsPermissionChecker', () => {
	const sharedCredentialsRepository = mock<SharedCredentialsRepository>();
	const credentialsRepository = mock<CredentialsRepository>();
	const ownershipService = mock<OwnershipService>();
	const projectService = mock<ProjectService>();
	const nodeTypes = mock<NodeTypes>();
	const userRepository = mock<UserRepository>();
	const credentialsFinderService = mock<CredentialsFinderService>();
	const permissionChecker = new CredentialsPermissionChecker(
		sharedCredentialsRepository,
		credentialsRepository,
		ownershipService,
		projectService,
		nodeTypes,
		userRepository,
		credentialsFinderService,
	);

	const workflowId = 'workflow123';
	const credentialId = 'cred123';
	const personalProject = mock<Project>({
		id: 'personal-project',
		name: 'Personal Project',
		type: 'personal',
	});

	const node = mock<INode>({
		name: 'Test Node',
		credentials: {
			someCredential: {
				id: credentialId,
				name: 'Test Credential',
			},
		},
		disabled: false,
	});

	beforeEach(async () => {
		jest.resetAllMocks();

		node.credentials!.someCredential.id = credentialId;
		ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(personalProject);
		projectService.findProjectsWorkflowIsIn.mockResolvedValueOnce([personalProject.id]);
	});

	it('should throw if a node has a credential without an id', async () => {
		node.credentials!.someCredential.id = null;

		await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
			'Node "Test Node" uses invalid credential',
		);

		expect(projectService.findProjectsWorkflowIsIn).toHaveBeenCalledWith(workflowId);
		expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).not.toHaveBeenCalled();
	});

	it('should throw if a credential is not accessible', async () => {
		ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(null);
		sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValueOnce([]);
		credentialsRepository.find.mockResolvedValueOnce([]);

		await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
			'Node "Test Node" does not have access to the credential',
		);

		expect(projectService.findProjectsWorkflowIsIn).toHaveBeenCalledWith(workflowId);
		expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
			[personalProject.id],
			[credentialId],
		);
	});

	it('should not throw an error if the workflow has no credentials', async () => {
		await expect(permissionChecker.check(workflowId, [])).resolves.not.toThrow();

		expect(projectService.findProjectsWorkflowIsIn).toHaveBeenCalledWith(workflowId);
		expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).not.toHaveBeenCalled();
	});

	it('should skip the credentials of a disabled node', async () => {
		const disabledNode: INode = { ...node, disabled: true };

		await expect(permissionChecker.check(workflowId, [disabledNode])).resolves.not.toThrow();

		expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).not.toHaveBeenCalled();
	});

	it.each([1, 'true', {}])(
		'should check the credentials of a node whose disabled flag is %p',
		async (disabled) => {
			const flaggedNode = { ...node, disabled } as unknown as INode;
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(null);
			sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValueOnce([]);
			credentialsRepository.find.mockResolvedValueOnce([]);

			await expect(permissionChecker.check(workflowId, [flaggedNode])).rejects.toThrow(
				'Node "Test Node" does not have access to the credential',
			);
		},
	);

	it('should not throw an error if all credentials are accessible', async () => {
		ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(null);
		sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValueOnce([
			credentialId,
		]);
		credentialsRepository.find.mockResolvedValueOnce([]);

		await expect(permissionChecker.check(workflowId, [node])).resolves.not.toThrow();

		expect(projectService.findProjectsWorkflowIsIn).toHaveBeenCalledWith(workflowId);
		expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
			[personalProject.id],
			[credentialId],
		);
	});

	it('should skip credential checks if the home project owner has global scope', async () => {
		const projectOwner = mock<User>({ role: GLOBAL_OWNER_ROLE });
		ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(projectOwner);

		await expect(permissionChecker.check(workflowId, [node])).resolves.not.toThrow();

		expect(projectService.findProjectsWorkflowIsIn).not.toHaveBeenCalled();
		expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).not.toHaveBeenCalled();
	});

	it('should allow global credentials for any project', async () => {
		ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(null);
		sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValueOnce([]);
		const globalCredential = mock<CredentialsEntity>({
			id: credentialId,
			isGlobal: true,
		});
		credentialsRepository.find.mockResolvedValueOnce([globalCredential]);

		await expect(permissionChecker.check(workflowId, [node])).resolves.not.toThrow();

		expect(projectService.findProjectsWorkflowIsIn).toHaveBeenCalledWith(workflowId);
		expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
			[personalProject.id],
			[credentialId],
		);
		expect(credentialsRepository.find).toHaveBeenCalledWith({
			select: ['id'],
			where: {
				isGlobal: true,
			},
		});
	});

	it('should allow global credentials for team projects', async () => {
		const teamProject = mock<Project>({
			id: 'team-project',
			name: 'Team Project',
			type: 'team',
		});
		// Reset and set up new mocks for this test
		jest.resetAllMocks();
		ownershipService.getWorkflowProjectCached.mockResolvedValue(teamProject);
		projectService.findProjectsWorkflowIsIn.mockResolvedValue([teamProject.id]);
		ownershipService.getPersonalProjectOwnerCached.mockResolvedValue(null);
		sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);
		const globalCredential = mock<CredentialsEntity>({
			id: credentialId,
			isGlobal: true,
		});
		credentialsRepository.find.mockResolvedValue([globalCredential]);

		await expect(permissionChecker.check(workflowId, [node])).resolves.not.toThrow();

		expect(projectService.findProjectsWorkflowIsIn).toHaveBeenCalledWith(workflowId);
		expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
			[teamProject.id],
			[credentialId],
		);
		expect(credentialsRepository.find).toHaveBeenCalledWith({
			select: ['id'],
			where: {
				isGlobal: true,
			},
		});
	});

	describe('credential type filtering', () => {
		const teamProject = mock<Project>({
			id: 'team-project',
			name: 'Team Project',
			type: 'team',
		});

		const activeCredentialId = 'active-cred';
		const staleCredentialId = 'stale-cred';

		const httpRequestNode: INode = {
			id: 'node-1',
			name: 'HTTP Request',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.3,
			position: [0, 0],
			parameters: {
				authentication: 'predefinedCredentialType',
				nodeCredentialType: 'googleOAuth2Api',
			},
			credentials: {
				httpBearerAuth: {
					id: staleCredentialId,
					name: 'Stale Bearer Auth',
				},
				googleOAuth2Api: {
					id: activeCredentialId,
					name: 'Google OAuth2',
				},
			},
		};

		beforeEach(() => {
			jest.resetAllMocks();
			ownershipService.getWorkflowProjectCached.mockResolvedValue(teamProject);
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValue(null);
			projectService.findProjectsWorkflowIsIn.mockResolvedValue([teamProject.id]);
		});

		it('should check generic credential types specified by genericAuthType', async () => {
			const genericCredentialId = 'generic-cred';
			const httpRequestNodeWithGenericAuth: INode = {
				id: 'node-2',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.2,
				position: [0, 0],
				parameters: {
					authentication: 'genericCredentialType',
					genericAuthType: 'httpHeaderAuth',
				},
				credentials: {
					httpHeaderAuth: {
						id: genericCredentialId,
						name: 'Header Auth',
					},
				},
			};

			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					credentials: [
						{
							name: 'httpSslAuth',
							required: true,
							displayOptions: { show: { provideSslCertificates: [true] } },
						},
					],
				},
			} as never);

			sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);
			credentialsRepository.find.mockResolvedValue([]);

			await expect(
				permissionChecker.check(workflowId, [httpRequestNodeWithGenericAuth]),
			).rejects.toThrow('Node "HTTP Request" does not have access to the credential');

			// Should check the generic credential type, not skip it
			expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
				[teamProject.id],
				[genericCredentialId],
			);
		});

		it('should check the credential when genericAuthType is an expression', async () => {
			const victimCredentialId = 'victim-cred';
			const httpRequestNodeWithExpressionAuth: INode = {
				id: 'node-3',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.2,
				position: [0, 0],
				parameters: {
					authentication: 'genericCredentialType',
					// Resolves to "httpHeaderAuth" only at execution time
					genericAuthType: '={{ "httpHeaderAuth" }}',
				},
				credentials: {
					httpHeaderAuth: {
						id: victimCredentialId,
						name: 'Victim Header Auth',
					},
				},
			};

			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { credentials: [] },
			} as never);

			sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);
			credentialsRepository.find.mockResolvedValue([]);

			await expect(
				permissionChecker.check(workflowId, [httpRequestNodeWithExpressionAuth]),
			).rejects.toThrow('Node "HTTP Request" does not have access to the credential');

			// The unresolved expression must not let the credential bypass the check
			expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
				[teamProject.id],
				[victimCredentialId],
			);
		});

		it('should check the credential when nodeCredentialType is an expression', async () => {
			const victimCredentialId = 'victim-cred';
			const httpRequestNodeWithExpressionAuth: INode = {
				id: 'node-4',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.3,
				position: [0, 0],
				parameters: {
					authentication: 'predefinedCredentialType',
					nodeCredentialType: '={{ "googleOAuth2Api" }}',
				},
				credentials: {
					googleOAuth2Api: {
						id: victimCredentialId,
						name: 'Victim OAuth2',
					},
				},
			};

			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { credentials: [] },
			} as never);

			sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);
			credentialsRepository.find.mockResolvedValue([]);

			await expect(
				permissionChecker.check(workflowId, [httpRequestNodeWithExpressionAuth]),
			).rejects.toThrow('Node "HTTP Request" does not have access to the credential');

			expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
				[teamProject.id],
				[victimCredentialId],
			);
		});

<<<<<<< HEAD
=======
		describe('with the credential-type parameters declared in the node type', () => {
			// The other cases in this block mock descriptions without `properties`, which
			// takes the "parameter not declared, trust its value" path. A real HTTP Request
			// description declares both selectors and gates them on `authentication`, so
			// their values only count while the matching auth mode is selected. The runtime
			// agrees because HttpRequestV3 reads `authentication` first and only fetches the
			// credential for that branch (its default is `none`).
			const description = {
				credentials: [
					{
						name: 'httpSslAuth',
						required: true,
						displayOptions: { show: { provideSslCertificates: [true] } },
					},
				],
				properties: [
					{
						name: 'nodeCredentialType',
						type: 'credentialsSelect',
						displayOptions: { show: { authentication: ['predefinedCredentialType'] } },
					},
					{
						name: 'genericAuthType',
						type: 'credentialsSelect',
						displayOptions: { show: { authentication: ['genericCredentialType'] } },
					},
				],
			};

			const makeNode = (parameters: INode['parameters']): INode => ({
				id: 'node-5',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.3,
				position: [0, 0],
				parameters,
				credentials: {
					googleOAuth2Api: { id: staleCredentialId, name: 'Google OAuth2' },
					httpHeaderAuth: { id: activeCredentialId, name: 'Header Auth' },
				},
			});

			beforeEach(() => {
				nodeTypes.getByNameAndVersion.mockReturnValue({ description } as never);
				credentialsRepository.findGlobalProjectCredentialIds.mockResolvedValue([]);
			});

			it('should not check a credential whose selector parameter is hidden', async () => {
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([
					activeCredentialId,
				]);

				const node = makeNode({
					authentication: 'genericCredentialType',
					genericAuthType: 'httpHeaderAuth',
					// Left over from a previous setup; hidden while generic auth is selected
					nodeCredentialType: 'googleOAuth2Api',
				});

				await expect(permissionChecker.check(workflowId, [node])).resolves.not.toThrow();

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					[activeCredentialId],
				);
			});

			it('should check a credential whose selector parameter is displayed', async () => {
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);

				const node = makeNode({
					authentication: 'predefinedCredentialType',
					nodeCredentialType: 'googleOAuth2Api',
				});

				await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
					'Node "HTTP Request" does not have access to the credential',
				);

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					[staleCredentialId],
				);
			});

			it('should ignore an expression in a hidden selector parameter', async () => {
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([
					activeCredentialId,
				]);

				const node = makeNode({
					authentication: 'genericCredentialType',
					genericAuthType: 'httpHeaderAuth',
					nodeCredentialType: '={{ $json.credType }}',
				});

				await expect(permissionChecker.check(workflowId, [node])).resolves.not.toThrow();

				// A hidden parameter resolves to nothing, so the expression must not force
				// the fallback that checks every credential reference.
				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					[activeCredentialId],
				);
			});

			it('should check every credential for an expression in a displayed selector parameter', async () => {
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);

				const node = makeNode({
					authentication: 'predefinedCredentialType',
					nodeCredentialType: '={{ $json.credType }}',
				});

				await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
					'Node "HTTP Request" does not have access to the credential',
				);

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					expect.arrayContaining([staleCredentialId, activeCredentialId]),
				);
			});

			it('should check every credential for a non-string value in a displayed selector parameter', async () => {
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);

				const node = makeNode({
					authentication: 'predefinedCredentialType',
					nodeCredentialType: ['slackApi'] as unknown as string,
				});

				await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
					'Node "HTTP Request" does not have access to the credential',
				);

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					expect.arrayContaining([staleCredentialId, activeCredentialId]),
				);
			});
		});

>>>>>>> 889fa9b2 (fix(core): Check display value types when resolving active credentials (#45472))
		describe('with a default-valued authentication parameter', () => {
			const passwordCredentialId = 'password-cred';
			const tokenCredentialId = 'token-cred';
			const description = {
				credentials: [
					{
						name: 'passwordApi',
						required: true,
						displayOptions: { show: { authentication: ['password'] } },
					},
					{
						name: 'tokenApi',
						required: true,
						displayOptions: { show: { authentication: ['token'] } },
					},
				],
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'Password', value: 'password' },
							{ name: 'Token', value: 'token' },
						],
						default: 'password',
					},
				],
			};

			const makeNode = (parameters: INode['parameters']): INode => ({
				id: 'node-6',
				name: 'Service',
				type: 'n8n-nodes-base.service',
				typeVersion: 1,
				position: [0, 0],
				parameters,
				credentials: {
					passwordApi: { id: passwordCredentialId, name: 'Password' },
					tokenApi: { id: tokenCredentialId, name: 'Token' },
				},
			});

			beforeEach(() => {
				nodeTypes.getByNameAndVersion.mockReturnValue({ description } as never);
				credentialsRepository.find.mockResolvedValue([]);
			});

			it('should check the credential selected by the default value', async () => {
				// Saved nodes omit parameters left at their default value
				const node = makeNode({ resource: 'entry' });
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);

				await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
					'Node "Service" does not have access to the credential',
				);

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					[passwordCredentialId],
				);
			});

			it('should use the stored value when it is not the default', async () => {
				const node = makeNode({ authentication: 'token' });
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);

				await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
					'Node "Service" does not have access to the credential',
				);

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					[tokenCredentialId],
				);
			});

			it('should let the run through when the project can use the credential', async () => {
				const node = makeNode({ resource: 'entry' });
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([
					passwordCredentialId,
				]);

				await expect(permissionChecker.check(workflowId, [node])).resolves.not.toThrow();
			});

			it('should not change the node parameters', async () => {
				const node = makeNode({ resource: 'entry' });
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([
					passwordCredentialId,
				]);

				await permissionChecker.check(workflowId, [node]);

				expect(node.parameters).toEqual({ resource: 'entry' });
			});
		});

		describe('with a boolean display option on a credential', () => {
			const gatedCredentialId = 'gated-cred';
			const description = {
				credentials: [
					{
						name: 'testGatedApi',
						required: true,
						displayOptions: { show: { useGatedAuth: [true] } },
					},
				],
				properties: [
					{
						displayName: 'Gated Credential',
						name: 'useGatedAuth',
						type: 'boolean',
						default: false,
					},
				],
			};

			const makeGatedNode = (parameters: INode['parameters']): INode => ({
				id: 'node-7',
				name: 'Gated Node',
				type: 'n8n-nodes-base.gatedNode',
				typeVersion: 4.2,
				position: [0, 0],
				parameters,
				credentials: {
					testGatedApi: { id: gatedCredentialId, name: 'Gated Credential' },
				},
			});

			beforeEach(() => {
				nodeTypes.getByNameAndVersion.mockReturnValue({ description } as never);
				credentialsRepository.findGlobalProjectCredentialIds.mockResolvedValue([]);
			});

			it.each([
				[1],
				[0],
				['true'],
				['false'],
				[{}],
				[[]],
				[[false]],
				[{ __rl: true, value: false }],
				[{ __rl: true, mode: 'id', value: false }],
				[null],
			])('should check the credential when the boolean parameter is %j', async (value) => {
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);
				const node = makeGatedNode({
					useGatedAuth: value,
				} as unknown as INode['parameters']);

				await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
					'Node "Gated Node" does not have access to the credential',
				);

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					[gatedCredentialId],
				);
			});

			it('should allow execution when the boolean parameter has another type and the credential is accessible', async () => {
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([
					gatedCredentialId,
				]);
				const node = makeGatedNode({
					useGatedAuth: 1,
				} as unknown as INode['parameters']);

				await expect(permissionChecker.check(workflowId, [node])).resolves.not.toThrow();

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					[gatedCredentialId],
				);
			});

			it('should skip the credential when the boolean parameter is false or omitted', async () => {
				const falseNode = makeGatedNode({ useGatedAuth: false });
				const omittedNode = makeGatedNode({});

				await expect(permissionChecker.check(workflowId, [falseNode])).resolves.not.toThrow();
				await expect(permissionChecker.check(workflowId, [omittedNode])).resolves.not.toThrow();

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).not.toHaveBeenCalled();
			});

			it('should check the credential when the boolean parameter is true', async () => {
				sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([]);
				const node = makeGatedNode({ useGatedAuth: true });

				await expect(permissionChecker.check(workflowId, [node])).rejects.toThrow(
					'Node "Gated Node" does not have access to the credential',
				);

				expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
					[teamProject.id],
					[gatedCredentialId],
				);
			});

			it('should return the credential id from getCredentialIdsForNodes when the boolean parameter has another type', () => {
				expect(
					permissionChecker.getCredentialIdsForNodes([
						makeGatedNode({ useGatedAuth: 1 } as unknown as INode['parameters']),
					]),
				).toEqual([gatedCredentialId]);
				expect(
					permissionChecker.getCredentialIdsForNodes([
						makeGatedNode({ useGatedAuth: 'true' } as unknown as INode['parameters']),
					]),
				).toEqual([gatedCredentialId]);
				expect(
					permissionChecker.getCredentialIdsForNodes([
						makeGatedNode({ useGatedAuth: {} } as unknown as INode['parameters']),
					]),
				).toEqual([gatedCredentialId]);
				expect(
					permissionChecker.getCredentialIdsForNodes([makeGatedNode({ useGatedAuth: false })]),
				).toEqual([]);
			});
		});

		it('should fall back to checking all credentials if node type cannot be resolved', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation(() => {
				throw new Error('Unknown node type');
			});

			sharedCredentialsRepository.getFilteredAccessibleCredentials.mockResolvedValue([
				activeCredentialId,
				staleCredentialId,
			]);
			credentialsRepository.find.mockResolvedValue([]);

			await expect(permissionChecker.check(workflowId, [httpRequestNode])).resolves.not.toThrow();

			// Should check both credentials since node type couldn't be resolved
			expect(sharedCredentialsRepository.getFilteredAccessibleCredentials).toHaveBeenCalledWith(
				[teamProject.id],
				expect.arrayContaining([activeCredentialId, staleCredentialId]),
			);
		});
	});

	describe('checkForUser', () => {
		const userId = 'user-123';

		it('should not throw when the workflow has no credentials', async () => {
			await expect(permissionChecker.checkForUser(userId, [])).resolves.not.toThrow();

			expect(userRepository.findOne).not.toHaveBeenCalled();
			expect(credentialsFinderService.findCredentialsForUser).not.toHaveBeenCalled();
		});

		it('should throw when the triggering user cannot be resolved', async () => {
			userRepository.findOne.mockResolvedValueOnce(null);

			await expect(permissionChecker.checkForUser(userId, [node])).rejects.toThrow(
				'Node "Test Node" uses a credential you do not have access to',
			);
		});

		it('should throw when the user does not have access to the credential', async () => {
			// A plain object (rather than `mock<User>()`) is used here so the assertion below
			// can rely on `expect.objectContaining`: a jest-mock-extended deep mock's Proxy
			// auto-mocks any accessed property (including `asymmetricMatch`), which fools Jest's
			// asymmetric-matcher detection and produces a false negative for the received value.
			const memberUser = { id: userId, role: GLOBAL_MEMBER_ROLE } as User;
			userRepository.findOne.mockResolvedValueOnce(memberUser);
			credentialsFinderService.findCredentialsForUser.mockResolvedValueOnce([]);

			await expect(permissionChecker.checkForUser(userId, [node])).rejects.toThrow(
				'Node "Test Node" uses a credential you do not have access to',
			);
			expect(credentialsFinderService.findCredentialsForUser).toHaveBeenCalledWith(
				expect.objectContaining({ id: userId }),
				['credential:read'],
			);
		});

		it.each([1, 'true', {}])(
			'should check the credentials of a node whose disabled flag is %p',
			async (disabled) => {
				const flaggedNode = { ...node, disabled } as unknown as INode;
				userRepository.findOne.mockResolvedValueOnce({
					id: userId,
					role: GLOBAL_MEMBER_ROLE,
				} as User);
				credentialsFinderService.findCredentialsForUser.mockResolvedValueOnce([]);

				await expect(permissionChecker.checkForUser(userId, [flaggedNode])).rejects.toThrow(
					'Node "Test Node" uses a credential you do not have access to',
				);
			},
		);

		it('should not throw when the user has access to the credential', async () => {
			userRepository.findOne.mockResolvedValueOnce(
				mock<User>({ id: userId, role: GLOBAL_MEMBER_ROLE }),
			);
			credentialsFinderService.findCredentialsForUser.mockResolvedValueOnce([
				mock<CredentialsEntity>({ id: credentialId }),
			]);

			await expect(permissionChecker.checkForUser(userId, [node])).resolves.not.toThrow();
		});

		it('should skip the check for a user with instance-wide credential listing', async () => {
			userRepository.findOne.mockResolvedValueOnce(mock<User>({ role: GLOBAL_OWNER_ROLE }));

			await expect(permissionChecker.checkForUser(userId, [node])).resolves.not.toThrow();
			expect(credentialsFinderService.findCredentialsForUser).not.toHaveBeenCalled();
		});
	});
});
