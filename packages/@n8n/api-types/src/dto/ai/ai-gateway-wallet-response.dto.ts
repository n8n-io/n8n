/** The Cloud wallet state, against the soft threshold that Cloud sets for the wallet. */
export type AiGatewayWalletState = 'healthy' | 'running_low' | 'empty';

export interface AiGatewayWalletResponse {
	budget: number;
	balance: number;
	hasEverToppedUp: boolean;
	/** Only set when the gateway reads the wallet from Cloud. */
	state?: AiGatewayWalletState;
	/** Only set when the gateway reads the wallet from Cloud. */
	autoTopUpEnabled?: boolean;
}
