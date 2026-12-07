import { SUPABASE_URL, SUPABASE_CLE } from './config.js';
import { convertirExport, choisirTickets, filtrer, empreinte } from './jira.js';
import { neutraliser, rendreTexteJira, dateCourte, dateHeure } from './texte.js';

const base = window.supabase.createClient(SUPABASE_URL, SUPABASE_CLE);
const $ = (selecteur) => document.querySelector(selecteur);

const etat = {
  tickets: [],
  parCle: new Map(),
  etapes: new Map(), // état Jira -> { etape, attente }
  reglages: {},
  tri: { colonne: 'maj_jira', sens: -1 },
  recherche: null, // null, ou Map clé -> liste des endroits où le texte a été trouvé
};

const ORDRE_ETAPES = ['Demande reçue', 'Analyse', 'Avis de faisabilité', 'Spécification', 'Réalisation', 'Recette', 'Livré', 'Abandonné'];
const ETAPES_FINIES = new Set(['Livré', 'Abandonné']);
const COLONNES_LISTE = 'cle,sujet_id,projet,resume,type,etat_jira,etape_deduite,responsable,rapporteur,priorite,priorite_metier,criticite,echeance,cree_le,maj_jira,resolu_le,origine,filiales,etiquettes,main_chez';

// ---------- Outils ----------

function signaler(message) {
  const zone = $('#message-global');
  zone.textContent = message;
  zone.hidden = !message;
}

async function verifier(promesse, contexte) {
  const { data, error } = await promesse;
  if (error) throw new Error(`${contexte} : ${error.message}`);
  return data;
}

/** Lit toutes les lignes d'une table, par pages de 1000. */
async function toutLire(table, colonnes, ordre) {
  const lignes = [];
  for (let debut = 0; ; debut += 1000) {
    let requete = base.from(table).select(colonnes);
    for (const colonne of ordre.split(',')) requete = requete.order(colonne);
    const page = await verifier(requete.range(debut, debut + 999), `Lecture de ${table}`);
    lignes.push(...page);
    if (page.length < 1000) return lignes;
  }
}

function etapeDe(ticket) {
  if (ticket.etape_deduite) return { etape: ticket.etape_deduite, attente: false };
  const e = etat.etapes.get(ticket.etat_jira);
  if (!e) return { etape: null, attente: false };
  return { etape: e.etape, attente: e.attente };
}

function estOuvert(ticket) {
  if (ticket.resolu_le) return false;
  return !ETAPES_FINIES.has(etapeDe(ticket).etape);
}

function pastilleEtape(ticket) {
  const { etape, attente } = etapeDe(ticket);
  if (attente) return '<span class="pastille attente">En attente</span>';
  if (!etape) return `<span class="pastille neutre">${neutraliser(ticket.etat_jira || 'Inconnu')}</span>`;
  const classe = ETAPES_FINIES.has(etape) ? 'fini' : '';
  return `<span class="pastille ${classe}">${neutraliser(etape)}</span>`;
}

function lienJira(cle, libelle) {
  const adresse = etat.reglages.jira_adresse;
  if (!adresse) return '';
  return `<a class="lien-jira" href="${neutraliser(adresse + encodeURIComponent(cle))}" target="_blank" rel="noopener noreferrer" title="Ouvrir ${neutraliser(cle)} dans Jira">${libelle || '↗'}</a>`;
}

const aujourdhui = () => new Date().toISOString().slice(0, 10);

// ---------- Connexion ----------

async function demarrer() {
  const { data } = await base.auth.getSession();
  if (data.session) await ouvrirApplication();
  else afficherConnexion();
}

function afficherConnexion() {
  $('#application').hidden = true;
  $('#ecran-connexion').hidden = false;
}

$('#form-connexion').addEventListener('submit', async (evenement) => {
  evenement.preventDefault();
  const erreur = $('#connexion-erreur');
  erreur.textContent = '';
  const { error } = await base.auth.signInWithPassword({
    email: $('#connexion-adresse').value.trim(),
    password: $('#connexion-mdp').value,
  });
  if (error) { erreur.textContent = 'Connexion refusée. Vérifie l\'adresse et le mot de passe.'; return; }
  $('#connexion-mdp').value = '';
  await ouvrirApplication();
});

$('#deconnexion').addEventListener('click', async () => {
  await base.auth.signOut();
  location.hash = '';
  location.reload();
});

