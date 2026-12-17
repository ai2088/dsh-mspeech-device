import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import catalog from '../../lib/device-catalog.json';
import { NAMESPACE } from './i18n.js';
import { DeviceGlyph, MspeechIcon } from './icon.jsx';
import styles from './styles.css';

const MAX_U32 = 0xffffffff;
const MODELS = catalog.models;
const imageCache = new Map();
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

function useLocaleInfo(locale) {
  const snapshot = useSyncExternalStore(
    (listener) => locale.subscribe(listener),
    () => locale.getSnapshot(),
    () => locale.getSnapshot(),
  );
  const active = String(snapshot?.active ?? snapshot?.language ?? snapshot?.locale ?? 'en');
  return { t: locale.bind(NAMESPACE), language: /^zh/i.test(active) ? 'zh' : 'en' };
}

function pickLabel(label, language) {
  if (typeof label === 'string') return label;
  if (!label) return '';
  return label[language] || label.en || label.zh || '';
}

function validRgb(value) {
  return Array.isArray(value) && value.length === 3
    && value.every((part) => Number.isInteger(part) && part >= 0 && part <= 255);
}

function sameRgb(a, b) {
  return validRgb(a) && validRgb(b) && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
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

function macSuffix(device) {
  const mac = String(device?.mac ?? '').trim().replace(/-/g, ':').toLowerCase();
  const parts = mac.split(':').filter(Boolean);
  if (parts.length >= 2) return parts.slice(-2).join(':');
  if (parts.length === 1) return parts[0].slice(-4);
  return '';
}

function deviceTitle(device, entry, t, language) {
  const name = entry ? pickLabel(entry.name, language) : (device?.model ? `MSpeech ${device.model}` : t('unknown'));
  const suffix = macSuffix(device);
  return suffix ? `${name}(${suffix})` : name;
}

function batteryLabel(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value / 1000).toFixed(2)} V` : '—';
}

function currentDpiText(device, entry, language) {
  const value = device?.dpi;
  if (value === null || value === undefined) return '—';
  if (!entry?.dpi || entry.dpi.multiLevel) return String(value);
  const option = entry.dpi.options.find((candidate) => candidate.value === Number(value));
  return option ? pickLabel(option.label, language) : String(value);
}

function isSettableDevice(device) {
  const type = String(device?.deviceType ?? '').toLowerCase();
  if (type === 'dongle') return false;
  // During discovery a composite device can briefly appear without its
  // product number or device type. Hide that transient row until identified.
  return Boolean(device?.model) || type !== '';
}

function deviceHasControls(device) {
  const entry = device?.model && Object.hasOwn(MODELS, device.model) ? MODELS[device.model] : null;
  if (!entry) return false;
  const polling = entry.polling?.[device.connection]?.length > 0;
  return Boolean(entry.dpi || entry.light || polling);
}

/**
 * Fetches the official product photo through the Host image method (base64
 * data URL). Keeping images out of the JS bundle avoids shipping every model's
 * photo to every page; the in-memory cache survives view switches for the
 * current Client page only.
 */
function useDeviceImage(api, model) {
  const [loaded, setLoaded] = useState({ model: null, url: null });
  const cached = model ? imageCache.get(model) ?? null : null;

  useEffect(() => {
    if (!api || !model || imageCache.has(model)) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const result = await api.image(model);
        const value = result?.value;
        if (!cancelled && result?.ok && value?.ok && typeof value.image === 'string') {
          imageCache.set(model, value.image);
          setLoaded({ model, url: value.image });
        }
      } catch {
        // The placeholder stays visible if the image RPC fails.
      }
    })();
    return () => { cancelled = true; };
  }, [api, model]);

  if (!model) return null;
  if (cached) return cached;
  return loaded.model === model ? loaded.url : null;
}

function useActivateWhileVisible(controller, rootRef) {
  useEffect(() => {
    const node = rootRef.current;
    if (!node || !controller) return undefined;

    let intersecting = typeof IntersectionObserver === 'undefined' ? true : false;
    let active = false;
    let observer = null;
    const update = () => {
      const shown = intersecting && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
      if (shown === active) return;
      active = shown;
      if (shown) controller.activate();
      else controller.deactivate();
    };

    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        intersecting = entries.some((entry) => entry.isIntersecting);
        update();
      }, { threshold: 0 });
      observer.observe(node);
    } else {
      update();
    }
    document.addEventListener('visibilitychange', update);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', update);
      if (active) controller.deactivate();
    };
  }, [controller, rootRef]);
}

function Notice({ notice }) {
  if (!notice) return null;
  return (
    <div className={`ms-banner ms-banner-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
      {notice.message}
    </div>
  );
}

