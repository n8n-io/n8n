import { APP_Z_INDEXES } from '@n8n/frontend-constants/z-indexes';

export const SOURCE_CONTROL_PUSH_MODAL_KEY = 'sourceControlPush';
export const SOURCE_CONTROL_PULL_MODAL_KEY = 'sourceControlPull';
export const SOURCE_CONTROL_PULL_RESULT_MODAL_KEY = 'sourceControlPullResult';

// Keeps the push and pull dialogs below the workflow diff that they open.
export const SOURCE_CONTROL_DIALOG_Z_INDEX = APP_Z_INDEXES.DIALOGS - 2;

export const SOURCE_CONTROL_SSH_REPO_URL_REGEX =
	/^(?:git@|ssh:\/\/git@|[\w.-]+@)(?:[\w.-]+|\[[0-9a-fA-F:]+])(?::\d+)?[:\/][\w\-~.]+(?:\/[\w\-~.]+)*(?:\.git)?(?:\/.*)?$/;
export const SOURCE_CONTROL_HTTPS_REPO_URL_REGEX = /^https:\/\/.+$/;

export const PROTECTED_INSTANCE_DOCS_URL =
	'https://docs.n8n.io/source-control-environments/setup/#step-4-connect-n8n-and-configure-your-instance';
