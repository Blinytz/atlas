// Lecture d'un export Jira "CSV (tous les champs)" et conversion vers le format d'Atlas.
// Module sans dépendance, utilisable dans le navigateur et dans Node (tests).

/** Analyse un texte CSV (guillemets doublés, retours à la ligne dans les champs). */
export function lireCSV(texte) {
  if (texte.charCodeAt(0) === 0xfeff) texte = texte.slice(1);
  const lignes = [];
  let ligne = [];
  let champ = '';
  let entreGuillemets = false;
  for (let i = 0; i < texte.length; i++) {
    const c = texte[i];
    if (entreGuillemets) {
      if (c === '"') {
        if (texte[i + 1] === '"') { champ += '"'; i++; } else entreGuillemets = false;
      } else champ += c;
    } else if (c === '"') entreGuillemets = true;
    else if (c === ',') { ligne.push(champ); champ = ''; }
    else if (c === '\n') { ligne.push(champ); lignes.push(ligne); ligne = []; champ = ''; }
    else if (c === '\r') { /* ignoré */ }
    else champ += c;
  }
  if (champ !== '' || ligne.length) { ligne.push(champ); lignes.push(ligne); }
  return lignes.filter((l) => l.length > 1 || (l.length === 1 && l[0] !== ''));
}

const MOIS = {
  'janv.': 1, 'févr.': 2, 'mars': 3, 'avr.': 4, 'mai': 5, 'juin': 6,
  'juil.': 7, 'août': 8, 'sept.': 9, 'oct.': 10, 'nov.': 11, 'déc.': 12,
  // variantes anglaises, au cas où la langue de l'export change
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/** "07/déc./26 9:47 AM" vers { date: "2026-12-07", iso: "2026-12-07T09:47:00" } (heure locale). */
export function lireDate(valeur) {
  if (!valeur) return null;
  const m = valeur.trim().match(/^(\d{1,2})\/([^/]+)\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})\s*([AP]M)?)?/i);
  if (!m) return null;
  const mois = MOIS[m[2].toLowerCase()];
  if (!mois) return null;
  let annee = Number(m[3]);
  if (annee < 100) annee += 2000;
  let heure = m[4] ? Number(m[4]) : 0;
  const minute = m[5] ? Number(m[5]) : 0;
  if (m[6]) {
    const pm = m[6].toUpperCase() === 'PM';
    if (pm && heure < 12) heure += 12;
    if (!pm && heure === 12) heure = 0;
  }
  const p = (n) => String(n).padStart(2, '0');
  const date = `${annee}-${p(mois)}-${p(Number(m[1]))}`;
  return { date, iso: `${date}T${p(heure)}:${p(minute)}:00` };
}

/** Convertit une date-heure locale "AAAA-MM-JJTHH:MM:SS" en horodatage ISO avec fuseau. */
function versHorodatage(d) {
  if (!d) return null;
  const local = new Date(d.iso);
  return Number.isNaN(local.getTime()) ? null : local.toISOString();
}

const CHAMPS_IGNORES = new Set([
  'Motif WMS', 'Suivi de dossier', "Description de l'anomalie", 'Classement', 'Classement (Obsolète)',
  'Global Rank', 'Question Support IT - Bloqué ou non', 'Question Support IT - Nb personnes impactées',
  'Nombre tests KO', 'Criticité du risque', 'Type de demande DB Acteos', 'Dernier Commentaire',
  'Criticité', 'Priorité métier', 'Filiales concernées', 'Observateurs', 'Utilisateurs Autorisés',
  'Epic Link', 'Epic Colour', 'PercentDone',
]);