function DeviceHero({ device, entry, t, language, image }) {
  const title = deviceTitle(device, entry, t, language);
  const metrics = [
    [t('battery'), batteryLabel(device.batteryMillivolts)],
    [t('firmware'), device.firmwareVersion ?? '—'],
    [t('currentDpi'), currentDpiText(device, entry, language)],
    [t('currentPolling'), device.pollingRate == null ? '—' : `${device.pollingRate} Hz`],
  ];

  return (
    <section className="ms-card ms-hero">
      <div className="ms-photo-stage">
        {image
          ? <img className="ms-device-photo" src={image} alt={title} draggable="false" />
          : <span className="ms-photo-placeholder" aria-hidden="true"><DeviceGlyph /></span>}
      </div>
      <div className="ms-hero-info">
        <span className="ms-overline">{t('deviceDetail')}</span>
        <h3 className="ms-device-title">{title}</h3>
        <p className="ms-device-meta">
          {t('model')} {device.model ?? '—'} · {connectionLabel(device, t)}
          {device.mac ? ` · MAC ${device.mac}` : ''}
        </p>
        {device.lowBattery ? <span className="ms-warn-pill">{t('lowBattery')}</span> : null}
        <dl className="ms-stats">
          {metrics.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function DpiCard({ t, language, device, entry, onRun, busyAction }) {
  const dpi = entry.dpi;
  const options = dpi.options;
  const multiLevel = dpi.multiLevel === true;
  const current = device.dpi;
  const titleId = useId();
  const inputId = useId();
  const cardRef = useRef(null);
  const busy = busyAction !== null;
  const active = busyAction === 'set_dpi';
  const [selected, setSelected] = useState(() => options.find((option) => option.value === current)?.value ?? null);
  const [draft, setDraft] = useState(current == null ? '' : String(current));
  const [dirty, setDirty] = useState(false);
  const lastCurrent = useRef(current);

  useEffect(() => {
    if (Object.is(current, lastCurrent.current)) return;
    lastCurrent.current = current;
    if (multiLevel) {
      if (!dirty && current != null) setDraft(String(current));
    } else {
      const option = options.find((candidate) => candidate.value === Number(current));
      if (option) setSelected(option.value);
    }
  }, [current, dirty, multiLevel, options]);

  const parsed = Number(draft);
  const valid = draft.trim() !== '' && Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_U32;
  const choose = async (option) => {
    if (busy) return;
    if (multiLevel) {
      const previousDraft = draft;
      const previousDirty = dirty;
      setDraft(String(option.value));
      setDirty(false);
      const result = await onRun({ action: 'set_dpi', key: device.key, value: option.value }, 'dpiSent');
      if (!result?.ok) {
        setDraft(previousDraft);
        setDirty(previousDirty);
      }
    } else {
      const previous = selected;
      setSelected(option.value);
      const result = await onRun({ action: 'set_dpi', key: device.key, value: option.value }, 'dpiSent');
      if (!result?.ok) setSelected(previous);
    }
  };
  const submitDraft = async () => {
    if (busy || !valid) return;
    setDirty(false);
    const result = await onRun({ action: 'set_dpi', key: device.key, value: parsed }, 'dpiSent');
    if (!result?.ok) setDirty(true);
  };

  return (
    <section className="ms-card" aria-labelledby={titleId} aria-busy={active} ref={cardRef}>
      <div className="ms-card-head">
        <div>
          <div className="ms-card-title-row">
            <h3 id={titleId}>{t('dpiTitle')}</h3>
            <span className="ms-tag">{multiLevel ? t('customizable') : t('fixedLevels')}</span>
          </div>
          <p>{multiLevel ? t('dpiHint') : t('dpiFixedHint')}</p>
        </div>
        <div className="ms-reading">
          <span>{t('currentDpi')}</span>
          <strong>{currentDpiText(device, entry, language)}</strong>
        </div>
      </div>

      <div className="ms-presets" role="group" aria-label={t('dpiTitle')}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="ms-chip"
            aria-pressed={multiLevel ? (valid && parsed === option.value) : selected === option.value}
            disabled={busy}
            onClick={() => void choose(option)}
          >
            {pickLabel(option.label, language)}
          </button>
        ))}
      </div>

      {multiLevel ? (
        <>
          <div className="ms-apply-row">
            <label htmlFor={inputId}>{t('customDpi')}</label>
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
              onChange={(event) => {
                setDraft(event.target.value);
                setDirty(true);
              }}
              onBlur={(event) => {
                if (!dirty || busy) return;
                if (event.relatedTarget && cardRef.current?.contains(event.relatedTarget)) return;
                void submitDraft();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && dirty && !busy) {
                  event.preventDefault();
                  void submitDraft();
                }
              }}
            />
            <span className="ms-enter-hint">{t('dpiCustomHint')}</span>
          </div>
          {dirty && draft !== '' && !valid ? <p className="ms-error" role="alert">{t('invalidNumber')}</p> : null}
        </>
      ) : null}
    </section>
  );
}

