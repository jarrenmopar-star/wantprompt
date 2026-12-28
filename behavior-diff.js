const TYPE_NAMES = new Set(['string', 'number', 'boolean', 'object', 'array', 'null']);

export function parseContract(text) {
  const fields = new Map();
  for (const [index, rawLine] of String(text).split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([\w$.-]+)\s+(?:(enum\(([^)]*)\))|(string|number|boolean|object|array|null))(\?|!)$/);
    if (!match) throw new SyntaxError(`Invalid contract line ${index + 1}: ${rawLine}`);
    const [, field, , enumText, simpleType, marker] = match;
    fields.set(field, {
      field,
      type: enumText === undefined ? simpleType : 'enum',
      required: marker === '!',
      values: enumText === undefined ? undefined : enumText.split('|')
    });
  }
  return fields;
}

function readPath(value, path) {
  let current = value;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) {
      return { present: false };
    }
    current = current[part];
  }
  return { present: true, value: current };
}

function valueType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function topLevelFields(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.keys(value);
}

export function diff(oldObj, newObj, contract) {
  const findings = [];
  const fields = contract instanceof Map ? contract : new Map(Object.entries(contract ?? {}));
  const oldRoot = oldObj && typeof oldObj === 'object' && !Array.isArray(oldObj) ? oldObj : {};
  const newRoot = newObj && typeof newObj === 'object' && !Array.isArray(newObj) ? newObj : {};

  for (const field of topLevelFields(newRoot)) {
    if (!fields.has(field)) findings.push({ kind: 'invented', field, detail: 'Field is not declared in the contract.' });
  }

  for (const [field, spec] of fields) {
    const definition = typeof spec === 'string' ? { type: spec, required: false } : spec;
    const previous = readPath(oldRoot, field);
    const current = readPath(newRoot, field);
    if (!current.present) {
      if (definition.required) findings.push({ kind: 'missing_required', field, detail: 'Required field is missing.' });
      else findings.push({ kind: 'missing_optional', field, detail: 'Optional field is missing.' });
      continue;
    }

    if (definition.type === 'enum' && !definition.values.includes(current.value)) {
      findings.push({ kind: 'enum_drift', field, detail: `Value must be one of: ${definition.values.join(', ')}.` });
    } else if (definition.type !== 'enum' && valueType(current.value) !== definition.type) {
      findings.push({ kind: 'type_changed', field, detail: `Expected ${definition.type}; received ${valueType(current.value)}.` });
    }

    if (previous.present && !Object.is(previous.value, current.value) &&
        (current.value === null || typeof current.value !== 'object') &&
        (previous.value === null || typeof previous.value !== 'object')) {
      findings.push({ kind: 'value_changed', field, detail: 'Value changed.' });
    }
  }
  return findings;
}

export function classify(findings) {
  if (findings.some(({ kind }) => ['missing_required', 'invented', 'enum_drift', 'prose_instead_of_json'].includes(kind))) return 'BREAKING';
  if (findings.some(({ kind }) => ['value_changed', 'type_changed'].includes(kind))) return 'DEGRADED';
  return 'SAFE';
}
