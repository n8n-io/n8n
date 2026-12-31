import { inTest, Logger } from '@n8n/backend-common';
import { EventService, UrlService, loginOf } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type { ApiKey, OperationContext, User } from '@n8n/db';
import { accountSummary, accountFirstName, isPerson, PersonRepository } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { AssignableProjectRole } from '@n8n/permissions';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import Handlebars from 'handlebars';
import type { IWorkflowBase } from 'n8n-workflow';
import { join as pathJoin } from 'path';

import type {
	EmailChangeCompletedData,
	EmailChangeConfirmationData,
	InviteEmailData,
	PasswordResetData,
	SendEmailResult,
} from './interfaces';
import { NodeMailer } from './node-mailer';

import { InternalServerError } from '@n8n/errors';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import type { PublicApiCaller } from '@/public-api/public-api-client';
import { toError } from '@/utils';

const REVOKED_AT_FORMATTER = new Intl.DateTimeFormat('en-GB', {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
});

function formatRevokedAt(date: Date): string {
	return REVOKED_AT_FORMATTER.format(date);
}

function formatRevokedBy(user: User): string {
	const { firstName, lastName, email } = accountSummary(user);
	const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
	return fullName || email || '';
}

export type AutodeactivationReason = 'crashes' | 'process-crashes' | 'memory-pressure';

type Template = HandlebarsTemplateDelegate<unknown>;
type TemplateName =
	| 'user-invited'
	| 'password-reset-requested'
	| 'workflow-deactivated'
	| 'workflow-shared'
	| 'credentials-shared'
	| 'project-shared'
	| 'workflow-failure'
	| 'api-key-revoked'
	| 'mcp-client-revoked'
	| 'connected-app-revoked'
	| 'email-change-requested'
	| 'email-change-completed'
	| 'agent-budget-alert'
	| 'migration-findings';

@Service()
export class UserManagementMailer {
	readonly isEmailSetUp: boolean;

	readonly templateOverrides: GlobalConfig['userManagement']['emails']['template'];

	readonly templatesCache: Partial<Record<TemplateName, Template>> = {};

	readonly mailer: NodeMailer | undefined;

	constructor(
		globalConfig: GlobalConfig,
		private readonly logger: Logger,
		private readonly personRepository: PersonRepository,
		private readonly urlService: UrlService,
		private readonly eventService: EventService,
	) {
		const emailsConfig = globalConfig.userManagement.emails;
		this.isEmailSetUp = emailsConfig.mode === 'smtp' && emailsConfig.smtp.host !== '';
		this.templateOverrides = emailsConfig.template;

		// Other implementations can be used in the future.
		if (this.isEmailSetUp) {
			this.mailer = Container.get(NodeMailer);
		}
	}

