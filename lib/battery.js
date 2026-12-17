// Voltage (mV) -> charge percentage rules copied from MD-FastAPI
// api/v5/app/config/tools.py:get_battery_level and utils/constants.py.
// The HTTP endpoint rounds the result to one decimal; 120 means "charging"
// and is kept as the endpoint's virtual value rather than clamped to 100.

const AM60_MODELS = new Set(['1042']);
const DRY_CELL_MODELS = new Set([
  'M110', '1001', '1004', '1007', '1008', '1010', '1040', '1038', '1041',
  '1027', '1030', '1039',
]);
const KEYBOARD_MODELS = new Set(['3007', '3009']);
const MOUSE_MODELS = new Set(['1031', '1044']);

// 22-point measured discharge table for AM60, voltage descending.
export const AM60_BATTERY_LUT = Object.freeze([
  [4148, 100], [4069, 95], [4010, 90], [3957, 85], [3905, 80],
  [3858, 75], [3814, 70], [3768, 65], [3718, 60], [3681, 55],
  [3652, 50], [3622, 45], [3596, 40], [3582, 35], [3559, 30],
  [3538, 25], [3510, 20], [3469, 15], [3428, 10], [3353, 5],
  [3208, 2], [3007, 0],
]);

function roundOne(value) {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function am60BatteryLevel(voltage) {
  if (voltage >= 5000) return 120;
  if (voltage <= 0) return 0;
  if (voltage >= AM60_BATTERY_LUT[0][0]) return 100;
  if (voltage <= AM60_BATTERY_LUT[AM60_BATTERY_LUT.length - 1][0]) return 0;
  for (let index = 0; index < AM60_BATTERY_LUT.length - 1; index += 1) {
    const [highMv, highSoc] = AM60_BATTERY_LUT[index];
    const [lowMv, lowSoc] = AM60_BATTERY_LUT[index + 1];
    if (voltage > lowMv) {
      const soc = highSoc + ((lowSoc - highSoc) * (voltage - highMv)) / (lowMv - highMv);
      return Math.round(soc);
    }
  }
  return 0;
}

/**
 * Returns a charge percentage (0..100, or 120 for the charging convention), or
 * null for a missing/invalid voltage. Unknown models use the standard curve.
 */
export function getBatteryLevel(model, voltage) {
  if (voltage === null || voltage === undefined || voltage === '') return null;
  const value = Number(voltage);
  if (!Number.isFinite(value) || value < 0) return null;
  const pno = String(model ?? '');

  if (AM60_MODELS.has(pno)) return am60BatteryLevel(value);

  let level;
  if (DRY_CELL_MODELS.has(pno)) {
    if (value <= 875) level = 5;
    else if (value > 1350) level = 100;
    else level = ((value - 850) * 100) / (1350 - 850);
  } else if (KEYBOARD_MODELS.has(pno)) {
    if (value >= 5000) level = 120;
    else if (value >= 4200) level = 100;
    else if (value >= 3600) level = ((value - 3600) / (4200 - 3600)) * (100 - 47) + 47;
    else if (value >= 3400) level = ((value - 3400) / (3600 - 3400)) * (47 - 10) + 10;
    else if (value >= 2900) level = ((value - 2900) / (3400 - 2900)) * 10;
    else level = 0;
  } else if (MOUSE_MODELS.has(pno)) {
    if (value >= 5000) level = 120;
    else if (value >= 4100) level = 100;
    else if (value >= 4030) level = 90 + ((value - 4030) * 10) / (4100 - 4030);
    else if (value >= 4000) level = 70 + ((value - 4000) * 20) / (4030 - 4000);
    else if (value >= 3870) level = 56 + ((value - 3870) * 14) / (4000 - 3870);
    else if (value >= 3480) level = 8 + ((value - 3480) * 48) / (3870 - 3480);
    else if (value >= 3000) level = ((value - 3000) * 8) / (3480 - 3000);
    else level = 0;
  } else {
    if (value >= 5000) level = 120;
    else if (value >= 4100) level = 100;
    else if (value >= 3700) level = ((value - 3700) / (4100 - 3700)) * (100 - 80) + 80;
    else if (value >= 3400) level = ((value - 3400) / (3700 - 3400)) * (80 - 10) + 10;
    else if (value >= 2900) level = ((value - 2900) / (3400 - 2900)) * 10;
    else level = 0;
  }
  return roundOne(level);
}
