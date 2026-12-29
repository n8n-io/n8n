import type { AuthenticatedRequest } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { OtelSettingsController } from '../otel-settings.controller';
import type {
	OtelConnectionParams,
	OtelSettingsResponse,
	OtelSettingsService,
} from '../otel-settings.service';
import type { OtelConfig } from '../otel.config';
import type { OtelService } from '../otel.service';

const req = mock<AuthenticatedRequest>();
const res = mock<Response>();

const baseSettings: OtelConfig = {
	enabled: true,
	exporterProtocol: 'http/protobuf',
	exporterEndpoint: 'https://collector.example.com',
	exporterTracingPath: '/v1/traces',
	exporterHeaders: '',
	exporterServiceName: 'n8n-prod',
	tracesSampleRate: 1,
	startupConnectivityTimeoutMs: 2_000,
	includeNodeSpans: true,
	emitWorkflowStartSpan: false,
	emitNodeStartSpan: false,
	injectOutbound: true,
	productionExecutionsOnly: false,
};

const baseResponse: OtelSettingsResponse = { ...baseSettings, envManagedFields: [] };

describe('OtelSettingsController', () => {
	let otelSettingsService: ReturnType<typeof mock<OtelSettingsService>>;
	let otelService: ReturnType<typeof mock<OtelService>>;
	let controller: OtelSettingsController;

	beforeEach(() => {
		vi.clearAllMocks();
		otelSettingsService = mock<OtelSettingsService>();
		otelService = mock<OtelService>({ samplerUsesSampleRate: true });
		controller = new OtelSettingsController(otelSettingsService, otelService);
	});

	describe('getSettings', () => {
		it.each([true, false])(
			'returns settings from the service, with samplerUsesSampleRate %s from the sampler',
			(samplerUsesSampleRate) => {
				otelSettingsService.getSettings.mockReturnValue(baseResponse);
				otelService = mock<OtelService>({ samplerUsesSampleRate });
				controller = new OtelSettingsController(otelSettingsService, otelService);

				const result = controller.getSettings(req);

				expect(result).toEqual({ ...baseResponse, samplerUsesSampleRate });
			},
		);
	});

	describe('updateSettings', () => {
		beforeEach(() => {
			otelSettingsService.saveSettings.mockResolvedValue(undefined);
			otelService.applyAfterSave.mockResolvedValue(undefined);
			otelSettingsService.getSettings.mockReturnValue(baseResponse);
		});

		it('saves the incoming DTO to the settings service', async () => {
			await controller.updateSettings(req, res, baseSettings);

			expect(otelSettingsService.saveSettings).toHaveBeenCalledWith(baseSettings);
		});

		it('applies the saved settings here and in the other processes', async () => {
			await controller.updateSettings(req, res, baseSettings);

			expect(otelService.applyAfterSave).toHaveBeenCalledTimes(1);
		});

		it('returns settings after all side-effects complete', async () => {
			const updatedResponse: OtelSettingsResponse = {
				...baseSettings,
				enabled: false,
				envManagedFields: [],
			};
			otelSettingsService.getSettings.mockReturnValue(updatedResponse);

			const result = await controller.updateSettings(req, res, baseSettings);

			expect(result).toEqual({ ...updatedResponse, samplerUsesSampleRate: true });
		});

		it('saves before reloading', async () => {
			const order: string[] = [];
			otelSettingsService.saveSettings.mockImplementation(async () => {
				order.push('save');
			});
			otelService.applyAfterSave.mockImplementation(async () => {
				order.push('reload');
			});

			await controller.updateSettings(req, res, baseSettings);

			expect(order).toEqual(['save', 'reload']);
		});
	});

	describe('testTrace', () => {
		const dto: OtelConnectionParams = {
			exporterProtocol: 'http/protobuf',
			exporterEndpoint: 'https://collector.example.com',
			exporterTracingPath: '/v1/traces',
			exporterServiceName: 'n8n-prod',
			exporterHeaders: 'auth=token',
			startupConnectivityTimeoutMs: 2_000,
		};

		it('resolves env-managed fields before sending the test trace', async () => {
			const resolved: OtelConnectionParams = { ...dto, exporterEndpoint: 'https://from-env' };
			otelSettingsService.resolveTestConnection.mockReturnValue(resolved);
			otelService.sendTestTrace.mockResolvedValue({ success: true });

			await controller.testTrace(req, res, dto);

			expect(otelSettingsService.resolveTestConnection).toHaveBeenCalledWith(dto);
			expect(otelService.sendTestTrace).toHaveBeenCalledWith(resolved);
		});

		it('returns the success result from the service', async () => {
			otelSettingsService.resolveTestConnection.mockReturnValue(dto);
			otelService.sendTestTrace.mockResolvedValue({ success: true });

			const result = await controller.testTrace(req, res, dto);

			expect(result).toEqual({ success: true });
		});

		it('returns the failure result with the collector error', async () => {
			otelSettingsService.resolveTestConnection.mockReturnValue(dto);
			otelService.sendTestTrace.mockResolvedValue({ success: false, error: '401 Unauthorized' });

			const result = await controller.testTrace(req, res, dto);

			expect(result).toEqual({ success: false, error: '401 Unauthorized' });
		});
	});
});
