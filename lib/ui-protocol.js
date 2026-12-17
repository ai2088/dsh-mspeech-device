import { z } from 'zod';

export const PACKAGE = '@local/dsh-mspeech-device';
export const UI_NAMESPACE = 'mspeechDevice';
export const UI_SERVICE = 'mspeechDeviceUi';

/** Actions the settings UI may send through the otherwise generic invoke endpoint. */
export const UI_ACTIONS = [
  'refresh',
  'request_work_mode',
  'set_dpi',
  'set_polling_rate',
  'set_sleep_time',
  'set_light',
  'set_backlight',
  'set_led_intensity',
];

const rgb = z.tuple([
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
]);

/**
 * One named request object is simpler than a dozen tiny descriptors and keeps
 * the write action set small. Lifecycle and read methods share the same
 * protocol module so Host registration and Client mounting cannot drift.
 */
export const UI_REQUEST = z.object({
  action: z.enum(UI_ACTIONS),
  key: z.string().trim().min(1).max(256),
  value: z.number().int().min(0).max(0xffffffff).optional(),
  index: z.number().int().min(0).max(255).optional(),
  ledType: z.number().int().min(0).max(5).optional(),
  colors: z.array(rgb).min(1).max(2).optional(),
  brightness: z.number().int().min(0).max(2).optional(),
  durationMs: z.number().int().min(0).max(0xffffffff).optional(),
}).strict();

/** Random id chosen by one mounted Client UI; it owns a Host-side device lease. */
export const UI_LEASE_ID = z.string().trim().min(1).max(128);

const codec = (name, schema) => ({
  mode: 'strict',
  typeSymbol: `${PACKAGE}#${name}`,
  create: () => schema,
});

const define = (method, params, result) => ({
  id: `${PACKAGE}#${UI_NAMESPACE}/${method}`,
  namespace: UI_NAMESPACE,
  service: UI_SERVICE,
  method,
  invocation: { kind: 'direct' },
  parameters: params.map(([name, schema]) => ({
    name,
    wire: name,
    source: 'json',
    codec: codec(`${method}/${name}`, schema),
  })),
  result: codec(`${method}/result`, result),
});

const descriptors = [
  define('enter', [['leaseId', UI_LEASE_ID]], z.any()),
  define('state', [['leaseId', UI_LEASE_ID]], z.any()),
  define('invoke', [['leaseId', UI_LEASE_ID], ['request', UI_REQUEST]], z.any()),
  define('leave', [['leaseId', UI_LEASE_ID]], z.any()),
  define('image', [['model', z.string().trim().min(1).max(64)]], z.any()),
];

/** Mounted by the Client entry through ctx.remote.$mount(). */
export const REMOTE = { package: PACKAGE, descriptors };

/** Registered on the Host so the gateway can dispatch the same descriptors. */
export const TYPERT = {
  package: PACKAGE,
  face: 'host',
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: descriptors,
};
