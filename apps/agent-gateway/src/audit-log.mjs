import { mkdir, appendFile } from 'node:fs/promises';
import path from 'node:path';

export class AuditLogger {
  /**
   * @param {{ logPath: string }} input
   */
  constructor(input) {
    this.logPath = input.logPath;
  }

  /**
   * @param {Record<string, unknown>} event
   */
  async write(event) {
    const line = JSON.stringify({
      time: new Date().toISOString(),
      ...event,
    });
    await mkdir(path.dirname(this.logPath), { recursive: true });
    await appendFile(this.logPath, `${line}\n`, 'utf8');
    return {
      logged: true,
      logPath: this.logPath,
    };
  }
}
