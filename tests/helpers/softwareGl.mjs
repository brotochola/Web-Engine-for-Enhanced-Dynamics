/**
 * `--software-gl` of the browser checks (sceneCycleSmoke, predatorPlaySmoke, compareCaptures): Chromium draws with
 * SwiftShader, ANGLE's CPU backend, as it must on GitHub's VMs, which have no GPU (checks.yml, the "browser" job). The
 * same flags on this PC give the picture CI gets.
 */
export const SOFTWARE_GL_ARGS = Object.freeze(['--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