function PollingCard({ t, language, device, entry, onRun, busyAction }) {
  const options = entry.polling?.[device.connection] ?? [];
  const titleId = useId();
  const busy = busyAction !== null;
  const active = busyAction === 'set_polling_rate';
  const current = device.pollingRate;
  const [selected, setSelected] = useState(() => options.find((option) => option.value === current)?.value ?? null);
  const lastCurrent = useRef(current);

  useEffect(() => {
    if (current === lastCurrent.current) return;
    lastCurrent.current = current;
    const option = options.find((candidate) => candidate.value === Number(current));
    if (option) setSelected(option.value);
  }, [current, options]);

  const choose = async (option) => {
    if (busy) return;
    const previous = selected;
    setSelected(option.value);
    const result = await onRun({ action: 'set_polling_rate', key: device.key, value: option.value }, 'pollingSent');
    if (!result?.ok) setSelected(previous);
  };

  return (
    <section className="ms-card" aria-labelledby={titleId} aria-busy={active}>
      <div className="ms-card-head">
        <div>
          <h3 id={titleId}>{t('pollingTitle')}</h3>
          <p>{t('pollingHint')}</p>
        </div>
        <div className="ms-reading">
          <span>{t('currentPolling')}</span>
          <strong>{current == null ? '—' : `${current} Hz`}</strong>
        </div>
      </div>
      <div className="ms-presets" role="group" aria-label={t('pollingTitle')}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="ms-chip"
            aria-pressed={selected === option.value}
            disabled={busy}
            onClick={() => void choose(option)}
          >
            {pickLabel(option.label, language)} Hz
          </button>
        ))}
      </div>
    </section>
  );
}

