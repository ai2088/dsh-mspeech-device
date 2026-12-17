import React from 'react';
import { REMOTE } from '../../lib/ui-protocol.js';
import { NAMESPACE, dictionaries } from './i18n.js';
import { DeviceUiController } from './controller.js';
import { MspeechIcon } from './icon.jsx';
import { MspeechPanel, MspeechSettings } from './view.jsx';

export const inject = ['remote', 'slots', 'locale'];

const SETTINGS_ID = 'mspeech-device-settings';
const PANEL_ID = 'mspeech-device-panel';

/**
 * Client half of the plugin.  It owns no device handles: the Host registers
 * the descriptors in lib/ui-protocol.js and the UI calls the two mounted
 * namespace methods state() and invoke(request).
 */
export async function apply(ctx) {
  const locale = ctx.locale;
  ctx.effect(() => locale.register(NAMESPACE, dictionaries));

  const unmountRemote = await ctx.remote.$mount(REMOTE);
  let ui;
  try {
    ui = ctx.inject(['remote.mspeechDevice', 'slots'], (scope) => {
      const controller = new DeviceUiController(scope.remote.mspeechDevice);
      const label = () => locale.bind(NAMESPACE)('title');
      const injected = () => ({ controller, locale, api: scope.remote.mspeechDevice });

      // Views call controller.activate()/deactivate() from their visibility
      // effect. The Host only holds the native device handle while a device
      // page is actually visible.
      scope.effect(() => () => controller.dispose());

      scope.slots.inject('settings.section', () => scope.slots.register({
        name: 'settings.section',
        id: SETTINGS_ID,
        order: 30,
        label,
        inject: injected,
      }, MspeechSettings));
      scope.slots.inject('settings.section.icon', () => scope.slots.register({
        name: 'settings.section.icon',
        id: SETTINGS_ID,
      }, MspeechIcon));
      scope.slots.inject('sidebar.panellist', () => scope.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 30,
        label,
      }, MspeechIcon));
      scope.slots.inject('main', () => scope.slots.register({
        name: 'main',
        key: PANEL_ID,
        inject: injected,
      }, MspeechPanel));
    });
    await ui;
  } catch (error) {
    await ui?.dispose?.();
    await unmountRemote();
    throw error;
  }

  return async () => {
    await ui?.dispose?.();
    await unmountRemote();
  };
}
