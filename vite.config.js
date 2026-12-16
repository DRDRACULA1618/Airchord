import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineConfig } from 'vite';

const registrationScript = `
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(new URL('./sw.js', document.baseURI)).catch(error => {
      console.warn('Le mode hors ligne est indisponible.', error);
    });
  }, { once: true });
}
`;

async function listPublicFiles(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(entry => {
    const file = `${prefix}${entry.name}`;
    return entry.isDirectory() ? listPublicFiles(join(directory, entry.name), `${file}/`) : file;
  }));
  return files.flat();
}

function offlineApp() {
  let publicDir;
  return {
    name: 'airchord-offline',
    apply: 'build',
    configResolved(config) {
      publicDir = config.publicDir;
    },
    transformIndexHtml() {
      return [{ tag: 'script', children: registrationScript, injectTo: 'body' }];
    },
    async writeBundle({ dir }, bundle) {
      const publicFiles = publicDir ? await listPublicFiles(publicDir) : [];
      const outputFiles = Object.keys(bundle).filter(filename => !filename.endsWith('.map'));
      const files = [...new Set(['index.html', ...publicFiles, ...outputFiles])].sort();
      const source = await readFile(new URL('./service-worker.js', import.meta.url), 'utf8');
      const hash = createHash('sha256').update(source);
      const contents = await Promise.all(files.map(file => readFile(join(dir, file))));
      for (const [index, file] of files.entries()) {
        hash.update(file).update(contents[index]);
      }
      const build = { revision: hash.digest('hex').slice(0, 20), files };
      await writeFile(join(dir, 'sw.js'), `const build = ${JSON.stringify(build)};\n${source}`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [offlineApp()],
});
