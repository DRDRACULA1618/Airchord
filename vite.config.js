import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineConfig } from 'vite';

const registrationScript = `
if ('serviceWorker' in navigator) {
  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (document.getElementById('update-banner')) return;
    const worker = navigator.serviceWorker.controller;
    const script = document.querySelector('script[type="module"][src]')?.src;
    if (!worker || !script || typeof MessageChannel === 'undefined') return;
    const channel = new MessageChannel();
    const timeout = setTimeout(() => channel.port1.close(), 3000);
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timeout);
      channel.port1.close();
      if (data?.current || document.getElementById('update-banner')) return;
      const banner = document.createElement('div');
      banner.id = 'update-banner';
      banner.className = 'update-banner';
      banner.setAttribute('role', 'status');
      const label = document.createElement('span');
      label.textContent = 'Une nouvelle version d’Airchord est disponible.';
      const refresh = document.createElement('button');
      refresh.type = 'button';
      refresh.className = 'button';
      refresh.textContent = 'Actualiser';
      refresh.addEventListener('click', () => location.reload());
      banner.append(label, refresh);
      document.body.append(banner);
    };
    worker.postMessage({ type: 'AIRCHORD_CHECK_VERSION', script }, [channel.port2]);
  });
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
