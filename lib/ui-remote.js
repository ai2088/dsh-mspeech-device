import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { UI_NAMESPACE, UI_REQUEST, UI_SERVICE } from './ui-protocol.js';

/**
 * Host entry points for the settings UI.  They share the same DeviceService as
 * the mspeech_device tool, so a setting changed in the UI and by the agent go
 * through the same serialized SDK manager and handle lifecycle.
 */
export class MspeechDeviceUiRemote extends TypertRemoteService {
  constructor(ctx, service) {
    super(ctx, UI_SERVICE, { namespace: UI_NAMESPACE });
    this.service = service;
  }

  /**
   * A small view for polling.  Status is read synchronously; the optional list
   * call does not wait for discovery, so opening the panel never blocks on a
   * device that is still connecting.
   */
  async state() {
    this.service.uiStateRequests += 1;
    const status = this.service.status();
    let devices = [];
    let error = status.error?.message ?? null;

    if (this.service.started) {
      try {
        const listed = await this.service.list({ waitMs: 0 });
        devices = listed.devices;
      } catch (reason) {
        if (error === null) error = reason instanceof Error ? reason.message : String(reason);
      }
    }

    return {
      fetchedAt: Date.now(),
      lifecycle: status.lifecycle,
      error,
      channel: status.config.channel,
      sdkVersion: status.library?.build?.version ?? null,
      devices,
      recentWrites: (status.recentWrites ?? []).slice(-8),
    };
  }

  async invoke(request) {
    this.service.uiInvokeRequests += 1;
    const input = UI_REQUEST.parse(request);
    const key = input.key;
    const base = { device: key, waitMs: 0 };

    try {
      switch (input.action) {
        case 'refresh':
          await this.service.refresh(base);
          break;
        case 'request_work_mode':
          await this.service.requestWorkMode(base);
          break;
        case 'set_dpi':
          await this.service.setScalar('set_dpi', 'setDpi', { ...base, value: input.value });
          break;
        case 'set_polling_rate':
          await this.service.setScalar('set_polling_rate', 'setPollingRate', { ...base, value: input.value });
          break;
        case 'set_sleep_time':
          await this.service.setScalar('set_sleep_time', 'setSleepTime', { ...base, value: input.value });
          break;
        case 'set_light':
          await this.service.setLight({
            ...base,
            ledType: input.ledType,
            colors: input.colors,
            brightness: input.brightness,
            durationMs: input.durationMs,
          });
          break;
        case 'set_backlight':
          await this.service.setBacklight({ ...base, index: input.index, value: input.value });
          break;
        case 'set_led_intensity':
          await this.service.setLedIntensity({ ...base, index: input.index, value: input.value });
          break;
        default:
          throw new Error(`unsupported UI action: ${input.action}`);
      }
      return { ok: true, action: input.action };
    } catch (reason) {
      return {
        ok: false,
        action: input.action,
        error: { message: reason instanceof Error ? reason.message : String(reason) },
      };
    }
  }
}
