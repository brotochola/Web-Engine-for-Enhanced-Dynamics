/**
 * The engine's own lint rules (eslint.config.js names this plugin `weed`): CLAUDE.md's engine code rules, and the
 * source's other guards, that a parse of the source can check, where tests once matched the source's lines.
 */
import fieldsInConstructor from './fieldsInConstructor.js';
import floatTableHighp from './floatTableHighp.js';
import hoistedLoopReads from './hoistedLoopReads.js';
import knownConfigKeys from './knownConfigKeys.js';
import noPoseColumnWrite from './noPoseColumnWrite.js';
import safeImportAlias from './safeImportAlias.js';

export default {
  meta: { name: 'weed' },
  rules: {
    'fields-in-constructor': fieldsInConstructor,
    'float-table-highp': floatTableHighp,
    'hoisted-loop-reads': hoistedLoopReads,
    'known-config-keys': knownConfigKeys,
    'no-pose-column-write': noPoseColumnWrite,
    'safe-import-alias': safeImportAlias,
  },
};
