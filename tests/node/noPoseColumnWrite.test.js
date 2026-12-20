// E-692: weed/no-pose-column-write (scripts/eslint/noPoseColumnWrite.js), on planted code: a write into Transform's pose
// columns by index, straight or through an alias, is reported; reads, other columns and the methods pass.
import { describe, it } from 'node:test';

import { RuleTester } from 'eslint';

import weed from '../../scripts/eslint/plugin.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });
const direct = (name) => ({ messageId: 'direct', data: { name } });
const alias = (a, name) => ({ messageId: 'alias', data: { alias: a, name } });

tester.run('weed/no-pose-column-write', weed.rules['no-pose-column-write'], {
  valid: [
    // Reads, straight and through aliases.
    'const v = Transform.x[i] + Transform.rotC[i];',
    'const xs = Transform.x; let s = 0; for (let i = 0; i < n; i++) s += xs[i];',
    'const { x, y } = Transform; const d = x[i] - y[i];',
    // The methods.
    'Transform.setPosition(i, Transform.x[i] + 1, Transform.y[i]); Transform.moveBy(i, 1, 0);',
    // Another component's columns, another class's x, and the column itself rebound (not an index).
    'RigidBody.vx[i] = 0; SpriteRenderer.alpha[i] += 0.1; Other.x[i] = 1;',
    'Transform.x = new Float32Array(4);',
    // An alias of something else, and a shadowing name.
    'const xs = RigidBody.vx; xs[i] = 0;',
    'const xs = Transform.x; function f(xs) { xs[0] = 1; }',
    // localX and the link columns are not the pose.
    'Transform.localX[i] = 3; Transform.parent[i] = 0;',
  ],
  invalid: [
    { code: 'Transform.x[i] = 1;', errors: [direct('x')] },
    { code: 'Transform.y[i] += 2 * dt;', errors: [direct('y')] },
    { code: 'Transform.z[i]++;', errors: [direct('z')] },
    { code: 'WEED.Transform.rotation[i] = 0;', errors: [direct('rotation')] },
    { code: 'Transform.rotC[i] = c; Transform.rotS[i] = s;', errors: [direct('rotC'), direct('rotS')] },
    { code: 'const xs = Transform.x; for (let i = 0; i < n; i++) xs[i] = xs[i] + 1;', errors: [alias('xs', 'x')] },
    { code: 'const { x, y: ys } = Transform; x[i] = 1; ys[i] -= 1;', errors: [alias('x', 'x'), alias('ys', 'y')] },
    { code: 'let zs = WEED.Transform.z; --zs[i];', errors: [alias('zs', 'z')] },
  ],
});
