import Audit from './commands/audit/index';
import ConfigSetApiEndpoint from './commands/config/set-api-endpoint';
import ConfigSetApiKey from './commands/config/set-api-key';
import ConfigSetUrl from './commands/config/set-url';
import ConfigShow from './commands/config/show';
import CredentialCreate from './commands/credential/create';
import CredentialDelete from './commands/credential/delete';
import CredentialGet from './commands/credential/get';
import CredentialList from './commands/credential/list';
import CredentialSchema from './commands/credential/schema';
import CredentialTransfer from './commands/credential/transfer';
import DataTableAddRows from './commands/data-table/add-rows';
import DataTableCreate from './commands/data-table/create';
import DataTableDelete from './commands/data-table/delete';
import DataTableDeleteRows from './commands/data-table/delete-rows';
import DataTableGet from './commands/data-table/get';
import DataTableList from './commands/data-table/list';
import DataTableRows from './commands/data-table/rows';
import DataTableUpdateRows from './commands/data-table/update-rows';
import DataTableUpsertRows from './commands/data-table/upsert-rows';
import ExecutionDelete from './commands/execution/delete';
import ExecutionGet from './commands/execution/get';
import ExecutionList from './commands/execution/list';
import ExecutionRetry from './commands/execution/retry';
import ExecutionStop from './commands/execution/stop';
import Login from './commands/login';
import Logout from './commands/logout';
import PackageExport from './commands/package/export';
import PackageImport from './commands/package/import';
import PackageImportSelection from './commands/package/import-selection';
import ProjectAddMember from './commands/project/add-member';
import ProjectCreate from './commands/project/create';
import ProjectDelete from './commands/project/delete';
import ProjectGet from './commands/project/get';
import ProjectList from './commands/project/list';
import ProjectMembers from './commands/project/members';
import ProjectRemoveMember from './commands/project/remove-member';
import ProjectUpdate from './commands/project/update';
import PromotionEnvironmentAddProject from './commands/promotion-environment/add-project';
import PromotionEnvironmentApply from './commands/promotion-environment/apply';
import PromotionEnvironmentApplyContinue from './commands/promotion-environment/apply-continue';
import PromotionEnvironmentApplySelection from './commands/promotion-environment/apply-selection';
import PromotionEnvironmentApplySelectionContinue from './commands/promotion-environment/apply-selection-continue';
import PromotionEnvironmentConnect from './commands/promotion-environment/connect';
import PromotionEnvironmentCreate from './commands/promotion-environment/create';
import PromotionEnvironmentCreateMissingProjects from './commands/promotion-environment/create-missing-projects';
import PromotionEnvironmentDelete from './commands/promotion-environment/delete';
import PromotionEnvironmentDisconnect from './commands/promotion-environment/disconnect';
import PromotionEnvironmentGet from './commands/promotion-environment/get';
import PromotionEnvironmentList from './commands/promotion-environment/list';
import PromotionEnvironmentListApplyChanges from './commands/promotion-environment/list-apply-changes';
import PromotionEnvironmentListChanges from './commands/promotion-environment/list-changes';
import PromotionEnvironmentListMissingProjects from './commands/promotion-environment/list-missing-projects';
import PromotionEnvironmentListProjects from './commands/promotion-environment/list-projects';
import PromotionEnvironmentPromote from './commands/promotion-environment/promote';
import PromotionEnvironmentPromoteCheck from './commands/promotion-environment/promote-check';
import PromotionEnvironmentPromoteSelection from './commands/promotion-environment/promote-selection';
import PromotionEnvironmentRemoveProject from './commands/promotion-environment/remove-project';
import PromotionEnvironmentUpdate from './commands/promotion-environment/update';
import PromotionProviderCreate from './commands/promotion-provider/create';
import PromotionProviderDelete from './commands/promotion-provider/delete';
import PromotionProviderGet from './commands/promotion-provider/get';
import PromotionProviderList from './commands/promotion-provider/list';
import PromotionProviderListBranches from './commands/promotion-provider/list-branches';
import PromotionProviderListRepositories from './commands/promotion-provider/list-repositories';
import PromotionProviderUpdate from './commands/promotion-provider/update';
import PromotionReviewGet from './commands/promotion-review/get';
import PromotionReviewList from './commands/promotion-review/list';
import PromotionSettingsGet from './commands/promotion-settings/get';
import PromotionSettingsUpdate from './commands/promotion-settings/update';
import SkillInstall from './commands/skill/install';
import SourceControlPull from './commands/source-control/pull';
import TagCreate from './commands/tag/create';
import TagDelete from './commands/tag/delete';
import TagList from './commands/tag/list';
import TagUpdate from './commands/tag/update';
import UserGet from './commands/user/get';
import UserList from './commands/user/list';
import VariableCreate from './commands/variable/create';
import VariableDelete from './commands/variable/delete';
import VariableList from './commands/variable/list';
import VariableUpdate from './commands/variable/update';
import WorkflowActivate from './commands/workflow/activate';
import WorkflowCreate from './commands/workflow/create';
import WorkflowDeactivate from './commands/workflow/deactivate';
import WorkflowDelete from './commands/workflow/delete';
import WorkflowGet from './commands/workflow/get';
import WorkflowList from './commands/workflow/list';
import WorkflowTags from './commands/workflow/tags';
import WorkflowTransfer from './commands/workflow/transfer';
import WorkflowUpdate from './commands/workflow/update';

