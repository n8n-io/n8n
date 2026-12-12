import type { CreateSandboxFromImageParams } from '@daytona/sdk';
import type { SandboxVolumeRequest } from '@n8n/sandbox-client';

import type { BaseFilesystemOptions } from '../filesystem/base-filesystem';
import type {
	BaseSandboxOptions,
	CommandOptions,
	CommandResult,
	CopyOptions,
	ExecuteCommandOptions,
	FileContent,
	FileEntry,
	FileStat,
	ListOptions,
	MountConfig,
	ProcessHandle,
	ProcessInfo,
	ProviderStatus,
	ReadOptions,
	RemoveOptions,
	SandboxInfo,
	SandboxProcessManager,
	SpawnProcessOptions,
	WorkspaceFilesystem,
	WorkspaceSandbox,
	WriteOptions,
} from '../types';
import type { ErrorReporter, Logger } from './logger';

export type {
	BaseFilesystemOptions,
	BaseSandboxOptions,
	CommandOptions,
	CommandResult,
	CopyOptions,
	ExecuteCommandOptions,
	FileContent,
	FileEntry,
	FileStat,
	ListOptions,
	MountConfig,
	ProcessHandle,
	ProcessInfo,
	ProviderStatus,
	ReadOptions,
	RemoveOptions,
	SandboxInfo,
	SandboxProcessManager,
	SpawnProcessOptions,
	WorkspaceFilesystem,
	WorkspaceSandbox,
	WriteOptions,
};

export type SandboxProvider = 'daytona' | 'n8n-sandbox';

export interface SandboxConfigBase {
	provider: SandboxProvider;
	timeout?: number;
}

export interface DisabledSandboxConfig extends SandboxConfigBase {
	enabled: false;
}

export interface EnabledSandboxConfigBase extends SandboxConfigBase {
	enabled: true;
	/** Outbound network policy. When omitted, keep the provider's current behavior. */
	egress?: 'none' | 'public';
	/**
	 * When true, the provider deletes the sandbox once it goes idle instead of leaving it
	 * stopped. Used for throwaway sandboxes (e.g. eval runs) so they don't accumulate.
	 * On Daytona this overrides `autoDeleteInterval` (Daytona forces it to 0 when ephemeral).
	 */
	ephemeral?: boolean;
}

export interface DaytonaSandboxConfig extends EnabledSandboxConfigBase {
	provider: 'daytona';
	id?: string;
	name?: string;
	labels?: Record<string, string>;
	/**
	 * For a custom endpoint, set this option or set `DAYTONA_API_URL` in the process environment.
	 * Daytona SDK 0.214.0 does not read the endpoint from `.env` or `.env.local`.
	 * If either file sets the endpoint in the working directory, pass this option explicitly.
	 */
	daytonaApiUrl?: string;
	daytonaApiKey?: string;
	image?: CreateSandboxFromImageParams['image'];
	snapshot?: string;
	autoStopInterval?: number;
	autoArchiveInterval?: number;
	autoDeleteInterval?: number;
	createTimeoutSeconds?: number;
	/** Give the first start a budget of a few seconds. See `DaytonaSandboxOptions.quickStart`. */
	quickStart?: boolean;
	getAuthToken?: () => Promise<string>;
	refreshSkewMs?: number;
	logger?: Logger;
}

export interface N8nSandboxConfig extends EnabledSandboxConfigBase {
	provider: 'n8n-sandbox';
	serviceUrl: string;
	apiKey?: string;
	/**
	 * Sandbox id to create or reconnect to. Must be a lowercase UUID — the
	 * sandbox service rejects any other format. When omitted the service
	 * generates a random id, which no other process can rediscover later.
	 */
	id?: string;
	volumes?: SandboxVolumeRequest[];
}

export type SandboxConfig = DisabledSandboxConfig | DaytonaSandboxConfig | N8nSandboxConfig;

export type SandboxInstance = WorkspaceSandbox;
export type SandboxFilesystem = WorkspaceFilesystem;

export interface CreateSandboxOptions {
	logger?: Logger;
	errorReporter?: ErrorReporter;
}
