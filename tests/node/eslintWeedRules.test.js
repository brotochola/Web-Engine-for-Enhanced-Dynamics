// The engine's lint rules (scripts/eslint/), on planted code: what each must report and what it must let pass. The
// repository's own code is linted by engineLint.test.js and by CI's `npm run lint`.
import { after, describe, it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { RuleTester } from 'eslint';

import weed from '../../scripts/eslint/plugin.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });
const rule = weed.rules['fields-in-constructor'];

// A superclass in a file of its own, read by the rule through the import.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-lint-'));
fs.writeFileSync(
  path.join(dir, 'base.js'),
  `export class Base {
    constructor() { this.shared = 0; this._setUp(); }
    _setUp() { this.fromHelper = 0; }
    initializeCommon() { this.bootOnly = 1; }
  }
  export class Deeper extends Base {
    constructor() { super(); this.deeper = 0; }
  }
`,
);
const sub = path.join(dir, 'sub.js');
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const undeclared = (name, method) => ({ messageId: 'undeclared', data: { name, method } });

tester.run('weed/fields-in-constructor', rule, {
  valid: [
    // Declared in the constructor, written on a frame path.
    'class W { constructor() { this.x = 0; } update() { this.x = 1; this.x ||= 2; } }',
    // Written only before the frame loop: initialize, and a step only initialize calls.
    'class W { constructor() {} async initialize() { this.a = 1; await this._step(); } _step() { this.b = 2; } }',
    // Declared by a method the constructor calls, by a class field, through a setter.
    'class W { constructor() { this._reset(); } _reset() { this.n = 0; } update() { this.n = 1; } }',
    'class W { y = 0; update() { this.y = 1; } }',
    'class W { constructor() { this._v = 0; } set v(x) { this._v = x; } update() { this.v = 1; } }',
    // `this` of a function of its own is not the object's.
    'class W { constructor() {} update() { const o = { f() { this.z = 1; } }; return o; } }',
    // Reads and writes into a field's contents add no field.
    'class W { constructor() { this.arr = new Float32Array(0); this.o = {}; } update() { this.arr[0] = 1; this.o.k = 2; } }',
    // Writes that the frame cannot reach before the loop is up: the static side.
    'class W { static make() { this.count = 1; } }',
    // Named boot methods, fields born at boot, fields written by name.
    { code: 'class W { constructor() {} init2() { this.q = 1; } }', options: [{ bootMethods: { W: ['init2'] } }] },
    { code: 'class W { constructor() {} update() { this.lut = new Uint16Array(4); } }', options: [{ bornInBoot: { W: ['lut'] } }] },
    {
      code: "class W { constructor() { this._a = null; this._b = null; } pass(k) { this[k] = {}; this[k === 1 ? '_a' : '_b'] = {}; } }",
      options: [{ writtenByName: { W: ['_a', '_b'] } }],
    },
    // A superclass's constructor (and what it calls) declares for its subclasses, two levels down.
    { code: "import { Base } from './base.js'; class Sub extends Base { update() { this.shared = 1; this.fromHelper = 2; } }", filename: sub },
    { code: "import { Deeper } from './base.js'; class Sub extends Deeper { update() { this.shared = 1; this.deeper = 2; } }", filename: sub },
    // A superclass out of reach (a package, a call): nothing can be said.
    { code: "import { Thing } from 'some-package'; class Sub extends Thing { update() { this.x = 1; } }", filename: sub },
    { code: 'class Sub extends mixin(Object) { update() { this.x = 1; } }', filename: sub },
  ],
  invalid: [
    { code: 'class W { constructor() {} update() { this.x = 1; } }', errors: [undeclared('x', 'update')] },
    { code: 'class W { constructor() {} update() { this.x ??= 1; } }', errors: [undeclared('x', 'update')] },
    // A write in an arrow function shares the method's `this`; written in the constructor's arrow, it is not declared.
    { code: 'class W { constructor() {} update() { [1].forEach(() => { this.x = 1; }); } }', errors: [undeclared('x', 'update')] },
    { code: 'class W { constructor() { this.cb = () => { this.late = 1; }; } update() { this.late = 2; } }', errors: [undeclared('late', 'update')] },
    // A step that a frame path calls too is a frame path.
    {
      code: 'class W { constructor() {} initialize() { this._step(); } update() { this._step(); } _step() { this.b = 2; } }',
      errors: [undeclared('b', '_step')],
    },
    // Called by initialize only from a callback: it may run at any time.
    {
      code: 'class W { constructor() {} initialize() { setTimeout(() => this._later(), 0); } _later() { this.c = 1; } }',
      errors: [undeclared('c', '_later')],
    },
    // A warning's first firing (N-32) and a setter's body are frame paths.
    { code: 'class W { constructor() {} warn() { if (!this._warned) { this._warned = true; } } }', errors: [undeclared('_warned', 'warn')] },
    { code: 'class W { constructor() {} set v(x) { this._v = x; } }', errors: [undeclared('_v', 'set v')] },
    // What a superclass writes only at boot is not there from the constructor.
    {
      code: "import { Base } from './base.js'; class Sub extends Base { update() { this.bootOnly = 2; this.own = 3; } }",
      filename: sub,
      errors: [undeclared('bootOnly', 'update'), undeclared('own', 'update')],
    },
    // A write by name, unlisted; and a listed name the constructor does not declare.
    { code: 'class W { constructor() {} pass(k) { this[k] = 1; } }', errors: [{ messageId: 'byName', data: { method: 'pass', className: 'W' } }] },
    {
      code: 'class W { constructor() { this._a = null; } pass(k) { this[k] = 1; } }',
      options: [{ writtenByName: { W: ['_a', '_b'] } }],
      errors: [{ messageId: 'byNameUndeclared', data: { className: 'W', name: '_b' } }],
    },
  ],
});
