import type { Page } from '@playwright/test';

import { AgentBuilderPage } from './AgentBuilderPage';
import { AgentSessionsPage } from './AgentSessionsPage';
import { AIAssistantPage } from './AIAssistantPage';
import { CanvasPage } from './CanvasPage';
import { ChatHubChatPage } from './ChatHubChatPage';
import { ChatHubPersonalAgentsPage } from './ChatHubPersonalAgentsPage';
import { ChatHubSettingsPage } from './ChatHubSettingsPage';
import { ChatHubWorkflowAgentsPage } from './ChatHubWorkflowAgentsPage';
import { CommunityNodesPage } from './CommunityNodesPage';
import { AIBuilderPage } from './components/AIBuilderPage';
import { BaseModal } from './components/BaseModal';
import { Breadcrumbs } from './components/Breadcrumbs';
import { CommandBar } from './components/CommandBar';
import { DeleteSecretsProviderModal } from './components/DeleteSecretsProviderModal';
import { InteractionsPage } from './components/InteractionsPage';
import { NotificationsPage } from './components/NotificationsPage';
import { ProjectTabsComponent } from './components/ProjectTabsComponent';
import { ResourceMoveModal } from './components/ResourceMoveModal';
import { SecretsProviderConnectionModal } from './components/SecretsProviderConnectionModal';
import { WorkflowMenu } from './components/WorkflowMenu';
import { WorkflowReviewControls } from './components/WorkflowReviewControls';
import { CredentialsPage } from './CredentialsPage';
import { DataTableDetails } from './DataTableDetails';
import { DataTableView } from './DataTableView';
import { DemoPage } from './DemoPage';
import { EvaluationComparePage } from './EvaluationComparePage';
import { ExecutionsPage } from './ExecutionsPage';
import { InstanceAiPage } from './InstanceAiPage';
import { KeycloakLoginPage } from './KeycloakLoginPage';
import { MfaLoginPage } from './MfaLoginPage';
import { MfaSetupModal } from './MfaSetupModal';
import { NodeDetailsViewPage } from './NodeDetailsViewPage';
import { NpsSurveyPage } from './NpsSurveyPage';
import { InstancePolicyPage } from './instance-policy-page';
import { OAuthConsentPage } from './OAuthConsentPage';
import { ProjectSettingsPage } from './ProjectSettingsPage';
<<<<<<< HEAD
=======
import { PromotionPreviewPage } from './promotion-preview-page';
import { UnpublishedWorkflowsReminderModal } from './unpublished-workflows-reminder-modal';
>>>>>>> 47bacda08 (feat(core, editor): Remind returning trial users of their tested unpublished workflows (no-changelog) (#45815))
import { SecretsProviderSettingsPage } from './SecretsProviderSettingsPage';
import { SecuritySettingsPage } from './SecuritySettingsPage';
import { SettingsEnvironmentPage } from './SettingsEnvironmentPage';
import { SettingsLogStreamingPage } from './SettingsLogStreamingPage';
import { SettingsSkillsPage } from './settings-skills-page';
import { SettingsMcpPage } from './SettingsMcpPage';
import { SettingsPersonalPage } from './SettingsPersonalPage';
import { SettingsPromotionsPage } from './settings-promotions-page';
import { SettingsSsoPage } from './SettingsSsoPage';
import { SettingsUsersPage } from './SettingsUsersPage';
import { SidebarPage } from './SidebarPage';
import { SignInPage } from './SignInPage';
import { SourceControlPullModal } from './SourceControlPullModal';
import { SourceControlPushModal } from './SourceControlPushModal';
import { TemplateCredentialSetupPage } from './TemplateCredentialSetupPage';
import { TemplatesPage } from './TemplatesPage';
import { VariablesPage } from './VariablesPage';
import { VersionsPage } from './VersionsPage';
import { WorkerViewPage } from './WorkerViewPage';
import { WorkflowActivationModal } from './WorkflowActivationModal';
import { WorkflowCredentialSetupModal } from './WorkflowCredentialSetupModal';
import { WorkflowReviewsPage } from './WorkflowReviewsPage';
import { WorkflowSettingsModal } from './WorkflowSettingsModal';
import { WorkflowSharingModal } from './WorkflowSharingModal';
import { WorkflowsPage } from './WorkflowsPage';
import { BuilderWizardComposer } from '../composables/BuilderWizardComposer';
import { CanvasComposer } from '../composables/CanvasComposer';
import { CredentialsComposer } from '../composables/CredentialsComposer';
import { DataTableComposer } from '../composables/DataTablesComposer';
import { ExecutionsComposer } from '../composables/ExecutionsComposer';
import { MfaComposer } from '../composables/MfaComposer';
import { NodeDetailsViewComposer } from '../composables/NodeDetailsViewComposer';
import { OidcComposer } from '../composables/OidcComposer';
import { PartialExecutionComposer } from '../composables/PartialExecutionComposer';
import { ProjectComposer } from '../composables/ProjectComposer';
import { TemplatesComposer } from '../composables/TemplatesComposer';
import { TestEntryComposer } from '../composables/TestEntryComposer';
import { WorkflowComposer } from '../composables/WorkflowComposer';
import { ClipboardHelper } from '../helpers/ClipboardHelper';
import { NavigationHelper } from '../helpers/NavigationHelper';
import type { ApiHelpers } from '../services/api-helper';

// eslint-disable-next-line @typescript-eslint/naming-convention
export class n8nPage {
	readonly page: Page;
	readonly api: ApiHelpers;

	// Pages
	readonly aiAssistant: AIAssistantPage;
	readonly aiBuilder: AIBuilderPage;
	readonly agentBuilder: AgentBuilderPage;
	readonly agentSessions: AgentSessionsPage;
	readonly canvas: CanvasPage;
	readonly chatHubChat: ChatHubChatPage;
	readonly chatHubPersonalAgents: ChatHubPersonalAgentsPage;
	readonly chatHubSettings: ChatHubSettingsPage;
	readonly chatHubWorkflowAgents: ChatHubWorkflowAgentsPage;
	readonly communityNodes: CommunityNodesPage;
	readonly demo: DemoPage;
	readonly instanceAi: InstanceAiPage;
	readonly interactions: InteractionsPage;
	readonly keycloakLogin: KeycloakLoginPage;
	readonly mfaLogin: MfaLoginPage;
	readonly ndv: NodeDetailsViewPage;
	readonly npsSurvey: NpsSurveyPage;
	readonly oauthConsent: OAuthConsentPage;
	readonly projectSettings: ProjectSettingsPage;
	readonly settingsPersonal: SettingsPersonalPage;
	readonly settingsMcp: SettingsMcpPage;
	readonly settingsSkills: SettingsSkillsPage;
	readonly settingsPromotions: SettingsPromotionsPage;
	readonly settingsLogStreaming: SettingsLogStreamingPage;
	readonly templateCredentialSetup: TemplateCredentialSetupPage;
	readonly templates: TemplatesPage;
	readonly variables: VariablesPage;
	readonly versions: VersionsPage;
	readonly workerView: WorkerViewPage;
	readonly workflowReviews: WorkflowReviewsPage;
	readonly workflows: WorkflowsPage;
	readonly notifications: NotificationsPage;
	readonly credentials: CredentialsPage;
	readonly evaluationCompare: EvaluationComparePage;
	readonly executions: ExecutionsPage;
	readonly sideBar: SidebarPage;
	readonly dataTable: DataTableView;
	readonly dataTableDetails: DataTableDetails;

	readonly signIn: SignInPage;
	readonly settingsUsers: SettingsUsersPage;
	readonly settingsSso: SettingsSsoPage;

	// Components
	readonly projectTabs: ProjectTabsComponent;
	readonly commandBar: CommandBar;
	readonly workflowMenu: WorkflowMenu;
	readonly workflowReviewControls: WorkflowReviewControls;

	readonly settingsEnvironment: SettingsEnvironmentPage;
	readonly secretsProviderSettings: SecretsProviderSettingsPage;
	readonly securitySettings: SecuritySettingsPage;
	readonly instancePolicy: InstancePolicyPage;

	// Modals
	readonly workflowActivationModal: WorkflowActivationModal;
	readonly unpublishedWorkflowsReminderModal: UnpublishedWorkflowsReminderModal;
	readonly workflowCredentialSetupModal: WorkflowCredentialSetupModal;
	readonly workflowSettingsModal: WorkflowSettingsModal;
	readonly workflowSharingModal: WorkflowSharingModal;
	readonly sourceControlPushModal: SourceControlPushModal;
	readonly sourceControlPullModal: SourceControlPullModal;
	readonly mfaSetupModal: MfaSetupModal;
	readonly modal: BaseModal;
	readonly resourceMoveModal: ResourceMoveModal;
	readonly secretsProviderConnectionModal: SecretsProviderConnectionModal;
	readonly deleteSecretsProviderModal: DeleteSecretsProviderModal;

	// Composables
	readonly builderWizardComposer: BuilderWizardComposer;
	readonly workflowComposer: WorkflowComposer;
	readonly projectComposer: ProjectComposer;
	readonly canvasComposer: CanvasComposer;
	readonly credentialsComposer: CredentialsComposer;
	readonly executionsComposer: ExecutionsComposer;
	readonly mfaComposer: MfaComposer;
	readonly oidcComposer: OidcComposer;
	readonly partialExecutionComposer: PartialExecutionComposer;
	readonly ndvComposer: NodeDetailsViewComposer;
	readonly templatesComposer: TemplatesComposer;
	readonly start: TestEntryComposer;
	readonly dataTableComposer: DataTableComposer;

	// Helpers
	readonly navigate: NavigationHelper;
	readonly breadcrumbs: Breadcrumbs;
	readonly clipboard: ClipboardHelper;

	constructor(page: Page, api: ApiHelpers) {
		this.page = page;
		this.api = api;

		// Pages
		this.aiAssistant = new AIAssistantPage(page);
		this.aiBuilder = new AIBuilderPage(page);
		this.agentBuilder = new AgentBuilderPage(page);
		this.agentSessions = new AgentSessionsPage(page);
		this.canvas = new CanvasPage(page);
		this.chatHubChat = new ChatHubChatPage(page);
		this.chatHubPersonalAgents = new ChatHubPersonalAgentsPage(page);
		this.chatHubSettings = new ChatHubSettingsPage(page);
		this.chatHubWorkflowAgents = new ChatHubWorkflowAgentsPage(page);
		this.communityNodes = new CommunityNodesPage(page);
		this.demo = new DemoPage(page);
		this.instanceAi = new InstanceAiPage(page);
		this.interactions = new InteractionsPage(page);
		this.keycloakLogin = new KeycloakLoginPage(page);
		this.mfaLogin = new MfaLoginPage(page);
		this.ndv = new NodeDetailsViewPage(page);
		this.npsSurvey = new NpsSurveyPage(page);
		this.oauthConsent = new OAuthConsentPage(page);
		this.projectSettings = new ProjectSettingsPage(page);
		this.settingsPersonal = new SettingsPersonalPage(page);
		this.settingsMcp = new SettingsMcpPage(page);
		this.settingsSkills = new SettingsSkillsPage(page);
		this.settingsPromotions = new SettingsPromotionsPage(page);
		this.settingsLogStreaming = new SettingsLogStreamingPage(page);
		this.templateCredentialSetup = new TemplateCredentialSetupPage(page);
		this.templates = new TemplatesPage(page);
		this.variables = new VariablesPage(page);
		this.versions = new VersionsPage(page);
		this.workerView = new WorkerViewPage(page);
		this.workflowReviews = new WorkflowReviewsPage(page);
		this.workflows = new WorkflowsPage(page);
		this.notifications = new NotificationsPage(page);
		this.credentials = new CredentialsPage(page);
		this.evaluationCompare = new EvaluationComparePage(page);
		this.executions = new ExecutionsPage(page);
		this.sideBar = new SidebarPage(page);
		this.signIn = new SignInPage(page);
		this.workflowSharingModal = new WorkflowSharingModal(page);
		this.dataTable = new DataTableView(page);
		this.dataTableDetails = new DataTableDetails(page);
		this.settingsEnvironment = new SettingsEnvironmentPage(page);
		this.secretsProviderSettings = new SecretsProviderSettingsPage(page);
		this.securitySettings = new SecuritySettingsPage(page);
		this.instancePolicy = new InstancePolicyPage(page);

		this.settingsUsers = new SettingsUsersPage(page);
		this.settingsSso = new SettingsSsoPage(page);

		// Components
		this.projectTabs = new ProjectTabsComponent(page);
		this.commandBar = new CommandBar(page);
		this.workflowMenu = new WorkflowMenu(page);
		this.workflowReviewControls = new WorkflowReviewControls(page);

		// Modals
		this.workflowActivationModal = new WorkflowActivationModal(page);
		this.unpublishedWorkflowsReminderModal = new UnpublishedWorkflowsReminderModal(page);
		this.workflowCredentialSetupModal = new WorkflowCredentialSetupModal(page);
		this.workflowSettingsModal = new WorkflowSettingsModal(page);
		this.sourceControlPushModal = new SourceControlPushModal(page);
		this.sourceControlPullModal = new SourceControlPullModal(page);
		this.mfaSetupModal = new MfaSetupModal(page);
		this.modal = new BaseModal(page);
		this.resourceMoveModal = new ResourceMoveModal(page);
		this.secretsProviderConnectionModal = new SecretsProviderConnectionModal(page);
		this.deleteSecretsProviderModal = new DeleteSecretsProviderModal(page);

		// Composables
		this.builderWizardComposer = new BuilderWizardComposer(this);
		this.workflowComposer = new WorkflowComposer(this);
		this.projectComposer = new ProjectComposer(this);
		this.canvasComposer = new CanvasComposer(this);
		this.credentialsComposer = new CredentialsComposer(this);
		this.executionsComposer = new ExecutionsComposer(this);
		this.mfaComposer = new MfaComposer(this);
		this.oidcComposer = new OidcComposer(this);
		this.partialExecutionComposer = new PartialExecutionComposer(this);
		this.ndvComposer = new NodeDetailsViewComposer(this);
		this.templatesComposer = new TemplatesComposer(this);
		this.start = new TestEntryComposer(this);
		this.dataTableComposer = new DataTableComposer(this);

		// Helpers
		this.navigate = new NavigationHelper(page);
		this.breadcrumbs = new Breadcrumbs(page);
		this.clipboard = new ClipboardHelper(page);
	}

	/**
	 * Navigate to the workflow overview. Goes there directly rather than via `/`,
	 * because the root route lands users on the n8n Assistant when the `instance-ai`
	 * module is active. Use {@link goToRoot} to exercise that root routing itself.
	 */
	async goHome() {
		await this.page.goto('/home/workflows');
	}

	/**
	 * Navigate to the app root and let it decide where the user lands.
	 */
	async goToRoot() {
		await this.page.goto('/');
	}
}
