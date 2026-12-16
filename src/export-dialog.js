import './export-dialog.css';
import { icon } from './icons.js';

function canShareZip(file) {
  try {
    return typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ files: [file] }));
  } catch {
    return false;
  }
}

export function initExportDialog({ getSelection, makeFile, makeBundle, sendZip, downloadFile }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'export-dialog';
  dialog.className = 'studio-dialog export-dialog';
  dialog.setAttribute('aria-labelledby', 'export-title');
  dialog.innerHTML = `
    <div class="dialog-head">
      <h2 id="export-title">Exporter</h2>
      <button type="button" class="icon-button" data-export-close aria-label="Fermer">${icon('x')}</button>
    </div>
    <fieldset class="export-scope">
      <legend>Contenu de l’export</legend>
      <div class="export-scopes">
        <label><input type="radio" name="export-scope" value="project" checked>
          <span><strong>Projet entier</strong><small data-export-project></small></span>
        </label>
        <label><input type="radio" name="export-scope" value="track">
          <span><strong>Piste sélectionnée</strong><small data-export-track></small></span>
        </label>
      </div>
    </fieldset>
    <div class="export-actions" data-export-actions>
      <button type="button" class="button" data-export-kind="midi">${icon('download')} Télécharger MIDI</button>
      <button type="button" class="button" data-export-kind="mp3">${icon('download')} Télécharger MP3</button>
      <button type="button" class="button" data-export-kind="zip">${icon('download')} Télécharger ZIP <span>(MIDI + MP3)</span></button>
      <button type="button" class="button" data-export-kind="email">${icon('upload')} Partager le ZIP par e-mail</button>
    </div>
    <progress class="export-progress" max="1" aria-label="Progression de l’export" hidden></progress>
    <p class="export-status" role="status" aria-atomic="true"></p>
    <section class="export-share" aria-label="Partage du ZIP" hidden>
      <p class="export-filename" data-export-filename></p>
      <div data-export-native>
        <p>Choisissez votre application de messagerie dans le menu de partage.</p>
        <button type="button" class="button primary" data-export-share>${icon('upload')} Ouvrir le partage</button>
      </div>
      <div data-export-manual hidden>
        <p>Téléchargez le ZIP, puis joignez-le à votre e-mail.</p>
        <div class="export-mail-actions">
          <button type="button" class="button" data-export-save>${icon('download')} Télécharger le ZIP</button>
          <a class="button primary" data-export-mail href="mailto:">Ouvrir ma messagerie</a>
        </div>
      </div>
    </section>`;
  document.body.append(dialog);

  const find = (selector) => dialog.querySelector(selector);
  const projectRadio = find('[value="project"]');
  const trackRadio = find('[value="track"]');
  const actionGroup = find('[data-export-actions]');
  const actions = [...actionGroup.querySelectorAll('button')];
  const progress = find('progress');
  const status = find('[role="status"]');
  const sharePanel = find('.export-share');
  const nativePanel = find('[data-export-native]');
  const manualPanel = find('[data-export-manual]');
  const shareButton = find('[data-export-share]');
  const saveButton = find('[data-export-save]');
  let run;

  function isCurrent(current) {
    return current === run && dialog.open;
  }

  function announce(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('is-error', error);
  }

  function setBusy(busy) {
    run.busy = busy;
    projectRadio.disabled = busy;
    trackRadio.disabled = busy || !run.selection.hasTrack;
    actionGroup.setAttribute('aria-busy', String(busy));
    actions.forEach((button) => { button.disabled = busy; });
    shareButton.disabled = busy;
  }

  function updateProgress(current, value) {
    if (!isCurrent(current)) return;
    const fraction = typeof value === 'number' ? value : value?.fraction;
    if (Number.isFinite(fraction)) {
      progress.value = Math.max(0, Math.min(1, fraction > 1 ? fraction / 100 : fraction));
    }
    const message = typeof value === 'string' ? value : value?.message;
    if (message) announce(message);
  }

  function showShareFile(current, file) {
    current.attachment = file;
    find('[data-export-filename]').textContent = file.name;
    const title = current.scope === 'track' ? current.selection.trackName : current.selection.projectName;
    find('[data-export-mail]').href = `mailto:?subject=${encodeURIComponent(title ? `Airchord — ${title}` : 'Export Airchord')}`;
    const nativeShare = canShareZip(file);
    nativePanel.hidden = !nativeShare;
    manualPanel.hidden = nativeShare;
    sharePanel.hidden = false;
    return nativeShare ? shareButton : saveButton;
  }

  async function exportAction(button) {
    const current = run;
    if (!current || current.busy) return;
    const action = button.dataset.exportKind;
    const kind = action === 'email' ? 'zip' : action;
    const key = `${current.scope}:${kind}`;
    let focus = button;

    sharePanel.hidden = true;
    setBusy(true);
    try {
      let file = current.files.get(key);
      if (!file) {
        announce(kind === 'midi' ? 'Préparation du MIDI…' : 'Rendu audio en cours…');
        progress.removeAttribute('value');
        progress.hidden = false;
        const onProgress = (value) => updateProgress(current, value);
        file = await (kind === 'zip'
          ? makeBundle(current.scope, onProgress)
          : makeFile(current.scope, kind, onProgress));
        if (!isCurrent(current)) return;
        current.files.set(key, file);
      }

      if (action === 'email') {
        announce('Le ZIP est prêt à partager.');
        focus = showShareFile(current, file);
      } else {
        await downloadFile(file, file.name);
        if (isCurrent(current)) announce(`Téléchargement lancé pour ${file.name}.`);
      }
    } catch (error) {
      if (isCurrent(current)) announce(error?.message || 'Impossible de préparer cet export.', true);
    } finally {
      if (isCurrent(current)) {
        progress.hidden = true;
        setBusy(false);
        focus.focus();
      }
    }
  }

  find('[data-export-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (!dialog.open) run = undefined;
  });
  dialog.addEventListener('change', (event) => {
    if (event.target.name !== 'export-scope' || !run) return;
    run.scope = event.target.value;
    sharePanel.hidden = true;
    announce();
  });
  actions.forEach((button) => {
    button.addEventListener('click', () => { void exportAction(button); });
  });
  shareButton.addEventListener('click', async () => {
    const current = run;
    if (!current?.attachment || current.busy) return;

    setBusy(true);
    let shared = false;
    let cancelled = false;
    try {
      shared = await sendZip(current.attachment);
    } catch (error) {
      cancelled = error?.name === 'AbortError';
    } finally {
      if (isCurrent(current)) setBusy(false);
    }
    if (!isCurrent(current)) return;
    if (shared || cancelled) {
      announce(cancelled ? 'Partage annulé.' : 'Le ZIP a été transmis au menu de partage.');
      shareButton.focus();
    } else {
      nativePanel.hidden = true;
      manualPanel.hidden = false;
      announce();
      saveButton.focus();
    }
  });
  saveButton.addEventListener('click', async () => {
    const current = run;
    const file = current?.attachment;
    if (!file) return;
    try {
      await downloadFile(file, file.name);
      if (isCurrent(current)) announce(`Téléchargement lancé pour ${file.name}.`);
    } catch (error) {
      if (isCurrent(current)) announce(error?.message || 'Impossible de télécharger le ZIP.', true);
    }
  });

  return {
    open() {
      if (dialog.open) return;
      const selection = getSelection();
      run = { selection, scope: 'project', files: new Map(), busy: false };
      projectRadio.checked = true;
      find('[data-export-project]').textContent = selection.projectName;
      find('[data-export-track]').textContent = selection.trackName || 'Aucune piste sélectionnée';
      setBusy(false);
      progress.hidden = true;
      sharePanel.hidden = true;
      announce();
      dialog.showModal();
    },
  };
}