/** Empreinte courte et stable d'un texte (FNV-1a 64 bits en deux moitiés), suffisante pour dédoublonner. */
export function empreinte(texte) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < texte.length; i++) {
    const c = texte.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((c << 5) | (c >>> 3)) ^ i, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * Transforme le contenu d'un export Jira.
 * Retourne { tickets, liens, notes, piecesJointes, nommes } où nommes est la liste des clés
 * des tickets sur lesquels l'identifiant donné est responsable, rapporteur ou observateur.
 */
export function convertirExport(texte, identifiant) {
  const lignes = lireCSV(texte);
  if (lignes.length < 2) throw new Error('Le fichier est vide ou illisible.');
  const entetes = lignes[0].map((e) => e.trim());
  if (!entetes.includes('Clé de ticket')) {
    throw new Error('Colonne "Clé de ticket" introuvable. Le fichier doit être un export Jira "CSV (tous les champs)".');
  }
  const index = new Map();
  entetes.forEach((e, i) => { if (!index.has(e)) index.set(e, []); index.get(e).push(i); });
  const valeurs = (l, nom) => (index.get(nom) || []).map((i) => (l[i] || '').trim()).filter(Boolean);
  const une = (l, nom) => valeurs(l, nom)[0] || null;

  const tickets = [];
  const liens = [];
  const notes = [];
  const piecesJointes = [];
  const nommes = [];

  for (const l of lignes.slice(1)) {
    const cle = une(l, 'Clé de ticket');
    if (!cle) continue;

    const champs = {};
    for (const [nom, positions] of index) {
      const m = nom.match(/^Champs personnalisés \((.+)\)$/);
      if (!m || CHAMPS_IGNORES.has(m[1])) continue;
      const v = positions.map((i) => (l[i] || '').trim()).filter(Boolean);
      if (v.length) champs[m[1]] = v.length === 1 ? v[0] : v;
    }
    const observateurs = [...new Set([...valeurs(l, 'Gérer les observateurs'), ...valeurs(l, 'Champs personnalisés (Observateurs)')])];
    if (observateurs.length) champs.Observateurs = observateurs;

    const criticite = Number.parseInt(une(l, 'Champs personnalisés (Criticité)') || '', 10);
    const echeance = lireDate(une(l, "Date d'échéance"));
    const responsable = une(l, 'Responsable');
    const rapporteur = une(l, 'Rapporteur');

    tickets.push({
      cle,
      projet: une(l, 'Clé de projet') || cle.split('-')[0],
      resume: une(l, 'Résumé'),
      type: une(l, 'Type de ticket'),
      etat_jira: une(l, 'Etat'),
      responsable,
      rapporteur,
      priorite: une(l, 'Priorité'),
      priorite_metier: une(l, 'Champs personnalisés (Priorité métier)'),
      criticite: Number.isNaN(criticite) ? null : criticite,
      echeance: echeance ? echeance.date : null,
      cree_le: versHorodatage(lireDate(une(l, 'Création'))),
      maj_jira: versHorodatage(lireDate(une(l, 'Mise à jour'))),
      resolu_le: versHorodatage(lireDate(une(l, 'Résolue'))),
      descriptif: une(l, 'Descriptif'),
      champs,
      etiquettes: valeurs(l, 'Etiquettes'),
      composants: valeurs(l, 'Composants'),
      filiales: valeurs(l, 'Champs personnalisés (Filiales concernées)'),
    });

    if (identifiant && (responsable === identifiant || rapporteur === identifiant || observateurs.includes(identifiant))) {
      nommes.push(cle);
    }

    for (const [nom, positions] of index) {
      let type = null;
      const m = nom.match(/^Lien de ticket (?:sortant|entrant) \((.+)\)$/);
      if (m) type = m[1];
      else if (nom === 'Champs personnalisés (Epic Link)') type = 'Epic Link';
      if (!type) continue;
      for (const i of positions) {
        const cible = (l[i] || '').trim();
        if (/^[A-Z][A-Z0-9]*-\d+$/.test(cible) && cible !== cle) liens.push({ source: cle, cible, type });
      }
    }

    for (const brut of valeurs(l, 'Commentaire')) {
      const m = brut.match(/^([^;]*);([^;]*);([\s\S]*)$/);
      const d = m ? lireDate(m[1]) : null;
      const texteNote = (m && d ? m[3] : brut).trim();
      if (!texteNote) continue;
      const auteur = m && d ? m[2].trim() : null;
      const date = versHorodatage(d);
      notes.push({
        ticket_cle: cle,
        date_note: date || new Date().toISOString(),
        auteur,
        provenance: 'jira',
        texte: texteNote,
        empreinte: empreinte(`${d ? d.iso : ''}|${auteur || ''}|${texteNote}`),
      });
    }

    for (const brut of valeurs(l, 'Pièce jointe')) {
      const parts = brut.split(';');
      const d = lireDate(parts[0]);
      if (d && parts.length >= 4) {
        piecesJointes.push({ ticket_cle: cle, date_pj: versHorodatage(d), auteur: parts[1], nom: parts.slice(2, -1).join(';'), url: parts[parts.length - 1] });
      } else {
        piecesJointes.push({ ticket_cle: cle, date_pj: null, auteur: null, nom: brut, url: brut });
      }
    }
  }

  const dedoublonner = (liste, cleDe) => [...new Map(liste.map((x) => [cleDe(x), x])).values()];
  return {
    tickets: dedoublonner(tickets, (t) => t.cle),
    liens: dedoublonner(liens, (x) => `${x.source}|${x.cible}|${x.type}`),
    notes: dedoublonner(notes, (n) => `${n.ticket_cle}|${n.empreinte}`),
    piecesJointes: dedoublonner(piecesJointes, (p) => `${p.ticket_cle}|${p.url}`),
    nommes,
  };
}

/**
 * Choisit les tickets à garder : ceux déjà connus, ceux où l'utilisateur est nommé,
 * et ceux reliés (dans un sens ou l'autre) à l'un de ces tickets.
 * liensConnus : liens déjà en base, pour suivre aussi les liens des imports précédents.
 */
export function choisirTickets(donnees, clesConnues, liensConnus = []) {
  const noyau = new Set([...clesConnues, ...donnees.nommes]);
  const garder = new Set();
  const presentes = new Set(donnees.tickets.map((t) => t.cle));
  for (const cle of presentes) if (noyau.has(cle)) garder.add(cle);
  for (const lien of [...donnees.liens, ...liensConnus]) {
    if (noyau.has(lien.source) && presentes.has(lien.cible)) garder.add(lien.cible);
    if (noyau.has(lien.cible) && presentes.has(lien.source)) garder.add(lien.source);
  }
  return garder;
}

/** Restreint les données converties à un ensemble de clés. */
export function filtrer(donnees, cles) {
  return {
    tickets: donnees.tickets.filter((t) => cles.has(t.cle)),
    liens: donnees.liens.filter((l) => cles.has(l.source)),
    notes: donnees.notes.filter((n) => cles.has(n.ticket_cle)),
    piecesJointes: donnees.piecesJointes.filter((p) => cles.has(p.ticket_cle)),
    nommes: donnees.nommes.filter((c) => cles.has(c)),
  };
}

/** Date-heure ISO de l'API Jira vers { date, iso } en heure locale, à la minute, comme l'export CSV (même empreinte des commentaires). */
function depuisIso(valeur) {
  if (!valeur) return null;
  const d = new Date(valeur);
  if (Number.isNaN(d.getTime())) return null;
  const p = (x) => String(x).padStart(2, '0');
  const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return { date, iso: `${date}T${p(d.getHours())}:${p(d.getMinutes())}:00` };
}

/** Valeur d'un champ de l'API ramenée à du texte, comme dans l'export CSV. */
function texteChamp(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.flatMap(texteChamp);
  if (typeof v !== 'object') return [String(v)];
  if (v.value != null) return [v.child && v.child.value ? `${v.value} - ${v.child.value}` : String(v.value)];
  if (v.name != null) return [String(v.name)];
  if (v.key != null) return [String(v.key)];
  if (v.displayName != null) return [String(v.displayName)];
  return [];
}

/**
 * Transforme le paquet envoyé par le pont Jira (API REST) dans le même format que convertirExport.
 * paquet : { tickets (issues de /search), noms (id de champ vers nom), observes (clés) }.
 */
export function convertirApi(paquet, identifiant) {
  const noms = paquet.noms || {};
  const observes = new Set(paquet.observes || []);
  const tickets = [];
  const liens = [];
  const notes = [];
  const piecesJointes = [];
  const nommes = [];
  for (const issue of paquet.tickets || []) {
    const cle = issue.key;
    const f = issue.fields || {};
    const perso = (nom) => {
      const id = Object.keys(noms).find((k) => k.startsWith('customfield_') && noms[k] === nom);
      return id ? f[id] : null;
    };
    const champs = {};
    for (const [id, valeur] of Object.entries(f)) {
      if (!id.startsWith('customfield_') || !noms[id] || CHAMPS_IGNORES.has(noms[id])) continue;
      const v = texteChamp(valeur);
      if (v.length) champs[noms[id]] = v.length === 1 ? v[0] : v;
    }
    const responsable = f.assignee ? f.assignee.name : null;
    const rapporteur = f.reporter ? f.reporter.name : null;
    const criticite = Number.parseInt(texteChamp(perso('Criticité'))[0] || '', 10);
    const horodatage = (x) => { const d = depuisIso(x); return d ? versHorodatage(d) : null; };
    tickets.push({
      cle,
      projet: f.project ? f.project.key : cle.split('-')[0],
      resume: f.summary || null,
      type: f.issuetype ? f.issuetype.name : null,
      etat_jira: f.status ? f.status.name : null,
      responsable,
      rapporteur,
      priorite: f.priority ? f.priority.name : null,
      priorite_metier: texteChamp(perso('Priorité métier'))[0] || null,
      criticite: Number.isNaN(criticite) ? null : criticite,
      echeance: f.duedate || null,
      cree_le: horodatage(f.created),
      maj_jira: horodatage(f.updated),
      resolu_le: horodatage(f.resolutiondate),
      descriptif: (f.description || '').trim() || null,
      champs,
      etiquettes: f.labels || [],
      composants: (f.components || []).map((c) => c.name),
      filiales: texteChamp(perso('Filiales concernées')),
    });
    if (identifiant && (responsable === identifiant || rapporteur === identifiant || observes.has(cle))) nommes.push(cle);

    for (const l of f.issuelinks || []) {
      const autre = l.outwardIssue || l.inwardIssue;
      if (autre && autre.key && autre.key !== cle && l.type) liens.push({ source: cle, cible: autre.key, type: l.type.name });
    }
    const epic = texteChamp(perso('Epic Link'))[0];
    if (epic && /^[A-Z][A-Z0-9]*-\d+$/.test(epic) && epic !== cle) liens.push({ source: cle, cible: epic, type: 'Epic Link' });

    for (const c of (f.comment && f.comment.comments) || []) {
      const texteNote = (c.body || '').trim();
      if (!texteNote) continue;
      const d = depuisIso(c.created);
      const auteur = c.author ? c.author.name : null;
      notes.push({
        ticket_cle: cle,
        date_note: versHorodatage(d) || new Date().toISOString(),
        auteur,
        provenance: 'jira',
        texte: texteNote,
        empreinte: empreinte(`${d ? d.iso : ''}|${auteur || ''}|${texteNote}`),
      });
    }
    for (const a of f.attachment || []) {
      piecesJointes.push({ ticket_cle: cle, date_pj: horodatage(a.created), auteur: a.author ? a.author.name : null, nom: a.filename, url: a.content, taille: a.size ?? null, type_mime: a.mimeType || null });
    }
  }
  const dedoublonner = (liste, cleDe) => [...new Map(liste.map((x) => [cleDe(x), x])).values()];
  return {
    tickets: dedoublonner(tickets, (t) => t.cle),
    liens: dedoublonner(liens, (x) => `${x.source}|${x.cible}|${x.type}`),
    notes: dedoublonner(notes, (n) => `${n.ticket_cle}|${n.empreinte}`),
    piecesJointes: dedoublonner(piecesJointes, (p) => `${p.ticket_cle}|${p.url}`),
    nommes,
  };
}
