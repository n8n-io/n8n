import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import type {
	WorkflowRepository,
	CredentialsRepository,
	SettingsRepository,
	PersonRepository,
	PublicUser,
	Role,
} from '@n8n/db';
import { Person, ServiceAccount, ServiceAccountDetails } from '@n8n/db';
import type { Repository } from '@n8n/typeorm';
import type { ErrorReporter } from 'n8n-core';
import type { IWorkflowBase, Workflow } from 'n8n-workflow';
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	InternalServerError,
	NotFoundError,
	UnexpectedError,
} from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { ExternalHooks, toWorkflowLifecycleHookActor } from '@/external-hooks';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';

// `ExternalHooks` loads hook files via `require(<path>)`. Vitest cannot mock a
// path that doesn't resolve to a real module, so write a real fixture that
// delegates to a per-test global, letting the test assert on its own spy.
const { validHookPath, registerHookPath } = vi.hoisted(() => {
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const { mkdtempSync, writeFileSync } = require('fs');
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const { tmpdir } = require('os');
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const { join } = require('path');
	const dir = mkdtempSync(join(tmpdir(), 'ext-hooks-'));
	const p = join(dir, 'valid-hook.js');
	writeFileSync(
		p,
		'module.exports = { workflow: { create: [(...args) => globalThis.__extHookFn(...args)] } };',
	);
	const registerHookPath = join(dir, 'register-hook.js');
	writeFileSync(
		registerHookPath,
		'module.exports = { register: async () => {}, workflow: { create: [async () => {}] } };',
	);
	return { validHookPath: p as string, registerHookPath: registerHookPath as string };
});

vi.mock('/path/to/non-existent-hook.js', () => {
	throw new Error('File not found');
});