async function ouvrirApplication() {
  try {
    const etapes = await verifier(base.from('atlas_etats_jira').select('etat,etape,attente'), 'Lecture des étapes');
    if (!etapes.length) {
      await base.auth.signOut();
      afficherConnexion();
      $('#connexion-erreur').textContent = 'Ce compte n\'a pas accès à Atlas.';
      return;
    }
    etat.etapes = new Map(etapes.map((e) => [e.etat, e]));
    const reglages = await verifier(base.from('atlas_reglages').select('cle,valeur'), 'Lecture des réglages');
    etat.reglages = Object.fromEntries(reglages.map((r) => [r.cle, r.valeur]));
    await chargerTickets();
    $('#ecran-connexion').hidden = true;
    $('#application').hidden = false;
    signaler('');
    router();
  } catch (e) {
    signaler(e.message);
  }
}

// ---------- Liste des tickets ----------

async function chargerTickets() {
  etat.tickets = await toutLire('atlas_tickets', COLONNES_LISTE, 'cle');
  etat.parCle = new Map(etat.tickets.map((t) => [t.cle, t]));
  const projets = [...new Set(etat.tickets.map((t) => t.projet))].sort();
  $('#filtre-projet').innerHTML = '<option value="">Tous</option>' + projets.map((p) => `<option>${neutraliser(p)}</option>`).join('');
  $('#filtre-etape').innerHTML = '<option value="">Toutes</option>'
    + ORDRE_ETAPES.map((e) => `<option>${neutraliser(e)}</option>`).join('')
    + '<option value="__attente">En attente</option>';
}

function ticketsFiltres() {
  const portee = $('#filtre-portee').value;
  const projet = $('#filtre-projet').value;
  const etape = $('#filtre-etape').value;
  const ouverts = $('#filtre-ouverts').checked;
  const moi = etat.reglages.jira_identifiant;
  return etat.tickets.filter((t) => {
    if (etat.recherche) return etat.recherche.has(t.cle);
    if (portee === 'miens' && t.responsable !== moi) return false;
    if (portee === 'suivis' && t.origine !== 'suivi') return false;
    if (projet && t.projet !== projet) return false;
    if (ouverts && !estOuvert(t)) return false;
    if (etape) {
      const e = etapeDe(t);
      if (etape === '__attente' ? !e.attente : (e.attente || e.etape !== etape)) return false;
    }
    return true;
  });
}

function comparer(a, b) {
  const { colonne, sens } = etat.tri;
  const valeur = (t) => {
    if (colonne === 'etape') { const e = etapeDe(t); return e.attente ? 98 : (ORDRE_ETAPES.indexOf(e.etape) + 1 || 99); }
    if (colonne === 'cle') { const [p, n] = t.cle.split('-'); return `${p}-${n.padStart(7, '0')}`; }
    return t[colonne];
  };
  const va = valeur(a);
  const vb = valeur(b);
  if (va == null && vb == null) return 0;
  if (va == null) return 1; // les valeurs vides toujours à la fin
  if (vb == null) return -1;
  if (typeof va === 'number') return (va - vb) * sens;
  return String(va).localeCompare(String(vb), 'fr') * sens;
}

