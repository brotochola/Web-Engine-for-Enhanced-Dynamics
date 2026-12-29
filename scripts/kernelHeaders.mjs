/**
 * F4: the kernels' column tables as C (src/wasm/kernelTables.js is their one copy). Each kernel includes its table's
 * enum from wasm/gen/<kernel>Table.h, which scripts/buildWasm.mjs writes before it compiles (and the ASan build,
 * tests/asan/asanBuild.mjs, beside its copies of the sources). A slot's C name is the kernel's prefix and the JS name in
 * UPPER_SNAKE ('bRotC' is B_ROT_C, 'edge32Fx' T_EDGE32_FX); the enum ends with the kernel's count.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Each kernel's table: its header, the list in kernelTables.js, the C names' prefix, the count's name; values: #defines. */
export const KERNEL_HEADERS = [
  { header: 'bulletTickTable.h', list: 'BULLET_TICK_SLOTS', prefix: '', count: 'SLOT_COUNT' },
  { header: 'rayCastTable.h', list: 'RAY_TABLE_COLUMNS', prefix: '', count: 'SLOT_COUNT' },
  { header: 'meshCornersTable.h', list: 'MESH_CORNER_SLOTS', prefix: 'T_', count: 'SLOT_COUNT' },
  { header: 'shadowStampTable.h', list: 'STAMP_SLOTS', prefix: 'T_', count: 'SLOT_COUNT' },
  {
    header: 'visibilityGatherTable.h', list: 'GATHER_SLOTS', prefix: '', count: 'SLOT_COUNT',
    values: ['GATHER_ARGS_SLOT'],
  },
  { header: 'visibilitySweepTable.h', list: 'SWEEP_SLOTS', prefix: 'T_', count: 'SLOT_COUNT' },
  { header: 'solidSegmentsTable.h', list: 'SOLID_CTX', prefix: 'C_', count: 'CTX_SLOTS' },
  { header: 'preRenderCollectTable.h', list: 'COLLECT_SLOTS', prefix: '', count: 'SLOT_COUNT' },
  { header: 'preRenderEmitTable.h', list: 'EMIT_SLOTS', prefix: '', count: 'SLOT_COUNT' },
  { header: 'gpuPackTable.h', list: 'GPU_PACK_COLUMNS', prefix: 'COL_', count: 'COL_COUNT' },
  { header: 'spatialPublishTable.h', list: 'AGGREGATE_SLOTS', prefix: 'AGG_', count: 'AGG_SLOT_COUNT' },
  { header: 'painterRadixTable.h', list: 'PAINTER_SLOTS', prefix: 'P_', count: 'P_SLOT_COUNT' },
  { header: 'navFlowfieldTable.h', list: 'FLOWFIELD_SLOTS', prefix: 'T_', count: 'T_SLOTS' },
  { header: 'childComposeTable.h', list: 'CHILD_COMPOSE_SLOTS', prefix: '', count: 'SLOT_COUNT' },
  { header: 'facingScanTable.h', list: 'FACING_SCAN_SLOTS', prefix: 'F_', count: 'F_SLOT_COUNT' },
  { header: 'screenScanTable.h', list: 'SCREEN_SCAN_SLOTS', prefix: 'S_', count: 'S_SLOT_COUNT' },
  { header: 'childPlaceTable.h', list: 'CHILD_PLACE_SLOTS', prefix: 'T_', count: 'T_SLOT_COUNT' },
  { header: 'animScanTable.h', list: 'ANIM_SCAN_SLOTS', prefix: 'A_', count: 'A_SLOT_COUNT' },
  // WS-6: the .lpc event scan, in animScan.c beside the end scans (its kernel named: not lpcEvent.c).
  { header: 'lpcEventTable.h', list: 'LPC_EVENT_SLOTS', prefix: 'V_', count: 'V_SLOT_COUNT', kernel: 'animScan.c' },
  // The network's (netState.c): a table each side, and the names of its floats and of what it leaves.
  { header: 'netHostTable.h', list: 'NET_HOST_SLOTS', prefix: 'H_', count: 'H_SLOT_COUNT', kernel: 'netState.c' },
  { header: 'netHostArgs.h', list: 'NET_HOST_ARGS', prefix: 'HA_', count: 'HA_COUNT', kernel: 'netState.c' },
  { header: 'netResults.h', list: 'NET_RESULTS', prefix: 'R_', count: 'R_SLOT_COUNT', kernel: 'netState.c' },
  { header: 'netSentFields.h', list: 'NET_SENT_FIELDS', prefix: 'S_', count: 'S_COUNT', kernel: 'netState.c' },
  { header: 'netPathFields.h', list: 'NET_PATH_FIELDS', prefix: 'P_', count: 'P_COUNT', kernel: 'netState.c' },
  { header: 'netClientTable.h', list: 'NET_CLIENT_SLOTS', prefix: 'C_', count: 'C_SLOT_COUNT', kernel: 'netState.c' },
  { header: 'netClientArgs.h', list: 'NET_CLIENT_ARGS', prefix: 'CA_', count: 'CA_COUNT', kernel: 'netState.c' },
];

/** A JS slot name as C: 'bRotC' -> 'B_ROT_C'. */
export function cSlotName(prefix, name) {
  return prefix + name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
}

/** One header's text, from `tables` (kernelTables.js's exports). */
export function kernelHeaderText(spec, tables) {
  const slots = tables[spec.list];
  if (!Array.isArray(slots)) throw new Error(`kernelHeaders: kernelTables.js has no ${spec.list}`);
  const names = [...slots.map((s) => cSlotName(spec.prefix, s)), spec.count];
  if (new Set(names).size !== names.length) throw new Error(`kernelHeaders: ${spec.list} has a name twice`);
  const lines = [];
  let line = ' ';
  for (const name of names) {
    if (line.length + name.length + 2 > 118) {
      lines.push(line.trimEnd());
      line = ' ';
    }
    line += ` ${name},`;
  }
  lines.push(line.slice(0, -1));
  const values = (spec.values || []).map((v) => {
    if (!Number.isInteger(tables[v]) || tables[v] < 0) throw new Error(`kernelHeaders: ${v} is not a count`);
    return `#define ${v} ${tables[v]}u\n`;
  });
  return `/* Written by scripts/kernelHeaders.mjs from src/wasm/kernelTables.js ${spec.list}: edit that list, not this. */\n`
    + `enum {\n${lines.join('\n')}\n};\n${values.join('')}`;
}

/** Write every header into `dir` (made if missing); a header whose text is the same is left alone. */
export function writeKernelHeaders(dir, tables) {
  fs.mkdirSync(dir, { recursive: true });
  for (const spec of KERNEL_HEADERS) {
    const file = path.join(dir, spec.header);
    const text = kernelHeaderText(spec, tables);
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  }
}
