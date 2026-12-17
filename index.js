import { DeviceService } from './lib/service.js';
import { createDeviceTool } from './lib/tool.js';
import { TYPERT } from './lib/ui-protocol.js';
import { MspeechDeviceUiRemote } from './lib/ui-remote.js';

export const name = 'mspeech-device';
export const inject = ['tools', 'typert'];

/**
 * Host plugin entry.
 *
 * The native library is loaded and mspeech_dm_start() is called while this
 * effect is installed.  Its disposer is intentionally synchronous: it calls
 * mspeech_dm_stop(), mspeech_dm_destroy() and dlclose()/FreeLibrary() before
 * returning, so a disabled or reloaded plugin does not leave a device handle.
 */
export function apply(ctx, config) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('mspeech-device') : null;
  const service = new DeviceService(config, logger);
  const onExit = () => service.dispose();

  ctx.effect(() => ctx.typert.register(TYPERT));
  new MspeechDeviceUiRemote(ctx, service);

  ctx.effect(() => {
    process.once('exit', onExit);
    service.start();
    return () => {
      process.removeListener('exit', onExit);
      service.dispose();
    };
  });

  ctx.tools.register(createDeviceTool(service));
}
