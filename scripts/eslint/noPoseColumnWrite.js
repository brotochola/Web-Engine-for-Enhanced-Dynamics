/**
 * weed/no-pose-column-write (E-692): the pose (Transform's x, y, z, rotation, rotC, rotS) is written through Transform's
 * methods (setX, setY, setZ, setPosition, setRotation, setRotationCS, moveBy) or the entity's setters, which mark the
 * entity moved: logic's capture copies only the marked entities, so a value written straight into a column is seen by
 * logic and never drawn. Reported: an assignment (=, +=, …) or ++/-- into `Transform.x[i]` (or `WEED.Transform.x[i]`),
 * and into an alias of the column (`const xs = Transform.x; xs[i] = v`, `const { x } = Transform; x[i] = v`). Reads
 * pass. The engine's own writers (the methods, the spawn's setup, the child walk) are left out by file in
 * eslint.config.js.
 */

/** Transform's pose columns. */
export const POSE_COLUMNS = ['x', 'y', 'z', 'rotation', 'rotC', 'rotS'];

/** The pose column a node names (`Transform.x`, `WEED.Transform.x`), or null. */
function poseColumnOf(node, columns) {
  if (!node || node.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') return null;
  if (!columns.has(node.property.name)) return null;
  const owner = node.object;
  const isTransform =
    (owner.type === 'Identifier' && owner.name === 'Transform') ||
    (owner.type === 'MemberExpression' && !owner.computed && owner.property.type === 'Identifier' && owner.property.name === 'Transform');
  return isTransform ? node.property.name : null;
}

/** Whether `node` (a computed member: `col[i]`) is written: the target of an assignment or of ++ / --. */
function isWritten(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (parent.type === 'AssignmentExpression' && parent.left === node) return true;
  if (parent.type === 'UpdateExpression' && parent.argument === node) return true;
  return false;
}

/** Whether `node` is Transform itself (`Transform`, `WEED.Transform`). */
function isTransform(node) {
  if (!node) return false;
  if (node.type === 'Identifier') return node.name === 'Transform';
  return node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' && node.property.name === 'Transform';
}

export default {
  meta: {
    type: 'problem',
    docs: { description: "Transform's pose columns are written through its methods (E-692), not by index" },
    schema: [],
    messages: {
      direct:
        'Transform.{{name}}[…] written directly is not drawn (E-692): write the pose with Transform.setPosition / setX / setY / setZ / setRotation / setRotationCS / moveBy, or the entity\'s setters.',
      alias:
        '`{{alias}}` is Transform.{{name}}: written directly it is not drawn (E-692): write the pose with Transform.setPosition / setX / setY / setZ / setRotation / setRotationCS / moveBy, or the entity\'s setters.',
    },
  },
  create(context) {
    const columns = new Set(POSE_COLUMNS);
    const { sourceCode } = context;
    /** Report every write through variable `variable` (an alias of column `name`). */
    const checkAlias = (variable, name) => {
      if (!variable) return;
      for (const ref of variable.references) {
        const id = ref.identifier;
        const member = id.parent;
        if (member && member.type === 'MemberExpression' && member.object === id && member.computed && isWritten(member)) {
          context.report({ node: member, messageId: 'alias', data: { alias: id.name, name } });
        }
      }
    };
    return {
      MemberExpression(node) {
        if (!node.computed) return;
        const name = poseColumnOf(node.object, columns);
        if (name !== null && isWritten(node)) context.report({ node, messageId: 'direct', data: { name } });
      },
      VariableDeclarator(node) {
        const [variable] = sourceCode.getDeclaredVariables(node).filter((v) => node.id.type === 'Identifier' && v.name === node.id.name);
        if (node.id.type === 'Identifier') {
          const name = poseColumnOf(node.init, columns);
          if (name !== null) checkAlias(variable, name);
          return;
        }
        if (node.id.type === 'ObjectPattern' && isTransform(node.init)) {
          const declared = sourceCode.getDeclaredVariables(node);
          for (const prop of node.id.properties) {
            if (prop.type !== 'Property' || prop.computed || prop.key.type !== 'Identifier' || !columns.has(prop.key.name)) continue;
            const local = prop.value.type === 'Identifier' ? prop.value : prop.value.type === 'AssignmentPattern' ? prop.value.left : null;
            if (!local || local.type !== 'Identifier') continue;
            checkAlias(declared.find((v) => v.name === local.name), prop.key.name);
          }
        }
      },
    };
  },
};