function SwatchPicker({ label, value, options, language, disabled, onChoose }) {
  const labelId = useId();
  return (
    <div className="ms-field">
      <span id={labelId} className="ms-field-label">{label}</span>
      <div className="ms-swatches" role="group" aria-labelledby={labelId}>
        {options.map((option, index) => {
          const text = pickLabel(option.label, language) || rgbCss(option.value);
          return (
            <button
              key={`${index}-${option.value.join(',')}`}
              type="button"
              className="ms-swatch"
              aria-label={text}
              aria-pressed={sameRgb(value, option.value)}
              disabled={disabled}
              title={text}
              onClick={() => onChoose(option.value.slice())}
            >
              <span style={{ backgroundColor: rgbCss(option.value) }} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function initialLightState(device, light) {
  const rawMode = Number(device.lightEffect);
  let mode = 0;
  if (rawMode === 0) mode = 0;
  else if (light.effects.some((effect) => effect.value === rawMode)) mode = rawMode;
  else mode = light.effects.find((effect) => effect.value === 1)?.value ?? light.effects[0]?.value ?? 0;

  const color1 = validRgb(device.lightColor)
    ? device.lightColor.slice()
    : (light.colors[0]?.value.slice() ?? [0, 255, 255]);
  const color2 = (light.colors.find((color) => !sameRgb(color.value, color1))?.value ?? light.colors[1]?.value ?? [255, 0, 0]).slice();

  let brightness;
  if (light.brightness.length > 0) {
    const sorted = [...light.brightness].sort((a, b) => a.value - b.value);
    const raw = Number(device.lightBrightness);
    if (Number.isFinite(raw) && raw > 0) {
      const fraction = Math.max(0, Math.min(1, raw / 255));
      brightness = sorted[Math.round(fraction * (sorted.length - 1))].value;
    } else {
      brightness = sorted.find((option) => option.value === 1)?.value ?? sorted[Math.floor((sorted.length - 1) / 2)].value;
    }
  }
  return { mode, color1, color2, brightness };
}

function LightCard({ t, language, device, entry, onRun, busyAction }) {
  const light = entry.light;
  const titleId = useId();
  const modeId = useId();
  const busy = busyAction !== null;
  const active = busyAction === 'set_light';
  const initial = initialLightState(device, light);
  const [mode, setMode] = useState(initial.mode);
  const [color1, setColor1] = useState(initial.color1);
  const [color2, setColor2] = useState(initial.color2);
  const [brightness, setBrightness] = useState(initial.brightness);
  const signature = `${device.lightEffect ?? ''}|${JSON.stringify(device.lightColor ?? null)}|${device.lightBrightness ?? ''}`;
  const lastSignature = useRef(signature);

  useEffect(() => {
    if (signature === lastSignature.current) return;
    lastSignature.current = signature;
    const next = initialLightState(device, light);
    setMode(next.mode);
    setColor1(next.color1);
    setColor2(next.color2);
    setBrightness(next.brightness);
  }, [signature, device, light]);

  const apply = async (patch) => {
    if (busy) return;
    const previous = { mode, color1, color2, brightness };
    const next = { ...previous, ...patch };
    setMode(next.mode);
    setColor1(next.color1);
    setColor2(next.color2);
    setBrightness(next.brightness);

    let colors;
    if (next.mode !== 0) colors = next.mode === 3 ? [next.color1, next.color2] : [next.color1];
    const request = { action: 'set_light', key: device.key, ledType: next.mode, colors };
    if (light.brightness.length > 0 && next.brightness !== undefined) request.brightness = next.brightness;
    const result = await onRun(request, 'lightSent');
    if (!result?.ok) {
      setMode(previous.mode);
      setColor1(previous.color1);
      setColor2(previous.color2);
      setBrightness(previous.brightness);
    }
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
          onChange={(event) => void apply({ mode: Number(event.target.value) })}
        >
          <option value={0}>{t('modeOff')}</option>
          {light.effects.map((effect) => (
            <option key={effect.value} value={effect.value}>{pickLabel(effect.label, language)}</option>
          ))}
        </select>
      </div>

      {mode !== 0 && light.colors.length > 0 ? (
        <div className="ms-light-colors">
          <SwatchPicker t={t} label={t('color')} value={color1} options={light.colors} language={language} disabled={busy} onChoose={(value) => void apply({ color1: value })} />
          {mode === 3 ? (
            <SwatchPicker t={t} label={t('color2')} value={color2} options={light.colors} language={language} disabled={busy} onChoose={(value) => void apply({ color2: value })} />
          ) : null}
        </div>
      ) : null}

      {mode !== 0 && light.brightness.length > 0 ? (
        <div className="ms-field">
          <span id={`${titleId}-brightness`} className="ms-field-label">{t('brightness')}</span>
          <div className="ms-segmented" role="group" aria-labelledby={`${titleId}-brightness`}>
            {[...light.brightness].sort((a, b) => a.value - b.value).map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={brightness === option.value}
                disabled={busy}
                onClick={() => void apply({ brightness: option.value })}
              >
                {pickLabel(option.label, language)}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function describeWrite(entry, deviceEntry, language, t) {
  if (entry.action === 'set_light') {
    const effect = entry.ledType === 0
      ? { label: { zh: t('modeOff'), en: t('modeOff') } }
      : deviceEntry?.light?.effects.find((option) => option.value === entry.ledType);
    const brightness = deviceEntry?.light?.brightness.find((option) => option.value === entry.brightness);
    return [effect ? pickLabel(effect.label, language) : `ledType ${entry.ledType}`,
      brightness ? pickLabel(brightness.label, language) : null].filter(Boolean).join(' · ');
  }
  if (entry.action === 'set_dpi' && deviceEntry?.dpi && deviceEntry.dpi.multiLevel === false) {
    const option = deviceEntry.dpi.options.find((candidate) => candidate.value === entry.value);
    return option ? pickLabel(option.label, language) : String(entry.value ?? '—');
  }
  if (entry.action === 'set_backlight' || entry.action === 'set_led_intensity') {
    return `${entry.index ?? '—'} → ${entry.value ?? '—'}`;
  }
  return entry.value === undefined ? '' : String(entry.value);
}

function RecentWrites({ entries, deviceEntry, language, t }) {
  if (!entries || entries.length === 0) return null;
  return (
    <section className="ms-card ms-recent">
      <h3>{t('recentWrites')}</h3>
      <ul>
        {entries.slice().reverse().map((entry, index) => {
          const label = ACTION_KEYS[entry.action] ? t(ACTION_KEYS[entry.action]) : entry.action;
          const detail = describeWrite(entry, deviceEntry, language, t);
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

function MspeechView({ controller, locale, api, standalone = false }) {
  const { t, language } = useLocaleInfo(locale);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const data = state.data;
  const allDevices = data?.devices ?? [];
  const devices = allDevices.filter(isSettableDevice);
  const [selectedKey, setSelectedKey] = useState(null);
  const [notice, setNotice] = useState(null);
  const rootRef = useRef(null);
  const mounted = useRef(true);
  const userPickedDevice = useRef(false);

  useActivateWhileVisible(controller, rootRef);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (devices.length === 0) {
      if (selectedKey !== null) setSelectedKey(null);
      userPickedDevice.current = false;
      return;
    }
    const selected = devices.find((candidate) => candidate.key === selectedKey) ?? null;
    if (selected === null) {
      // Prefer a device that actually has controls. After a reconnect the
      // ready list can briefly contain only the keyboard first; don't land the
      // user on a page that has nothing to adjust.
      const preferred = devices.find(deviceHasControls) ?? devices[0];
      setSelectedKey(preferred.key);
      return;
    }
    if (!userPickedDevice.current && !deviceHasControls(selected)) {
      const preferred = devices.find(deviceHasControls);
      if (preferred && preferred.key !== selected.key) setSelectedKey(preferred.key);
    }
  }, [devices, selectedKey]);

  const device = devices.find((candidate) => candidate.key === selectedKey) ?? devices[0] ?? null;
  const entry = device && device.model && Object.hasOwn(MODELS, device.model) ? MODELS[device.model] : null;
  const image = useDeviceImage(api, device?.model ?? null);

  useEffect(() => {
    setNotice(null);
  }, [device?.key]);

  useEffect(() => {
    if (notice === null) return undefined;
    const timer = setTimeout(() => setNotice(null), notice.kind === 'success' ? 3000 : 9000);
    return () => clearTimeout(timer);
  }, [notice]);

  const errorText = (error) => {
    if (error === 'busy') return t('busyError');
    if (error === 'inactive') return t('inactiveError');
    return error;
  };
  const run = async (request, successKey) => {
    setNotice(null);
    const result = await controller.invoke(request);
    if (!mounted.current) return result;
    if (result.ok) setNotice({ kind: 'success', message: t(successKey) });
    else setNotice({ kind: 'error', message: t('actionError') + errorText(result.error) });
    return result;
  };

  const refresh = async () => {
    if (state.busy !== null) return;
    if (device) await run({ action: 'refresh', key: device.key }, 'refreshSent');
    else await controller.refresh();
  };

  const busyAction = state.busy;
  const pollingOptions = device && entry?.polling ? entry.polling[device.connection] ?? [] : [];
  const hasControls = Boolean(entry?.dpi || entry?.light || pollingOptions.length > 0);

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

  const recentWrites = (data?.recentWrites ?? []).filter((item) => !device || item.key === device.key);

  return (
    <div ref={rootRef} className={`ms-root${standalone ? ' ms-root-panel' : ''}`}>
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
          {busyAction ? <span className="ms-saving" role="status">{t('applying')}</span> : null}
          <span className={`ms-badge ${badgeClass}`}>{badgeLabel}</span>
          <button
            type="button"
            className="ms-btn ms-btn-ghost"
            disabled={busyAction !== null}
            onClick={() => void refresh()}
          >
            {busyAction === 'refresh' ? t('refreshBusy') : t('refresh')}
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
          <div className="ms-instant-row">
            <span className="ms-instant-pill">{t('instantHint')}</span>
          </div>

          {devices.length > 1 ? (
            <div className="ms-device-switch" role="group" aria-label={t('devicePicker')}>
              {devices.map((candidate) => {
                const candidateEntry = Object.hasOwn(MODELS, candidate.model) ? MODELS[candidate.model] : null;
                return (
                  <button
                    key={candidate.key}
                    type="button"
                    className="ms-chip"
                    aria-pressed={candidate.key === device?.key}
                    onClick={() => {
                      userPickedDevice.current = true;
                      setSelectedKey(candidate.key);
                    }}
                  >
                    {deviceTitle(candidate, candidateEntry, t, language)}
                  </button>
                );
              })}
            </div>
          ) : null}

          {device ? <DeviceHero device={device} entry={entry} t={t} language={language} image={image} /> : null}

          {device && !entry ? (
            <section className="ms-card">
              <h3>{t('deviceDetail')}</h3>
              <p>{t('modelNotInCatalog')}</p>
            </section>
          ) : null}

          {device && entry ? (
            <div className="ms-grid">
              {entry.dpi ? (
                <DpiCard key={`dpi-${device.key}`} t={t} language={language} device={device} entry={entry} onRun={run} busyAction={busyAction} />
              ) : null}
              {entry.polling && pollingOptions.length > 0 ? (
                <PollingCard key={`polling-${device.key}`} t={t} language={language} device={device} entry={entry} onRun={run} busyAction={busyAction} />
              ) : null}
            </div>
          ) : null}

          {device && entry?.light ? (
            <LightCard key={`light-${device.key}`} t={t} language={language} device={device} entry={entry} onRun={run} busyAction={busyAction} />
          ) : null}

          {entry && !hasControls ? (
            <section className="ms-card">
              <h3>{t('deviceDetail')}</h3>
              <p>{t('noVisualControls')}</p>
            </section>
          ) : null}

          <RecentWrites entries={recentWrites} deviceEntry={entry} language={language} t={t} />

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
