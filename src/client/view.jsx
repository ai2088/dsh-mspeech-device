import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { NAMESPACE } from './i18n.js';
import { DeviceGlyph, MspeechIcon } from './icon.jsx';
import styles from './styles.css';

const MAX_U32 = 0xffffffff;
const KNOWN_MODELS = { 1044: 'AM50 Pro' };
// Preset lists mirror Assistant5's cached permission pack for AM50 Pro (1044).
// Unknown models keep the free-form input only so the UI never recommends a
// value that the device may ignore.
const DPI_PRESETS_BY_MODEL = {
  1044: Object.freeze([800, 1200, 1600, 3200]),
};
const POLLING_PRESETS_BY_MODEL = {
  1044: Object.freeze({
    ble: Object.freeze([125]),
    usb: Object.freeze([125, 500, 1000, 2000]),
    cable: Object.freeze([125, 500, 1000, 2000, 4000]),
  }),
};
const LIGHT_MODES_BY_MODEL = {
  1044: Object.freeze([0, 1, 3]),
};

const PALETTE = [
  { key: 'colorCyan', rgb: [0, 255, 255] },
  { key: 'colorRed', rgb: [255, 0, 0] },
  { key: 'colorGreen', rgb: [0, 255, 0] },
  { key: 'colorPurple', rgb: [255, 0, 255] },
  { key: 'colorYellow', rgb: [255, 255, 0] },
];
const DEFAULT_COLOR = [0, 255, 255];
const DEFAULT_SECOND_COLOR = [255, 0, 0];

const MODE_KEYS = ['modeOff', 'modeSolid', 'modeVoice', 'modeBreathe', 'modeTrigger', 'modeOffline'];
const BRIGHTNESS_KEYS = ['low', 'medium', 'high'];
const ACTION_KEYS = {
  refresh: 'actionRefresh',
  request_work_mode: 'actionWorkMode',
  set_dpi: 'actionDpi',
  set_polling_rate: 'actionPolling',
  set_sleep_time: 'actionSleep',
  set_light: 'actionLight',
  set_backlight: 'actionBacklight',
  set_led_intensity: 'actionLedIntensity',
};
const MODE_OPTIONS = [
  [0, 'modeOff'],
  [1, 'modeSolid'],
  [2, 'modeVoice'],
  [3, 'modeBreathe'],
  [4, 'modeTrigger'],
  [5, 'modeOffline'],
];

function useBoundT(locale) {
  useSyncExternalStore(
    (listener) => locale.subscribe(listener),
    () => locale.getSnapshot(),
    () => locale.getSnapshot(),
  );
  return locale.bind(NAMESPACE);
}

function sameRgb(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === 3 && b.length === 3
    && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function validRgb(value) {
  return Array.isArray(value) && value.length === 3
    && value.every((part) => Number.isInteger(part) && part >= 0 && part <= 255);
}

function rgbCss(value) {
  return `rgb(${value[0]}, ${value[1]}, ${value[2]})`;
}

function connectionLabel(device, t) {
  switch (device.connection) {
    case 'ble': return t('connectionBle');
    case 'usb': return t('connectionUsb');
    case 'cable': return t('connectionCable');
    default: return t('unknown');
  }
}

function modelTitle(device, t) {
  const known = KNOWN_MODELS[device.model];
  return known ?? (device.model ? `MSpeech ${device.model}` : t('title'));
}

function dpiPresetsFor(device) {
  return DPI_PRESETS_BY_MODEL[device?.model] ?? [];
}

function pollingPresetsFor(device) {
  const byLink = POLLING_PRESETS_BY_MODEL[device?.model];
  return byLink?.[device?.connection] ?? [];
}

function lightModesFor(device) {
  return LIGHT_MODES_BY_MODEL[device?.model] ?? null;
}

function batteryLabel(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value / 1000).toFixed(2)} V` : '—';
}

function readNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '—';
}

function lightModeFromDevice(device, modes) {
  const value = Number(device.lightEffect);
  if (Number.isInteger(value) && modes.includes(value)) return value;
  return modes.includes(1) ? 1 : modes[0];
}

function lightColorFromDevice(device) {
  return validRgb(device.lightColor) ? device.lightColor.slice() : DEFAULT_COLOR.slice();
}

function brightnessFromDevice(device) {
  const value = Number(device.lightBrightness);
  if (!Number.isFinite(value)) return 2;
  if (value === 255 || value === 2 || value >= 200) return 2;
  if (value === 170 || value === 1 || value >= 128) return 1;
  return 0;
}

function describeWrite(entry, t) {
  if (entry.action === 'set_light') {
    const mode = MODE_KEYS[entry.ledType];
    const brightness = BRIGHTNESS_KEYS[entry.brightness];
    return [mode ? t(mode) : `ledType ${entry.ledType}`, brightness ? t(brightness) : null]
      .filter(Boolean).join(' · ');
  }
  if (entry.action === 'set_backlight' || entry.action === 'set_led_intensity') {
    return `${entry.index ?? '—'} → ${entry.value ?? '—'}`;
  }
  return entry.value === undefined ? '' : String(entry.value);
}

function Notice({ notice }) {
  if (!notice) return null;
  return (
    <div className={`ms-banner ms-banner-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
      {notice.message}
    </div>
  );
}

