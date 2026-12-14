#!/usr/bin/env node
/**
 * The phone over Wi-Fi (DX-ANDROID, docs/internal/ANDROID_MEASURE_ALL_PLAN.md): adb, the tunnels, the phone's state.
 *
 *   node tests/bench/android/adb.mjs pair 192.168.1.3:39121 123456   (the owner reads both off Wireless debugging)
 *   node tests/bench/android/adb.mjs connect                          (finds the phone through mdns, sets the tunnels)
 *   node tests/bench/android/adb.mjs state                            (battery, heat, clocks, the app in front)
 *
 * The tunnels: `adb reverse tcp:8000` makes the phone's localhost:8000 this PC's dev server (which listens on this machine
 * only), and `adb forward tcp:9333 localabstract:chrome_devtools_remote` reaches the phone's Chrome over CDP.
 *
 * adb: $WEED_ADB, else the first of KNOWN_ADBS that exists. It needs mdns (platform-tools 34 or later): the SDK's 31 at
 * D:\Android\sdk finds no phone.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KNOWN_ADBS = [
  'D:/tv_hack/tools/platform-tools/adb.exe',
  path.join(os.homedir(), 'AppData/Local/Android/Sdk/platform-tools/adb.exe'),
  'D:/Android/sdk/platform-tools/adb.exe',
];
export const SERVER_PORT = 8000;
export const CDP_PORT = 9333;
const PHONE_LOCK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../results/PHONE.lock');

/**
 * One sitting on the phone at a time: fn runs holding tests/results/PHONE.lock, made with 'wx' (fails if another holds
 * it) and removed only by the holder.
 */
export async function withPhoneLock(name, fn) {
  fs.mkdirSync(path.dirname(PHONE_LOCK), { recursive: true });
  try {
    fs.writeFileSync(PHONE_LOCK, `${process.pid} ${new Date().toISOString()} ${name}\n`, { flag: 'wx' });
  } catch {
    throw new Error(`the phone is busy: ${PHONE_LOCK} holds ${fs.readFileSync(PHONE_LOCK, 'utf8').trim()}`);
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(PHONE_LOCK, { force: true });
  }
}

export function adbPath() {
  if (process.env.WEED_ADB) return process.env.WEED_ADB;
  return KNOWN_ADBS.find((p) => fs.existsSync(p)) || 'adb';
}

export function adb(args, { serial = null, timeoutMs = 30000 } = {}) {
  const full = serial ? ['-s', serial, ...args] : args;
  return execFileSync(adbPath(), full, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** `adb mdns services` lines: the phone's connect service (`_adb-tls-connect._tcp`) as host:port, or null. */
export function parseConnectService(text) {
  for (const line of text.split('\n')) {
    const m = /_adb-tls-connect\._tcp\.?\s+(\d+\.\d+\.\d+\.\d+:\d+)/.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** The serial of a connected phone (host:port) from `adb devices`, or null. */
export function parseConnectedSerial(text) {
  for (const line of text.split('\n')) {
    const m = /^(\d+\.\d+\.\d+\.\d+:\d+)\s+device\b/.exec(line.trim());
    if (m) return m[1];
  }
  return null;
}

/** `dumpsys battery`, `dumpsys thermalservice` and the rest of `state`'s shell output, as numbers. */
export function parseState(text) {
  const num = (re) => { const m = re.exec(text); return m ? Number(m[1]) : NaN; };
  const cur = [...text.matchAll(/^cpufreq (\d+) (\d+)$/gm)].map((m) => [Number(m[1]), Number(m[2]) / 1000]);
  return {
    batteryPct: num(/^\s*level: (\d+)/m),
    batteryC: num(/^\s*temperature: (\d+)/m) / 10,
    charging: /^\s*(AC|USB|Wireless) powered: true/m.test(text),
    thermalStatus: num(/Thermal Status: (\d+)/),
    awake: /mWakefulness=Awake/.test(text),
    front: /topResumedActivity=\S+ \S+ ([\w.]+)\//.exec(text)?.[1] ?? '',
    cpuMHz: cur.sort((a, b) => a[0] - b[0]).map((c) => Math.round(c[1])),
    // The rate apps draw at and the panel's (activeMode=45.00 Hz (90.00 Hz)): Android may hold Chrome under the panel.
    renderHz: num(/activeMode=([\d.]+) Hz/),
    panelHz: num(/activeMode=[\d.]+ Hz \(([\d.]+) Hz\)/),
  };
}

const STATE_SHELL = [
  'dumpsys battery | grep -E "level:|temperature:|powered:"',
  'dumpsys thermalservice | grep "Thermal Status"',
  'dumpsys power | grep mWakefulness=',
  'dumpsys activity activities | grep topResumedActivity | head -1',
  'for c in /sys/devices/system/cpu/cpu[0-9]*; do echo cpufreq ${c##*cpu} $(cat $c/cpufreq/scaling_cur_freq); done',
  'dumpsys SurfaceFlinger | grep -m1 activeMode=',
].join('; ');

export function phoneState(serial) {
  return parseState(adb(['shell', STATE_SHELL], { serial }));
}

/** The connected phone's serial: one already connected, else the one mdns announces (connected now). */
export function connectPhone() {
  const known = parseConnectedSerial(adb(['devices']));
  if (known) return known;
  const target = parseConnectService(adb(['mdns', 'services']));
  if (!target) throw new Error('no phone announces wireless debugging: the owner turns it on, and pairs this PC if asked (adb.mjs pair)');
  adb(['connect', target]);
  const serial = parseConnectedSerial(adb(['devices']));
  if (!serial) throw new Error(`adb connect ${target} did not connect`);
  return serial;
}

/** The phone's localhost:port reaches this PC's port (adb reverse; asking again is harmless). */
export function reversePort(serial, port) {
  adb(['reverse', `tcp:${port}`, `tcp:${port}`], { serial });
}

export function setTunnels(serial) {
  reversePort(serial, SERVER_PORT);
  adb(['forward', `tcp:${CDP_PORT}`, 'localabstract:chrome_devtools_remote'], { serial });
}

/**
 * The phone's screen as a PNG (adb screencap: Chrome's bars included). CDP's Page.captureScreenshot reads the page back
 * through Chrome and, during Predator on WebGPU, dropped the tab's CDP socket twice in two tries (2026-12-13).
 */
export function screenshot(serial) {
  return execFileSync(adbPath(), ['-s', serial, 'exec-out', 'screencap', '-p'], { timeout: 30000, maxBuffer: 64 << 20 });
}

/**
 * Chrome to the front, as its icon starts it: a Chrome in the background answers no CDP call. Never `am start -a VIEW`
 * with a URL (Motorola shows a phishing screen).
 */
export function chromeToFront(serial) {
  adb(['shell', 'monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1'], { serial });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'pair') {
    console.log(adb(['pair', rest[0], rest[1]]).trim());
  } else if (cmd === 'connect') {
    const serial = connectPhone();
    setTunnels(serial);
    console.log(`connected ${serial}; localhost:${SERVER_PORT} reversed, CDP on 127.0.0.1:${CDP_PORT}`);
  } else if (cmd === 'state') {
    console.log(JSON.stringify(phoneState(connectPhone())));
  } else {
    console.log('usage: adb.mjs pair <host:port> <code> | connect | state');
    process.exitCode = 1;
  }
}