	async invite(inviteEmailData: InviteEmailData): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };

		const template = await this.getTemplate('user-invited');
		return await this.mailer.sendMail({
			emailRecipients: inviteEmailData.email,
			subject: 'You have been invited to n8n',
			body: template({ ...this.basePayload, ...inviteEmailData }),
		});
	}

	async passwordReset(passwordResetData: PasswordResetData): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };

		const template = await this.getTemplate('password-reset-requested');
		return await this.mailer.sendMail({
			emailRecipients: passwordResetData.email,
			subject: 'n8n password reset',
			body: template({ ...this.basePayload, ...passwordResetData }),
		});
	}

	async emailChangeConfirmation(data: EmailChangeConfirmationData): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };
		const template = await this.getTemplate('email-change-requested');
		return await this.mailer.sendMail({
			emailRecipients: data.email,
			subject: 'Confirm your n8n email change',
			body: template({ ...this.basePayload, ...data }),
		});
	}

	async emailChangeCompleted(data: EmailChangeCompletedData): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };
		const template = await this.getTemplate('email-change-completed');
		return await this.mailer.sendMail({
			emailRecipients: data.email,
			subject: 'Your n8n email was changed',
			body: template({ ...this.basePayload, ...data }),
		});
	}

	async notifyApiKeyRevoked({
		apiKey,
		revoker,
	}: {
		apiKey: ApiKey;
		revoker: User;
	}): Promise<SendEmailResult> {
		// Only a person has an email to send to.
		if (!this.mailer || !isPerson(apiKey.user)) return { emailSent: false };

		const baseUrl = this.urlService.getInstanceBaseUrl();
		const template = await this.getTemplate('api-key-revoked');

		return await this.mailer.sendMail({
			emailRecipients: apiKey.user.email,
			subject: 'Your n8n API key was revoked',
			body: template({
				...this.basePayload,
				email: apiKey.user.email,
				firstName: apiKey.user.firstName ?? 'there',
				label: apiKey.label,
				suffix: apiKey.apiKey.slice(-4),
				revokedBy: formatRevokedBy(revoker),
				revokedAt: formatRevokedAt(new Date()),
				createApiKeyUrl: `${baseUrl}/settings/api`,
			}),
		});
	}

	async notifyMcpClientRevoked({
		clientName,
		owner,
		revoker,
	}: {
		clientName: string;
		owner: { email: string; firstName?: string | null };
		revoker: User;
	}): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };

		const baseUrl = this.urlService.getInstanceBaseUrl();
		const template = await this.getTemplate('mcp-client-revoked');

		return await this.mailer.sendMail({
			emailRecipients: owner.email,
			subject: 'Your n8n MCP client access was revoked',
			body: template({
				...this.basePayload,
				email: owner.email,
				firstName: owner.firstName ?? 'there',
				clientName,
				revokedBy: formatRevokedBy(revoker),
				revokedAt: formatRevokedAt(new Date()),
				mcpSettingsUrl: `${baseUrl}/settings/mcp`,
			}),
		});
	}

	async notifyConnectedAppRevoked({
		appName,
		owner,
		revoker,
	}: {
		appName: string;
		owner: { email: string; firstName?: string | null };
		revoker: User;
	}): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };

		const baseUrl = this.urlService.getInstanceBaseUrl();
		const template = await this.getTemplate('connected-app-revoked');

		return await this.mailer.sendMail({
			emailRecipients: owner.email,
			subject: 'Access of an app to your n8n account was revoked',
			body: template({
				...this.basePayload,
				email: owner.email,
				firstName: owner.firstName ?? 'there',
				appName,
				revokedBy: formatRevokedBy(revoker),
				revokedAt: formatRevokedAt(new Date()),
				connectedAppsUrl: `${baseUrl}/settings/connected-apps`,
			}),
		});
	}

	async agentBudgetAlert(data: {
		email: string;
		firstName?: string | null;
		agentName: string;
		agentUrl: string;
		alertThresholdPercent: number;
	}): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };

		const template = await this.getTemplate('agent-budget-alert');
		return await this.mailer.sendMail({
			emailRecipients: data.email,
			subject: 'Your agent reached its monthly budget alert',
			body: template({
				...this.basePayload,
				firstName: data.firstName || 'there',
				agentName: data.agentName,
				agentUrl: data.agentUrl,
				percent: data.alertThresholdPercent,
			}),
		});
	}

	/** Asks the owner of the listed workflows to resolve one migration finding on them. */
	async migrationFindings(data: {
		email: string;
		firstName?: string | null;
		notifierName: string;
		ruleTitle: string;
		targetVersion: string;
		workflows: Array<{ id: string; name: string }>;
		reportUrl: string;
	}): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };

		const baseUrl = this.urlService.getInstanceBaseUrl();
		const template = await this.getTemplate('migration-findings');
		return await this.mailer.sendMail({
			emailRecipients: data.email,
			subject: `Your workflows need changes before the upgrade to n8n ${data.targetVersion}`,
			body: template({
				...this.basePayload,
				firstName: data.firstName || 'there',
				notifierName: data.notifierName,
				ruleTitle: data.ruleTitle,
				targetVersion: data.targetVersion,
				workflows: data.workflows.map((workflow) => ({
					name: workflow.name,
					url: `${baseUrl}/workflow/${workflow.id}`,
				})),
				reportUrl: data.reportUrl,
			}),
		});
	}

	async workflowFailure(data: {
		email: string;
		firstName?: string;
		workflowId: string;
		workflowName: string;
	}): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };

		const baseUrl = this.urlService.getInstanceBaseUrl();
		const workflowUrl = `${baseUrl}/workflow/${data.workflowId}`;

		const template = await this.getTemplate('workflow-failure');
		return await this.mailer.sendMail({
			emailRecipients: data.email,
			subject: '⚠️ Your workflow failed. Get alerts next time',
			body: template({
				...this.basePayload,
				firstName: data.firstName ?? 'there',
				workflowId: data.workflowId,
				workflowName: data.workflowName,
				workflowUrl,
				instanceURL: baseUrl,
			}),
		});
	}

	private async sendNotificationEmails<T extends { email: string }>({
		mailerTemplate,
		recipients,
		sharer,
		getTemplateData,
		subjectBuilder,
		messageType,
		publicApi = false,
		ctx,
	}: {
		mailerTemplate: TemplateName;
		recipients: T[];
		sharer: User;
		getTemplateData: (recipient: T) => Record<string, any>;
		subjectBuilder: () => string;
		messageType: RelayEventMap['user-transactional-email-sent']['messageType'];
		publicApi?: PublicApiCaller;
		ctx?: OperationContext;
	}): Promise<SendEmailResult> {
		if (!this.mailer) return { emailSent: false };
		if (recipients.length === 0) return { emailSent: false };

		const populateTemplate = await this.getTemplate(mailerTemplate);

		try {
			const promises = recipients.map(async (recipient) => {
				const templateData = getTemplateData(recipient);
				return await this.mailer!.sendMail({
					emailRecipients: recipient.email,
					subject: subjectBuilder(),
					body: populateTemplate({ ...this.basePayload, ...templateData }),
				});
			});

			const results = await Promise.allSettled(promises);
			const errors = results.filter((result) => result.status === 'rejected');

			this.logger.info(
				`Sent ${messageType} email ${errors.length ? 'with errors' : 'successfully'}`,
				{
					sharerId: sharer.id,
				},
			);

			this.eventService.emit('user-transactional-email-sent', {
				userId: sharer.id,
				messageType,
				publicApi,
			});

			return {
				emailSent: true,
				errors: errors.map((e) => e.reason as string),
			};
		} catch (e) {
			this.eventService.emit('email-failed', {
				user: sharer,
				messageType,
				publicApi,
				...loginOf(ctx),
			});

			const error = toError(e);
			throw new InternalServerError(`Please contact your administrator: ${error.message}`, e);
		}
	}

	async notifyWorkflowAutodeactivated({
		recipient,
		workflow,
		reason = 'crashes',
	}: {
		recipient: User;
		workflow: IWorkflowBase;
		reason?: AutodeactivationReason;
	}): Promise<SendEmailResult> {
		const recipients = await this.personRepository.getEmailsByIds([recipient.id]);
		const baseUrl = this.urlService.getInstanceBaseUrl();
		const text = {
			crashes: {
				reason: 'its executions repeatedly crashed',
				nextStep:
					'Please review its recent executions and resolve any issues before reactivating it.',
			},
			'process-crashes': {
				reason: 'n8n repeatedly crashed while it was running',
				nextStep:
					'This often happens when a run loads more data than fits in memory. Reduce how much data the workflow handles at once before reactivating it.',
			},
			'memory-pressure': {
				reason:
					'n8n repeatedly stopped its executions to keep the instance from running out of memory',
				nextStep:
					"Each time, this workflow's execution held the most data on the instance. Memory can also run high because of other work. Reactivate the workflow when ready.",
			},
		}[reason];

		return await this.sendNotificationEmails({
			mailerTemplate: 'workflow-deactivated',
			recipients,
			sharer: recipient,
			getTemplateData: () => ({
				workflowName: workflow.name,
				workflowUrl: `${baseUrl}/workflow/${workflow.id}`,
				...text,
			}),
			subjectBuilder: () => 'n8n has automatically autodeactivated a workflow',
			messageType: 'Workflow auto-deactivated',
		});
	}

	async notifyWorkflowShared({
		sharer,
		newShareeIds,
		workflow,
	}: {
		sharer: User;
		newShareeIds: string[];
		workflow: IWorkflowBase;
	}): Promise<SendEmailResult> {
		const recipients = await this.personRepository.getEmailsByIds(newShareeIds);
		const baseUrl = this.urlService.getInstanceBaseUrl();

		return await this.sendNotificationEmails({
			mailerTemplate: 'workflow-shared',
			recipients,
			sharer,
			getTemplateData: () => ({
				workflowName: workflow.name,
				workflowUrl: `${baseUrl}/workflow/${workflow.id}`,
			}),
			subjectBuilder: () => `${accountFirstName(sharer)} has shared an n8n workflow with you`,
			messageType: 'Workflow shared',
		});
	}

	async notifyCredentialsShared({
		sharer,
		newShareeIds,
		credentialsName,
	}: {
		sharer: User;
		newShareeIds: string[];
		credentialsName: string;
	}): Promise<SendEmailResult> {
		const recipients = await this.personRepository.getEmailsByIds(newShareeIds);
		const baseUrl = this.urlService.getInstanceBaseUrl();

		return await this.sendNotificationEmails({
			mailerTemplate: 'credentials-shared',
			recipients,
			sharer,
			getTemplateData: () => ({
				credentialsName,
				credentialsListUrl: `${baseUrl}/home/credentials`,
			}),
			subjectBuilder: () => `${accountFirstName(sharer)} has shared an n8n credential with you`,
			messageType: 'Credentials shared',
		});
	}

	async notifyProjectShared({
		sharer,
		newSharees,
		project,
		publicApi,
		ctx,
	}: {
		sharer: User;
		newSharees: Array<{ userId: string; role: AssignableProjectRole }>;
		project: { id: string; name: string };
		publicApi?: PublicApiCaller;
		ctx?: OperationContext;
	}): Promise<SendEmailResult> {
		const recipients = await this.personRepository.getEmailsByIds(newSharees.map((s) => s.userId));
		const baseUrl = this.urlService.getInstanceBaseUrl();

		// Merge recipient data with role
		const recipientsData = newSharees
			.map((sharee) => {
				const recipient = recipients.find((r) => r.id === sharee.userId);
				if (!recipient) return null;
				return {
					email: recipient.email,
					role: sharee.role.split('project:')?.[1] ?? sharee.role,
				};
			})
			.filter(Boolean) as Array<{ email: string; role: string }>;

		return await this.sendNotificationEmails({
			mailerTemplate: 'project-shared',
			recipients: recipientsData,
			sharer,
			getTemplateData: (recipient) => ({
				role: recipient.role,
				projectName: project.name,
				projectUrl: `${baseUrl}/projects/${project.id}`,
			}),
			subjectBuilder: () => `${accountFirstName(sharer)} has invited you to a project`,
			messageType: 'Project shared',
			publicApi,
			ctx,
		});
	}

	async getTemplate(templateName: TemplateName): Promise<Template> {
		let template = this.templatesCache[templateName];
		if (!template) {
			const fileExtension = inTest ? 'mjml' : 'handlebars';
			const templateOverride = this.templateOverrides[templateName];
			const templatePath =
				templateOverride && existsSync(templateOverride)
					? templateOverride
					: pathJoin(__dirname, `templates/${templateName}.${fileExtension}`);
			const markup = await readFile(templatePath, 'utf-8');
			template = Handlebars.compile(markup);
			this.templatesCache[templateName] = template;
		}
		return template;
	}

	private get basePayload() {
		const baseUrl = this.urlService.getInstanceBaseUrl();
		const domain = new URL(baseUrl).hostname;
		const currentYear = new Date().getFullYear();

		return { baseUrl, domain, currentYear };
	}
}
