import { isRecord } from './json-utils.mjs';

/**
 * @typedef {{ path: string; message: string }} ValidationError
 */

/**
 * @param {Record<string, unknown>} schema
 * @param {unknown} value
 * @returns {{ valid: boolean; errors: ValidationError[] }}
 */
export const validateAgainstSchema = (schema, value) => {
  /** @type {ValidationError[]} */
  const errors = [];
  validateNode(schema, value, '$', errors);
  return {
    valid: errors.length === 0,
    errors,
  };
};

/**
 * @param {Record<string, unknown>} schema
 * @param {unknown} rawInput
 * @returns {unknown}
 */
export const coerceInputBySchema = (schema, rawInput) => {
  if (!isRecord(rawInput)) {
    return rawInput;
  }

  if (schema.type !== 'object' || !isRecord(schema.properties)) {
    return rawInput;
  }

  /** @type {Record<string, unknown>} */
  const output = {};

  for (const [key, rawValue] of Object.entries(rawInput)) {
    const propertySchemaValue = schema.properties[key];
    if (!isRecord(propertySchemaValue)) {
      output[key] = rawValue;
      continue;
    }

    output[key] = coerceValue(propertySchemaValue, rawValue);
  }

  return output;
};

/**
 * @param {Record<string, unknown>} schema
 * @param {unknown} value
 * @returns {unknown}
 */
const coerceValue = (schema, value) => {
  if (typeof value !== 'string') {
    return value;
  }

  if (schema.type === 'integer' && /^-?\d+$/.test(value)) {
    return Number.parseInt(value, 10);
  }

  if (schema.type === 'number' && /^-?\d+(\.\d+)?$/.test(value)) {
    return Number.parseFloat(value);
  }

  if (schema.type === 'boolean') {
    if (value === 'true') {
      return true;
    }
    if (value === 'false') {
      return false;
    }
  }

  return value;
};

/**
 * @param {Record<string, unknown>} schema
 * @param {unknown} value
 * @param {string} path
 * @param {ValidationError[]} errors
 */
const validateNode = (schema, value, path, errors) => {
  if ('const' in schema && value !== schema.const) {
    errors.push({ path, message: `Expected constant ${String(schema.const)}` });
    return;
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push({ path, message: `Expected one of enum values` });
    return;
  }

  const type = typeof schema.type === 'string' ? schema.type : undefined;

  if (type) {
    const typeOk = isType(type, value);
    if (!typeOk) {
      errors.push({ path, message: `Expected type ${type}` });
      return;
    }
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push({ path, message: `String shorter than minLength ${schema.minLength}` });
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push({ path, message: `String longer than maxLength ${schema.maxLength}` });
    }
    if (typeof schema.pattern === 'string') {
      const regex = new RegExp(schema.pattern);
      if (!regex.test(value)) {
        errors.push({ path, message: `String does not match pattern` });
      }
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push({ path, message: `Number below minimum ${schema.minimum}` });
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push({ path, message: `Number above maximum ${schema.maximum}` });
    }
    if (schema.type === 'integer' && !Number.isInteger(value)) {
      errors.push({ path, message: 'Expected integer' });
    }
  }

  if (Array.isArray(value) && isRecord(schema.items)) {
    value.forEach((item, index) => validateNode(schema.items, item, `${path}[${index}]`, errors));
  }

  if (isRecord(value)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (typeof key === 'string' && !(key in value)) {
        errors.push({ path: `${path}.${key}`, message: 'Missing required property' });
      }
    }

    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [key, propertyValue] of Object.entries(properties)) {
      if (!(key in value)) {
        continue;
      }

      if (isRecord(propertyValue)) {
        validateNode(propertyValue, value[key], `${path}.${key}`, errors);
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) {
          errors.push({ path: `${path}.${key}`, message: 'Unexpected property' });
        }
      }
    }
  }
};

/**
 * @param {string} type
 * @param {unknown} value
 */
const isType = (type, value) => {
  if (type === 'object') {
    return isRecord(value);
  }
  if (type === 'array') {
    return Array.isArray(value);
  }
  if (type === 'integer') {
    return typeof value === 'number' && Number.isInteger(value);
  }
  if (type === 'number') {
    return typeof value === 'number' && Number.isFinite(value);
  }
  if (type === 'string') {
    return typeof value === 'string';
  }
  if (type === 'boolean') {
    return typeof value === 'boolean';
  }
  return true;
};
