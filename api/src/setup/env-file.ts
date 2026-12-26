import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

// These characters mean the same in every program that reads .env. Others, such
// as # or a line break, would need quotes that each program treats differently.
const SAFE_VALUE = /^[A-Za-z0-9._:/+=-]+$/;

/** Adds or replaces settings in .env and keeps every other line as it is. */
export async function saveSettings(path: string, settings: Record<string, string>): Promise<void> {
  let text = await readFile(path, 'utf8');
  for (const [name, value] of Object.entries(settings)) {
    // The message must not contain the value, because it can be a secret.
    if (!SAFE_VALUE.test(value)) {
      throw new Error(`The value of ${name} has characters that cannot be saved in .env.`);
    }
    const line = `${name}=${value}`;
    const oldLine = new RegExp(`^${name}=.*$`, 'm');
    if (oldLine.test(text)) {
      text = text.replace(oldLine, line);
    } else {
      text += `${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`;
    }
  }
  await replaceFile(path, text);
}

// Writing a second file first means that a crash cannot leave .env half written.
async function replaceFile(path: string, text: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}`;
  try {
    // 0o600: only the owner of the file may read it.
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
