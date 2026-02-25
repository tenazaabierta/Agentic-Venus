import path from 'node:path';

import { readJsonFileIfExists } from './file-utils.mjs';
import { schemasDir, repoRoot } from './pathing.mjs';

/**
 * @typedef {{ filePath: string; schema: Record<string, unknown> }} SchemaEntry
 */

export class SchemaRegistry {
  constructor() {
    /** @type {Map<string, SchemaEntry>} */
    this.cache = new Map();
  }

  /**
   * @param {string} schemaRef
   * @returns {Promise<Record<string, unknown>>}
   */
  async get(schemaRef) {
    const normalized = schemaRef.replace(/\\/g, '/');
    const existing = this.cache.get(normalized);
    if (existing) {
      return existing.schema;
    }

    const absolutePath = normalized.startsWith('agent/schemas/')
      ? path.join(repoRoot, normalized)
      : path.join(schemasDir, normalized);

    const schema = await readJsonFileIfExists(absolutePath);
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
      throw new Error(`Schema not found or invalid: ${schemaRef}`);
    }

    this.cache.set(normalized, {
      filePath: absolutePath,
      schema: /** @type {Record<string, unknown>} */ (schema),
    });

    return /** @type {Record<string, unknown>} */ (schema);
  }
}
