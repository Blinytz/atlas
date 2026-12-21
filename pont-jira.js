// Pont entre Jira et Atlas, chargé par le favori « Import Atlas » depuis un onglet Jira ouvert par Atlas.
// Il lit les tickets de la requête affichée par l'API de Jira (avec la session déjà ouverte),
// puis les transmet à l'onglet Atlas qui l'a ouvert. Rien n'est envoyé ailleurs.
(function () {
  if (window.__atlasPont) { window.__atlasPont.afficher('Import déjà en cours dans cet onglet.'); return; }
  const script = document.currentScript;
  const ORIGINE = script ? new URL(script.src).origin : 'https://blinytz.github.io';
  const atlas = window.opener;

  const boite = document.createElement('div');
  boite.style.cssText = 'position:fixed;top:16px;right:16px;z-index:100000;width:360px;padding:14px 16px;background:#fff;color:#172b4d;border:2px solid #425464;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.25);font:14px/1.45 Arial,sans-serif';
  boite.innerHTML = '<strong style="display:block;margin-bottom:6px">Import vers Atlas</strong><div class="atlas-texte"></div><div class="atlas-detail" style="margin-top:6px;color:#5e6c84;font-size:12.5px"></div>';
  const croix = document.createElement('button');
  croix.textContent = '×';
  croix.title = 'Fermer';
  croix.style.cssText = 'position:absolute;top:6px;right:8px;border:0;background:none;font-size:20px;line-height:1;color:#5e6c84;cursor:pointer';
  croix.onclick = () => { boite.remove(); window.__atlasPont = null; };
  boite.style.position = 'fixed';
  boite.appendChild(croix);
  document.body.appendChild(boite);
  const zone = boite.querySelector('.atlas-texte');
  const detail = boite.querySelector('.atlas-detail');
  const afficher = (texte, sousTexte = '') => { zone.textContent = texte; detail.textContent = sousTexte; };
  const fermer = (texte) => {
    afficher(texte);
    const b = document.createElement('button');
    b.textContent = 'Fermer cet onglet';
    b.style.cssText = 'margin-top:10px;padding:6px 12px;border:0;border-radius:4px;background:#425464;color:#fff;cursor:pointer';
    b.onclick = () => { window.close(); boite.remove(); };
    boite.appendChild(b);
  };
  window.__atlasPont = { afficher };

  if (!atlas || atlas.closed) {
    afficher(/jira/i.test(location.hostname) ? "Cet onglet Jira n'a pas été ouvert par Atlas." : "Ce favori se lance depuis l'onglet Jira ouvert par Atlas.", "Dans Atlas, page Importer, clique sur « Ouvrir Jira pour l'import », puis clique sur le favori dans l'onglet Jira qui s'ouvre.");
    window.__atlasPont = null;
    return;
  }
  const jql = new URLSearchParams(location.search).get('jql');
  if (!jql) { afficher('Aucune requête dans cette page.', "Relance l'import depuis Atlas."); window.__atlasPont = null; return; }

  const contexte = (window.AJS && typeof window.AJS.contextPath === 'function' && window.AJS.contextPath())
    || location.pathname.replace(/\/(issues|browse|secure|projects|plugins)(\/.*)?$/, '');
  const racine = location.origin + contexte;
  const api = `${racine}/rest/api/2`;

  async function lire(adresse) {
    const r = await fetch(adresse, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`Jira a répondu ${r.status} (${adresse.replace(api, '')})`);
    return r.json();
  }
  async function chercher(requete, champs, expand) {
    const tout = [];
    let noms = {};
    for (let debut = 0; ;) {
      const p = await lire(`${api}/search?jql=${encodeURIComponent(requete)}&startAt=${debut}&maxResults=100&fields=${champs}${expand ? `&expand=${expand}` : ''}`);
      noms = { ...noms, ...(p.names || {}) };
      tout.push(...p.issues);
      if (champs !== 'key') afficher('Lecture des tickets…', `${tout.length} sur ${p.total}`);
      debut += p.issues.length;
      if (!p.issues.length || debut >= p.total) break;
    }
    return { tickets: tout, noms };
  }

  // Réponses d'Atlas : accusé de réception, demandes de pièces jointes, fin d'import
  let attenteAccuse = null;
  let attentePiece = null;
  window.addEventListener('message', async (e) => {
    if (e.source !== atlas || e.origin !== ORIGINE) return;
    const m = e.data || {};
    if (m.type === 'atlas-recu') { if (attenteAccuse) attenteAccuse(); afficher('Atlas enregistre les tickets…'); }
    else if (m.type === 'atlas-etape') afficher(m.texte || '', m.detail || '');
    else if (m.type === 'atlas-piece-ok') { if (attentePiece) attentePiece(); }
    else if (m.type === 'atlas-pieces') envoyerPieces(m.pieces || []);
    else if (m.type === 'atlas-fini') { fermer(m.texte || 'Import terminé.'); window.__atlasPont = null; }
    else if (m.type === 'atlas-erreur') { afficher('Atlas a signalé une erreur.', m.texte || ''); window.__atlasPont = null; }
  });

  async function envoyerPieces(pieces) {
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      afficher('Copie des pièces jointes…', `${i + 1} sur ${pieces.length}`);
      let fichier = null;
      let erreur = null;
      try {
        const r = await fetch(p.url, { credentials: 'same-origin' });
        if (!r.ok) throw new Error(`réponse ${r.status}`);
        fichier = await r.blob();
      } catch (ex) { erreur = ex.message; }
      const accuse = new Promise((ok) => { attentePiece = ok; setTimeout(ok, 60000); });
      atlas.postMessage({ type: 'atlas-piece', url: p.url, fichier, erreur }, ORIGINE);
      await accuse;
    }
    atlas.postMessage({ type: 'atlas-pieces-fin' }, ORIGINE);
  }

  (async () => {
    try {
      afficher('Lecture des tickets…');
      const moi = await lire(`${api}/myself`);
      const { tickets, noms } = await chercher(jql, '*all', 'names');
      for (let i = 0; i < tickets.length; i++) {
        const c = tickets[i].fields.comment;
        if (c && c.total > (c.comments || []).length) {
          afficher('Lecture des commentaires…', tickets[i].key);
          tickets[i].fields.comment = await lire(`${api}/issue/${tickets[i].key}/comment?maxResults=1000`);
        }
      }
      let observes = [];
      try {
        const sansTri = jql.replace(/\s+ORDER\s+BY[\s\S]*$/i, '');
        observes = (await chercher(`(${sansTri}) AND watcher = currentUser()`, 'key')).tickets.map((t) => t.key);
      } catch (ex) { /* sans la liste des tickets observés, Atlas filtre sur les autres critères */ }
      afficher('Envoi à Atlas…', `${tickets.length} tickets`);
      const accuse = new Promise((ok, ko) => { attenteAccuse = ok; setTimeout(() => ko(new Error("Atlas n'a pas répondu. Vérifie que l'onglet Atlas est toujours ouvert sur la page Importer.")), 15000); });
      atlas.postMessage({ type: 'atlas-jira', version: 1, jql, racine, moi: moi.name, noms, tickets, observes }, ORIGINE);
      await accuse;
    } catch (ex) {
      afficher("L'import n'a pas pu se faire.", ex.message);
      window.__atlasPont = null;
    }
  })();
}());