function DeviceSummary({ device, t }) {
  const metrics = [
    [t('battery'), batteryLabel(device.batteryMillivolts)],
    [t('firmware'), device.firmwareVersion ?? '—'],
    [t('currentDpi'), readNumber(device.dpi)],
    [t('currentPolling'), device.pollingRate == null ? '—' : `${device.pollingRate} Hz`],
  ];
  return (
    <section className="ms-card ms-summary" aria-label={t('title')}>
      <div className="ms-device-heading">
        <span className="ms-device-glyph"><DeviceGlyph /></span>
        <div className="ms-device-identity">
          <strong>{modelTitle(device, t)}</strong>
          <span>
            {t('model')} {device.model ?? '—'} · {connectionLabel(device, t)}
            {device.mac ? ` · MAC ${device.mac}` : ''}
          </span>
        </div>
      </div>
      <dl className="ms-metrics">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function NumberCard({
  t, device, title, hint, currentLabel, current, unit, presets, action,
  successKey, inputLabel, onRun, busyAction,
}) {
  const initial = current == null ? '' : String(current);
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(false);
  const lastCurrent = useRef(current);
  const inputId = useId();
  const titleId = useId();
  const busy = busyAction !== null;
  const active = busyAction === action;

  useEffect(() => {
    if (Object.is(current, lastCurrent.current)) return;
    lastCurrent.current = current;
    if (!editing && current != null) setDraft(String(current));
  }, [current, editing]);

  const parsed = Number(draft);
  const valid = draft.trim() !== '' && Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_U32;

  const change = (value) => {
    setDraft(value);
    setEditing(true);
  };
  const apply = async () => {
    const result = await onRun({ action, key: device.key, value: parsed }, successKey);
    if (result?.ok) setEditing(false);
  };

  return (
    <section className="ms-card" aria-labelledby={titleId} aria-busy={active}>
      <div className="ms-card-head">
        <div>
          <h3 id={titleId}>{title}</h3>
          <p>{hint}</p>
        </div>
        <div className="ms-reading">
          <span>{currentLabel}</span>
          <strong>{current == null ? '—' : `${current}${unit ? ` ${unit}` : ''}`}</strong>
        </div>
      </div>

      {presets.length > 0 ? (
        <div className="ms-presets" role="group" aria-label={title}>
          {presets.map((preset) => (
            <button
              key={preset}
              type="button"
              className="ms-chip"
              aria-pressed={valid && parsed === preset}
              disabled={busy}
              onClick={() => change(String(preset))}
            >
              {preset}
            </button>
          ))}
        </div>
      ) : <p className="ms-preset-note">{t('noPresets')}</p>}

      <div className="ms-apply-row">
        <label htmlFor={inputId}>{inputLabel}</label>
        <input
          id={inputId}
          className="ms-input"
          type="number"
          inputMode="numeric"
          min="0"
          max={MAX_U32}
          step="1"
          value={draft}
          disabled={busy}
          onChange={(event) => change(event.target.value)}
        />
        <button
          type="button"
          className="ms-btn ms-btn-primary"
          disabled={busy || !valid}
          onClick={() => void apply()}
        >
          {active ? t('applying') : t('apply')}
        </button>
      </div>
      {!valid && draft !== '' ? <p className="ms-error" role="alert">{t('invalidNumber')}</p> : null}
    </section>
  );
}

function SwatchPicker({ t, label, value, onChange, disabled }) {
  const labelId = useId();
  return (
    <div className="ms-field">
      <span id={labelId} className="ms-field-label">{label}</span>
      <div className="ms-swatches" role="group" aria-labelledby={labelId}>
        {PALETTE.map((color) => (
          <button
            key={color.key}
            type="button"
            className="ms-swatch"
            aria-label={t(color.key)}
            aria-pressed={sameRgb(value, color.rgb)}
            disabled={disabled}
            title={t(color.key)}
            onClick={() => onChange(color.rgb.slice())}
          >
            <span style={{ backgroundColor: rgbCss(color.rgb) }} />
          </button>
        ))}
      </div>
    </div>
  );
}

function LightCard({ t, device, onRun, busyAction, modes }) {
  const titleId = useId();
  const modeId = useId();
  const busy = busyAction !== null;
  const active = busyAction === 'set_light';
  const [mode, setMode] = useState(() => lightModeFromDevice(device, modes));
  const [color1, setColor1] = useState(() => lightColorFromDevice(device));
  const [color2, setColor2] = useState(DEFAULT_SECOND_COLOR.slice());
  const [brightness, setBrightness] = useState(() => brightnessFromDevice(device));
  const [editing, setEditing] = useState(false);
  const colorKey = JSON.stringify(device.lightColor ?? null);
  const signature = `${device.lightEffect ?? ''}|${colorKey}|${device.lightBrightness ?? ''}`;
  const lastSignature = useRef(signature);

  useEffect(() => {
    if (signature === lastSignature.current) return;
    lastSignature.current = signature;
    if (editing) return;
    setMode(lightModeFromDevice(device, modes));
    setColor1(lightColorFromDevice(device));
    setBrightness(brightnessFromDevice(device));
  }, [signature, editing, modes]);

  const chooseMode = (value) => {
    setMode(value);
    setEditing(true);
  };
  const chooseColor = (setter) => (rgb) => {
    setter(rgb);
    setEditing(true);
  };
  const chooseBrightness = (value) => {
    setBrightness(value);
    setEditing(true);
  };

  const apply = async () => {
    let colors;
    if (mode !== 0) colors = mode === 3 ? [color1, color2] : [color1];
    const result = await onRun(
      { action: 'set_light', key: device.key, ledType: mode, colors, brightness },
      'lightSent',
    );
    if (result?.ok) setEditing(false);
  };

  return (
    <section className="ms-card ms-light" aria-labelledby={titleId} aria-busy={active}>
      <div className="ms-card-head">
        <div>
          <h3 id={titleId}>{t('lightTitle')}</h3>
          <p>{t('lightHint')}</p>
        </div>
      </div>

      <div className="ms-field">
        <label htmlFor={modeId} className="ms-field-label">{t('mode')}</label>
        <select
          id={modeId}
          className="ms-select"
          value={mode}
          disabled={busy}
          onChange={(event) => chooseMode(Number(event.target.value))}
        >
          {MODE_OPTIONS.filter(([value]) => modes.includes(value)).map(([value, key]) => (
            <option key={value} value={value}>{t(key)}</option>
          ))}
        </select>
      </div>

      {mode !== 0 ? (
        <div className="ms-light-colors">
          <SwatchPicker t={t} label={t('color')} value={color1} onChange={chooseColor(setColor1)} disabled={busy} />
          {mode === 3 ? (
            <SwatchPicker t={t} label={t('color2')} value={color2} onChange={chooseColor(setColor2)} disabled={busy} />
          ) : null}
        </div>
      ) : null}

      {mode !== 0 ? (
        <div className="ms-field">
          <span id={`${titleId}-brightness`} className="ms-field-label">{t('brightness')}</span>
          <div className="ms-segmented" role="group" aria-labelledby={`${titleId}-brightness`}>
            {BRIGHTNESS_KEYS.map((key, value) => (
              <button
                key={key}
                type="button"
                aria-pressed={brightness === value}
                disabled={busy}
                onClick={() => chooseBrightness(value)}
              >
                {t(key)}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="ms-apply-row ms-apply-end">
        <button type="button" className="ms-btn ms-btn-primary" disabled={busy} onClick={() => void apply()}>
          {active ? t('applying') : t('applyLight')}
        </button>
      </div>
    </section>
  );
}

function RecentWrites({ entries, t }) {
  if (!entries || entries.length === 0) return null;
  return (
    <section className="ms-card ms-recent">
      <h3>{t('recentWrites')}</h3>
      <ul>
        {entries.slice().reverse().map((entry, index) => {
          const label = ACTION_KEYS[entry.action] ? t(ACTION_KEYS[entry.action]) : entry.action;
          const detail = describeWrite(entry, t);
          const time = new Date(entry.at);
          const stamp = Number.isNaN(time.getTime()) ? '' : time.toLocaleString([], {
            month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
          });
          return (
            <li key={`${entry.at}-${entry.action}-${index}`}>
              <span><strong>{label}</strong>{detail ? ` · ${detail}` : ''}</span>
              <time dateTime={entry.at}>{stamp}</time>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function MspeechSettings(props) {
  return <MspeechView {...props} standalone={false} />;
}

export function MspeechPanel(props) {
  return <MspeechView {...props} standalone />;
}

function MspeechView({ controller, locale, standalone = false }) {
  const t = useBoundT(locale);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const data = state.data;
  const devices = data?.devices ?? [];
  const [selectedKey, setSelectedKey] = useState(null);
  const [notice, setNotice] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (devices.length === 0) {
      if (selectedKey !== null) setSelectedKey(null);
      return;
    }
    if (selectedKey === null || !devices.some((device) => device.key === selectedKey)) {
      setSelectedKey(devices[0].key);
    }
  }, [devices, selectedKey]);

  const device = devices.find((candidate) => candidate.key === selectedKey) ?? devices[0] ?? null;

  useEffect(() => {
    setNotice(null);
  }, [device?.key]);

  useEffect(() => {
    if (notice === null) return undefined;
    const timer = setTimeout(() => setNotice(null), notice.kind === 'success' ? 5000 : 9000);
    return () => clearTimeout(timer);
  }, [notice]);

  const run = async (request, successKey) => {
    setNotice(null);
    const result = await controller.invoke(request);
    if (!mounted.current) return result;
    if (result.ok) setNotice({ kind: 'success', message: t(successKey) });
    else setNotice({
      kind: 'error',
      message: t('actionError') + (result.error === 'busy' ? t('busyError') : result.error),
    });
    return result;
  };

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setNotice(null);
    try {
      if (device) {
        const result = await controller.invoke({ action: 'refresh', key: device.key });
        if (!mounted.current) return;
        if (result.ok) setNotice({ kind: 'success', message: t('refreshSent') });
        else setNotice({
          kind: 'error',
          message: t('actionError') + (result.error === 'busy' ? t('busyError') : result.error),
        });
      } else {
        await controller.refresh();
      }
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  };

  let badgeLabel = t('serviceInactive');
  let badgeClass = 'ms-badge-idle';
  if (state.loading && !data) {
    badgeLabel = t('loading');
  } else if (data?.lifecycle === 'active') {
    badgeLabel = devices.length > 0 ? t('connectedCount', { count: devices.length }) : t('emptyBadge');
    badgeClass = devices.length > 0 ? 'ms-badge-ok' : 'ms-badge-warn';
  } else if (!data || data.lifecycle === 'failed') {
    badgeLabel = t('serviceFailed');
    badgeClass = 'ms-badge-error';
  } else if (data.lifecycle === 'closed') {
    badgeLabel = t('serviceClosed');
  }

  const recentWrites = (data?.recentWrites ?? []).filter((entry) => !device || entry.key === device.key);
  const busyAction = state.busy;
  const deviceLightModes = device ? lightModesFor(device) : null;

  return (
    <div className={`ms-root${standalone ? ' ms-root-panel' : ''}`}>
      <style>{styles}</style>

      <header className="ms-header">
        <div className="ms-brand">
          <span className="ms-brand-mark"><MspeechIcon size={24} /></span>
          <div>
            <h2>{t('title')}</h2>
            <p>{t('subtitle')}</p>
          </div>
        </div>
        <div className="ms-head-tools">
          <span className={`ms-badge ${badgeClass}`}>{badgeLabel}</span>
          <button
            type="button"
            className="ms-btn ms-btn-ghost"
            disabled={refreshing || busyAction !== null}
            onClick={() => void refresh()}
          >
            {refreshing ? t('refreshBusy') : t('refresh')}
          </button>
        </div>
      </header>

      {state.transportError ? (
        <div className="ms-banner ms-banner-error" role="alert">{t('transportError')}{state.transportError}</div>
      ) : null}
      {data?.error ? (
        <div className="ms-banner ms-banner-error" role="alert">{t('readError')}{data.error}</div>
      ) : null}
      <Notice notice={notice} />

      {state.loading && !data ? (
        <div className="ms-empty ms-loading" role="status">{t('loading')}</div>
      ) : null}

      {data && data.lifecycle !== 'active' ? (
        <div className="ms-empty">
          <strong>{badgeLabel}</strong>
        </div>
      ) : null}

      {data && data.lifecycle === 'active' && devices.length === 0 ? (
        <div className="ms-empty">
          <strong>{t('emptyTitle')}</strong>
          <p>{t('emptyHint')}</p>
        </div>
      ) : null}

      {data && data.lifecycle === 'active' && devices.length > 0 ? (
        <>
          {devices.length > 1 ? (
            <div className="ms-device-switch" role="group" aria-label={t('devicePicker')}>
              {devices.map((candidate) => (
                <button
                  key={candidate.key}
                  type="button"
                  className="ms-chip"
                  aria-pressed={candidate.key === device?.key}
                  onClick={() => setSelectedKey(candidate.key)}
                >
                  {modelTitle(candidate, t)}
                  {candidate.mac ? ` · ${candidate.mac.slice(-5)}` : ''}
                </button>
              ))}
            </div>
          ) : null}

          {device ? <DeviceSummary device={device} t={t} /> : null}

          {device ? (
            <div className="ms-grid">
              <NumberCard
                key={`dpi-${device.key}`}
                t={t}
                device={device}
                title={t('dpiTitle')}
                hint={t('dpiHint')}
                currentLabel={t('currentDpi')}
                current={device.dpi}
                presets={dpiPresetsFor(device)}
                action="set_dpi"
                successKey="dpiSent"
                inputLabel={t('customDpi')}
                onRun={run}
                busyAction={busyAction}
              />
              <NumberCard
                key={`polling-${device.key}`}
                t={t}
                device={device}
                title={t('pollingTitle')}
                hint={t('pollingHint')}
                currentLabel={t('currentPolling')}
                current={device.pollingRate}
                unit="Hz"
                presets={pollingPresetsFor(device)}
                action="set_polling_rate"
                successKey="pollingSent"
                inputLabel={t('pollingTitle')}
                onRun={run}
                busyAction={busyAction}
              />
            </div>
          ) : null}

          {device && deviceLightModes ? (
            <LightCard
              key={`light-${device.key}`}
              t={t}
              device={device}
              modes={deviceLightModes}
              onRun={run}
              busyAction={busyAction}
            />
          ) : null}
          {device && !deviceLightModes ? (
            <section className="ms-card ms-light">
              <h3>{t('lightTitle')}</h3>
              <p>{t('lightUnsupported')}</p>
            </section>
          ) : null}

          <RecentWrites entries={recentWrites} t={t} />

          <footer className="ms-footer">
            <span>
              {t('channel')} {data.channel ?? '—'} · {t('sdkVersion')} {data.sdkVersion ?? '—'}
            </span>
            <p>{t('readbackNote')}</p>
            <p>{t('toolHint')}</p>
          </footer>
        </>
      ) : null}
    </div>
  );
}
