/* The decoration sway in double, a test module (N-303): the JS's arithmetic operation for operation (wasm/
   decorationSway.c's header, included here with the float32 sways the engine ships). The oracle those are compared
   with: the same arguments and the same column table (tests/node/decorationSwayWasm.test.js). */
#include "../decorationSway.c"

/* The sway on a u16 snapshot. Returns 0. */
__attribute__((export_name("sway_free")))
uint32_t sway_free(uint32_t table, uint32_t count, double deltaTime, double baseAngle) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint16_t *snapshot = PTR(const uint16_t, T_SNAPSHOT);
  uint16_t *list = PTR(uint16_t, T_LIST);
  SWAY_FREE_COLUMNS
  for (uint32_t begin = 0; begin < count; begin += cap) {
    const uint32_t end = count - begin > cap ? begin + cap : count;
    const uint32_t n = wide
      ? let_through(snapshot, begin, end, active, parent16, parent32, 1, noParent, onScreen, sway, list)
      : let_through(snapshot, begin, end, active, parent16, parent32, 0, noParent, onScreen, sway, list);
    for (uint32_t e = 0; e < n; e++) {
      sway_free_one(list[e], baseAngle, dtAngle, sway, amplitude, frequency, phase, rotC, rotS, baseRotC, baseRotS);
    }
  }
  return 0;
}

/* sway_free on a u32 snapshot and list (past 65 535 decorations, E-129). */
__attribute__((export_name("sway_free_u32")))
uint32_t sway_free_u32(uint32_t table, uint32_t count, double deltaTime, double baseAngle) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *snapshot = PTR(const uint32_t, T_SNAPSHOT);
  uint32_t *list = PTR(uint32_t, T_LIST);
  SWAY_FREE_COLUMNS
  for (uint32_t begin = 0; begin < count; begin += cap) {
    const uint32_t end = count - begin > cap ? begin + cap : count;
    const uint32_t n = wide
      ? let_through_u32(snapshot, begin, end, active, parent16, parent32, 1, noParent, onScreen, sway, list)
      : let_through_u32(snapshot, begin, end, active, parent16, parent32, 0, noParent, onScreen, sway, list);
    for (uint32_t e = 0; e < n; e++) {
      sway_free_one(list[e], baseAngle, dtAngle, sway, amplitude, frequency, phase, rotC, rotS, baseRotC, baseRotS);
    }
  }
  return 0;
}