export const commands = {
	login: Login,
	logout: Logout,

	'config:set-url': ConfigSetUrl,
	'config:set-api-key': ConfigSetApiKey,
	'config:set-api-endpoint': ConfigSetApiEndpoint,
	'config:show': ConfigShow,

	'workflow:list': WorkflowList,
	'workflow:get': WorkflowGet,
	'workflow:create': WorkflowCreate,
	'workflow:update': WorkflowUpdate,
	'workflow:delete': WorkflowDelete,
	'workflow:activate': WorkflowActivate,
	'workflow:deactivate': WorkflowDeactivate,
	'workflow:tags': WorkflowTags,
	'workflow:transfer': WorkflowTransfer,

	'execution:list': ExecutionList,
	'execution:get': ExecutionGet,
	'execution:retry': ExecutionRetry,
	'execution:stop': ExecutionStop,
	'execution:delete': ExecutionDelete,

	'promotion-provider:list': PromotionProviderList,
	'promotion-provider:get': PromotionProviderGet,
	'promotion-provider:create': PromotionProviderCreate,
	'promotion-provider:update': PromotionProviderUpdate,
	'promotion-provider:delete': PromotionProviderDelete,
	'promotion-provider:list-repositories': PromotionProviderListRepositories,
	'promotion-provider:list-branches': PromotionProviderListBranches,

	'promotion-environment:list': PromotionEnvironmentList,
	'promotion-environment:get': PromotionEnvironmentGet,
	'promotion-environment:create': PromotionEnvironmentCreate,
	'promotion-environment:update': PromotionEnvironmentUpdate,
	'promotion-environment:delete': PromotionEnvironmentDelete,
	'promotion-environment:connect': PromotionEnvironmentConnect,
	'promotion-environment:disconnect': PromotionEnvironmentDisconnect,
	'promotion-environment:list-projects': PromotionEnvironmentListProjects,
	'promotion-environment:list-missing-projects': PromotionEnvironmentListMissingProjects,
	'promotion-environment:create-missing-projects': PromotionEnvironmentCreateMissingProjects,
	'promotion-environment:list-changes': PromotionEnvironmentListChanges,
	'promotion-environment:list-apply-changes': PromotionEnvironmentListApplyChanges,
	'promotion-environment:add-project': PromotionEnvironmentAddProject,
	'promotion-environment:remove-project': PromotionEnvironmentRemoveProject,
	'promotion-environment:promote-check': PromotionEnvironmentPromoteCheck,
	'promotion-environment:promote': PromotionEnvironmentPromote,
	'promotion-environment:promote-selection': PromotionEnvironmentPromoteSelection,
	'promotion-environment:apply': PromotionEnvironmentApply,
	'promotion-environment:apply-continue': PromotionEnvironmentApplyContinue,
	'promotion-environment:apply-selection': PromotionEnvironmentApplySelection,
	'promotion-environment:apply-selection-continue': PromotionEnvironmentApplySelectionContinue,

	'promotion-settings:get': PromotionSettingsGet,
	'promotion-settings:update': PromotionSettingsUpdate,

	'promotion-review:list': PromotionReviewList,
	'promotion-review:get': PromotionReviewGet,

	'credential:list': CredentialList,
	'credential:get': CredentialGet,
	'credential:schema': CredentialSchema,
	'credential:create': CredentialCreate,
	'credential:delete': CredentialDelete,
	'credential:transfer': CredentialTransfer,

	'tag:list': TagList,
	'tag:create': TagCreate,
	'tag:update': TagUpdate,
	'tag:delete': TagDelete,

	'project:list': ProjectList,
	'project:get': ProjectGet,
	'project:create': ProjectCreate,
	'project:update': ProjectUpdate,
	'project:delete': ProjectDelete,
	'project:members': ProjectMembers,
	'project:add-member': ProjectAddMember,
	'project:remove-member': ProjectRemoveMember,

	'variable:list': VariableList,
	'variable:create': VariableCreate,
	'variable:update': VariableUpdate,
	'variable:delete': VariableDelete,

	'data-table:list': DataTableList,
	'data-table:get': DataTableGet,
	'data-table:create': DataTableCreate,
	'data-table:delete': DataTableDelete,
	'data-table:rows': DataTableRows,
	'data-table:add-rows': DataTableAddRows,
	'data-table:update-rows': DataTableUpdateRows,
	'data-table:upsert-rows': DataTableUpsertRows,
	'data-table:delete-rows': DataTableDeleteRows,

	'user:list': UserList,
	'user:get': UserGet,

	'skill:install': SkillInstall,

	'source-control:pull': SourceControlPull,

	'package:export': PackageExport,
	'package:import': PackageImport,
	'package:import-selection': PackageImportSelection,

	audit: Audit,
};
