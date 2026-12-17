import { DeviceService } from './lib/service.js';
import { createDeviceTool } from './lib/tool.js';
import { TYPERT } from './lib/ui-protocol.js';
import { MspeechDeviceUiRemote } from './lib/ui-remote.js';

export const name = 'mspeech-device';
export const inject = ['tools', 'typert'];

/**
 * Host plugin entry.
 *
 * The native library is not opened at install/activation time. A visible device
 * page holds a lease for as long as it is shown, and each tool call opens the
 * manager only for that call. Releasing the last lease calls mspeech_dm_stop(),
 * mspeech_dm_destroy() and dlclose()/FreeLibrary(), so switching away from the
 * device page returns the handle to Assistant5 and other applications.
 */
export function apply(ctx, config) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('mspeech-device') : null;
  const service = new DeviceService(config, logger);
  const onExit = () => service.shutdown();

  ctx.effect(() => ctx.typert.register(TYPERT));
  const uiRemote = new MspeechDeviceUiRemote(ctx, service);

  ctx.effect(() => {
    process.once('exit', onExit);
    return () => {
      process.removeListener('exit', onExit);
      uiRemote.dispose();
      service.shutdown();
    };
  });

  ctx.tools.register(createDeviceTool(service));
}