describe('ExternalHooks', () => {
	const logger = mock<Logger>();
	const errorReporter = mock<ErrorReporter>();
	const globalConfig = mock<GlobalConfig>();
	const personRepository = mock<PersonRepository>();
	const personCollection = mock<Repository<Person>>();
	const settingsRepository = mock<SettingsRepository>();
	const credentialsRepository = mock<CredentialsRepository>();
	const workflowRepository = mock<WorkflowRepository>();

	const workflow = mock<Workflow>();
	const workflowData = mock<IWorkflowBase>({ id: '123', name: 'Test Workflow' });
	const workflowContext = mock<WorkflowHookContextService>();
	const hookFn = vi.fn();

	let externalHooks: ExternalHooks;

	beforeEach(() => {
		vi.resetAllMocks();
		globalConfig.externalHooks.files = [];
		personRepository.forCloudHooks.mockReturnValue(personCollection);
		externalHooks = new ExternalHooks(
			logger,
			errorReporter,
			globalConfig,
			personRepository,
			settingsRepository,
			credentialsRepository,
			workflowRepository,
		);
	});

	describe('init()', () => {
		it('should not load hooks if no external hook files are configured', async () => {
			const loadHooksSpy = vi.spyOn(externalHooks, 'loadHooks');
			await externalHooks.init();
			expect(loadHooksSpy).not.toHaveBeenCalled();
		});

		it('should throw an error if hook file cannot be loaded', async () => {
			globalConfig.externalHooks.files = ['/path/to/non-existent-hook.js'];

			await expect(externalHooks.init()).rejects.toThrow(UnexpectedError);
		});

		it('should successfully load hooks from valid hook file', async () => {
			(globalThis as unknown as { __extHookFn: typeof hookFn }).__extHookFn = hookFn;

			globalConfig.externalHooks.files = [validHookPath];

			await externalHooks.init();

			expect(externalHooks['registered']['workflow.create']).toHaveLength(1);

			await externalHooks.run('workflow.create', [workflowData, workflowContext]);

			expect(hookFn).toHaveBeenCalledTimes(1);
			expect(hookFn).toHaveBeenCalledWith(workflowData, workflowContext);
		});
	});

	describe('versioned hooks API', () => {
		it('should collect the register export and still load legacy hooks from the same file', async () => {
			globalConfig.externalHooks.files = [registerHookPath];

			await externalHooks.init();

			expect(externalHooks.registerFunctions).toHaveLength(1);
			expect(externalHooks.hasHook('workflow.create')).toBe(true);
		});

		it('should not collect a register function from a legacy hook file', async () => {
			globalConfig.externalHooks.files = [validHookPath];

			await externalHooks.init();

			expect(externalHooks.registerFunctions).toHaveLength(0);
		});

		it('should run hooks added with registerHook()', async () => {
			const fn = vi.fn();
			externalHooks.registerHook('workflow.delete', fn);

			await externalHooks.run('workflow.delete', ['workflow-1']);

			expect(fn).toHaveBeenCalledWith('workflow-1');
		});
	});

	describe('run()', () => {
		it('should not throw if no hooks are registered', async () => {
			await externalHooks.run('n8n.stop');
		});

		it('should execute registered hooks', async () => {
			externalHooks['registered']['workflow.create'] = [hookFn];

			await externalHooks.run('workflow.create', [workflowData, workflowContext]);

			expect(hookFn).toHaveBeenCalledTimes(1);

			const hookInvocationContext = hookFn.mock.instances[0] as Record<string, unknown>;
			expect(hookInvocationContext).toHaveProperty('dbCollections');
			expect(hookInvocationContext.dbCollections).toEqual({
				User: personCollection,
				Settings: settingsRepository,
				Credentials: credentialsRepository,
				Workflow: workflowRepository,
			});
		});

		it('should report error if hook execution fails', async () => {
			const error = new Error('Hook failed');
			hookFn.mockRejectedValueOnce(error);

			externalHooks['registered']['workflow.create'] = [hookFn];

			await expect(
				externalHooks.run('workflow.create', [workflowData, workflowContext]),
			).rejects.toThrow(error);
			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({
					message: 'External hook "workflow.create" failed',
					cause: error,
				}),
				{ level: 'fatal' },
			);
			expect(logger.error).toHaveBeenCalledWith(
				'There was a problem running hook "workflow.create"',
			);
		});

		it('should not report to errorReporter when workflow.preExecute rejects with a plain Error', async () => {
			const gate = new Error('<p>Your trial has ended. Upgrade to continue.</p>');
			externalHooks.registerHook('workflow.preExecute', vi.fn().mockRejectedValueOnce(gate));

			await expect(
				externalHooks.run('workflow.preExecute', [workflow, 'manual', workflowContext]),
			).rejects.toBe(gate);

			expect(gate.message).toBe('<p>Your trial has ended. Upgrade to continue.</p>');
			expect(errorReporter.error).toHaveBeenCalledTimes(0);
			expect(logger.error).toHaveBeenCalledWith(
				'There was a problem running hook "workflow.preExecute"',
			);
		});

		it.each([
			['TypeError', new TypeError('x is not a function')],
			['ReferenceError', new ReferenceError('x is not defined')],
			['RangeError', new RangeError('Maximum call stack size exceeded')],
		])(
			'should still report %s from workflow.preExecute as fatal',
			async (_errorName, programmingError) => {
				externalHooks.registerHook(
					'workflow.preExecute',
					vi.fn().mockRejectedValueOnce(programmingError),
				);

				await expect(
					externalHooks.run('workflow.preExecute', [workflow, 'manual', workflowContext]),
				).rejects.toBe(programmingError);

				expect(errorReporter.error).toHaveBeenCalledTimes(1);
				const [reportedError, options] = errorReporter.error.mock.calls[0];
				expect(reportedError).toBeInstanceOf(UnexpectedError);
				expect((reportedError as UnexpectedError).cause).toBe(programmingError);
				expect(options).toEqual({ level: 'fatal' });
				expect(logger.error).toHaveBeenCalledWith(
					'There was a problem running hook "workflow.preExecute"',
				);
			},
		);

		it('should still report a plain Error from workflow.postExecute as fatal', async () => {
			const error = new Error('boom');
			externalHooks.registerHook('workflow.postExecute', vi.fn().mockRejectedValueOnce(error));

			await expect(
				externalHooks.run('workflow.postExecute', [
					undefined,
					workflowData,
					'exec-1',
					workflowContext,
				]),
			).rejects.toBe(error);

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			const [reportedError, options] = errorReporter.error.mock.calls[0];
			expect(reportedError).toBeInstanceOf(UnexpectedError);
			expect((reportedError as UnexpectedError).cause).toBe(error);
			expect(options).toEqual({ level: 'fatal' });
			expect(logger.error).toHaveBeenCalledWith(
				'There was a problem running hook "workflow.postExecute"',
			);
		});

		describe('user.profile.beforeUpdate (IAM-1455)', () => {
			const profileUpdateArgs: [string, string, { firstName: string; lastName: string }] = [
				'user-1',
				'user@example.com',
				{ firstName: 'Jane', lastName: 'Doe' },
			];

			it('should resolve without reporting when the hook succeeds', async () => {
				const hook = vi.fn().mockResolvedValueOnce(undefined);
				externalHooks.registerHook('user.profile.beforeUpdate', hook);

				await externalHooks.run('user.profile.beforeUpdate', profileUpdateArgs);

				expect(hook).toHaveBeenCalledWith(...profileUpdateArgs);
				expect(errorReporter.error).not.toHaveBeenCalled();
			});

			// IAM-1455: External hooks throw duck-typed 400-404 response errors both for expected
			// profile update rejections and upstream dashboard failures. Report them at warning
			// instead of fatal.
			it.each([
				[
					'duck-typed 400 error',
					Object.assign(new Error('Profile update rejected'), {
						httpStatusCode: 400,
						errorCode: 400,
					}),
				],
				[
					'duck-typed 404 error',
					Object.assign(new Error('Profile not found'), {
						httpStatusCode: 404,
						errorCode: 404,
					}),
				],
			])('should report %s at warning level instead of fatal', async (_errorName, hookError) => {
				externalHooks.registerHook(
					'user.profile.beforeUpdate',
					vi.fn().mockRejectedValueOnce(hookError),
				);

				await expect(
					externalHooks.run('user.profile.beforeUpdate', profileUpdateArgs),
				).rejects.toBe(hookError);

				expect(errorReporter.error).toHaveBeenCalledTimes(1);
				const [reportedError, options] = errorReporter.error.mock.calls[0];
				expect(reportedError).toBeInstanceOf(UnexpectedError);
				expect((reportedError as UnexpectedError).cause).toBe(hookError);
				expect(options).toEqual({ level: 'warning' });
				expect(logger.error).toHaveBeenCalledWith(
					'There was a problem running hook "user.profile.beforeUpdate"',
				);
			});

			// IAM-1455: Report 400-404 ResponseError rejections at warning level instead of fatal.
			it.each([
				['BadRequestError', new BadRequestError('Invalid profile update')],
				['ForbiddenError', new ForbiddenError('Profile update is forbidden')],
				['NotFoundError', new NotFoundError('Profile not found')],
			])('should report %s at warning level instead of fatal', async (_errorName, clientError) => {
				externalHooks.registerHook(
					'user.profile.beforeUpdate',
					vi.fn().mockRejectedValueOnce(clientError),
				);

				await expect(
					externalHooks.run('user.profile.beforeUpdate', profileUpdateArgs),
				).rejects.toBe(clientError);

				expect(errorReporter.error).toHaveBeenCalledTimes(1);
				const [reportedError, options] = errorReporter.error.mock.calls[0];
				expect(reportedError).toBeInstanceOf(UnexpectedError);
				expect((reportedError as UnexpectedError).cause).toBe(clientError);
				expect(options).toEqual({ level: 'warning' });
				expect(logger.error).toHaveBeenCalledWith(
					'There was a problem running hook "user.profile.beforeUpdate"',
				);
			});

			it.each([
				['plain Error', new Error('Unexpected failure')],
				['TypeError', new TypeError('Cannot read properties of undefined')],
				['ConflictError (409)', new ConflictError('Profile update conflict')],
				[
					'duck-typed 409 error',
					Object.assign(new Error('Profile update conflict'), {
						httpStatusCode: 409,
						errorCode: 409,
					}),
				],
				['InternalServerError', new InternalServerError('Upstream service error')],
				[
					'duck-typed 5xx error',
					Object.assign(new Error('Upstream error'), { httpStatusCode: 500, errorCode: 500 }),
				],
				[
					'error missing errorCode',
					Object.assign(new Error('Malformed hook error'), { httpStatusCode: 400 }),
				],
			])(
				'should still report %s from user.profile.beforeUpdate as fatal',
				async (_errorName, unexpectedError) => {
					externalHooks.registerHook(
						'user.profile.beforeUpdate',
						vi.fn().mockRejectedValueOnce(unexpectedError),
					);

					await expect(
						externalHooks.run('user.profile.beforeUpdate', profileUpdateArgs),
					).rejects.toBe(unexpectedError);

					expect(errorReporter.error).toHaveBeenCalledTimes(1);
					const [reportedError, options] = errorReporter.error.mock.calls[0];
					expect(reportedError).toBeInstanceOf(UnexpectedError);
					expect((reportedError as UnexpectedError).cause).toBe(unexpectedError);
					expect(options).toEqual({ level: 'fatal' });
				},
			);

			it('should still report a 4xx ResponseError from other hooks as fatal', async () => {
				const clientError = new BadRequestError('Post-update sync failed');
				externalHooks.registerHook(
					'user.profile.update',
					vi.fn().mockRejectedValueOnce(clientError),
				);

				await expect(
					externalHooks.run('user.profile.update', ['user@example.com', mock<PublicUser>()]),
				).rejects.toBe(clientError);

				expect(errorReporter.error).toHaveBeenCalledTimes(1);
				const [reportedError, options] = errorReporter.error.mock.calls[0];
				expect(reportedError).toBeInstanceOf(UnexpectedError);
				expect((reportedError as UnexpectedError).cause).toBe(clientError);
				expect(options).toEqual({ level: 'fatal' });
			});
		});
	});

	describe('toWorkflowLifecycleHookActor()', () => {
		it('should return undefined when there is no acting user', () => {
			expect(toWorkflowLifecycleHookActor(undefined)).toBeUndefined();
		});

		it('should project a fully populated user', () => {
			const person = Object.assign(new Person(), {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: mock<Role>({ slug: 'global:admin' }),
			});

			expect(toWorkflowLifecycleHookActor(person)).toEqual({
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: 'global:admin',
			});
		});

		it('should preserve null email and names for a user without them', () => {
			const person = Object.assign(new Person(), {
				id: 'user-1',
				email: null as unknown as string,
				firstName: null as unknown as string,
				lastName: null as unknown as string,
				role: mock<Role>({ slug: 'global:member' }),
			});

			expect(toWorkflowLifecycleHookActor(person)).toEqual({
				id: 'user-1',
				email: null,
				firstName: null,
				lastName: null,
				role: 'global:member',
			});
		});

		it('should project a service account without email or names', () => {
			const serviceAccount = Object.assign(new ServiceAccount(), {
				id: 'sa-1',
				details: Object.assign(new ServiceAccountDetails(), { name: 'Deploy bot' }),
				role: mock<Role>({ slug: 'global:member' }),
			});

			expect(toWorkflowLifecycleHookActor(serviceAccount)).toEqual({
				id: 'sa-1',
				email: null,
				firstName: null,
				lastName: null,
				role: 'global:member',
			});
		});

		it('should leave role undefined when the user has no role', () => {
			const person = Object.assign(new Person(), {
				id: 'user-1',
				email: 'actor@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role: undefined,
			});

			expect(toWorkflowLifecycleHookActor(person)?.role).toBeUndefined();
		});
	});
});
