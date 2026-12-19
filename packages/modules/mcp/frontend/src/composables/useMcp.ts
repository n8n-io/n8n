import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { getMcpClientBrand, getMcpClientType } from '@n8n/api-types';

export function useMcp() {
	const telemetry = useTelemetry();

	const trackUserToggledMcpAccess = (enabled: boolean) => {
		telemetry.track(TELEMETRY_EVENT.MCP.USER_TOGGLED_MCP_ACCESS, { state: enabled });
	};

	const trackConnectClientClicked = (source: 'settings') => {
		telemetry.track(TELEMETRY_EVENT.MCP.USER_CLICKED_CONNECT_CLIENT, { source });
	};

	const trackViewedAllClients = () => {
		telemetry.track(TELEMETRY_EVENT.MCP.USER_VIEWED_ALL_MCP_CLIENTS, {});
	};

	// Brand and type come from the client's self-registered name, so the revoke
	// can be segmented the same way the connect dialog's client slug is.
	const trackClientAccessRevoked = ({
		clientId,
		clientName,
		revokedForOther,
	}: { clientId: string; clientName: string; revokedForOther: boolean }) => {
		telemetry.track(TELEMETRY_EVENT.MCP.USER_REVOKED_MCP_CLIENT_ACCESS, {
			client_id: clientId,
			client_brand: getMcpClientBrand(clientName),
			client_type: getMcpClientType(clientName),
			revoked_for_other: revokedForOther,
		});
	};

	return {
		trackUserToggledMcpAccess,
		trackConnectClientClicked,
		trackViewedAllClients,
		trackClientAccessRevoked,
	};
}
