/**
 * The engine's own lint rules (eslint.config.js names this plugin `weed`): CLAUDE.md's engine code rules that a parse
 * of the source can check, where tests once matched the source's lines.
 */
import fieldsInConstructor from './fieldsInConstructor.js';

export default {
  meta: { name: 'weed' },
  rules: {
    'fields-in-constructor': fieldsInConstructor,
  },
};
