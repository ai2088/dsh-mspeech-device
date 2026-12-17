// MSpeech device bridge for DSH.
//
// The addon owns one mspeech_dm_* handle for the lifetime of a Host plugin
// activation.  It resolves the vendor library with dlopen/LoadLibraryExW,
// starts scanning/auto-connect, exposes only a small synchronous control API,
// and destroys the handle + unloads the library on close().
//
// Node-API entry points are resolved from the host process at runtime instead
// of linking node.lib.  This keeps the macOS universal binary and the Windows
// x64 binary self-contained and avoids the Electron node.exe import-library
// dance.  N-API is a stable ABI, so no V8 headers are used.

#define NAPI_VERSION 8
#include <node_api.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <deque>
#include <filesystem>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <dlfcn.h>
#include <stdlib.h>
#endif

namespace fs = std::filesystem;

namespace {

// ---------------------------------------------------------------------------
// Node-API function table (resolved from the host process)
// ---------------------------------------------------------------------------

struct NapiApi {
  decltype(&::napi_get_cb_info) get_cb_info = nullptr;
  decltype(&::napi_create_function) create_function = nullptr;
  decltype(&::napi_set_named_property) set_named_property = nullptr;
  decltype(&::napi_get_named_property) get_named_property = nullptr;
  decltype(&::napi_create_string_utf8) create_string_utf8 = nullptr;
  decltype(&::napi_get_value_string_utf8) get_value_string_utf8 = nullptr;
  decltype(&::napi_get_value_double) get_value_double = nullptr;
  decltype(&::napi_get_value_bool) get_value_bool = nullptr;
  decltype(&::napi_create_double) create_double = nullptr;
  decltype(&::napi_create_uint32) create_uint32 = nullptr;
  decltype(&::napi_create_int64) create_int64 = nullptr;
  decltype(&::napi_get_boolean) get_boolean = nullptr;
  decltype(&::napi_create_object) create_object = nullptr;
  decltype(&::napi_create_array) create_array = nullptr;
  decltype(&::napi_set_element) set_element = nullptr;
  decltype(&::napi_get_element) get_element = nullptr;
  decltype(&::napi_get_array_length) get_array_length = nullptr;
  decltype(&::napi_typeof) type_of = nullptr;
  decltype(&::napi_is_array) is_array = nullptr;
  decltype(&::napi_throw_error) throw_error = nullptr;
};

NapiApi ng;

void* lookupHostSymbol(const char* name) {
#ifdef _WIN32
  HMODULE host = GetModuleHandleW(nullptr);
  if (host == nullptr) return nullptr;
  return reinterpret_cast<void*>(GetProcAddress(host, name));
#else
  return dlsym(RTLD_DEFAULT, name);
#endif
}

void loadNapi() {
#define NAPI_LOAD(field)                                                        \
  do {                                                                          \
    void* p = lookupHostSymbol("napi_" #field);                                 \
    if (p == nullptr) {                                                         \
      throw std::runtime_error("missing Node-API symbol: napi_" #field);        \
    }                                                                           \
    ng.field = reinterpret_cast<decltype(ng.field)>(p);                         \
  } while (0)
  NAPI_LOAD(get_cb_info);
  NAPI_LOAD(create_function);
  NAPI_LOAD(set_named_property);
  NAPI_LOAD(get_named_property);
  NAPI_LOAD(create_string_utf8);
  NAPI_LOAD(get_value_string_utf8);
  NAPI_LOAD(get_value_double);
  NAPI_LOAD(get_value_bool);
  NAPI_LOAD(create_double);
  NAPI_LOAD(create_uint32);
  NAPI_LOAD(create_int64);
  NAPI_LOAD(get_boolean);
  NAPI_LOAD(create_object);
  NAPI_LOAD(create_array);
  NAPI_LOAD(set_element);
  NAPI_LOAD(get_element);
  NAPI_LOAD(get_array_length);
  {
    void* p = lookupHostSymbol("napi_typeof");
    if (p == nullptr) throw std::runtime_error("missing Node-API symbol: napi_typeof");
    ng.type_of = reinterpret_cast<decltype(ng.type_of)>(p);
  }
  NAPI_LOAD(is_array);
  NAPI_LOAD(throw_error);
#undef NAPI_LOAD
}

inline void napiOk(napi_status status, const char* what) {
  if (status != napi_ok) {
    throw std::runtime_error(std::string("Node-API call failed: ") + what);
  }
}

inline napi_value jString(napi_env env, const std::string& value) {
  napi_value out = nullptr;
  napiOk(ng.create_string_utf8(env, value.data(), value.size(), &out),
         "napi_create_string_utf8");
  return out;
}

inline napi_value jObject(napi_env env) {
  napi_value out = nullptr;
  napiOk(ng.create_object(env, &out), "napi_create_object");
  return out;
}

inline napi_value jArray(napi_env env) {
  napi_value out = nullptr;
  napiOk(ng.create_array(env, &out), "napi_create_array");
  return out;
}

inline napi_value jBool(napi_env env, bool value) {
  napi_value out = nullptr;
  napiOk(ng.get_boolean(env, value, &out), "napi_get_boolean");
  return out;
}

inline napi_value jU32(napi_env env, uint32_t value) {
  napi_value out = nullptr;
  napiOk(ng.create_uint32(env, value, &out), "napi_create_uint32");
  return out;
}

inline napi_value jNumber(napi_env env, double value) {
  napi_value out = nullptr;
  napiOk(ng.create_double(env, value, &out), "napi_create_double");
  return out;
}

inline void jSet(napi_env env, napi_value object, const char* key, napi_value value) {
  napiOk(ng.set_named_property(env, object, key, value), "napi_set_named_property");
}
inline void jSetString(napi_env env, napi_value object, const char* key,
                       const std::string& value) {
  jSet(env, object, key, jString(env, value));
}
inline void jSetBool(napi_env env, napi_value object, const char* key, bool value) {
  jSet(env, object, key, jBool(env, value));
}
inline void jSetU32(napi_env env, napi_value object, const char* key, uint32_t value) {
  jSet(env, object, key, jU32(env, value));
}
inline void jSetNumber(napi_env env, napi_value object, const char* key, double value) {
  jSet(env, object, key, jNumber(env, value));
}
inline void jPush(napi_env env, napi_value array, size_t index, napi_value value) {
  napiOk(ng.set_element(env, array, index, value), "napi_set_element");
}

napi_value jGet(napi_env env, napi_value object, const char* key) {
  napi_value out = nullptr;
  napiOk(ng.get_named_property(env, object, key, &out), "napi_get_named_property");
  return out;
}

bool jIsAbsent(napi_env env, napi_value value) {
  napi_valuetype type = napi_undefined;
  napiOk(ng.type_of(env, value, &type), "napi_typeof");
  return type == napi_undefined || type == napi_null;
}

std::string jToString(napi_env env, napi_value value) {
  size_t length = 0;
  napiOk(ng.get_value_string_utf8(env, value, nullptr, 0, &length),
         "napi_get_value_string_utf8(length)");
  std::vector<char> buffer(length + 1, '\0');
  size_t copied = 0;
  napiOk(ng.get_value_string_utf8(env, value, buffer.data(), buffer.size(), &copied),
         "napi_get_value_string_utf8");
  return std::string(buffer.data(), copied);
}

double jToNumber(napi_env env, napi_value value) {
  double out = 0;
  napiOk(ng.get_value_double(env, value, &out), "napi_get_value_double");
  return out;
}

bool jToBool(napi_env env, napi_value value) {
  bool out = false;
  napiOk(ng.get_value_bool(env, value, &out), "napi_get_value_bool");
  return out;
}

std::string jGetString(napi_env env, napi_value object, const char* key,
                       const std::string& fallback, bool required = false) {
  napi_value value = jGet(env, object, key);
  if (jIsAbsent(env, value)) {
    if (required) {
      throw std::invalid_argument(std::string("missing required option: ") + key);
    }
    return fallback;
  }
  napi_valuetype type = napi_undefined;
  napiOk(ng.type_of(env, value, &type), "napi_typeof");
  if (type != napi_string) {
    throw std::invalid_argument(std::string("option must be a string: ") + key);
  }
  return jToString(env, value);
}

bool jGetBool(napi_env env, napi_value object, const char* key, bool fallback) {
  napi_value value = jGet(env, object, key);
  if (jIsAbsent(env, value)) return fallback;
  napi_valuetype type = napi_undefined;
  napiOk(ng.type_of(env, value, &type), "napi_typeof");
  if (type != napi_boolean) {
    throw std::invalid_argument(std::string("option must be a boolean: ") + key);
  }
  return jToBool(env, value);
}

uint32_t numberToU32(double value, const char* what) {
  if (!std::isfinite(value) || std::floor(value) != value || value < 0.0 ||
      value > 4294967295.0) {
    throw std::invalid_argument(std::string("expected a uint32: ") + what);
  }
  return static_cast<uint32_t>(value);
}

uint32_t jGetU32(napi_env env, napi_value object, const char* key, uint32_t fallback,
                 bool required = false) {
  napi_value value = jGet(env, object, key);
  if (jIsAbsent(env, value)) {
    if (required) {
      throw std::invalid_argument(std::string("missing required option: ") + key);
    }
    return fallback;
  }
  napi_valuetype type = napi_undefined;
  napiOk(ng.type_of(env, value, &type), "napi_typeof");
  if (type != napi_number) {
    throw std::invalid_argument(std::string("option must be a number: ") + key);
  }
  return numberToU32(jToNumber(env, value), key);
}

std::vector<napi_value> callArgs(napi_env env, napi_callback_info info) {
  std::array<napi_value, 8> values{};
  size_t count = values.size();
  napiOk(ng.get_cb_info(env, info, &count, values.data(), nullptr, nullptr),
         "napi_get_cb_info");
  return std::vector<napi_value>(values.begin(), values.begin() + count);
}

napi_value requireObject(napi_env env, const std::vector<napi_value>& args, size_t index) {
  if (args.size() <= index || jIsAbsent(env, args[index])) {
    throw std::invalid_argument("expected an options object");
  }
  napi_valuetype type = napi_undefined;
  napiOk(ng.type_of(env, args[index], &type), "napi_typeof");
  if (type != napi_object) {
    throw std::invalid_argument("expected an options object");
  }
  return args[index];
}

std::string requireString(napi_env env, const std::vector<napi_value>& args, size_t index,
                          const char* what) {
  if (args.size() <= index || jIsAbsent(env, args[index])) {
    throw std::invalid_argument(std::string("missing argument: ") + what);
  }
  napi_valuetype type = napi_undefined;
  napiOk(ng.type_of(env, args[index], &type), "napi_typeof");
  if (type != napi_string) {
    throw std::invalid_argument(std::string("expected a string: ") + what);
  }
  return jToString(env, args[index]);
}

uint32_t requireU32(napi_env env, const std::vector<napi_value>& args, size_t index,
                    const char* what) {
  if (args.size() <= index || jIsAbsent(env, args[index])) {
    throw std::invalid_argument(std::string("missing argument: ") + what);
  }
  napi_valuetype type = napi_undefined;
  napiOk(ng.type_of(env, args[index], &type), "napi_typeof");
  if (type != napi_number) {
    throw std::invalid_argument(std::string("expected a number: ") + what);
  }
  return numberToU32(jToNumber(env, args[index]), what);
}

double nowMs() {
  using namespace std::chrono;
  const auto now = system_clock::now().time_since_epoch();
  return static_cast<double>(duration_cast<milliseconds>(now).count());
}

// ---------------------------------------------------------------------------
// Vendor C ABI
// ---------------------------------------------------------------------------

using DmHandle = void;
using DmCallback = void (*)(int32_t, const uint8_t*, int32_t, const char*, uint32_t, void*);
using AbiVersionFn = int32_t (*)();
using BuildInfoFn = int32_t (*)(char*, uint32_t);
using LastErrorFn = int32_t (*)(char*, uint32_t);
using CreateFn = int32_t (*)(const struct DmConfig*, DmCallback, void*, DmHandle**);
using HandleFn = int32_t (*)(DmHandle*);
using DeviceCountFn = int32_t (*)(DmHandle*);
using ListJsonFn = int32_t (*)(DmHandle*, char*, int32_t);
using KeyFn = int32_t (*)(DmHandle*, const char*);
using GetJsonFn = int32_t (*)(DmHandle*, const char*, char*, int32_t);
using SetU32Fn = int32_t (*)(DmHandle*, const char*, uint32_t);
using SetU8PairFn = int32_t (*)(DmHandle*, const char*, uint8_t, uint8_t);
using SetLedRgbFn = int32_t (*)(DmHandle*, const char*, uint8_t, uint32_t, const uint8_t*, uint32_t);

struct DmConfig {
  const char* device_names;
  int32_t paired_only;
  int32_t enable_usb;
  int32_t enable_ble;
  uint32_t usb_scan_interval_ms;
  uint32_t flags;
};

struct VendorApi {
  AbiVersionFn abi_version = nullptr;
  BuildInfoFn build_info = nullptr;
  LastErrorFn last_error = nullptr;
  CreateFn create = nullptr;
  HandleFn start = nullptr;
  HandleFn stop = nullptr;
  HandleFn destroy = nullptr;
  DeviceCountFn device_count = nullptr;
  ListJsonFn list_devices_json = nullptr;
  GetJsonFn get_device_info_json = nullptr;
  KeyFn refresh_device_info = nullptr;
  KeyFn request_work_mode = nullptr;
  KeyFn connect = nullptr;
  KeyFn disconnect = nullptr;
  SetU32Fn set_dpi = nullptr;
  SetU32Fn set_polling_rate = nullptr;
  SetU32Fn set_sleep_time = nullptr;
  SetU32Fn set_wheel_mode = nullptr;
  SetU32Fn set_flip_page = nullptr;
  SetU32Fn set_laser_mode = nullptr;
  SetU32Fn set_touchpad_sensitivity = nullptr;
  SetU8PairFn set_led_intensity = nullptr;
  SetU8PairFn set_rgb_backlight_param = nullptr;
  SetLedRgbFn set_led_rgb = nullptr;
};

VendorApi g_api;

void* lookupVendorSymbol(void* library, const char* name) {
#ifdef _WIN32
  return reinterpret_cast<void*>(
      GetProcAddress(static_cast<HMODULE>(library), name));
#else
  return dlsym(library, name);
#endif
}

template <typename T>
bool loadVendorFn(void* library, const char* name, T& field,
                  std::vector<std::string>& missing) {
  void* symbol = lookupVendorSymbol(library, name);
  if (symbol == nullptr) {
    missing.emplace_back(name);
    return false;
  }
  field = reinterpret_cast<T>(symbol);
  return true;
}

bool loadVendorApi(void* library, VendorApi& api, std::string& detail) {
  std::vector<std::string> missing;
#define LOAD_FIELD(field, name) \
  loadVendorFn(library, name, api.field, missing)
  LOAD_FIELD(abi_version, "mspeech_dm_abi_version") &&
      LOAD_FIELD(build_info, "mspeech_dm_build_info_json") &&
      LOAD_FIELD(last_error, "mspeech_dm_last_error") &&
      LOAD_FIELD(create, "mspeech_dm_create") &&
      LOAD_FIELD(start, "mspeech_dm_start") &&
      LOAD_FIELD(stop, "mspeech_dm_stop") &&
      LOAD_FIELD(destroy, "mspeech_dm_destroy") &&
      LOAD_FIELD(device_count, "mspeech_dm_device_count") &&
      LOAD_FIELD(list_devices_json, "mspeech_dm_list_devices_json") &&
      LOAD_FIELD(get_device_info_json, "mspeech_dm_get_device_info_json") &&
      LOAD_FIELD(refresh_device_info, "mspeech_dm_refresh_device_info") &&
      LOAD_FIELD(request_work_mode, "mspeech_dm_request_work_mode") &&
      LOAD_FIELD(connect, "mspeech_dm_connect") &&
      LOAD_FIELD(disconnect, "mspeech_dm_disconnect") &&
      LOAD_FIELD(set_dpi, "mspeech_dm_set_dpi") &&
      LOAD_FIELD(set_polling_rate, "mspeech_dm_set_polling_rate") &&
      LOAD_FIELD(set_sleep_time, "mspeech_dm_set_sleep_time") &&
      LOAD_FIELD(set_wheel_mode, "mspeech_dm_set_wheel_mode") &&
      LOAD_FIELD(set_flip_page, "mspeech_dm_set_flip_page") &&
      LOAD_FIELD(set_laser_mode, "mspeech_dm_set_laser_mode") &&
      LOAD_FIELD(set_touchpad_sensitivity, "mspeech_dm_set_touchpad_sensitivity") &&
      LOAD_FIELD(set_led_intensity, "mspeech_dm_set_led_intensity") &&
      LOAD_FIELD(set_rgb_backlight_param, "mspeech_dm_set_rgb_backlight_param") &&
      LOAD_FIELD(set_led_rgb, "mspeech_dm_set_led_rgb");
  if (!missing.empty()) {
    detail = "vendor library is missing symbols: ";
    for (size_t i = 0; i < missing.size(); ++i) {
      if (i != 0) detail += ", ";
      detail += missing[i];
    }
    return false;
  }
#undef LOAD_FIELD
  return true;
}

const char* sdkErrorName(int code) {
  switch (code) {
    case -1: return "MSPEECH_ERR_DEVICE_NOT_FOUND";
    case -2: return "MSPEECH_ERR_CONNECTION_FAILED";
    case -3: return "MSPEECH_ERR_DISCONNECTED";
    case -4: return "MSPEECH_ERR_GATT";
    case -7: return "MSPEECH_ERR_WRITE_FAILED";
    case -11: return "MSPEECH_ERR_PLATFORM";
    case -12: return "MSPEECH_ERR_TIMEOUT";
    case -13: return "MSPEECH_ERR_INVALID_PARAMETER";
    case -14: return "MSPEECH_ERR_ALREADY_SCANNING";
    case -15: return "MSPEECH_ERR_NOT_SCANNING";
    case -16: return "MSPEECH_ERR_NOT_INITIALIZED";
    case -17: return "MSPEECH_ERR_STRING_ERROR";
    case -20: return "MSPEECH_ERR_INVALID_HANDLE";
    case -21: return "MSPEECH_ERR_NOT_STARTED";
    case -22: return "MSPEECH_ERR_DEVICE_KEY_NOT_FOUND";
    case -23: return "MSPEECH_ERR_ALREADY_INITIALIZED";
    case -25: return "MSPEECH_ERR_BUFFER_TOO_SMALL";
    case -26: return "MSPEECH_ERR_UNSUPPORTED";
    case -27: return "MSPEECH_ERR_NOT_CONNECTED";
    case -28: return "MSPEECH_ERR_BUSY";
    case -99: return "MSPEECH_ERR_UNKNOWN";
    default: return "MSPEECH_ERROR";
  }
}

// ---------------------------------------------------------------------------
// State and callback
// ---------------------------------------------------------------------------

struct EventRecord {
  uint64_t seq = 0;
  int32_t code = 0;
  int32_t data_size = 0;
  uint32_t command_id = 0;
  bool has_number = false;
  int64_t number = 0;
  double at_ms = 0;
  std::string key;
};

struct SavedEnv {
  std::string name;
  bool existed = false;
  std::string value;
};

struct CloseOutcome {
  bool ok = true;
  bool already_closed = false;
  int32_t stop_code = 0;
  int32_t destroy_code = 0;
  bool unloaded = false;
  bool fully_unloaded = false;
  bool still_loaded = false;
  bool handle_released = true;
  std::string error;
  double at_ms = 0;
};

struct State {
  std::mutex lifecycle_mu;
  DmHandle* handle = nullptr;
  bool started = false;
  void* library = nullptr;
  std::string sdk_root;
  std::string library_path;
  std::string channel;
  int32_t abi_version = 0;
  std::string build_info;
  std::vector<SavedEnv> saved_env;
  std::string last_open_error;
  bool last_close_valid = false;
  CloseOutcome last_close;

  std::mutex event_mu;
  std::deque<EventRecord> events;
  uint64_t event_count = 0;
  double last_event_at = 0.0;
};

State g_state;

extern "C" void onDmEvent(int32_t code, const uint8_t* data, int32_t size, const char* key,
                          uint32_t command_id, void* user) {
  auto* state = static_cast<State*>(user);
  if (state == nullptr) return;
  EventRecord record;
  record.code = code;
  record.data_size = size;
  record.command_id = command_id;
  record.key = key != nullptr ? std::string(key) : std::string();
  record.at_ms = nowMs();
  if (data != nullptr && size == 8) {
    uint64_t raw = 0;
    for (int i = 0; i < 8; ++i) raw |= static_cast<uint64_t>(data[i]) << (8 * i);
    record.number = static_cast<int64_t>(raw);
    record.has_number = true;
  }
  std::lock_guard<std::mutex> lock(state->event_mu);
  record.seq = ++state->event_count;
  if (state->events.size() >= 64) state->events.pop_front();
  state->events.push_back(std::move(record));
  state->last_event_at = nowMs();
}

// ---------------------------------------------------------------------------
// Environment helpers
// ---------------------------------------------------------------------------

#ifdef _WIN32
std::wstring toWide(const std::string& value) {
  if (value.empty()) return std::wstring();
  int length = MultiByteToWideChar(CP_UTF8, 0, value.data(), static_cast<int>(value.size()),
                                   nullptr, 0);
  if (length <= 0) return std::wstring();
  std::wstring out(static_cast<size_t>(length), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, value.data(), static_cast<int>(value.size()),
                      out.data(), length);
  return out;
}

std::string fromWide(const std::wstring& value) {
  if (value.empty()) return std::string();
  int length = WideCharToMultiByte(CP_UTF8, 0, value.data(), static_cast<int>(value.size()),
                                   nullptr, 0, nullptr, nullptr);
  if (length <= 0) return std::string();
  std::string out(static_cast<size_t>(length), '\0');
  WideCharToMultiByte(CP_UTF8, 0, value.data(), static_cast<int>(value.size()),
                      out.data(), length, nullptr, nullptr);
  return out;
}
#endif

bool readEnv(const std::string& name, std::string& out) {
#ifdef _WIN32
  const std::wstring wname = toWide(name);
  DWORD needed = GetEnvironmentVariableW(wname.c_str(), nullptr, 0);
  if (needed == 0) return false;
  std::wstring buffer(static_cast<size_t>(needed), L'\0');
  DWORD copied = GetEnvironmentVariableW(wname.c_str(), buffer.data(), needed);
  if (copied == 0) return false;
  buffer.resize(static_cast<size_t>(copied));
  out = fromWide(buffer);
  return true;
#else
  const char* value = getenv(name.c_str());
  if (value == nullptr) return false;
  out = value;
  return true;
#endif
}

bool setEnv(const std::string& name, const std::string& value, std::string& error) {
#ifdef _WIN32
  if (SetEnvironmentVariableW(toWide(name).c_str(), toWide(value).c_str()) == 0) {
    error = "SetEnvironmentVariableW failed for " + name;
    return false;
  }
  return true;
#else
  if (setenv(name.c_str(), value.c_str(), 1) != 0) {
    error = "setenv failed for " + name;
    return false;
  }
  return true;
#endif
}

bool unsetEnv(const std::string& name, std::string& error) {
#ifdef _WIN32
  if (SetEnvironmentVariableW(toWide(name).c_str(), nullptr) == 0) {
    error = "SetEnvironmentVariableW(unset) failed for " + name;
    return false;
  }
  return true;
#else
  if (unsetenv(name.c_str()) != 0) {
    error = "unsetenv failed for " + name;
    return false;
  }
  return true;
#endif
}

void rememberEnv(const std::string& name) {
  for (const auto& saved : g_state.saved_env) {
    if (saved.name == name) return;
  }
  SavedEnv saved;
  saved.name = name;
  saved.existed = readEnv(name, saved.value);
  g_state.saved_env.push_back(std::move(saved));
}

bool setTrackedEnv(const std::string& name, const std::string& value, std::string& error) {
  rememberEnv(name);
  return setEnv(name, value, error);
}

void restoreTrackedEnv() {
  std::string ignored;
  for (auto it = g_state.saved_env.rbegin(); it != g_state.saved_env.rend(); ++it) {
    if (it->existed) {
      setEnv(it->name, it->value, ignored);
    } else {
      unsetEnv(it->name, ignored);
    }
  }
  g_state.saved_env.clear();
}

// ---------------------------------------------------------------------------
// Platform loader helpers
// ---------------------------------------------------------------------------

const char* platformSubdir() {
#if defined(_WIN32)
#if defined(_M_ARM64)
  return "windows_arm64";
#elif defined(_M_IX86)
  return "windows_x86";
#else
  return "windows_x64";
#endif
#elif defined(__APPLE__)
#if defined(__aarch64__)
  return "macos_arm64";
#else
  return "macos_x64";
#endif
#else
  return "linux_x64";
#endif
}

const char* legacySubdir() {
#if defined(_WIN32)
  return "windows";
#elif defined(__APPLE__)
  return "macos";
#else
  return "linux";
#endif
}

const char* vendorLibraryName() {
#if defined(_WIN32)
  return "mspeech_device.dll";
#elif defined(__APPLE__)
  return "libmspeech_device.dylib";
#else
  return "libmspeech_device.so";
#endif
}

std::string platformError() {
#ifdef _WIN32
  DWORD error = GetLastError();
  return "error " + std::to_string(static_cast<unsigned long>(error));
#else
  const char* error = dlerror();
  return error != nullptr ? std::string(error) : std::string("unknown loader error");
#endif
}

void* loadVendorLibrary(const fs::path& path, std::string& detail) {
#ifdef _WIN32
  HMODULE module = LoadLibraryExW(path.wstring().c_str(), nullptr,
                                  LOAD_WITH_ALTERED_SEARCH_PATH);
  if (module == nullptr) {
    detail = "LoadLibraryExW failed for " + path.u8string() + " (" + platformError() + ")";
    return nullptr;
  }
  return module;
#else
  dlerror();
  void* library = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
  if (library == nullptr) {
    detail = "dlopen failed for " + path.string() + " (" + platformError() + ")";
    return nullptr;
  }
  return library;
#endif
}

bool unloadVendorLibrary(void* library, std::string& detail) {
#ifdef _WIN32
  if (FreeLibrary(static_cast<HMODULE>(library)) == 0) {
    detail = "FreeLibrary failed (" + platformError() + ")";
    return false;
  }
  return true;
#else
  dlerror();
  if (dlclose(library) != 0) {
    detail = "dlclose failed (" + platformError() + ")";
    return false;
  }
  return true;
#endif
}

bool isLibraryMapped(const std::string& path) {
  if (path.empty()) return false;
#ifdef _WIN32
  HMODULE module = nullptr;
  return GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                            toWide(path).c_str(), &module) != 0 &&
         module != nullptr;
#else
  void* handle = dlopen(path.c_str(), RTLD_LAZY | RTLD_NOLOAD);
  if (handle == nullptr) return false;
  dlclose(handle);
  return true;
#endif
}

// ---------------------------------------------------------------------------
// Result builders
// ---------------------------------------------------------------------------

napi_value failure(napi_env env, const char* code, const std::string& message,
                   int sdk_code = 0) {
  napi_value result = jObject(env);
  jSetBool(env, result, "ok", false);
  napi_value error = jObject(env);
  jSetString(env, error, "code", code);
  jSetString(env, error, "message", message);
  if (sdk_code != 0) {
    jSetNumber(env, error, "sdkCode", static_cast<double>(sdk_code));
    jSetString(env, error, "sdkName", sdkErrorName(sdk_code));
  }
  jSet(env, result, "error", error);
  return result;
}

std::string readLastError() {
  if (g_api.last_error == nullptr) return std::string();
  char buffer[2048];
  std::memset(buffer, 0, sizeof(buffer));
  int written = g_api.last_error(buffer, static_cast<uint32_t>(sizeof(buffer)));
  if (written < 0) return std::string();
  buffer[sizeof(buffer) - 1] = '\0';
  std::string out(buffer);
  return out;
}

napi_value sdkFailure(napi_env env, int sdk_code) {
  std::string message = readLastError();
  if (message.empty()) message = sdkErrorName(sdk_code);
  return failure(env, "SDK_ERROR", message, sdk_code);
}

napi_value success(napi_env env) {
  napi_value result = jObject(env);
  jSetBool(env, result, "ok", true);
  return result;
}

void addCloseFields(napi_env env, napi_value object, const CloseOutcome& outcome) {
  jSetBool(env, object, "ok", outcome.ok);
  jSetBool(env, object, "alreadyClosed", outcome.already_closed);
  jSetNumber(env, object, "stopCode", outcome.stop_code);
  jSetNumber(env, object, "destroyCode", outcome.destroy_code);
  jSetBool(env, object, "unloaded", outcome.unloaded);
  jSetBool(env, object, "fullyUnloaded", outcome.fully_unloaded);
  jSetBool(env, object, "stillLoaded", outcome.still_loaded);
  jSetBool(env, object, "handleReleased", outcome.handle_released);
  if (!outcome.error.empty()) jSetString(env, object, "error", outcome.error);
  jSetNumber(env, object, "at", outcome.at_ms);
}

// ---------------------------------------------------------------------------
// Device calls
// ---------------------------------------------------------------------------

napi_value ensureHandle(napi_env env) {
  if (g_state.handle == nullptr) {
    return failure(env, "NOT_OPEN",
                   "the MSpeech device manager is not open; the plugin is inactive or failed to start");
  }
  return nullptr;
}

bool validKey(const std::string& key) {
  return !key.empty() && key.find('\0') == std::string::npos;
}

napi_value callKeyFn(napi_env env, KeyFn fn, const std::string& key) {
  if (napi_value error = ensureHandle(env)) return error;
  if (!validKey(key)) return failure(env, "BAD_ARGUMENT", "device key must be a non-empty string");
  int code = fn(g_state.handle, key.c_str());
  if (code == 0) {
    napi_value result = success(env);
    jSetNumber(env, result, "code", 0);
    return result;
  }
  return sdkFailure(env, code);
}

napi_value callU32Fn(napi_env env, SetU32Fn fn, const std::string& key, uint32_t value) {
  if (napi_value error = ensureHandle(env)) return error;
  if (!validKey(key)) return failure(env, "BAD_ARGUMENT", "device key must be a non-empty string");
  int code = fn(g_state.handle, key.c_str(), value);
  if (code == 0) {
    napi_value result = success(env);
    jSetNumber(env, result, "code", 0);
    jSetU32(env, result, "value", value);
    return result;
  }
  return sdkFailure(env, code);
}

napi_value callU8PairFn(napi_env env, SetU8PairFn fn, const std::string& key, uint8_t index,
                        uint8_t value) {
  if (napi_value error = ensureHandle(env)) return error;
  if (!validKey(key)) return failure(env, "BAD_ARGUMENT", "device key must be a non-empty string");
  int code = fn(g_state.handle, key.c_str(), index, value);
  if (code == 0) {
    napi_value result = success(env);
    jSetNumber(env, result, "code", 0);
    jSetU32(env, result, "index", index);
    jSetU32(env, result, "value", value);
    return result;
  }
  return sdkFailure(env, code);
}

int listDevicesRaw(std::string& raw) {
  const int kInitial = 8192;
  const int kMaximum = 4 * 1024 * 1024;
  std::vector<char> buffer(kInitial);
  for (;;) {
    std::fill(buffer.begin(), buffer.end(), '\0');
    int code = g_api.list_devices_json(g_state.handle, buffer.data(),
                                       static_cast<int32_t>(buffer.size()));
    if (code == -25) {
      if (static_cast<int>(buffer.size()) >= kMaximum) return code;
      buffer.assign(std::min(static_cast<int>(buffer.size()) * 4, kMaximum), '\0');
      continue;
    }
    if (code != 0) return code;
    raw.assign(buffer.data());
    return 0;
  }
}

int getDeviceRaw(const std::string& key, std::string& raw) {
  const int kInitial = 8192;
  const int kMaximum = 4 * 1024 * 1024;
  std::vector<char> buffer(kInitial);
  for (;;) {
    std::fill(buffer.begin(), buffer.end(), '\0');
    int code = g_api.get_device_info_json(g_state.handle, key.c_str(), buffer.data(),
                                          static_cast<int32_t>(buffer.size()));
    if (code == -25) {
      if (static_cast<int>(buffer.size()) >= kMaximum) return code;
      buffer.assign(std::min(static_cast<int>(buffer.size()) * 4, kMaximum), '\0');
      continue;
    }
    if (code != 0) return code;
    raw.assign(buffer.data());
    return 0;
  }
}

int readBuildInfo(std::string& raw) {
  const int kInitial = 4096;
  const int kMaximum = 256 * 1024;
  std::vector<char> buffer(kInitial);
  for (;;) {
    std::fill(buffer.begin(), buffer.end(), '\0');
    int code = g_api.build_info(buffer.data(), static_cast<uint32_t>(buffer.size()));
    if (code == -25) {
      if (static_cast<int>(buffer.size()) >= kMaximum) return code;
      buffer.assign(std::min(static_cast<int>(buffer.size()) * 4, kMaximum), '\0');
      continue;
    }
    if (code != 0) return code;
    raw.assign(buffer.data());
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Close / cleanup
// ---------------------------------------------------------------------------

CloseOutcome closeResources(bool record) {
  CloseOutcome outcome;
  outcome.at_ms = nowMs();
  if (g_state.handle == nullptr && g_state.library == nullptr) {
    restoreTrackedEnv();
    outcome.already_closed = true;
    outcome.unloaded = true;
    outcome.still_loaded = isLibraryMapped(g_state.library_path);
    outcome.ok = true;
    outcome.fully_unloaded = !outcome.still_loaded;
    if (record) {
      g_state.last_close = outcome;
      g_state.last_close_valid = true;
    }
    return outcome;
  }

  outcome.handle_released = g_state.handle == nullptr;
  if (g_state.handle != nullptr) {
    if (g_state.started) {
      outcome.stop_code = g_api.stop(g_state.handle);
    }
    outcome.destroy_code = g_api.destroy(g_state.handle);
    if (outcome.destroy_code == 0) {
      g_state.handle = nullptr;
      outcome.handle_released = true;
    } else {
      outcome.handle_released = false;
      outcome.error = "mspeech_dm_destroy returned " + std::to_string(outcome.destroy_code);
    }
    g_state.started = false;
  }

  if (g_state.handle == nullptr && g_state.library != nullptr) {
    std::string unload_error;
    bool unloaded = unloadVendorLibrary(g_state.library, unload_error);
    outcome.unloaded = unloaded;
    if (unloaded) {
      g_state.library = nullptr;
      g_api = VendorApi{};
    } else {
      outcome.error += (outcome.error.empty() ? "" : "; ") + unload_error;
    }
    outcome.still_loaded = isLibraryMapped(g_state.library_path);
  }

  if (g_state.handle == nullptr && g_state.library == nullptr) {
    restoreTrackedEnv();
  } else {
    outcome.still_loaded = g_state.library != nullptr;
  }

  outcome.ok = outcome.handle_released && (g_state.library == nullptr) && outcome.unloaded;
  outcome.fully_unloaded = outcome.ok && !outcome.still_loaded;
  if (record) {
    g_state.last_close = outcome;
    g_state.last_close_valid = true;
  }
  return outcome;
}

void failOpenCleanup() {
  closeResources(false);
  // closeResources only restores saved env when no handle remains.  A failed
  // create has no handle, so the scope is clean for the next attempt.
}

// ---------------------------------------------------------------------------
// N-API operations
// ---------------------------------------------------------------------------

napi_value openImpl(napi_env env, napi_callback_info info) {
  const auto args = callArgs(env, info);
  napi_value options = requireObject(env, args, 0);
  std::string sdk_root = jGetString(env, options, "sdkRoot", "", true);
  const std::string channel = jGetString(env, options, "channel", "");
  const std::string device_names = jGetString(env, options, "deviceNames", "");
  const bool paired_only = jGetBool(env, options, "pairedOnly", false);
  const bool enable_usb = jGetBool(env, options, "enableUsb", true);
  const bool enable_ble = jGetBool(env, options, "enableBle", true);
  const bool auto_connect = jGetBool(env, options, "autoConnect", true);
  const uint32_t scan_interval_ms = jGetU32(env, options, "usbScanIntervalMs", 0);

  if (g_state.handle != nullptr || g_state.library != nullptr) {
    return failure(env, "ALREADY_OPEN",
                   "this MSpeech device bridge already owns an open handle");
  }
  if (sdk_root.empty()) return failure(env, "BAD_ARGUMENT", "sdkRoot must not be empty");

  fs::path root_path = fs::u8path(sdk_root);
  fs::path library_path = root_path / platformSubdir() / vendorLibraryName();
  if (!fs::is_regular_file(library_path)) {
    fs::path legacy = root_path / legacySubdir() / vendorLibraryName();
    if (fs::is_regular_file(legacy)) {
      library_path = legacy;
    } else {
      return failure(env, "LOAD_FAILED",
                     "MSpeech device library not found at " + library_path.string() +
                         " (platform subdir " + platformSubdir() + ")");
    }
  }

  g_state.last_open_error.clear();
  g_state.sdk_root = root_path.u8string();
  g_state.library_path = library_path.u8string();
  g_state.channel = channel;
  g_state.abi_version = 0;
  g_state.build_info.clear();

  std::string env_error;
  if (!setTrackedEnv("MSPEECH_SDK_DIR", root_path.u8string(), env_error) ||
      (!channel.empty() &&
       !setTrackedEnv("MSPEECH_CHANNEL", channel, env_error))) {
    failOpenCleanup();
    g_state.last_open_error = env_error;
    return failure(env, "ENV_FAILED", env_error);
  }

  std::string load_detail;
  void* library = loadVendorLibrary(library_path, load_detail);
  if (library == nullptr) {
    failOpenCleanup();
    g_state.last_open_error = load_detail;
    return failure(env, "LOAD_FAILED", load_detail);
  }

  VendorApi api;
  std::string symbol_detail;
  if (!loadVendorApi(library, api, symbol_detail)) {
    std::string ignored;
    unloadVendorLibrary(library, ignored);
    failOpenCleanup();
    g_state.last_open_error = symbol_detail;
    return failure(env, "LOAD_FAILED", symbol_detail);
  }
  g_api = api;

  int32_t abi = g_api.abi_version();
  if (abi != 2) {
    std::string message = "unsupported MSpeech device manager ABI " +
                          std::to_string(abi) + " (expected 2)";
    std::string ignored;
    unloadVendorLibrary(library, ignored);
    failOpenCleanup();
    g_state.last_open_error = message;
    return failure(env, "ABI_MISMATCH", message);
  }
  g_state.abi_version = abi;

  std::string build_info;
  int build_code = readBuildInfo(build_info);
  if (build_code == 0) {
    g_state.build_info = build_info;
  } else {
    g_state.build_info.clear();
  }

  DmConfig config{};
  config.device_names = device_names.empty() ? nullptr : device_names.c_str();
  config.paired_only = paired_only ? 1 : 0;
  config.enable_usb = enable_usb ? 1 : 0;
  config.enable_ble = enable_ble ? 1 : 0;
  config.usb_scan_interval_ms = scan_interval_ms;
  config.flags = auto_connect ? 1u : 0u;

  g_state.library = library;
  DmHandle* handle = nullptr;
  int create_code = g_api.create(&config, &onDmEvent, &g_state, &handle);
  if (create_code != 0 || handle == nullptr) {
    std::string message = readLastError();
    if (message.empty()) message = sdkErrorName(create_code);
    if (create_code == 0) create_code = -99;
    if (handle == nullptr) {
      failOpenCleanup();
    } else {
      g_state.handle = handle;
      closeResources(false);
    }
    g_state.last_open_error = message;
    return failure(env, "SDK_ERROR", message, create_code);
  }
  g_state.handle = handle;

  int start_code = g_api.start(handle);
  if (start_code != 0) {
    std::string message = readLastError();
    if (message.empty()) message = sdkErrorName(start_code);
    closeResources(false);
    g_state.last_open_error = message;
    return failure(env, "SDK_ERROR", message, start_code);
  }
  g_state.started = true;
  g_state.last_open_error.clear();

  napi_value result = success(env);
  jSetString(env, result, "libraryPath", g_state.library_path);
  jSetString(env, result, "sdkRoot", g_state.sdk_root);
  jSetString(env, result, "channel", g_state.channel);
  jSetNumber(env, result, "abiVersion", g_state.abi_version);
  jSetString(env, result, "buildInfo", g_state.build_info);
  return result;
}

napi_value openSafe(napi_env env, napi_callback_info info) {
  if (g_state.handle != nullptr || g_state.library != nullptr) {
    return failure(env, "ALREADY_OPEN",
                   "this MSpeech device bridge already owns an open handle");
  }
  try {
    return openImpl(env, info);
  } catch (const std::exception& error) {
    try {
      failOpenCleanup();
    } catch (...) {
    }
    g_state.last_open_error = error.what();
    ng.throw_error(env, "ERR_MSPEECH_OPEN", error.what());
    return nullptr;
  }
}

napi_value closeImpl(napi_env env, napi_callback_info info) {
  (void)info;
  CloseOutcome outcome = closeResources(true);
  if (outcome.handle_released && g_state.last_open_error.empty() == false && outcome.ok) {
    g_state.last_open_error.clear();
  }
  napi_value result = jObject(env);
  addCloseFields(env, result, outcome);
  if (!outcome.error.empty()) jSetString(env, result, "error", outcome.error);
  return result;
}

napi_value closeSafe(napi_env env, napi_callback_info info) {
  try {
    return closeImpl(env, info);
  } catch (const std::exception& error) {
    ng.throw_error(env, "ERR_MSPEECH_CLOSE", error.what());
    return nullptr;
  }
}

napi_value statusImpl(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value result = jObject(env);
  jSetBool(env, result, "ok", true);
  bool open = g_state.handle != nullptr;
  jSetBool(env, result, "open", open);
  jSetBool(env, result, "started", g_state.started);
  jSetBool(env, result, "handleHeld", g_state.handle != nullptr);
  jSetBool(env, result, "libraryLoaded", g_state.library != nullptr);
  jSetBool(env, result, "libraryMapped", isLibraryMapped(g_state.library_path));
  jSetString(env, result, "platform", platformSubdir());
  jSetString(env, result, "libraryPath", g_state.library_path);
  jSetString(env, result, "sdkRoot", g_state.sdk_root);
  jSetString(env, result, "channel", g_state.channel);
  jSetNumber(env, result, "abiVersion", g_state.abi_version);
  jSetString(env, result, "buildInfo", g_state.build_info);
  jSetString(env, result, "lastOpenError", g_state.last_open_error);

  int count = 0;
  if (g_state.handle != nullptr) {
    count = g_api.device_count(g_state.handle);
    if (count < 0) {
      jSetNumber(env, result, "deviceCountErrorCode", count);
      count = 0;
    }
  }
  jSetNumber(env, result, "deviceCount", count);

  std::deque<EventRecord> snapshot;
  uint64_t event_count = 0;
  double last_event_at = 0;
  {
    std::lock_guard<std::mutex> lock(g_state.event_mu);
    event_count = g_state.event_count;
    last_event_at = g_state.last_event_at;
    snapshot = g_state.events;
  }
  jSetNumber(env, result, "eventCount", static_cast<double>(event_count));
  jSetNumber(env, result, "lastEventAt", last_event_at);
  napi_value events = jArray(env);
  const size_t start = snapshot.size() > 12 ? snapshot.size() - 12 : 0;
  for (size_t i = start; i < snapshot.size(); ++i) {
    const auto& event = snapshot[i];
    napi_value item = jObject(env);
    jSetNumber(env, item, "seq", static_cast<double>(event.seq));
    jSetNumber(env, item, "code", static_cast<double>(event.code));
    jSetNumber(env, item, "dataSize", static_cast<double>(event.data_size));
    jSetNumber(env, item, "commandId", static_cast<double>(event.command_id));
    jSetString(env, item, "key", event.key);
    jSetNumber(env, item, "at", event.at_ms);
    if (event.has_number) {
      jSetNumber(env, item, "number", static_cast<double>(event.number));
    }
    jPush(env, events, i - start, item);
  }
  jSet(env, result, "events", events);

  if (g_state.last_close_valid) {
    napi_value closed = jObject(env);
    addCloseFields(env, closed, g_state.last_close);
    jSet(env, result, "lastClose", closed);
  }
  return result;
}

napi_value listDevicesImpl(napi_env env, napi_callback_info info) {
  (void)info;
  if (napi_value error = ensureHandle(env)) return error;
  std::string raw;
  int code = listDevicesRaw(raw);
  if (code != 0) return sdkFailure(env, code);
  napi_value result = success(env);
  jSetString(env, result, "raw", raw);
  return result;
}

napi_value getDeviceImpl(napi_env env, napi_callback_info info) {
  const auto args = callArgs(env, info);
  std::string key = requireString(env, args, 0, "key");
  if (napi_value error = ensureHandle(env)) return error;
  if (!validKey(key)) return failure(env, "BAD_ARGUMENT", "device key must be a non-empty string");
  std::string raw;
  int code = getDeviceRaw(key, raw);
  if (code != 0) return sdkFailure(env, code);
  napi_value result = success(env);
  jSetString(env, result, "raw", raw);
  jSetString(env, result, "key", key);
  return result;
}

napi_value keyOperation(napi_env env, napi_callback_info info, KeyFn fn) {
  const auto args = callArgs(env, info);
  std::string key = requireString(env, args, 0, "key");
  return callKeyFn(env, fn, key);
}

#define DEFINE_KEY_OP(name, field)                                            \
  napi_value name(napi_env env, napi_callback_info info) {                   \
    return keyOperation(env, info, g_api.field);                             \
  }

DEFINE_KEY_OP(refreshDeviceImpl, refresh_device_info)
DEFINE_KEY_OP(requestWorkModeImpl, request_work_mode)
DEFINE_KEY_OP(connectImpl, connect)
DEFINE_KEY_OP(disconnectImpl, disconnect)
#undef DEFINE_KEY_OP

napi_value u32Operation(napi_env env, napi_callback_info info, SetU32Fn fn) {
  const auto args = callArgs(env, info);
  std::string key = requireString(env, args, 0, "key");
  uint32_t value = requireU32(env, args, 1, "value");
  return callU32Fn(env, fn, key, value);
}

#define DEFINE_U32_OP(name, field)                                            \
  napi_value name(napi_env env, napi_callback_info info) {                   \
    return u32Operation(env, info, g_api.field);                             \
  }

DEFINE_U32_OP(setDpiImpl, set_dpi)
DEFINE_U32_OP(setPollingRateImpl, set_polling_rate)
DEFINE_U32_OP(setSleepTimeImpl, set_sleep_time)
DEFINE_U32_OP(setWheelModeImpl, set_wheel_mode)
DEFINE_U32_OP(setFlipPageImpl, set_flip_page)
DEFINE_U32_OP(setLaserModeImpl, set_laser_mode)
DEFINE_U32_OP(setTouchpadSensitivityImpl, set_touchpad_sensitivity)
#undef DEFINE_U32_OP

napi_value u8PairOperation(napi_env env, napi_callback_info info, SetU8PairFn fn) {
  const auto args = callArgs(env, info);
  std::string key = requireString(env, args, 0, "key");
  uint32_t index = requireU32(env, args, 1, "index");
  uint32_t value = requireU32(env, args, 2, "value");
  if (index > 255 || value > 255) {
    return failure(env, "BAD_ARGUMENT", "index and value must be in 0..255");
  }
  return callU8PairFn(env, fn, key, static_cast<uint8_t>(index), static_cast<uint8_t>(value));
}

napi_value setLedIntensityImpl(napi_env env, napi_callback_info info) {
  return u8PairOperation(env, info, g_api.set_led_intensity);
}
napi_value setRgbBacklightParamImpl(napi_env env, napi_callback_info info) {
  return u8PairOperation(env, info, g_api.set_rgb_backlight_param);
}

napi_value setLedRgbImpl(napi_env env, napi_callback_info info) {
  const auto args = callArgs(env, info);
  std::string key = requireString(env, args, 0, "key");
  uint32_t led_type = requireU32(env, args, 1, "ledType");
  uint32_t duration_ms = requireU32(env, args, 2, "durationMs");
  if (led_type > 255) return failure(env, "BAD_ARGUMENT", "ledType must be in 0..255");
  if (args.size() <= 3 || jIsAbsent(env, args[3])) {
    return failure(env, "BAD_ARGUMENT", "data must be an array of bytes");
  }
  napi_value data_value = args[3];
  bool is_array = false;
  napiOk(ng.is_array(env, data_value, &is_array), "napi_is_array");
  if (!is_array) return failure(env, "BAD_ARGUMENT", "data must be an array of bytes");
  uint32_t length = 0;
  napiOk(ng.get_array_length(env, data_value, &length), "napi_get_array_length");
  if (length > 4096) return failure(env, "BAD_ARGUMENT", "data array is too large");
  std::vector<uint8_t> data;
  data.reserve(length);
  for (uint32_t i = 0; i < length; ++i) {
    napi_value element = nullptr;
    napiOk(ng.get_element(env, data_value, i, &element), "napi_get_element");
    napi_valuetype type = napi_undefined;
    napiOk(ng.type_of(env, element, &type), "napi_typeof");
    if (type != napi_number) {
      return failure(env, "BAD_ARGUMENT", "data entries must be integers in 0..255");
    }
    double raw = jToNumber(env, element);
    if (!std::isfinite(raw) || std::floor(raw) != raw || raw < 0 || raw > 255) {
      return failure(env, "BAD_ARGUMENT", "data entries must be integers in 0..255");
    }
    data.push_back(static_cast<uint8_t>(raw));
  }
  if (napi_value error = ensureHandle(env)) return error;
  if (!validKey(key)) return failure(env, "BAD_ARGUMENT", "device key must be a non-empty string");
  int code = g_api.set_led_rgb(g_state.handle, key.c_str(), static_cast<uint8_t>(led_type),
                               duration_ms, data.empty() ? nullptr : data.data(),
                               static_cast<uint32_t>(data.size()));
  if (code != 0) return sdkFailure(env, code);
  napi_value result = success(env);
  jSetNumber(env, result, "code", 0);
  jSetNumber(env, result, "ledType", led_type);
  jSetNumber(env, result, "durationMs", duration_ms);
  jSetNumber(env, result, "byteCount", data.size());
  return result;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

struct ExportEntry {
  const char* name;
  napi_callback callback;
};

napi_value makeFunction(napi_env env, const ExportEntry& entry) {
  napi_value fn = nullptr;
  napiOk(ng.create_function(env, entry.name, NAPI_AUTO_LENGTH, entry.callback, nullptr, &fn),
         "napi_create_function");
  return fn;
}

}  // namespace

extern "C" {

NAPI_MODULE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  try {
    loadNapi();
    const ExportEntry entries[] = {
        {"open", &openSafe},
        {"close", &closeSafe},
        {"status", &statusImpl},
        {"listDevices", &listDevicesImpl},
        {"getDevice", &getDeviceImpl},
        {"refresh", &refreshDeviceImpl},
        {"requestWorkMode", &requestWorkModeImpl},
        {"connect", &connectImpl},
        {"disconnect", &disconnectImpl},
        {"setDpi", &setDpiImpl},
        {"setPollingRate", &setPollingRateImpl},
        {"setSleepTime", &setSleepTimeImpl},
        {"setWheelMode", &setWheelModeImpl},
        {"setFlipPage", &setFlipPageImpl},
        {"setLaserMode", &setLaserModeImpl},
        {"setTouchpadSensitivity", &setTouchpadSensitivityImpl},
        {"setLedIntensity", &setLedIntensityImpl},
        {"setRgbBacklightParam", &setRgbBacklightParamImpl},
        {"setLedRgb", &setLedRgbImpl},
    };
    for (const auto& entry : entries) {
      napi_value fn = makeFunction(env, entry);
      jSet(env, exports, entry.name, fn);
    }
    return exports;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "[mspeech-device addon] init failed: %s\n", error.what());
    if (ng.throw_error != nullptr) {
      ng.throw_error(env, "ERR_MSPEECH_ADDON", error.what());
    }
    return nullptr;
  }
}

NAPI_MODULE_EXPORT int32_t node_api_module_get_api_version_v1(void) {
  return NAPI_VERSION;
}

}  // extern "C"
