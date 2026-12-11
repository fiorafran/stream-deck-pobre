// Validación estricta de entrada: tipos, rangos, longitudes, patrones y sin claves desconocidas.

export class ValidationError extends Error {
  constructor(msg) { super(msg); this.status = 400; this.expose = true; }
}

/**
 * schema: { campo: { type:'string'|'number'|'integer'|'boolean'|'array'|'object', optional, min, max,
 *           maxLen, minLen, pattern, enum, items, props } }
 */
export function validate(schema, value, path = 'body') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError(`${path}: se esperaba objeto`);
  for (const k of Object.keys(value)) {
    if (!Object.hasOwn(schema, k)) throw new ValidationError(`${path}.${k}: campo no permitido`);
  }
  const out = {};
  for (const [k, rule] of Object.entries(schema)) {
    const v = value[k];
    if (v === undefined || v === null) {
      if (rule.optional) continue;
      throw new ValidationError(`${path}.${k}: obligatorio`);
    }
    out[k] = checkValue(rule, v, `${path}.${k}`);
  }
  return out;
}

function checkValue(rule, v, p) {
  switch (rule.type) {
    case 'string': {
      if (typeof v !== 'string') throw new ValidationError(`${p}: texto requerido`);
      if (v.length > (rule.maxLen ?? 256)) throw new ValidationError(`${p}: demasiado largo`);
      if (rule.minLen && v.length < rule.minLen) throw new ValidationError(`${p}: demasiado corto`);
      if (rule.pattern && !rule.pattern.test(v)) throw new ValidationError(`${p}: formato inválido`);
      if (rule.enum && !rule.enum.includes(v)) throw new ValidationError(`${p}: valor no permitido`);
      // eslint-disable-next-line no-control-regex
      if (!rule.allowControl && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) throw new ValidationError(`${p}: caracteres de control`);
      return v;
    }
    case 'number':
    case 'integer': {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError(`${p}: número requerido`);
      if (rule.type === 'integer' && !Number.isInteger(v)) throw new ValidationError(`${p}: entero requerido`);
      if (rule.min !== undefined && v < rule.min) throw new ValidationError(`${p}: mínimo ${rule.min}`);
      if (rule.max !== undefined && v > rule.max) throw new ValidationError(`${p}: máximo ${rule.max}`);
      return v;
    }
    case 'boolean':
      if (typeof v !== 'boolean') throw new ValidationError(`${p}: booleano requerido`);
      return v;
    case 'array': {
      if (!Array.isArray(v)) throw new ValidationError(`${p}: lista requerida`);
      if (v.length > (rule.maxItems ?? 50)) throw new ValidationError(`${p}: demasiados elementos`);
      return v.map((x, i) => checkValue(rule.items, x, `${p}[${i}]`));
    }
    case 'object':
      if (rule.props) return validate(rule.props, v, p);
      if (rule.any) { // objeto libre con tamaño acotado (p. ej. layouts de UI)
        const s = JSON.stringify(v);
        if (s.length > (rule.maxBytes ?? 32768)) throw new ValidationError(`${p}: demasiado grande`);
        if (typeof v !== 'object' || Array.isArray(v)) throw new ValidationError(`${p}: objeto requerido`);
        return JSON.parse(s, (key, val) => (key === '__proto__' || key === 'constructor' || key === 'prototype' ? undefined : val));
      }
      throw new ValidationError(`${p}: esquema sin props`);
    default:
      throw new ValidationError(`${p}: tipo de regla desconocido`);
  }
}

export const ID = { type: 'string', pattern: /^[A-Za-z0-9_.:-]{1,80}$/, maxLen: 80 };
export const B64URL = (max = 512) => ({ type: 'string', pattern: /^[A-Za-z0-9_-]+$/, maxLen: max });