function afficherListe() {
  const lignes = ticketsFiltres().sort(comparer);
  const jour = aujourdhui();
  $('#tableau tbody').innerHTML = lignes.map((t) => {
    const retard = t.echeance && t.echeance < jour && estOuvert(t);
    const trouve = etat.recherche ? `<span class="trouve">Trouvé dans : ${neutraliser([...etat.recherche.get(t.cle)].join(', '))}</span>` : '';
    return `<tr data-cle="${neutraliser(t.cle)}">
      <td class="cle">${neutraliser(t.cle)}${lienJira(t.cle)}</td>
      <td>${neutraliser(t.resume || '')}${trouve}</td>
      <td>${pastilleEtape(t)}</td>
      <td class="large">${neutraliser(t.etat_jira || '')}</td>
      <td class="large">${neutraliser(t.responsable || '')}</td>
      <td class="large">${t.criticite ?? ''}</td>
      <td class="date ${retard ? 'retard' : ''}">${dateCourte(t.echeance)}</td>
      <td class="date large">${dateCourte(t.maj_jira)}</td>
    </tr>`;
  }).join('');
  $('#compteur').textContent = `${lignes.length} ticket${lignes.length > 1 ? 's' : ''}`;
  $('#vide').hidden = etat.tickets.length > 0;
  document.querySelectorAll('#tableau th').forEach((th) => {
    if (th.dataset.tri === etat.tri.colonne) th.setAttribute('aria-sort', etat.tri.sens === 1 ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  });
}

document.querySelectorAll('#tableau th').forEach((th) => th.addEventListener('click', () => {
  if (etat.tri.colonne === th.dataset.tri) etat.tri.sens *= -1;
  else etat.tri = { colonne: th.dataset.tri, sens: 1 };
  afficherListe();
}));

$('#tableau tbody').addEventListener('click', (evenement) => {
  if (evenement.target.closest('a')) return; // lien Jira : laisser le navigateur faire
  const ligne = evenement.target.closest('tr');
  if (ligne) location.hash = `#ticket/${encodeURIComponent(ligne.dataset.cle)}`;
});

['#filtre-portee', '#filtre-projet', '#filtre-etape', '#filtre-ouverts'].forEach((s) => $(s).addEventListener('change', afficherListe));

// ---------- Recherche ----------

let minuterie = null;
$('#recherche').addEventListener('input', () => {
  clearTimeout(minuterie);
  minuterie = setTimeout(rechercher, 350);
});

async function rechercher() {
  const texte = $('#recherche').value.trim();
  const zone = $('#etat-recherche');
  if (texte.length < 2) {
    etat.recherche = null;
    zone.hidden = true;
    afficherListe();
    return;
  }
  if (location.hash !== '#tickets' && !location.hash.startsWith('#ticket/')) location.hash = '#tickets';
  const trouves = new Map();
  const noter = (cle, ou) => {
    if (!etat.parCle.has(cle)) return;
    if (!trouves.has(cle)) trouves.set(cle, new Set());
    trouves.get(cle).add(ou);
  };
  const minuscule = texte.toLowerCase();
  for (const t of etat.tickets) {
    if (t.cle.toLowerCase().includes(minuscule)) noter(t.cle, 'numéro');
    else if ((t.resume || '').toLowerCase().includes(minuscule)) noter(t.cle, 'résumé');
  }
  try {
    const options = { type: 'websearch', config: 'french' };
    const motif = `%${texte.replace(/[%_\\]/g, '\\$&')}%`;
    const [tickets, notes, pieces] = await Promise.all([
      verifier(base.from('atlas_tickets').select('cle').textSearch('recherche', texte, options).limit(500), 'Recherche dans les tickets'),
      verifier(base.from('atlas_notes').select('ticket_cle').textSearch('recherche', texte, options).limit(2000), 'Recherche dans les notes'),
      verifier(base.from('atlas_pieces_jointes').select('ticket_cle').ilike('nom', motif).limit(500), 'Recherche dans les pièces jointes'),
    ]);
    if ($('#recherche').value.trim() !== texte) return; // une saisie plus récente a pris le relais
    tickets.forEach((r) => noter(r.cle, 'descriptif'));
    notes.forEach((r) => noter(r.ticket_cle, 'notes'));
    pieces.forEach((r) => noter(r.ticket_cle, 'pièces jointes'));
    zone.textContent = `Recherche de "${texte}" dans tous les tickets, sans tenir compte des filtres.`;
  } catch (e) {
    zone.textContent = `La recherche dans les textes a échoué (${e.message}). Seuls les numéros et les résumés ont été examinés.`;
  }
  zone.hidden = false;
  etat.recherche = trouves;
  afficherListe();
}

// ---------- Fiche ticket ----------

async function ouvrirFiche(cle) {
  const fiche = $('#fiche');
  const contenu = $('#fiche-contenu');
  fiche.hidden = false;
  $('#voile').hidden = false;
  contenu.innerHTML = '<p class="info">Chargement…</p>';
  try {
    const [tickets, notes, pieces, sortants, entrants] = await Promise.all([
      verifier(base.from('atlas_tickets').select('*').eq('cle', cle), 'Lecture du ticket'),
      verifier(base.from('atlas_notes').select('id,date_note,auteur,provenance,texte').eq('ticket_cle', cle).order('date_note', { ascending: false }), 'Lecture des notes'),
      verifier(base.from('atlas_pieces_jointes').select('date_pj,auteur,nom,url').eq('ticket_cle', cle).order('date_pj', { ascending: false }), 'Lecture des pièces jointes'),
      verifier(base.from('atlas_liens').select('cible,type').eq('source', cle), 'Lecture des liens'),
      verifier(base.from('atlas_liens').select('source,type').eq('cible', cle), 'Lecture des liens'),
    ]);
    const t = tickets[0];
    if (!t) { contenu.innerHTML = `<p class="info">Le ticket ${neutraliser(cle)} n'est pas dans Atlas. ${lienJira(cle, 'Ouvrir dans Jira')}</p><button type="button" data-fermer>Fermer</button>`; return; }
    contenu.innerHTML = gabaritFiche(t, notes, pieces, sortants, entrants);
    fiche.scrollTop = 0;
  } catch (e) {
    contenu.innerHTML = `<p class="erreur">${neutraliser(e.message)}</p><button type="button" data-fermer>Fermer</button>`;
  }
}

function ligneLien(cle, type) {
  const connu = etat.parCle.get(cle);
  const interne = connu
    ? `<a href="#ticket/${encodeURIComponent(cle)}">${neutraliser(cle)}</a> ${neutraliser(connu.resume || '')}`
    : `${neutraliser(cle)} <span class="pastille neutre">hors Atlas</span>`;
  return `<li><span class="pastille neutre">${neutraliser(type)}</span> ${interne}${lienJira(cle)}</li>`;
}

function gabaritFiche(t, notes, pieces, sortants, entrants) {
  const jour = aujourdhui();
  const retard = t.echeance && t.echeance < jour && estOuvert(t);
  const liste = (v) => (Array.isArray(v) ? v.join(', ') : v);
  const info = (libelle, valeur) => (valeur ? `<dt>${libelle}</dt><dd>${neutraliser(liste(valeur))}</dd>` : '');
  const champs = Object.entries(t.champs || {}).map(([nom, valeur]) =>
    `<dt>${neutraliser(nom)}</dt><dd class="texte-jira">${rendreTexteJira(liste(valeur))}</dd>`).join('');
  const liens = [...sortants.map((l) => ligneLien(l.cible, l.type)), ...entrants.map((l) => ligneLien(l.source, `${l.type} (depuis)`))].join('');
  const listeNotes = notes.map((n) => `
    <div class="note ${neutraliser(n.provenance)}">
      <div class="note-tete">${dateHeure(n.date_note)}${n.auteur ? `, ${neutraliser(n.auteur)}` : ''}${n.provenance !== 'jira' ? ` (${neutraliser(n.provenance)})` : ''}</div>
      <div class="texte-jira">${rendreTexteJira(n.texte)}</div>
    </div>`).join('');
  const listePieces = pieces.map((p) => {
    const sur = /^https?:\/\//i.test(p.url || '');
    const nom = neutraliser(p.nom);
    return `<li>${sur ? `<a href="${neutraliser(p.url)}" target="_blank" rel="noopener noreferrer">${nom}</a>` : nom} <span class="note-tete">${dateCourte(p.date_pj)}${p.auteur ? `, ${neutraliser(p.auteur)}` : ''}</span></li>`;
  }).join('');

  return `
    <div class="fiche-tete">
      <h2><span class="fiche-cle">${neutraliser(t.cle)} ${lienJira(t.cle, 'Ouvrir dans Jira ↗')}</span>${neutraliser(t.resume || '')}</h2>
      <button type="button" data-fermer aria-label="Fermer la fiche">Fermer</button>
    </div>
    <div class="pastilles">
      ${pastilleEtape(t)}
      <span class="pastille neutre">Jira : ${neutraliser(t.etat_jira || 'inconnu')}</span>
      ${t.criticite != null ? `<span class="pastille neutre">Criticité ${t.criticite}</span>` : ''}
      ${t.echeance ? `<span class="pastille ${retard ? 'alerte' : 'neutre'}">Échéance ${dateCourte(t.echeance)}</span>` : ''}
      ${t.origine === 'lie' ? '<span class="pastille neutre">Ticket lié</span>' : ''}
    </div>

    <h3>Informations</h3>
    <dl class="infos">
      ${info('Type', t.type)}${info('Responsable', t.responsable)}${info('Rapporteur', t.rapporteur)}
      ${info('Priorité', t.priorite)}${info('Priorité métier', t.priorite_metier)}
      ${info('Filiales', t.filiales?.length ? t.filiales : null)}${info('Composants', t.composants?.length ? t.composants : null)}
      ${info('Étiquettes', t.etiquettes?.length ? t.etiquettes : null)}
      ${info('Créé le', dateCourte(t.cree_le))}${info('Mis à jour le', dateHeure(t.maj_jira))}${info('Résolu le', dateCourte(t.resolu_le))}
    </dl>

    ${liens ? `<h3>Tickets liés</h3><ul class="simple">${liens}</ul>` : ''}

    <h3>Descriptif</h3>
    <details ${notes.length ? '' : 'open'}><summary>Afficher le descriptif</summary><div class="texte-jira">${rendreTexteJira(t.descriptif || 'Aucun descriptif.')}</div></details>

    <h3>Notes (${notes.length})</h3>
    <form id="form-note" data-cle="${neutraliser(t.cle)}">
      <textarea name="texte" placeholder="Ajouter une note datée (appel, décision, avancement)" required></textarea>
      <button type="submit" class="principal">Ajouter la note</button>
    </form>
    ${listeNotes || '<p class="info">Aucune note.</p>'}

    ${listePieces ? `<h3>Pièces jointes (${pieces.length})</h3><ul class="simple">${listePieces}</ul>` : ''}
    ${champs ? `<h3>Champs métier</h3><dl class="infos">${champs}</dl>` : ''}
  `;
}

function fermerFiche() {
  $('#fiche').hidden = true;
  $('#voile').hidden = true;
  if (location.hash.startsWith('#ticket/')) history.replaceState(null, '', '#tickets');
}

$('#voile').addEventListener('click', fermerFiche);
$('#fiche').addEventListener('click', (evenement) => { if (evenement.target.closest('[data-fermer]')) fermerFiche(); });
document.addEventListener('keydown', (evenement) => { if (evenement.key === 'Escape' && !$('#fiche').hidden) fermerFiche(); });

$('#fiche').addEventListener('submit', async (evenement) => {
  if (evenement.target.id !== 'form-note') return;
  evenement.preventDefault();
  const formulaire = evenement.target;
  const texte = formulaire.elements.texte.value.trim();
  if (!texte) return;
  const bouton = formulaire.querySelector('button');
  bouton.disabled = true;
  const maintenant = new Date().toISOString();
  try {
    await verifier(base.from('atlas_notes').insert({
      ticket_cle: formulaire.dataset.cle,
      date_note: maintenant,
      auteur: etat.reglages.jira_identifiant || null,
      provenance: 'saisie',
      texte,
      empreinte: empreinte(`${maintenant}|${texte}`),
    }), 'Enregistrement de la note');
    await ouvrirFiche(formulaire.dataset.cle);
  } catch (e) {
    bouton.disabled = false;
    alertePage(e.message);
  }
});

function alertePage(message) {
  signaler(message);
  setTimeout(() => signaler(''), 8000);
}

// ---------- Import ----------

function journal(ligne) {
  const zone = $('#journal-import');
  zone.hidden = false;
  zone.textContent += `${ligne}\n`;
}

async function envoyerParLots(table, lignes, options, taille = 200) {
  let inseres = 0;
  for (let i = 0; i < lignes.length; i += taille) {
    const lot = lignes.slice(i, i + taille);
    const retour = await verifier(base.from(table).upsert(lot, options).select(options.retour || '*'), `Écriture dans ${table}`);
    inseres += retour.length;
  }
  return inseres;
}

$('#lancer-import').addEventListener('click', async () => {
  const fichiers = [...$('#fichiers').files];
  if (!fichiers.length) { alertePage('Choisis au moins un fichier.'); return; }
  const bouton = $('#lancer-import');
  bouton.disabled = true;
  $('#journal-import').textContent = '';
  const toutGarder = $('#import-tout').checked;
  try {
    for (const fichier of fichiers) {
      journal(`Lecture de ${fichier.name}…`);
      const donnees = convertirExport(await fichier.text(), etat.reglages.jira_identifiant);
      const connues = new Set((await toutLire('atlas_tickets', 'cle', 'cle')).map((t) => t.cle));
      let retenues;
      if (toutGarder) retenues = new Set(donnees.tickets.map((t) => t.cle));
      else retenues = choisirTickets(donnees, connues, await toutLire('atlas_liens', 'source,cible,type', 'source,cible,type'));
      const lot = filtrer(donnees, retenues);
      const ecartes = donnees.tickets.length - lot.tickets.length;
      journal(`  ${donnees.tickets.length} tickets dans le fichier, ${lot.tickets.length} retenus${ecartes ? `, ${ecartes} écartés (sans rapport avec tes tickets)` : ''}.`);
      if (!lot.tickets.length) { journal('  Rien à importer.'); continue; }

      const nommes = new Set(lot.nommes);
      const tickets = lot.tickets.map((t) => ({ ...t, origine: nommes.has(t.cle) ? 'suivi' : 'lie', importe_le: new Date().toISOString() }));
      const crees = tickets.filter((t) => !connues.has(t.cle)).length;
      await envoyerParLots('atlas_tickets', tickets, { onConflict: 'cle', retour: 'cle' }, 100);
      await envoyerParLots('atlas_liens', lot.liens, { onConflict: 'source,cible,type', ignoreDuplicates: true, retour: 'source' });
      const notes = await envoyerParLots('atlas_notes', lot.notes, { onConflict: 'ticket_cle,empreinte', ignoreDuplicates: true, retour: 'id' });
      const pieces = await envoyerParLots('atlas_pieces_jointes', lot.piecesJointes, { onConflict: 'ticket_cle,url', ignoreDuplicates: true, retour: 'id' });
      await verifier(base.from('atlas_imports').insert({
        fichier: fichier.name, tickets_crees: crees, tickets_maj: tickets.length - crees, notes_ajoutees: notes,
      }), 'Enregistrement de l\'import');
      journal(`  ${crees} tickets créés, ${tickets.length - crees} mis à jour, ${notes} commentaires ajoutés, ${pieces} pièces jointes ajoutées.`);
    }
    journal('Import terminé.');
    await chargerTickets();
    await afficherImport();
  } catch (e) {
    journal(`Erreur : ${e.message}`);
  } finally {
    bouton.disabled = false;
  }
});

async function afficherImport() {
  const libelles = { jql_hebdo: 'Chaque semaine (tout ce qui a bougé en 7 jours)', jql_init: 'Mise en place (tes tickets ouverts)' };
  $('#requetes').innerHTML = Object.entries(libelles).filter(([cle]) => etat.reglages[cle]).map(([cle, libelle]) => `
    <div class="requete"><strong>${libelle}</strong><code>${neutraliser(etat.reglages[cle])}</code>
    <button type="button" data-copier="${cle}">Copier</button></div>`).join('');
  try {
    const imports = await verifier(base.from('atlas_imports').select('*').order('date_import', { ascending: false }).limit(10), 'Lecture des imports');
    $('#historique-imports tbody').innerHTML = imports.map((i) => `<tr>
      <td>${dateHeure(i.date_import)}</td><td>${neutraliser(i.fichier || '')}</td>
      <td>${i.tickets_crees} créés, ${i.tickets_maj} mis à jour, ${i.notes_ajoutees} commentaires</td></tr>`).join('')
      || '<tr><td>Aucun import pour l\'instant.</td></tr>';
  } catch (e) { alertePage(e.message); }
}

$('#requetes').addEventListener('click', async (evenement) => {
  const bouton = evenement.target.closest('[data-copier]');
  if (!bouton) return;
  try {
    await navigator.clipboard.writeText(etat.reglages[bouton.dataset.copier]);
    bouton.textContent = 'Copié';
  } catch { bouton.textContent = 'Copie impossible, sélectionne le texte'; }
  setTimeout(() => { bouton.textContent = 'Copier'; }, 2000);
});

// ---------- Navigation ----------

function router() {
  if ($('#application').hidden) return;
  const hash = location.hash || '#tickets';
  const onglet = hash.startsWith('#import') ? 'import' : 'tickets';
  $('#vue-tickets').hidden = onglet !== 'tickets';
  $('#vue-import').hidden = onglet !== 'import';
  document.querySelectorAll('.barre nav a').forEach((a) => a.classList.toggle('actif', a.dataset.onglet === onglet));
  if (onglet === 'tickets') afficherListe(); else afficherImport();
  if (hash.startsWith('#ticket/')) ouvrirFiche(decodeURIComponent(hash.slice(8)));
  else { $('#fiche').hidden = true; $('#voile').hidden = true; }
}

window.addEventListener('hashchange', router);
demarrer().catch((e) => signaler(e.message));
