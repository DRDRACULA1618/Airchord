import './accounts.css';
import { icon } from './icons.js';

const accountIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg>';
const authTitles = {
  login: ['Connexion', 'Connectez-vous pour retrouver vos idées sur vos appareils.', 'Se connecter'],
  register: ['Créer un compte', 'Utilisez votre invitation pour rejoindre Airchord. L’administrateur peut consulter les projets des membres.', 'Créer mon compte'],
  setup: ['Créer le compte administrateur', 'Utilisez le code de configuration de votre serveur Airchord.', 'Créer le compte'],
};

function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(text, className = 'button') {
  const control = element('button', className, text);
  control.type = 'button';
  return control;
}

function json(method, data) {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  };
}

function dateLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '' : date.toLocaleDateString('fr-FR', {
    day: 'numeric', month: 'long', year: 'numeric',
  });
}

function inviteLink(token) {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('invite', token);
  return url.href;
}

export function initAccounts({ request, onUser, onAdminProject, onImportLocal, canSwitch = () => true }) {
  const header = document.querySelector('.header-actions');
  const toggle = button('', 'button account-toggle');
  toggle.innerHTML = accountIcon + '<span>Connexion</span>';
  toggle.hidden = true;
  toggle.setAttribute('aria-haspopup', 'dialog');
  header.insertBefore(toggle, header.querySelector('.export-button'));

  const dialog = document.createElement('dialog');
  dialog.className = 'studio-dialog account-dialog';
  dialog.setAttribute('aria-labelledby', 'account-title');
  dialog.innerHTML = `<header class="dialog-head">
    <div><h2 id="account-title"></h2><p class="account-subtitle"></p></div>
    <button type="button" class="icon-button account-close" aria-label="Fermer">${icon('x')}</button>
  </header>
  <p class="account-message" role="status" hidden></p>
  <p class="account-error" role="alert" hidden></p>
  <div class="account-content"></div>`;
  document.body.append(dialog);

  const title = dialog.querySelector('#account-title');
  const subtitle = dialog.querySelector('.account-subtitle');
  const content = dialog.querySelector('.account-content');
  const message = dialog.querySelector('.account-message');
  const error = dialog.querySelector('.account-error');
  let invitation = new URL(location.href).searchParams.get('invite') || '';
  let user = null;
  let connected = false;
  let setupAvailable = false;
  let mode = invitation ? 'register' : 'login';
  let adminSection = 'members';
  let owner = null;
  let newInvite = null;
  let adminRequest = 0;
  let switching = false;

  function feedback(text = '', failure = false) {
    error.textContent = failure ? text : '';
    error.hidden = !failure || !text;
    message.textContent = failure ? '' : text;
    message.hidden = failure || !text;
  }

  function report(error) {
    feedback(error?.message || 'Impossible de joindre Airchord. Réessayez dans un instant.', true);
  }

  async function action(control, run) {
    control.disabled = true;
    feedback();
    try {
      await run();
    } catch (error) {
      report(error);
    } finally {
      control.disabled = false;
    }
  }

  async function switchSession(control, run) {
    if (switching) return;
    if (!canSwitch()) {
      feedback('Terminez la prise en cours avant de changer de profil.', true);
      return;
    }
    switching = true;
    try {
      await action(control, run);
    } finally {
      switching = false;
    }
  }

  function refreshHeader() {
    toggle.hidden = !connected;
    const label = user ? 'Mon compte' : 'Connexion';
    toggle.querySelector('span').textContent = label;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }

  async function setUser(nextUser) {
    user = nextUser;
    adminSection = 'members';
    owner = null;
    newInvite = null;
    mode = 'login';
    if (user) {
      setupAvailable = false;
      if (invitation) {
        const url = new URL(location.href);
        url.searchParams.delete('invite');
        history.replaceState(history.state, '', url);
        invitation = '';
      }
    }
    refreshHeader();
    if (dialog.open) render();
    await onUser(user);
  }

  function tab(text, selected, handler) {
    const control = button(text, 'account-tab');
    control.setAttribute('aria-pressed', String(selected));
    control.addEventListener('click', handler);
    return control;
  }

  function authView() {
    const [heading, description, submitLabel] = authTitles[mode];
    title.textContent = heading;
    subtitle.textContent = description;
    const form = element('form', 'account-form');
    const newAccount = mode !== 'login';
    form.innerHTML = `
      ${newAccount ? '<label>Nom<input name="name" autocomplete="name" maxlength="72" required></label>' : ''}
      <label>Adresse e-mail<input name="email" type="email" autocomplete="username" required></label>
      <label>Mot de passe<input name="password" type="password" autocomplete="${newAccount ? 'new-password' : 'current-password'}" ${newAccount ? 'minlength="10"' : ''} required>${newAccount ? '<small>Au moins 10 caractères</small>' : ''}</label>
      ${newAccount ? `<label>${mode === 'setup' ? 'Code de configuration' : 'Code d’invitation'}<input name="token" autocomplete="off" autocapitalize="none" spellcheck="false" required></label>` : ''}
      <button type="submit" class="button primary">${submitLabel}</button>`;
    if (mode === 'register') form.elements.token.value = invitation;
    const submit = form.querySelector('[type="submit"]');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const endpoint = mode;
      const data = Object.fromEntries(new FormData(form));
      switchSession(submit, async () => {
        const response = await request(`/api/${endpoint}`, json('POST', data));
        await setUser(response.user);
        dialog.close();
      });
    });
    const tabs = element('nav', 'account-tabs');
    tabs.setAttribute('aria-label', 'Accès au compte');
    for (const [view, label] of [['login', 'Connexion'], ['register', 'Invitation'], ...(setupAvailable ? [['setup', 'Configuration']] : [])]) {
      tabs.append(tab(label, mode === view, () => {
        if (submit.disabled) return;
        mode = view;
        render();
        content.querySelector('input')?.focus();
      }));
    }
    content.append(tabs, form);
  }

  function addRow(list, heading, description, control) {
    const row = element('li', 'account-row');
    const copy = element('div', 'account-row-copy');
    copy.append(element('strong', '', heading));
    if (description) copy.append(element('small', '', description));
    row.append(copy);
    if (control) row.append(control);
    list.append(row);
  }

  function adminList(panel, rows, empty) {
    if (!rows.length) panel.append(element('p', 'account-muted', empty));
    const list = element('ul', 'account-list');
    panel.append(list);
    return list;
  }

  async function showMembers(panel, current) {
    if (owner) {
      const back = button('← Membres', 'button account-small');
      back.addEventListener('click', () => {
        owner = null;
        render();
      });
      const member = owner;
      panel.replaceChildren(back, element('h4', 'account-section-heading', `Idées de ${member.name || member.email}`));
      const { projects } = await request(`/api/admin/users/${encodeURIComponent(member.id)}/projects`);
      if (!current()) return;
      const list = adminList(panel, projects, 'Ce membre n’a pas encore enregistré d’idée.');
      for (const { project, updatedAt } of projects) {
        const open = button('Ouvrir', 'button account-small');
        open.setAttribute('aria-label', `Ouvrir ${project.name}`);
        open.addEventListener('click', () => {
          switchSession(open, async () => {
            await onAdminProject({ owner: member, project });
            dialog.close();
          });
        });
        addRow(list, project.name, dateLabel(updatedAt), open);
      }
      return;
    }

    const { users } = await request('/api/users');
    if (!current()) return;
    panel.replaceChildren();
    const list = adminList(panel, users, 'Aucun membre pour le moment.');
    for (const member of users) {
      const open = button('Voir les idées', 'button account-small');
      open.setAttribute('aria-label', `Voir les idées de ${member.name || member.email}`);
      open.addEventListener('click', () => {
        owner = member;
        render();
      });
      const details = member.role === 'admin' ? `${member.email} · Administration` : member.email;
      addRow(list, member.name || member.email, details, open);
    }
  }

  function inviteStatus(invite) {
    if (invite.revokedAt) return 'Révoquée';
    if (invite.expiresAt && new Date(invite.expiresAt) <= new Date()) return 'Expirée';
    return 'Active';
  }

  async function showInvites(panel, current) {
    const create = button('Créer un lien', 'button primary');
    create.addEventListener('click', () => {
      action(create, async () => {
        const { invite, token } = await request('/api/invites', json('POST', {}));
        newInvite = { id: invite.id, link: inviteLink(token) };
        render();
      });
    });
    const intro = element('div', 'account-invite-intro');
    intro.append(element('p', 'account-muted', 'Partagez un lien valable pendant 7 jours.'), create);
    panel.replaceChildren(intro);
    if (newInvite) {
      const share = element('div', 'account-invite-share');
      const label = element('label', '', 'Lien d’invitation');
      const input = document.createElement('input');
      input.value = newInvite.link;
      input.readOnly = true;
      input.id = 'airchord-invite-link';
      label.htmlFor = input.id;
      const copy = button('Copier le lien', 'button account-small');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(input.value);
          feedback('Lien copié.');
        } catch {
          input.focus();
          input.select();
          feedback('Le lien est sélectionné pour que vous puissiez le copier.');
        }
      });
      share.append(label, input, copy);
      panel.append(share);
    }
    const { invites } = await request('/api/invites');
    if (!current()) return;
    const list = adminList(panel, invites, 'Aucune invitation créée.');
    for (const invite of invites) {
      const status = inviteStatus(invite);
      let revoke;
      if (status === 'Active') {
        revoke = button('Révoquer', 'button account-small');
        revoke.addEventListener('click', () => {
          action(revoke, async () => {
            await request(`/api/invites/${encodeURIComponent(invite.id)}`, { method: 'DELETE' });
            if (newInvite?.id === invite.id) newInvite = null;
            render();
            feedback('Invitation révoquée.');
          });
        });
      }
      const date = dateLabel(invite.expiresAt);
      const usage = Number.isInteger(invite.useCount) ? `${invite.useCount} inscription${invite.useCount === 1 ? '' : 's'}` : '';
      const details = [date && `Expiration le ${date}`, usage].filter(Boolean).join(' · ');
      addRow(list, `Invitation ${status.toLowerCase()}`, details, revoke);
    }
  }

  function profileView() {
    title.textContent = 'Mon compte';
    subtitle.textContent = user.email;
    const profile = element('div', 'account-profile');
    const details = element('div', 'account-row-copy');
    details.append(
      element('strong', '', user.name),
      element('small', '', user.role === 'admin' ? 'Administrateur' : 'Membre'),
    );
    const logout = button('Se déconnecter', 'button account-small');
    logout.addEventListener('click', () => {
      switchSession(logout, async () => {
        await request('/api/logout', json('POST', {}));
        await setUser(null);
        dialog.close();
      });
    });
    profile.append(details, logout);

    const importLocal = button('Importer mes idées locales', 'button account-import');
    importLocal.addEventListener('click', () => {
      switchSession(importLocal, async () => {
        await onImportLocal();
        dialog.close();
      });
    });
    content.append(profile, importLocal);
    if (user.role !== 'admin') return;

    const section = element('section', 'account-admin');
    section.append(element('h3', '', 'Administration'));
    const tabs = element('nav', 'account-tabs');
    tabs.setAttribute('aria-label', 'Administration');
    for (const [id, name] of [['members', 'Membres'], ['invites', 'Invitations']]) {
      tabs.append(tab(name, adminSection === id, () => {
        adminSection = id;
        owner = null;
        render();
      }));
    }
    const panel = element('div', 'account-admin-content');
    panel.setAttribute('aria-busy', 'true');
    panel.append(element('p', 'account-muted', 'Chargement…'));
    section.append(tabs, panel);
    content.append(section);

    const requestId = adminRequest;
    const current = () => requestId === adminRequest;
    const load = adminSection === 'members' ? showMembers : showInvites;
    load(panel, current).catch((error) => {
      if (current()) {
        panel.querySelector('.account-muted')?.remove();
        report(error);
      }
    }).finally(() => {
      if (current()) panel.setAttribute('aria-busy', 'false');
    });
  }

  function render() {
    adminRequest += 1;
    feedback();
    content.replaceChildren();
    if (user) profileView();
    else authView();
  }

  function show() {
    if (!connected || dialog.open) return;
    render();
    dialog.showModal();
  }

  toggle.addEventListener('click', show);
  dialog.querySelector('.account-close').addEventListener('click', () => {
    if (!switching) dialog.close();
  });
  dialog.addEventListener('cancel', (event) => {
    if (switching) event.preventDefault();
  });

  const ready = (async () => {
    let session;
    try {
      session = await request('/api/session');
      if (!session || !Object.hasOwn(session, 'user')) return { connected, user };
    } catch {
      return { connected, user };
    }
    connected = true;
    user = session.user;
    setupAvailable = Boolean(session.setupAvailable);
    if (!user && !invitation && setupAvailable) mode = 'setup';
    refreshHeader();
    if (invitation && !user) show();
    try {
      await onUser(user);
    } catch (error) {
      show();
      report(error);
    }
    return { connected, user };
  })();

  return { ready, show, getUser: () => user };
}
