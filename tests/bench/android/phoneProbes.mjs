/**
 * DX-ANDROID: what the phone tells a shell without root about a run. The battery's draw, from the kernel's power-supply
 * files (current in µA, negative while it discharges; voltage in µV), and Chrome's memory by process from dumpsys
 * meminfo (the browser, the page's renderer and the GPU process: each one's PSS, native heap and Graphics, the memory
 * its GPU buffers and textures hold).
 */
import { execFile } from 'node:child_process';

import { adb, adbPath } from './adb.mjs';

const SUPPLY = '/sys/class/power_supply/battery';

/** `current_now voltage_now` as watts drawn from the battery (positive while it discharges); NaN when unreadable. */
export function parsePower(text) {
  const [ua, uv] = text.trim().split(/\s+/).map(Number);
  return { mA: -ua / 1000, volts: uv / 1e6, watts: (-ua / 1e6) * (uv / 1e6) };
}

/** The battery's draw now (async: a run's touches and samples go on meanwhile); null when adb fails. */
export function batteryPower(serial) {
  return new Promise((res) => {
    execFile(adbPath(), ['-s', serial, 'shell', `cat ${SUPPLY}/current_now ${SUPPLY}/voltage_now`], { timeout: 10000 },
      (err, out) => res(err ? null : parsePower(out)));
  });
}

/** Chrome's processes in `dumpsys meminfo -s`: { kind, pid, pssKB, graphicsKB, nativeKB, javaKB } each. */
export function parseChromeMemory(text) {
  const out = [];
  for (const section of text.split(/\*\* MEMINFO in pid /).slice(1)) {
    const head = section.match(/^(\d+) \[([^\]]+)\]/);
    if (!head || !head[2].startsWith('com.android.chrome')) continue;
    const kb = (label) => Number(section.match(new RegExp(`${label}:\\s+(\\d+)`))?.[1] ?? NaN);
    const name = head[2];
    out.push({
      kind: name.includes('sandboxed_process') ? 'renderer' : name.includes('privileged_process') ? 'gpu' : 'browser',
      pid: Number(head[1]),
      pssKB: kb('TOTAL PSS'),
      graphicsKB: kb('Graphics'),
      nativeKB: kb('Native Heap'),
      javaKB: kb('Java Heap'),
    });
  }
  return out;
}

/** Chrome's processes only (the zygote left out): one dumpsys a process, not the whole phone's. */
export function chromeMemory(serial) {
  const shell = "for p in $(ps -A -o PID,ARGS | grep 'com.android.chrome' | grep -v -e zygote -e grep | awk '{print $1}'); " +
    'do dumpsys meminfo -s $p; done';
  return parseChromeMemory(adb(['shell', shell], { serial, timeoutMs: 60000 }));
}
