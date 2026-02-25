import { readFile } from 'node:fs/promises';

/**
 * @param {string} filePath
 * @returns {Promise<unknown | undefined>}
 */
export const readJsonFileIfExists = async filePath => {
  try {
    const content = await readFile(filePath, 'utf8');
    return JSON.parse(content);
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return undefined;
    }
    throw error;
  }
};
