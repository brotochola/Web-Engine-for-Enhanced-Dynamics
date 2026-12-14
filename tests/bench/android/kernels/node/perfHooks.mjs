// node:perf_hooks for the kernel page. The browser's PerformanceObserver has no 'gc' entries: a kernel that counts
// garbage collections with it reads 0 here (Chrome warns and observes nothing).
export const performance = globalThis.performance;
export const PerformanceObserver = globalThis.PerformanceObserver;
export default { performance, PerformanceObserver };
