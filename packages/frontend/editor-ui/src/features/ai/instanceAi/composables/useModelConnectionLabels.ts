import {
	INSTANCE_AI_LEGACY_MODEL_CONNECTION_NAME,
	type InstanceAiProviderConnection,
} from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import {
	INSTANCE_AI_MODEL_PROVIDERS,
	MODEL_CREDENTIAL_FORMS,
	modelProviderForCredentialType,
	type InstanceAiModelProvider,
} from '@/features/ai/instanceAi/instanceAiConnection.constants';

/** The credential types that the model step can show and save. */
const SUPPORTED_MODEL_CREDENTIAL_TYPES = new Set<string>(
	INSTANCE_AI_MODEL_PROVIDERS.flatMap(({ credentialTypes }) => credentialTypes),
);

/** The labels of the saved model connections, and the default name of a new one. */
export function useModelConnectionLabels() {
	const i18n = useI18n();
	const credentialsStore = useCredentialsStore();

	function providerOption(id: InstanceAiModelProvider | undefined) {
		return INSTANCE_AI_MODEL_PROVIDERS.find((provider) => provider.id === id);
	}

	function providerOptionLabel(id: InstanceAiModelProvider): string {
		return providerOption(id)?.label ?? i18n.baseText('instanceAi.modelConnections.customProvider');
	}

	function providerLabel(type: string): string {
		const id = modelProviderForCredentialType(type);
		if (id) return providerOptionLabel(id);
		return credentialsStore.getCredentialTypeByName(type)?.displayName ?? type;
	}

	/** The sign-in method, for a provider with more than one. */
	function signInLabel(type: string): string | undefined {
		const option = providerOption(modelProviderForCredentialType(type));
		if (!option || option.credentialTypes.length < 2) return undefined;
		const form = Object.entries(MODEL_CREDENTIAL_FORMS).find(([name]) => name === type)?.[1];
		return form?.label ? i18n.baseText(form.label) : undefined;
	}

	/** A connection that n8n saved before connections had names takes its label from its provider. */
	function connectionLabel(connection: InstanceAiProviderConnection): string {
		if (connection.name !== INSTANCE_AI_LEGACY_MODEL_CONNECTION_NAME) return connection.name;
		const signIn = signInLabel(connection.type);
		const provider = providerLabel(connection.type);
		if (!signIn) return provider;
		return i18n.baseText('instanceAi.modelConnections.label.withSignIn', {
			interpolate: { provider, signIn },
		});
	}

	/** One line that tells connections apart: the provider, the sign-in method, and the detail. */
	function connectionDescription(connection: InstanceAiProviderConnection): string {
		const provider = providerLabel(connection.type);
		const signIn = signInLabel(connection.type);
		const detail = connection.detail ?? undefined;
		if (signIn && detail) {
			return i18n.baseText('instanceAi.modelConnections.meta.providerSignInDetail', {
				interpolate: { provider, signIn, detail },
			});
		}
		if (signIn) {
			return i18n.baseText('instanceAi.modelConnections.meta.providerSignIn', {
				interpolate: { provider, signIn },
			});
		}
		if (detail) {
			return i18n.baseText('instanceAi.modelConnections.meta.providerDetail', {
				interpolate: { provider, detail },
			});
		}
		return provider;
	}

	/** The provider label, with a number when a saved connection has that label. */
	function newConnectionName(
		provider: InstanceAiModelProvider,
		connections: InstanceAiProviderConnection[],
	): string {
		const taken = new Set(
			connections.map((connection) => connectionLabel(connection).toLowerCase()),
		);
		const base = providerOptionLabel(provider);
		let name = base;
		for (let count = 2; taken.has(name.toLowerCase()); count++) name = `${base} ${count}`;
		return name;
	}

	function isSupportedConnection(connection: InstanceAiProviderConnection): boolean {
		return SUPPORTED_MODEL_CREDENTIAL_TYPES.has(connection.type);
	}

	return {
		providerLabel,
		signInLabel,
		connectionLabel,
		connectionDescription,
		newConnectionName,
		isSupportedConnection,
	};
}
