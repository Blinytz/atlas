import { SUPABASE_URL, SUPABASE_CLE } from './config.js';
import { convertirExport, choisirTickets, filtrer, empreinte } from './jira.js';
import { neutraliser as n, rendreTexteJira, dateCourte, dateHeure } from './texte.js';
import { ETAPES, etapeTicket, ticketOuvert, vueDemande, inventaireGroupes, serieContrat, initiales, teintePersonne } from './modele.js';

const base = window.supabase.createClient(SUPABASE_URL, SUPABASE_CLE);
const $ = (selecteur) => document.querySelector(selecteur);

const etat = {
  tickets: [], parCle: new Map(), etats: new Map(), reglages: {},
  sujets: [], liaisons: [], taches: [], recents: [],
  demandes: [], parNumevo: new Map(), demandeDuTicket: new Map(), projets: [], projetDuTicket: new Map(),
  fond: '#aujourdhui',
  texteRecherche: '', recherche: null, infoRecherche: '',
  triTickets: 'maj_jira', filtresTickets: { portee: 'miens', projet: '', theme: '', ouverts: true },
  demandesFinies: false, slotOuvert: null,
};

const COLONNES_TICKET = 'cle,projet,resume,type,etat_jira,etape_deduite,responsable,rapporteur,priorite,criticite,echeance,cree_le,maj_jira,resolu_le,origine,filiales,etiquettes,composants,themes,main_chez,main_depuis,action_type,action_destinataire,action_objet,action_message,action_maj';
const NATURES = { projet: 'Projet', immersion: 'Immersion' };
const FAMILLES = { filiale: 'Filiale', outil: 'Outil', etiquette: 'Étiquette' };

// ---------- Outils ----------

function aujourdhui() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function jourLocal(horodatage) {
  if (!horodatage) return null;
  const d = new Date(horodatage);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function ilYA(horodatage) {
  const jours = Math.round((new Date(`${aujourdhui()}T00:00:00`) - new Date(`${jourLocal(horodatage)}T00:00:00`)) / 86400000);
  if (jours <= 0) return new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(horodatage));
  if (jours === 1) return 'hier';
  if (jours < 7) return new Intl.DateTimeFormat('fr-FR', { weekday: 'long' }).format(new Date(horodatage));
  return dateCourte(horodatage);
}

function signaler(message) {
  const zone = $('#message-global');
  zone.textContent = message;
  zone.hidden = !message;
}
let minuterieBulle = null;
function bulle(message, erreur = false) {
  const zone = $('#bulle');
  zone.textContent = message;
  zone.className = erreur ? 'erreur-bulle' : '';
  zone.hidden = false;
  clearTimeout(minuterieBulle);
  minuterieBulle = setTimeout(() => { zone.hidden = true; }, erreur ? 7000 : 2200);
}
async function verifier(promesse, contexte) {
  const { data, error } = await promesse;
  if (error) throw new Error(`${contexte} : ${error.message}`);
  return data;
}
async function tenter(action) {
  try { await action(); } catch (e) { bulle(e.message, true); }
}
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

const moi = () => etat.reglages.jira_identifiant;
const rangEtape = (etape) => ETAPES.indexOf(etape) + 1; // 0 si inconnue

function lienJira(cle, libelle = 'Jira') {
  const adresse = etat.reglages.jira_adresse;
  if (!adresse) return '';
  return `<a class="jira" href="${n(adresse + encodeURIComponent(cle))}" target="_blank" rel="noopener noreferrer" title="Ouvrir ${n(cle)} dans Jira">${libelle}</a>`;
}
function pastilleEtape(etape, attente) {
  const r = rangEtape(etape);
  const nom = etape || 'Sans étape';
  return `<b class="teinte t${r}">${n(nom)}</b>${attente ? ' <i class="point" title="En attente"></i>' : ''}`;
}
function avatar(identifiant) {
  return `<span class="avatar t${teintePersonne(identifiant)}" title="${n(identifiant || '')}">${n(initiales(identifiant))}</span>`;
}
function texteBrut(texte, longueur) {
  const t = String(texte || '')
    .replace(/\{[^}]*\}/g, ' ').replace(/![^!\n]+!/g, ' ').replace(/\[~([^\]]+)\]/g, '@$1')
    .replace(/\[([^\]|]+)\|[^\]]+\]/g, '$1').replace(/[*_+]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > longueur ? `${t.slice(0, longueur).trimEnd()}…` : t;
}
const ICONES = {
  jour: '<circle cx="10" cy="10" r="3.5"/><path d="M10 1.5v2.5M10 16v2.5M1.5 10H4M16 10h2.5M4 4l1.7 1.7M14.3 14.3 16 16M16 4l-1.7 1.7M5.7 14.3 4 16" stroke-linecap="round"/>',
  demandes: '<path d="M3 5.5 7.5 3.5l5 2 4.5-2v11l-4.5 2-5-2L3 16.5z" stroke-linejoin="round"/><path d="M7.5 3.5v11M12.5 5.5v11"/>',
  tableau: '<rect x="2.5" y="3" width="4" height="14" rx="1.2"/><rect x="8" y="3" width="4" height="9" rx="1.2"/><rect x="13.5" y="3" width="4" height="11.5" rx="1.2"/>',
  projets: '<path d="M3 16.5 8 4l3.5 7 2-3 3.5 8.5z" stroke-linejoin="round"/>',
  hors: '<circle cx="10" cy="6.5" r="3"/><path d="M4 17c.7-3.4 3-5 6-5s5.3 1.6 6 5" stroke-linecap="round"/>',
  tickets: '<path d="M4 5h12M4 10h12M4 15h8" stroke-linecap="round"/>',
  regul: '<path d="M10 5.5v5.5M10 14v.5" stroke-linecap="round"/><circle cx="10" cy="10" r="8"/>',
  import: '<path d="M10 3v10M6 9l4 4 4-4M3.5 16.5h13" stroke-linecap="round" stroke-linejoin="round"/>',
  theme: '<path d="M16.5 11.5A7 7 0 0 1 8.500 3.500a7 7 0 1 0 8 8z" stroke-linejoin="round"/>',
  sortie: '<path d="M8 3.500H4.500v13H8M12.500 6.500 16 10l-3.500 3.500M16 10H8" stroke-linecap="round" stroke-linejoin="round"/>',
  loupe: '<circle cx="9" cy="9" r="5.5"/><path d="m13.5 13.5 4 4" stroke-linecap="round"/>',
};
const icone = (nom) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">${ICONES[nom].replace(/(\d)\.(\d)00/g, '$1.$2')}</svg>`;

// ---------- Connexion et chargement ----------

async function demarrer() {
  const { data } = await base.auth.getSession();
  if (data.session) await ouvrirApplication();
  else afficherConnexion();
}
function afficherConnexion() {
  $('#application').hidden = true;
  $('#ecran-connexion').hidden = false;
}
async function ouvrirApplication() {
  try {
    const etats = await verifier(base.from('atlas_etats_jira').select('etat,etape,attente'), 'Lecture des étapes');
    if (!etats.length) {
      await base.auth.signOut();
      afficherConnexion();
      $('#connexion-erreur').textContent = 'Ce compte n\'a pas accès à Atlas.';
      return;
    }
    etat.etats = new Map(etats.map((e) => [e.etat, e]));
    await charger();
    $('#ecran-connexion').hidden = true;
    $('#application').hidden = false;
    signaler('');
    router();
  } catch (e) {
    signaler(e.message);
  }
}

async function charger() {
  const depuis = new Date(Date.now() - 10 * 86400000).toISOString();
  const [reglages, tickets, sujets, liaisons, taches, recents] = await Promise.all([
    verifier(base.from('atlas_reglages').select('cle,valeur'), 'Lecture des réglages'),
    toutLire('atlas_tickets', COLONNES_TICKET, 'cle'),
    toutLire('atlas_sujets', '*', 'cree_le,id'),
    toutLire('atlas_sujet_tickets', 'sujet_id,ticket_cle,role', 'sujet_id,ticket_cle'),
    toutLire('atlas_taches', '*', 'cree_le,id'),
    verifier(base.from('atlas_notes').select('ticket_cle,date_note,auteur,texte').eq('provenance', 'jira').gte('date_note', depuis).order('date_note', { ascending: false }).limit(300), 'Lecture des nouveautés'),
  ]);
  etat.reglages = Object.fromEntries(reglages.map((r) => [r.cle, r.valeur]));
  etat.tickets = tickets;
  etat.sujets = sujets;
  etat.liaisons = liaisons;
  etat.taches = taches;
  etat.recents = recents;
  construire();
}

function construire() {
  etat.parCle = new Map(etat.tickets.map((t) => [t.cle, t]));
  const parSujet = new Map();
  for (const l of etat.liaisons) {
    const t = etat.parCle.get(l.ticket_cle);
    if (!t) continue;
    if (!parSujet.has(l.sujet_id)) parSujet.set(l.sujet_id, []);
    parSujet.get(l.sujet_id).push({ ...t, role: l.role });
  }
  etat.demandes = etat.sujets
    .filter((s) => s.nature === 'demande' && s.numevo_cle && !s.clos)
    .map((s) => vueDemande(s, parSujet.get(s.id) || [], etat.etats));
  etat.parNumevo = new Map(etat.demandes.map((d) => [d.cle, d]));
  etat.demandeDuTicket = new Map();
  for (const d of etat.demandes) for (const t of [d.numevo, ...d.amoa, ...d.techniques]) if (t && !etat.demandeDuTicket.has(t.cle)) etat.demandeDuTicket.set(t.cle, d);
  etat.projets = etat.sujets.filter((s) => s.nature !== 'demande' && !s.clos).map((s) => {
    const tickets = parSujet.get(s.id) || [];
    const nom = s.titre.toLowerCase();
    return { id: s.id, sujet: s, titre: s.titre, nature: s.nature, tickets,
      demandes: etat.demandes.filter((d) => d.groupes.etiquette.some((e) => e.toLowerCase() === nom)) };
  });
  etat.projetDuTicket = new Map();
  for (const pr of etat.projets) for (const t of pr.tickets) if (!etat.projetDuTicket.has(t.cle)) etat.projetDuTicket.set(t.cle, pr);
}

function aRegulariser() {
  const jour = aujourdhui();
  const miens = etat.tickets.filter((t) => (t.projet === 'NUMEVO' || t.projet === 'AMOA') && t.responsable === moi() && ticketOuvert(t, etat.etats));
  return {
    retards: miens.filter((t) => t.echeance && t.echeance < jour),
    sansCriticite: miens.filter((t) => t.criticite == null),
  };
}

// ---------- Éléments communs ----------

function afficherNav(actif) {
  const r = aRegulariser();
  const total = new Set([...r.retards, ...r.sansCriticite].map((t) => t.cle)).size;
  const entree = (hash, nom, ic, extra = '') => `<a class="entree ${actif === hash ? 'ici' : ''}" href="#${hash}">${icone(ic)}<span class="nom">${nom}</span>${extra}</a>`;
  $('#nav').innerHTML = `
    <a class="logo" href="#aujourdhui"><svg viewBox="0 0 28 28" fill="none" aria-hidden="true"><circle cx="14" cy="14" r="12.5" stroke="currentColor" stroke-width="2"/><path d="M18.8 9.2 15.6 15.6 9.2 18.8 12.4 12.4z" fill="#f4c64f" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>Atlas</a>
    ${entree('aujourdhui', 'Aujourd\'hui', 'jour')}
    ${entree('demandes', 'Demandes', 'demandes')}
    ${entree('tableau', 'Tableau', 'tableau')}
    ${entree('projets', 'Projets', 'projets')}
    ${entree('hors', 'Hors tickets', 'hors')}
    ${entree('tickets', 'Tous les tickets', 'tickets')}
    ${entree('tickets/regul', 'À régulariser', 'regul', total ? `<span class="compte">${total}</span>` : '')}
    <span class="bas"></span>
    ${entree('import', 'Importer Jira', 'import')}
    <button class="entree" data-action="theme">${icone('theme')}<span class="nom">Jour ou nuit</span></button>
    <button class="entree" data-action="deconnexion">${icone('sortie')}<span class="nom">Déconnexion</span></button>`;
}

function entete(titre, sousTitre = '', relief = false) {
  return `<header class="haut">
    ${relief ? `<svg class="relief" viewBox="0 0 900 260" preserveAspectRatio="xMidYMid slice" fill="none" stroke="var(--trait)" stroke-width="1.3" aria-hidden="true">
      <path d="M520 300c-30-70 10-150 90-170s170 20 200 90"/><path d="M560 300c-20-55 15-110 75-125s125 15 150 70"/><path d="M600 300c-12-38 14-74 54-84s84 10 100 46"/>
      <path d="M640 300c-6-22 10-42 34-48s50 6 60 28"/><path d="M430 300c-60-110 20-250 170-270s290 60 320 190"/><path d="M350 300C270 150 400-20 610-40s400 90 430 270"/>
      <path d="M-40 60c80-50 180-40 240 20s40 150-40 200"/><path d="M-40 110c60-36 130-28 174 16s30 108-28 146"/></svg>` : ''}
    <h1>${n(titre)}</h1>
    ${sousTitre ? `<p>${n(sousTitre)}</p>` : ''}
    <label class="recherche">${icone('loupe')}<input type="search" id="recherche" placeholder="Chercher un ticket, une note" aria-label="Recherche" autocomplete="off"><kbd>Ctrl K</kbd></label>
  </header>`;
}

const COULEURS_FILIALES = { Sider: 'var(--f-sider)', MPS: 'var(--f-mps)', Bricodeal: 'var(--f-bricodeal)', 'Qérys': 'var(--f-qerys)' };
/** Pastille du numéro de demande, colorée selon la filiale (deux filiales : deux couleurs). */
function puceNumevo(d, attributs = '') {
  const couleurs = d.groupes.filiale.map((f) => COULEURS_FILIALES[f]).filter(Boolean);
  let fond = 'var(--f-aucune)';
  if (couleurs.length === 1) [fond] = couleurs;
  else if (couleurs.length === 2) fond = `linear-gradient(100deg, ${couleurs[0]} 50%, ${couleurs[1]} 50%)`;
  else if (couleurs.length > 2) fond = 'var(--f-plusieurs)';
  const titre = d.groupes.filiale.length ? d.groupes.filiale.join(', ') : 'Filiale non renseignée';
  return `<span class="numevo" style="background:${fond}" title="${n(titre)}" ${attributs}>${n(d.cle)}</span>`;
}
function legendeFiliales() {
  const item = (nom, fond) => `<span><i style="background:${fond}"></i>${nom}</span>`;
  return `<div class="legende">Couleur du numéro ${Object.entries(COULEURS_FILIALES).map(([nom, c]) => item(nom, c)).join('')}${item('Plus de deux filiales', 'var(--f-plusieurs)')}${item('Non renseignée', 'var(--f-aucune)')}</div>`;
}

function route(d) {
  const points = ETAPES.map((_, i) => `<i class="t${i + 1} ${i + 1 < d.rang + 1 ? 'fait' : ''} ${i === d.rang ? 'ici' : ''}"></i>`).join('');
  return `<div class="route" role="img" aria-label="Étape ${d.rang + 1} sur 7">${points.replace(/fait ici/g, 'ici')}</div>`;
}

function pucesGroupes(d, filtres = []) {
  const puces = [];
  for (const famille of Object.keys(FAMILLES)) {
    for (const nom of d.groupes[famille]) {
      const actif = filtres.some((f) => f.famille === famille && f.nom === nom);
      puces.push(`<button class="groupe ${actif ? 'actif' : ''}" data-action="groupe" data-famille="${famille}" data-nom="${n(nom)}" title="Voir toutes les demandes ${n(FAMILLES[famille].toLowerCase())} ${n(nom)}">${n(nom)}</button>`);
    }
  }
  return puces.length ? `<div class="groupes">${puces.join('')}</div>` : '';
}

function carteDemande(d, filtres = []) {
  const amoa = d.amoa.length
    ? d.amoa.map((a) => `<span class="cle">${n(a.cle)}</span>`).join('')
    : '<span>Pas encore de ticket AMOA</span>';
  const tech = d.techniques.length ? `<span class="cle">${d.techniques.length} ticket${d.techniques.length > 1 ? 's' : ''} technique${d.techniques.length > 1 ? 's' : ''}</span>` : '';
  const prochaine = etat.taches.find((t) => t.sujet_id === d.id && t.statut !== 'fait');
  return `<article class="carte sujet cliquable" data-aller="demande/${n(d.cle)}" tabindex="0">
    <div class="tete"><div>${puceNumevo(d)}${lienJira(d.cle)}</div><h3>${n(d.titre)}</h3></div>
    <div class="cles">${amoa}${tech}</div>
    ${route(d)}
    <div class="etape"><b class="teinte t${d.rang + 1}">${n(d.etape)}</b><span>${d.derniereActivite ? `a bougé ${n(ilYA(d.derniereActivite))}` : ''}</span></div>
    ${d.attente ? '<div class="marque attente"><i class="point"></i>En attente</div>' : ''}
    ${prochaine ? `<p class="suite"><strong>Ensuite</strong> ${n(prochaine.titre)}</p>` : ''}
    ${pucesGroupes(d, filtres)}
  </article>`;
}

function ligneTache(t, { contexte = false } = {}) {
  const faite = t.statut === 'fait';
  const jour = aujourdhui();
  let chip = '';
  if (contexte && t.sujet_id) {
    const d = etat.demandes.find((x) => x.id === t.sujet_id);
    const c = etat.projets.find((x) => x.id === t.sujet_id);
    if (d) chip = ` <a class="cle" href="#demande/${n(d.cle)}">${n(d.cle)}</a>`;
    else if (c) chip = ` <span class="cle">${n(c.titre)}</span>`;
  }
  const prevue = t.jour_prevu === jour;
  return `<li class="tache ${faite ? 'faite' : ''}">
    <button class="coche" data-action="tache-cocher" data-id="${t.id}" aria-label="${faite ? 'Rouvrir' : 'Terminer'} la tâche"></button>
    <span class="nom">${n(t.titre)}${chip}</span>
    <span class="outils">
      ${faite ? '' : `<button class="bouton second petit" data-action="tache-jour" data-id="${t.id}">${prevue ? 'Plus tard' : 'Aujourd\'hui'}</button>`}
      <button class="bouton second petit" data-action="tache-supprimer" data-id="${t.id}" aria-label="Supprimer la tâche">×</button>
    </span>
    ${t.echeance ? `<time>${dateCourte(t.echeance)}</time>` : ''}
  </li>`;
}
function formulaireTache(attributs, libelle = 'Ajouter une tâche') {
  return `<form class="ajout-tache" data-form="tache" ${attributs}><input type="text" name="titre" placeholder="${n(libelle)}" aria-label="${n(libelle)}" required><button class="bouton second" type="submit">Ajouter</button></form>`;
}

// ---------- Vue Aujourd'hui ----------

function vueAujourdhui() {
  const jour = aujourdhui();
  const contrat = etat.taches.filter((t) => t.contrat && t.jour_prevu === jour).slice(0, 3);
  const duJour = etat.taches.filter((t) => !(t.contrat && t.jour_prevu === jour) && (
    (t.statut !== 'fait' && ((t.jour_prevu && t.jour_prevu <= jour) || (t.echeance && t.echeance <= jour)))
    || (t.statut === 'fait' && jourLocal(t.fait_le) === jour)));
  duJour.sort((a, b) => (a.statut === 'fait') - (b.statut === 'fait'));
  const ouvertes = duJour.filter((t) => t.statut !== 'fait').length + contrat.filter((t) => t.statut !== 'fait').length;
  const limite = new Date(Date.now() - 3 * 86400000).toISOString();
  const actives = etat.demandes.filter((d) => !d.finie).sort((a, b) => String(b.derniereActivite || '').localeCompare(String(a.derniereActivite || '')));
  const bougees = actives.filter((d) => d.derniereActivite && d.derniereActivite >= limite).length;
  const dateLongue = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const sousTitre = `${ouvertes ? `${ouvertes} tâche${ouvertes > 1 ? 's' : ''} à faire aujourd'hui` : 'Rien de prévu pour l\'instant'}. ${bougees} demande${bougees > 1 ? 's ont' : ' a'} bougé ces trois derniers jours.`;

  const slots = [0, 1, 2].map((i) => {
    const t = contrat[i];
    if (t) return `<div class="pari ${t.statut === 'fait' ? 'tenu' : ''}" role="button" tabindex="0" data-action="tache-cocher" data-id="${t.id}">
      <i class="rond"></i><span class="libelle">${n(t.titre)}</span>
      <button class="retirer" data-action="contrat-retirer" data-id="${t.id}" aria-label="Retirer du contrat">×</button></div>`;
    if (etat.slotOuvert === i) return `<div class="pari libre"><form data-form="tache" data-contrat="1" data-jour="${jour}"><input type="text" name="titre" placeholder="Ce que tu t'engages à finir" aria-label="Engagement du jour" required><button class="bouton" type="submit">OK</button></form></div>`;
    return `<button class="pari libre" data-action="contrat-nouveau" data-slot="${i}">Choisir un engagement</button>`;
  }).join('');

  const actions = etat.tickets.filter((t) => t.action_type && ticketOuvert(t, etat.etats));
  const cartesActions = actions.map((t) => {
    const d = etat.demandeDuTicket.get(t.cle);
    return `<article class="carte sujet">
      <div class="etape"><b class="teinte t${(['Relancer', 'Répondre', 'Tester', 'Mettre à jour Jira', 'Trancher'].indexOf(t.action_type) % 7) + 1}">${n(t.action_type)}</b><span>${t.action_maj ? `rédigé ${n(ilYA(t.action_maj))}` : ''}</span></div>
      <h3>${n(t.action_objet || '')}</h3>
      ${t.action_destinataire ? `<div class="marque">${avatar(t.action_destinataire)}Pour ${n(t.action_destinataire)}</div>` : ''}
      <div class="cles"><a class="cle" href="#${d ? `demande/${n(d.cle)}` : `ticket/${n(t.cle)}`}">${n(d ? d.cle : t.cle)}</a>${lienJira(t.cle)}</div>
      ${t.action_message ? `<div><button class="bouton" data-action="copier-message" data-cle="${n(t.cle)}">Copier le message</button></div>` : ''}
    </article>`;
  }).join('');

  const dejaVues = new Set();
  const fil = etat.recents.filter((r) => {
    const d = etat.demandeDuTicket.get(r.ticket_cle);
    if (!d || r.auteur === moi() || dejaVues.has(d.cle)) return false;
    dejaVues.add(d.cle);
    return true;
  }).slice(0, 7).map((r) => {
    const d = etat.demandeDuTicket.get(r.ticket_cle);
    return `<button data-aller="${d ? `demande/${n(d.cle)}` : `ticket/${n(r.ticket_cle)}`}">
      ${avatar(r.auteur)}<span class="qui"><b>${n(r.auteur || 'Inconnu')}</b><span class="cle">${n(d ? d.cle : r.ticket_cle)}</span><time>${n(ilYA(r.date_note))}</time></span>
      <p>${n(texteBrut(r.texte, 110))}</p></button>`;
  }).join('');

  const r = aRegulariser();
  const lundi = new Date(); lundi.setDate(lundi.getDate() - ((lundi.getDay() + 6) % 7));
  const semaine = [0, 1, 2, 3, 4].map((i) => { const d = new Date(lundi); d.setDate(lundi.getDate() + i); return jourLocal(d); });
  const parJour = semaine.map((j) => etat.taches.filter((t) => t.statut === 'fait' && jourLocal(t.fait_le) === j).length);
  const max = Math.max(1, ...parJour);
  const totalSemaine = parJour.reduce((a, b) => a + b, 0);

  return `${entete(dateLongue.charAt(0).toUpperCase() + dateLongue.slice(1), sousTitre, true)}
    <div class="contrat">${slots}${((s) => `<div class="serie"><b>${s}</b>jour${s > 1 ? 's' : ''}<br>tenu${s > 1 ? 's' : ''}</div>`)(serieContrat(etat.taches, jour))}</div>
    <div class="deux-colonnes">
      <div>
        ${cartesActions ? `<div class="titre"><h2>À traiter</h2><small>Les messages sont prêts à copier</small></div><section class="grille">${cartesActions}</section>` : ''}
        <div class="titre"><h2>À faire aujourd'hui</h2></div>
        <section class="carte">
          ${duJour.length ? `<ul class="taches">${duJour.map((t) => ligneTache(t, { contexte: true })).join('')}</ul>` : '<p class="doux" style="margin:0">Aucune tâche pour aujourd\'hui. Ajoute-en une ici, ou depuis une demande avec le bouton "Aujourd\'hui".</p>'}
          ${formulaireTache(`data-jour="${jour}"`, 'Ajouter une tâche pour aujourd\'hui')}
        </section>
        <div class="titre"><h2>Mes demandes en route</h2><small>${actives.length} en cours, les plus récemment actives d'abord</small><a class="bouton second petit pousse" href="#demandes">Tout voir</a></div>
        <section class="grille">${actives.slice(0, 6).map((d) => carteDemande(d)).join('') || '<p class="vide">Aucune demande. Importe tes tickets Jira pour commencer.</p>'}</section>
        <div class="titre"><h2>Projets</h2><small>Projets et immersions</small><a class="bouton second petit pousse" href="#projets">Tout voir</a></div>
        <section class="grille">${cartesProjets() || '<p class="vide">Aucun projet pour l\'instant.</p>'}</section>
        <div class="titre"><h2>Hors tickets</h2><small>Tes tâches personnelles</small></div>
        <section class="grille">${cartePerso()}</section>
      </div>
      <aside class="cote">
        <section class="carte bloc"><h2>Ça a bougé</h2><div class="fil">${fil || '<p class="doux" style="margin:0">Rien de neuf sur tes demandes depuis dix jours.</p>'}</div></section>
        ${r.retards.length + r.sansCriticite.length ? `<section class="carte bloc regul"><h2>À régulariser</h2>
          <ul><li><b>${r.retards.length}</b>échéance${r.retards.length > 1 ? 's' : ''} dépassée${r.retards.length > 1 ? 's' : ''}</li><li><b>${r.sansCriticite.length}</b>criticité${r.sansCriticite.length > 1 ? 's' : ''} à donner</li></ul>
          <a class="bouton" href="#tickets/regul">Voir la liste</a></section>` : ''}
        <section class="carte bloc"><h2>Cette semaine</h2>
          <div class="semaine">${parJour.map((v) => `<i class="${v ? '' : 'vide'}" style="height:${Math.max(8, Math.round((v / max) * 100))}%"></i>`).join('')}</div>
          <small>${totalSemaine} tâche${totalSemaine > 1 ? 's' : ''} bouclée${totalSemaine > 1 ? 's' : ''} depuis lundi.</small></section>
      </aside>
    </div>`;
}

// ---------- Vue Demandes ----------

/** Filtres actifs de la vue Demandes, lus dans l'adresse : #demandes/f/outil:Akeneo|filiale:Sider */
function filtresDemandes() {
  const m = location.hash.match(/^#demandes\/f\/(.+)$/);
  if (!m) return [];
  return m[1].split('|').map((morceau) => {
    const i = morceau.indexOf(':');
    return { famille: morceau.slice(0, i), nom: decodeURIComponent(morceau.slice(i + 1)) };
  }).filter((f) => f.famille === 'etape' || FAMILLES[f.famille]);
}
function adresseDemandes(filtres) {
  return filtres.length ? `#demandes/f/${filtres.map((f) => `${f.famille}:${encodeURIComponent(f.nom)}`).join('|')}` : '#demandes';
}
function basculerFiltre(famille, nom) {
  const dansLaVue = location.hash.startsWith('#demandes');
  const actuels = dansLaVue ? filtresDemandes() : [];
  const present = actuels.some((f) => f.famille === famille && f.nom === nom);
  const suivants = present ? actuels.filter((f) => !(f.famille === famille && f.nom === nom)) : [...actuels, { famille, nom }];
  location.hash = adresseDemandes(suivants);
}
function passeFiltres(d, filtres) {
  return filtres.every((f) => (f.famille === 'etape' ? d.etape === f.nom : (d.groupes[f.famille] || []).includes(f.nom)));
}

function vueDemandes() {
  const filtres = filtresDemandes();
  const visibles = etat.demandes.filter((d) => etat.demandesFinies || !d.finie);
  const liste = visibles.filter((d) => passeFiltres(d, filtres)).sort((a, b) => a.rang - b.rang || String(b.derniereActivite || '').localeCompare(String(a.derniereActivite || '')));
  const tous = inventaireGroupes(visibles);
  const restants = inventaireGroupes(liste);
  const estActif = (famille, nom) => filtres.some((f) => f.famille === famille && f.nom === nom);
  const puce = (famille, nom, compte) => `<button class="groupe ${estActif(famille, nom) ? 'actif' : ''}" ${compte || estActif(famille, nom) ? '' : 'style="opacity:.4"'} data-action="groupe" data-famille="${famille}" data-nom="${n(nom)}">${n(nom)}<small>${compte}</small></button>`;
  const lignes = Object.entries(FAMILLES).map(([famille, libelle]) => {
    const noms = [...tous[famille].keys()].sort((a, b) => (tous[famille].get(b) - tous[famille].get(a)) || a.localeCompare(b, 'fr'));
    if (!noms.length) return '';
    return `<div><span class="famille">${libelle}</span>${noms.map((nom) => puce(famille, nom, restants[famille].get(nom) || 0)).join('')}</div>`;
  }).join('');
  const etapes = `<div><span class="famille">Étape</span>${ETAPES.filter((e) => visibles.some((d) => d.etape === e)).map((e) => puce('etape', e, liste.filter((d) => d.etape === e).length)).join('')}</div>`;
  const resume = filtres.length ? `${liste.length} demande${liste.length > 1 ? 's' : ''} pour ${filtres.map((f) => f.nom).join(' et ')}` : `${liste.length} demande${liste.length > 1 ? 's' : ''}, une carte par NUMEVO`;
  return `${entete('Demandes', resume)}
    <div class="filtres">${lignes}${etapes}
      <div><label class="case"><input type="checkbox" data-action="demandes-finies" ${etat.demandesFinies ? 'checked' : ''}> Montrer aussi les demandes livrées ou abandonnées</label>
      ${filtres.length ? '<a class="bouton second petit" href="#demandes">Effacer les filtres</a>' : '<span class="doux" style="font-size:13px">Clique sur plusieurs pastilles pour croiser les filtres.</span>'}</div>
    </div>
    ${legendeFiliales()}
    <section class="grille" style="margin-top:12px">${liste.map((d) => carteDemande(d, filtres)).join('') || '<p class="vide">Aucune demande ne correspond à tous ces filtres. <a href="#demandes">Effacer les filtres</a></p>'}</section>
    ${filtres.length ? '' : sansDemande()}`;
}

function sansDemande() {
  const orphelins = etat.tickets.filter((t) => t.responsable === moi() && t.projet !== 'NUMEVO' && ticketOuvert(t, etat.etats) && !etat.demandeDuTicket.has(t.cle) && !etat.projetDuTicket.has(t.cle));
  if (!orphelins.length) return '';
  return `<div class="titre"><h2>Tickets à toi sans demande</h2><small>Aucun NUMEVO ne leur est lié dans Jira</small></div>
    <section>${orphelins.map((t) => ligneTicket(t)).join('')}</section>`;
}

function ligneTicket(t) {
  const e = etapeTicket(t, etat.etats);
  return `<div class="ligne-ticket"><a class="cle" href="#ticket/${n(t.cle)}">${n(t.cle)}</a><span class="resume">${n(t.resume || '')}</span>${pastilleEtape(e.etape, e.attente)}${lienJira(t.cle)}</div>`;
}

// ---------- Vue Tableau ----------

function vueTableau() {
  const actives = etat.demandes.filter((d) => d.etape !== 'Abandonné');
  const colonnes = ETAPES.map((etape, i) => {
    const cartes = actives.filter((d) => d.etape === etape).sort((a, b) => String(b.derniereActivite || '').localeCompare(String(a.derniereActivite || '')));
    return `<section class="colonne t${i + 1}" data-etape="${n(etape)}">
      <header>${n(etape)}<span>${cartes.length}</span></header>
      ${cartes.map((d) => `<article class="mini" draggable="true" data-sujet="${d.id}" data-aller="demande/${n(d.cle)}" tabindex="0">
        ${puceNumevo(d)}<p>${n(d.titre)}</p>
        <div class="pied">${d.attente ? '<i class="point"></i>En attente' : ''}${d.origineEtape === 'main' ? '<span>placée à la main</span>' : ''}</div></article>`).join('')}
    </section>`;
  }).join('');
  return `${entete('Tableau', 'Les demandes avancent toutes seules à chaque import. Tu peux aussi glisser une carte pour la placer à la main.')}
    ${legendeFiliales()}
    <div class="tableau" style="margin-top:12px">${colonnes}</div>`;
}

// ---------- Vues Projets et Hors tickets ----------

function cartesProjets() {
  return etat.projets.map((pr) => {
    const taches = etat.taches.filter((t) => t.sujet_id === pr.id);
    const faites = taches.filter((t) => t.statut === 'fait').length;
    const maitres = pr.tickets.filter((t) => t.role === 'numevo');
    return `<article class="carte chantier ${n(pr.nature)} cliquable" data-aller="projet/${pr.id}" tabindex="0">
      <span class="nature">${NATURES[pr.nature] || 'Projet'}${pr.sujet.code ? `<span class="cle">Jira ${n(pr.sujet.code)}</span>` : ''}</span>
      <h3>${n(pr.titre)}</h3>
      ${maitres.map((t) => ligneTicket(t)).join('')}
      ${pr.demandes.length ? `<div class="cles">Demandes liées ${pr.demandes.map((d) => `<a class="cle" href="#demande/${n(d.cle)}">${n(d.cle)}</a>`).join('')}</div>` : ''}
      ${taches.length ? `<div class="jauge"><i style="width:${Math.round((faites / taches.length) * 100)}%"></i></div>` : ''}
      <ul class="taches">${taches.sort((a, b) => (a.statut === 'fait') - (b.statut === 'fait')).map((t) => ligneTache(t)).join('')}</ul>
      ${formulaireTache(`data-sujet="${pr.id}"`)}
    </article>`;
  }).join('');
}

function tachesPerso() {
  const limite = new Date(Date.now() - 7 * 86400000).toISOString();
  return etat.taches.filter((t) => !t.sujet_id && !t.ticket_cle && (t.statut !== 'fait' || (t.fait_le && t.fait_le >= limite)))
    .sort((a, b) => (a.statut === 'fait') - (b.statut === 'fait'));
}
function cartePerso() {
  const taches = tachesPerso();
  return `<article class="carte chantier divers"><span class="nature">Personnel</span>
    <ul class="taches">${taches.map((t) => ligneTache(t)).join('')}</ul>
    ${taches.length ? '' : '<p class="doux" style="margin:0">Congés à poser, sport du midi, rendez-vous. Rien pour l\'instant.</p>'}
    ${formulaireTache('', 'Ajouter une tâche personnelle')}</article>`;
}

function vueProjets() {
  return `${entete('Projets', 'Les projets et les immersions. Les projets suivis dans Jira reprennent leurs tickets tout seuls.')}
    <div class="titre"><h2>Nouveau projet</h2></div>
    <form class="carte nouveau-chantier" data-form="chantier">
      <input type="text" name="titre" placeholder="Nom du projet ou de l'immersion" aria-label="Nom" required>
      <select name="nature" aria-label="Nature"><option value="projet">Projet</option><option value="immersion">Immersion</option></select>
      <button class="bouton" type="submit">Créer</button>
    </form>
    <div class="titre"><h2>En cours</h2><small>Une demande rejoint un projet quand elle porte une étiquette du même nom</small></div>
    <section class="grille">${cartesProjets() || '<p class="vide">Aucun projet pour l\'instant.</p>'}</section>`;
}

function vueHors() {
  return `${entete('Hors tickets', 'Tes tâches personnelles, sans lien avec les tickets ni les projets.')}
    <section class="grille" style="margin-top:22px">${cartePerso()}</section>`;
}

async function panneauProjet(id) {
  const pr = etat.projets.find((x) => x.id === id);
  if (!pr) { ouvrirPanneau('<p class="doux">Ce projet n\'existe plus.</p><button class="bouton second" data-action="fermer">Fermer</button>'); return; }
  let notes = [];
  try {
    const cles = pr.tickets.map((t) => t.cle);
    const [parSujet, parTicket] = await Promise.all([
      verifier(base.from('atlas_notes').select('id,ticket_cle,date_note,auteur,provenance,texte').eq('sujet_id', pr.id).order('date_note', { ascending: false }).limit(200), 'Lecture des notes'),
      cles.length ? verifier(base.from('atlas_notes').select('id,ticket_cle,date_note,auteur,provenance,texte').in('ticket_cle', cles).order('date_note', { ascending: false }).limit(300), 'Lecture des notes') : Promise.resolve([]),
    ]);
    const vues = new Set();
    notes = [...parSujet, ...parTicket].filter((x) => !vues.has(x.id) && vues.add(x.id)).sort((a, b) => String(b.date_note).localeCompare(String(a.date_note)));
  } catch (e) { bulle(e.message, true); }
  if (location.hash !== `#projet/${id}`) return;
  const taches = etat.taches.filter((t) => t.sujet_id === pr.id).sort((a, b) => (a.statut === 'fait') - (b.statut === 'fait'));
  ouvrirPanneau(`
    <div class="panneau-tete"><div class="gros"><div><span class="numevo">${NATURES[pr.nature] || 'Projet'}</span>${pr.sujet.code ? `<span class="cle">Jira ${n(pr.sujet.code)}</span>` : ''}</div><h2>${n(pr.titre)}</h2></div>
      <button class="bouton second" data-action="fermer">Fermer</button></div>
    ${pr.tickets.length ? `<div class="section"><h3>Tickets du projet</h3>${pr.tickets.map((t) => ligneTicket(t)).join('')}</div>` : ''}
    <div class="section"><h3>Demandes liées <small>celles qui portent l'étiquette ${n(pr.titre)}</small></h3>
      ${pr.demandes.length ? `<div class="grille">${pr.demandes.map((d) => carteDemande(d)).join('')}</div>` : `<p class="doux" style="margin:0">Aucune. Ajoute l'étiquette "${n(pr.titre)}" sur une demande pour la relier à ce projet.</p>`}</div>
    <div class="section"><h3>Tâches</h3><div class="carte"><ul class="taches">${taches.map((t) => ligneTache(t)).join('')}</ul>${formulaireTache(`data-sujet="${pr.id}"`)}</div></div>
    <div class="section"><h3>Fil du projet <small>${notes.length} notes</small></h3>${blocNotes(notes, `data-sujet="${pr.id}"`)}</div>
    ${pr.sujet.code ? '' : `<div class="section"><button class="lien-bouton" data-action="chantier-clore" data-id="${pr.id}">Archiver ce projet</button></div>`}`);
}

// ---------- Vue Tous les tickets ----------

function ticketsFiltres() {
  const f = etat.filtresTickets;
  let regul = null;
  if (f.portee === 'regul') {
    const r = aRegulariser();
    regul = new Set([...r.retards, ...r.sansCriticite].map((t) => t.cle));
  }
  return etat.tickets.filter((t) => {
    if (etat.recherche && !etat.recherche.has(t.cle)) return false;
    if (regul) return regul.has(t.cle);
    if (f.portee === 'miens' && t.responsable !== moi()) return false;
    if (f.portee === 'suivis' && t.origine !== 'suivi') return false;
    if (f.projet && t.projet !== f.projet) return false;
    if (f.theme && !(t.themes || []).includes(f.theme)) return false;
    if (f.ouverts && !ticketOuvert(t, etat.etats)) return false;
    return true;
  });
}

function listeTickets() {
  const jour = aujourdhui();
  const tri = etat.triTickets;
  const lignes = ticketsFiltres().sort((a, b) => {
    if (tri === 'echeance') return String(a.echeance || '9999').localeCompare(String(b.echeance || '9999'));
    if (tri === 'cle') return a.projet.localeCompare(b.projet) || Number(a.cle.split('-')[1]) - Number(b.cle.split('-')[1]);
    return String(b.maj_jira || '').localeCompare(String(a.maj_jira || ''));
  });
  const enRegul = etat.filtresTickets.portee === 'regul';
  const html = lignes.map((t) => {
    const e = etapeTicket(t, etat.etats);
    const d = etat.demandeDuTicket.get(t.cle);
    const retard = t.echeance && t.echeance < jour && ticketOuvert(t, etat.etats);
    const trouve = etat.recherche ? `Trouvé dans : ${[...etat.recherche.get(t.cle)].join(', ')}` : [t.responsable, t.criticite != null ? `criticité ${t.criticite}` : (etat.filtresTickets.portee === 'regul' ? 'sans criticité' : '')].filter(Boolean).join(', ');
    if (enRegul) {
      const motifs = [retard ? `<span class="cle" style="background:var(--retard-fond);color:var(--retard)">Échéance dépassée le ${dateCourte(t.echeance)}</span>` : '', t.criticite == null ? '<span class="cle" style="background:var(--retard-fond);color:var(--retard)">Criticité à donner</span>' : ''].join('');
      const adresse = etat.reglages.jira_adresse ? n(etat.reglages.jira_adresse + encodeURIComponent(t.cle)) : '';
      return `<div class="rang regul-rang" data-aller="ticket/${n(t.cle)}" tabindex="0">
        <span class="cle">${n(t.cle)}</span>
        <span class="resume">${n(t.resume || '')}<small>${motifs}</small></span>
        <span class="masque-mobile">${pastilleEtape(e.etape, e.attente)}</span>
        ${adresse ? `<a class="bouton petit" href="${adresse}" target="_blank" rel="noopener noreferrer">Ouvrir dans Jira</a>` : ''}</div>`;
    }
    return `<div class="rang" data-aller="ticket/${n(t.cle)}" tabindex="0">
      <span class="cles"><span class="cle">${n(t.cle)}</span>${lienJira(t.cle, 'Jira')}</span>
      <span class="resume">${n(t.resume || '')}<small>${n([trouve, ...(t.themes || [])].filter(Boolean).join(', '))}${d && d.cle !== t.cle ? ` <a class="cle" href="#demande/${n(d.cle)}">${n(d.cle)}</a>` : ''}</small></span>
      <span class="masque-mobile">${pastilleEtape(e.etape, e.attente)}</span>
      <time class="${retard ? 'retard' : ''} masque-mobile">${t.echeance ? `échéance ${dateCourte(t.echeance)}` : ''}</time>
      <time>${dateCourte(t.maj_jira)}</time></div>`;
  }).join('');
  return { html: html || '<p class="vide">Aucun ticket ne correspond.</p>', compte: lignes.length };
}

function vueTickets() {
  const f = etat.filtresTickets;
  const projets = [...new Set(etat.tickets.map((t) => t.projet))].sort();
  const { html, compte } = listeTickets();
  return `${entete(f.portee === 'regul' && !etat.recherche ? 'À régulariser' : 'Tous les tickets', f.portee === 'regul' && !etat.recherche ? 'Tes tickets NUMEVO et AMOA ouverts dont l\'échéance est dépassée ou la criticité absente.' : 'La liste complète, liés compris. Les demandes restent le point d\'entrée habituel.')}
    <div class="barre-filtres">
      <label>Portée<select data-filtre="portee">
        ${[['miens', 'Mes tickets'], ['suivis', 'Tickets suivis'], ['tous', 'Tous, liés compris'], ['regul', 'À régulariser']].map(([v, l]) => `<option value="${v}" ${f.portee === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Projet<select data-filtre="projet"><option value="">Tous</option>${projets.map((p) => `<option ${f.projet === p ? 'selected' : ''}>${n(p)}</option>`).join('')}</select></label>
      <label>Thème<select data-filtre="theme"><option value="">Tous</option>${[...new Set(etat.tickets.flatMap((t) => t.themes || []))].sort().map((t) => `<option ${f.theme === t ? 'selected' : ''}>${n(t)}</option>`).join('')}</select></label>
      <label>Tri<select data-filtre="tri">${[['maj_jira', 'Dernière mise à jour'], ['echeance', 'Échéance'], ['cle', 'Numéro']].map(([v, l]) => `<option value="${v}" ${etat.triTickets === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="case"><input type="checkbox" data-filtre="ouverts" ${f.ouverts ? 'checked' : ''}> Ouverts seulement</label>
      <button class="bouton second petit" data-action="tickets-effacer">Effacer les filtres</button>
      <span class="compteur" id="compteur-tickets">${compte} ticket${compte > 1 ? 's' : ''}</span>
    </div>
    <p class="info-recherche" id="info-recherche" ${etat.infoRecherche ? '' : 'hidden'}>${n(etat.infoRecherche)}</p>
    <section class="liste-tickets" id="liste-tickets">${html}</section>`;
}

function rafraichirListeTickets() {
  const zone = $('#liste-tickets');
  if (!zone) return;
  const { html, compte } = listeTickets();
  zone.innerHTML = html;
  $('#compteur-tickets').textContent = `${compte} ticket${compte > 1 ? 's' : ''}`;
  const info = $('#info-recherche');
  info.textContent = etat.infoRecherche;
  info.hidden = !etat.infoRecherche;
}

// ---------- Recherche ----------

let minuterieRecherche = null;
async function rechercher() {
  const texte = etat.texteRecherche.trim();
  if (texte.length < 2) {
    etat.recherche = null;
    etat.infoRecherche = '';
    rafraichirListeTickets();
    return;
  }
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
  // Une nouvelle recherche part de tous les tickets ; les filtres choisis ensuite s'y ajoutent
  if (!etat.recherche) etat.filtresTickets = { portee: 'tous', projet: '', theme: '', ouverts: false };
  etat.recherche = trouves;
  etat.infoRecherche = `Recherche de "${texte}". Les filtres ci-dessus s'ajoutent à la recherche.`;
  if (location.hash !== '#tickets') { location.hash = '#tickets'; } else dessinerFond();
  try {
    const options = { type: 'websearch', config: 'french' };
    const motif = `%${texte.replace(/[%_\\]/g, '\\$&')}%`;
    const [tickets, notes, pieces] = await Promise.all([
      verifier(base.from('atlas_tickets').select('cle').textSearch('recherche', texte, options).limit(500), 'Recherche dans les tickets'),
      verifier(base.from('atlas_notes').select('ticket_cle').textSearch('recherche', texte, options).limit(2000), 'Recherche dans les notes'),
      verifier(base.from('atlas_pieces_jointes').select('ticket_cle').ilike('nom', motif).limit(500), 'Recherche dans les pièces jointes'),
    ]);
    if (etat.texteRecherche.trim() !== texte) return;
    tickets.forEach((r) => noter(r.cle, 'descriptif'));
    notes.forEach((r) => noter(r.ticket_cle, 'notes'));
    pieces.forEach((r) => noter(r.ticket_cle, 'pièces jointes'));
  } catch (e) {
    etat.infoRecherche = `La recherche dans les textes a échoué (${e.message}). Seuls les numéros et les résumés ont été examinés.`;
  }
  rafraichirListeTickets();
}

// ---------- Panneau : demande ----------

function fermerPanneau() {
  if ($('#panneau').hidden) return;
  $('#panneau').hidden = true;
  $('#voile').hidden = true;
  if (/^#(demande|ticket|projet)\//.test(location.hash)) history.replaceState(null, '', etat.fond);
}
function ouvrirPanneau(html) {
  const p = $('#panneau');
  const dejaOuvert = !p.hidden;
  const defilement = p.scrollTop;
  p.innerHTML = html;
  p.hidden = false;
  $('#voile').hidden = false;
  p.scrollTop = dejaOuvert && p.dataset.cle === location.hash ? defilement : 0;
  p.dataset.cle = location.hash;
}

function blocNotes(notes, cibleNote) {
  const liste = notes.map((x) => `<div class="note ${n(x.provenance)}">
      <div class="note-tete">${avatar(x.auteur)}<b>${n(x.auteur || 'Inconnu')}</b>${dateHeure(x.date_note)}${x.ticket_cle ? `<a class="cle" href="#ticket/${n(x.ticket_cle)}">${n(x.ticket_cle)}</a>` : ''}${x.provenance !== 'jira' ? `<span>(${n(x.provenance)})</span>` : ''}</div>
      <div class="texte-jira">${rendreTexteJira(x.texte)}</div></div>`).join('');
  return `<form id="form-note" data-form="note" ${cibleNote}>
      <textarea name="texte" placeholder="Ajouter une note datée (appel, décision, avancement)" aria-label="Nouvelle note" required></textarea>
      <button type="submit" class="bouton">Ajouter la note</button></form>
    ${liste || '<p class="doux">Aucune note.</p>'}`;
}

async function panneauDemande(cle) {
  const d = etat.parNumevo.get(cle);
  if (!d) { ouvrirPanneau(`<p class="doux">La demande ${n(cle)} n'est pas dans Atlas.</p><button class="bouton second" data-action="fermer">Fermer</button>`); return; }
  const cles = [d.numevo, ...d.amoa, ...d.techniques].filter(Boolean).map((t) => t.cle);
  let notes = [];
  let descriptif = '';
  try {
    const [parTicket, parSujet, numevo] = await Promise.all([
      verifier(base.from('atlas_notes').select('id,ticket_cle,date_note,auteur,provenance,texte').in('ticket_cle', cles).order('date_note', { ascending: false }).limit(400), 'Lecture des notes'),
      verifier(base.from('atlas_notes').select('id,ticket_cle,date_note,auteur,provenance,texte').eq('sujet_id', d.id).order('date_note', { ascending: false }).limit(200), 'Lecture des notes'),
      verifier(base.from('atlas_tickets').select('descriptif').eq('cle', cle), 'Lecture du descriptif'),
    ]);
    const vues = new Set();
    notes = [...parTicket, ...parSujet].filter((x) => !vues.has(x.id) && vues.add(x.id)).sort((a, b) => String(b.date_note).localeCompare(String(a.date_note)));
    descriptif = (numevo[0] || {}).descriptif || '';
  } catch (e) { bulle(e.message, true); }
  if (location.hash !== `#demande/${encodeURIComponent(cle)}` && location.hash !== `#demande/${cle}`) return;

  const taches = etat.taches.filter((t) => t.sujet_id === d.id).sort((a, b) => (a.statut === 'fait') - (b.statut === 'fait'));
  const manuelles = d.sujet.groupes || [];
  const autos = Object.keys(FAMILLES).flatMap((famille) => d.groupes[famille].map((nom) => {
    const retirable = famille === 'etiquette' && manuelles.includes(nom);
    return `<span class="groupe"><button class="lien-bouton" style="text-decoration:none;font-weight:600" data-action="groupe" data-famille="${famille}" data-nom="${n(nom)}">${n(nom)}</button>${retirable ? ` <button class="lien-bouton" style="text-decoration:none" data-action="groupe-retirer" data-sujet="${d.id}" data-nom="${n(nom)}" aria-label="Retirer l'étiquette ${n(nom)}">×</button>` : ''}</span>`;
  })).join('');
  const toutes = [...inventaireGroupes(etat.demandes).etiquette.keys()];

  ouvrirPanneau(`
    <div class="panneau-tete"><div class="gros"><div>${puceNumevo(d)}${lienJira(d.cle, 'Ouvrir dans Jira')}</div><h2>${n(d.titre)}</h2></div>
      <button class="bouton second" data-action="fermer">Fermer</button></div>

    <div class="section carte">
      ${route(d)}
      <div class="etape" style="margin-top:8px"><b class="teinte t${d.rang + 1}">${n(d.etape)}</b>
        <label class="doux" style="font-size:13px">Placer à la main
          <select data-action="etape-main" data-sujet="${d.id}"><option value="">Automatique</option>${ETAPES.map((e) => `<option ${d.origineEtape === 'main' && d.etape === e ? 'selected' : ''}>${n(e)}</option>`).join('')}</select></label></div>
      ${d.attente ? '<div class="marque attente" style="margin-top:10px"><i class="point"></i>En attente</div>' : ''}
    </div>

    <div class="section"><h3>Groupes <small>clique pour voir les demandes du même groupe</small></h3>
      <div class="groupes">${autos}
        <form class="ajout-groupe" data-form="groupe" data-sujet="${d.id}"><input type="text" name="nom" list="liste-etiquettes" placeholder="Ajouter une étiquette" aria-label="Ajouter une étiquette" required><button class="bouton second petit" type="submit">Ajouter</button></form>
        <datalist id="liste-etiquettes">${toutes.map((e) => `<option value="${n(e)}">`).join('')}</datalist></div></div>

    <div class="section"><h3>Tickets</h3>
      ${d.numevo ? ligneTicket(d.numevo) : ''}
      ${d.amoa.map((a) => ligneTicket(a)).join('') || '<p class="doux" style="margin:6px 0 0">Pas encore de ticket AMOA lié.</p>'}
      ${d.techniques.length ? `<details style="margin-top:8px"><summary>${d.techniques.length} ticket${d.techniques.length > 1 ? 's' : ''} technique${d.techniques.length > 1 ? 's' : ''}</summary><div style="margin-top:6px">${d.techniques.map((t) => ligneTicket(t)).join('')}</div></details>` : ''}
    </div>

    <div class="section"><h3>Tâches</h3><div class="carte">
      <ul class="taches">${taches.map((t) => ligneTache(t)).join('')}</ul>${formulaireTache(`data-sujet="${d.id}"`)}</div></div>

    <div class="section"><h3>Fil de la demande <small>${notes.length} notes, tous tickets confondus</small></h3>
      ${blocNotes(notes, `data-sujet="${d.id}" data-ticket="${n(d.cle)}"`)}</div>

    <div class="section"><details><summary>Descriptif de la demande</summary><div class="texte-jira carte" style="margin-top:8px">${rendreTexteJira(descriptif || 'Aucun descriptif.')}</div></details></div>`);
}

// ---------- Panneau : ticket ----------

async function panneauTicket(cle) {
  try {
    const [tickets, notes, pieces, sortants, entrants] = await Promise.all([
      verifier(base.from('atlas_tickets').select('*').eq('cle', cle), 'Lecture du ticket'),
      verifier(base.from('atlas_notes').select('id,ticket_cle,date_note,auteur,provenance,texte').eq('ticket_cle', cle).order('date_note', { ascending: false }), 'Lecture des notes'),
      verifier(base.from('atlas_pieces_jointes').select('date_pj,auteur,nom,url').eq('ticket_cle', cle).order('date_pj', { ascending: false }), 'Lecture des pièces jointes'),
      verifier(base.from('atlas_liens').select('cible,type').eq('source', cle), 'Lecture des liens'),
      verifier(base.from('atlas_liens').select('source,type').eq('cible', cle), 'Lecture des liens'),
    ]);
    const t = tickets[0];
    if (!t) { ouvrirPanneau(`<p class="doux">Le ticket ${n(cle)} n'est pas dans Atlas. ${lienJira(cle, 'Ouvrir dans Jira')}</p><button class="bouton second" data-action="fermer">Fermer</button>`); return; }
    const e = etapeTicket(t, etat.etats);
    const d = etat.demandeDuTicket.get(cle);
    const liste = (v) => (Array.isArray(v) ? v.join(', ') : v);
    const info = (libelle, valeur) => (valeur && (!Array.isArray(valeur) || valeur.length) ? `<dt>${libelle}</dt><dd>${n(liste(valeur))}</dd>` : '');
    const lien = (autre, type) => {
      const connu = etat.parCle.get(autre);
      return `<div class="ligne-ticket"><span class="cle">${n(type)}</span>${connu ? `<a class="cle" href="#ticket/${n(autre)}">${n(autre)}</a><span class="resume">${n(connu.resume || '')}</span>` : `<span class="cle">${n(autre)}</span><span class="resume doux">hors Atlas</span>`}${lienJira(autre)}</div>`;
    };
    const liens = [...sortants.map((l) => lien(l.cible, l.type)), ...entrants.map((l) => lien(l.source, `${l.type}, depuis`))].join('');
    const champs = Object.entries(t.champs || {}).map(([nom, valeur]) => `<dt>${n(nom)}</dt><dd class="texte-jira">${rendreTexteJira(liste(valeur))}</dd>`).join('');
    const listePieces = pieces.map((p) => {
      const sur = /^https?:\/\//i.test(p.url || '');
      return `<div class="ligne-ticket">${sur ? `<a class="resume" href="${n(p.url)}" target="_blank" rel="noopener noreferrer">${n(p.nom)}</a>` : `<span class="resume">${n(p.nom)}</span>`}<span class="doux" style="font-size:12.5px">${dateCourte(p.date_pj)}${p.auteur ? `, ${n(p.auteur)}` : ''}</span></div>`;
    }).join('');
    const retard = t.echeance && t.echeance < aujourdhui() && ticketOuvert(t, etat.etats);
    ouvrirPanneau(`
      <div class="panneau-tete"><div class="gros"><div><span class="cle" style="font-size:14px">${n(t.cle)}</span>${lienJira(t.cle, 'Ouvrir dans Jira')}${d && d.cle !== t.cle ? `<a class="numevo" style="font-size:13px" href="#demande/${n(d.cle)}">Demande ${n(d.cle)}</a>` : ''}</div><h2>${n(t.resume || '')}</h2></div>
        <button class="bouton second" data-action="fermer">Fermer</button></div>
      <div class="groupes" style="margin-top:12px">${pastilleEtape(e.etape, e.attente)}<span class="cle">Jira : ${n(t.etat_jira || 'inconnu')}</span>${(t.themes || []).map((th) => `<span class="cle">${n(th)}</span>`).join('')}${t.criticite != null ? `<span class="cle">Criticité ${t.criticite}</span>` : ''}${t.echeance ? `<span class="cle" ${retard ? 'style="background:var(--retard-fond);color:var(--retard)"' : ''}>Échéance ${dateCourte(t.echeance)}</span>` : ''}</div>
      <div class="section carte"><dl class="infos">
        ${info('Type', t.type)}${info('Responsable', t.responsable)}${info('Rapporteur', t.rapporteur)}${info('Priorité', t.priorite)}${info('Priorité métier', t.priorite_metier)}
        ${info('Filiales', t.filiales)}${info('Composants', t.composants)}${info('Étiquettes', t.etiquettes)}
        ${info('Créé le', dateCourte(t.cree_le))}${info('Mis à jour le', dateHeure(t.maj_jira))}${info('Résolu le', dateCourte(t.resolu_le))}</dl></div>
      ${liens ? `<div class="section"><h3>Tickets liés</h3>${liens}</div>` : ''}
      <div class="section"><details ${notes.length ? '' : 'open'}><summary>Descriptif</summary><div class="texte-jira carte" style="margin-top:8px">${rendreTexteJira(t.descriptif || 'Aucun descriptif.')}</div></details></div>
      <div class="section"><h3>Notes <small>${notes.length}</small></h3>${blocNotes(notes.map((x) => ({ ...x, ticket_cle: null })), `data-ticket="${n(t.cle)}"`)}</div>
      ${listePieces ? `<div class="section"><h3>Pièces jointes <small>${pieces.length}</small></h3>${listePieces}</div>` : ''}
      ${champs ? `<div class="section"><h3>Champs métier</h3><div class="carte"><dl class="infos">${champs}</dl></div></div>` : ''}`);
  } catch (e) {
    ouvrirPanneau(`<p class="erreur">${n(e.message)}</p><button class="bouton second" data-action="fermer">Fermer</button>`);
  }
}

// ---------- Vue Import ----------

function vueImport() {
  const libelles = { jql_hebdo: 'Chaque semaine (tout ce qui a bougé en 7 jours)', jql_init: 'Mise en place (tes tickets ouverts)' };
  const requetes = Object.entries(libelles).filter(([cle]) => etat.reglages[cle]).map(([cle, libelle]) => `
    <div class="requete"><strong>${libelle}</strong><code>${n(etat.reglages[cle])}</code><button type="button" class="bouton second petit" data-action="copier-reglage" data-cle="${cle}">Copier</button></div>`).join('');
  return `${entete('Importer Jira', 'Atlas se met à jour à partir d\'un export CSV de Jira.')}
    <div class="pile">
      <div class="carte"><h2>Déposer un export</h2>
        <p>Dans Jira, lance la recherche puis choisis Exporter, CSV (tous les champs). Dépose le fichier ici sans l'ouvrir dans Excel.</p>
        <input type="file" id="fichiers" accept=".csv,text/csv" multiple>
        <label class="case"><input type="checkbox" id="import-tout"> Garder tous les tickets du fichier, sans filtrer</label>
        <button type="button" class="bouton" data-action="importer">Importer</button>
        <pre id="journal-import" class="journal" hidden></pre></div>
      <div class="carte"><h2>Requêtes Jira</h2>${requetes}</div>
      <div class="carte"><h2>Derniers imports</h2><table class="historique" id="historique-imports"><tbody><tr><td class="doux">Chargement</td></tr></tbody></table></div>
    </div>`;
}
async function chargerHistorique() {
  try {
    const imports = await verifier(base.from('atlas_imports').select('*').order('date_import', { ascending: false }).limit(10), 'Lecture des imports');
    const zone = $('#historique-imports tbody');
    if (!zone) return;
    zone.innerHTML = imports.map((i) => `<tr><td>${dateHeure(i.date_import)}</td><td>${n(i.fichier || '')}</td><td>${i.tickets_crees} créés, ${i.tickets_maj} mis à jour, ${i.notes_ajoutees} commentaires</td></tr>`).join('')
      || '<tr><td class="doux">Aucun import pour l\'instant.</td></tr>';
  } catch (e) { bulle(e.message, true); }
}
async function envoyerParLots(table, lignes, options, taille = 200) {
  let inseres = 0;
  for (let i = 0; i < lignes.length; i += taille) {
    const retour = await verifier(base.from(table).upsert(lignes.slice(i, i + taille), options).select(options.retour || '*'), `Écriture dans ${table}`);
    inseres += retour.length;
  }
  return inseres;
}
async function importer(bouton) {
  const fichiers = [...$('#fichiers').files];
  if (!fichiers.length) { bulle('Choisis au moins un fichier.', true); return; }
  const zone = $('#journal-import');
  const journal = (ligne) => { zone.hidden = false; zone.textContent += `${ligne}\n`; };
  zone.textContent = '';
  bouton.disabled = true;
  const toutGarder = $('#import-tout').checked;
  try {
    for (const fichier of fichiers) {
      journal(`Lecture de ${fichier.name}…`);
      const donnees = convertirExport(await fichier.text(), moi());
      const connues = new Set((await toutLire('atlas_tickets', 'cle', 'cle')).map((t) => t.cle));
      const retenues = toutGarder
        ? new Set(donnees.tickets.map((t) => t.cle))
        : choisirTickets(donnees, connues, await toutLire('atlas_liens', 'source,cible,type', 'source,cible,type'));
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
      await verifier(base.from('atlas_imports').insert({ fichier: fichier.name, tickets_crees: crees, tickets_maj: tickets.length - crees, notes_ajoutees: notes }), 'Enregistrement de l\'import');
      journal(`  ${crees} tickets créés, ${tickets.length - crees} mis à jour, ${notes} commentaires ajoutés, ${pieces} pièces jointes ajoutées.`);
    }
    const demandes = await verifier(base.rpc('atlas_rattacher'), 'Rattachement des demandes');
    journal(`Demandes reconstruites : ${demandes}.`);
    journal('Import terminé.');
    await charger();
    afficherNav('import');
    await chargerHistorique();
  } catch (e) {
    journal(`Erreur : ${e.message}`);
  } finally {
    bouton.disabled = false;
  }
}

// ---------- Écritures ----------

async function ajouterTache(formulaire) {
  const titre = formulaire.elements.titre.value.trim();
  if (!titre) return;
  const ligne = {
    titre,
    sujet_id: formulaire.dataset.sujet || null,
    jour_prevu: formulaire.dataset.jour || null,
    contrat: formulaire.dataset.contrat === '1',
  };
  const creees = await verifier(base.from('atlas_taches').insert(ligne).select(), 'Ajout de la tâche');
  etat.taches.push(...creees);
  etat.slotOuvert = null;
  redessiner();
}
async function majTache(id, modification) {
  await verifier(base.from('atlas_taches').update(modification).eq('id', id), 'Mise à jour de la tâche');
  const t = etat.taches.find((x) => x.id === id);
  if (t) Object.assign(t, modification);
  redessiner();
}
async function majSujet(id, modification) {
  await verifier(base.from('atlas_sujets').update(modification).eq('id', id), 'Mise à jour');
  const s = etat.sujets.find((x) => x.id === id);
  if (s) Object.assign(s, modification);
  construire();
  redessiner();
}

// ---------- Navigation et affichage ----------

function vueDeBase(hash) {
  if (hash.startsWith('#demandes')) return ['demandes', vueDemandes];
  if (hash.startsWith('#tableau')) return ['tableau', vueTableau];
  if (hash.startsWith('#projets')) return ['projets', vueProjets];
  if (hash.startsWith('#hors')) return ['hors', vueHors];
  if (hash.startsWith('#tickets/regul')) return ['tickets/regul', vueTickets];
  if (hash.startsWith('#tickets')) return ['tickets', vueTickets];
  if (hash.startsWith('#import')) return ['import', vueImport];
  return ['aujourdhui', vueAujourdhui];
}

function dessinerFond() {
  const [nom, vue] = vueDeBase(etat.fond);
  if (nom === 'tickets/regul') etat.filtresTickets.portee = 'regul';
  else if (nom === 'tickets' && etat.filtresTickets.portee === 'regul') etat.filtresTickets.portee = 'miens';
  afficherNav(nom);
  const actif = document.activeElement && document.activeElement.id === 'recherche';
  $('#vue').innerHTML = vue();
  const champ = $('#recherche');
  if (champ) {
    champ.value = etat.texteRecherche;
    if (actif) { champ.focus(); champ.setSelectionRange(champ.value.length, champ.value.length); }
  }
  if (nom === 'import') chargerHistorique();
}

function redessiner() {
  dessinerFond();
  if (location.hash.startsWith('#demande/')) panneauDemande(decodeURIComponent(location.hash.slice(9)));
  else if (location.hash.startsWith('#projet/')) panneauProjet(decodeURIComponent(location.hash.slice(8)));
}

function router() {
  if ($('#application').hidden) return;
  const hash = location.hash || '#aujourdhui';
  const m = hash.match(/^#(demande|ticket|projet)\/(.+)$/);
  if (m) {
    if (!$('#vue').innerHTML) dessinerFond();
    const cle = decodeURIComponent(m[2]);
    if ($('#panneau').hidden) ouvrirPanneau('<p class="doux">Chargement…</p>');
    if (m[1] === 'demande') panneauDemande(cle); else if (m[1] === 'projet') panneauProjet(cle); else panneauTicket(cle);
    return;
  }
  $('#panneau').hidden = true;
  $('#voile').hidden = true;
  if (!hash.startsWith('#tickets') && etat.recherche) { etat.recherche = null; etat.texteRecherche = ''; etat.infoRecherche = ''; }
  etat.fond = hash;
  dessinerFond();
  window.scrollTo(0, 0);
}

// ---------- Événements ----------

document.addEventListener('click', (evenement) => {
  const cible = evenement.target;
  const action = cible.closest('[data-action]');
  if (action && action.tagName !== 'SELECT' && action.type !== 'checkbox') {
    evenement.preventDefault();
    const { id } = action.dataset;
    const tache = etat.taches.find((t) => t.id === id);
    const actions = {
      'tache-cocher': () => tache && majTache(id, tache.statut === 'fait' ? { statut: 'a_faire', fait_le: null } : { statut: 'fait', fait_le: new Date().toISOString() }),
      'tache-jour': () => tache && majTache(id, { jour_prevu: tache.jour_prevu === aujourdhui() ? null : aujourdhui() }),
      'tache-supprimer': async () => {
        await verifier(base.from('atlas_taches').delete().eq('id', id), 'Suppression de la tâche');
        etat.taches = etat.taches.filter((t) => t.id !== id);
        redessiner();
      },
      'contrat-retirer': () => majTache(id, { contrat: false }),
      'contrat-nouveau': () => { etat.slotOuvert = Number(action.dataset.slot); dessinerFond(); const champ = document.querySelector('.pari.libre input'); if (champ) champ.focus(); },
      'groupe': () => basculerFiltre(action.dataset.famille, action.dataset.nom),
      'groupe-retirer': () => { const s = etat.sujets.find((x) => x.id === action.dataset.sujet); return majSujet(s.id, { groupes: (s.groupes || []).filter((g) => g !== action.dataset.nom), groupes_exclus: [...new Set([...(s.groupes_exclus || []), action.dataset.nom])] }); },
      'chantier-clore': async () => { fermerPanneau(); await majSujet(id, { clos: true }); },
      'theme': () => {
        const suivant = document.documentElement.dataset.theme === 'nuit' ? 'jour' : 'nuit';
        document.documentElement.dataset.theme = suivant;
        try { localStorage.setItem('atlas-theme', suivant); } catch (e) { /* stockage indisponible : le choix vaut pour cette visite */ }
      },
      'deconnexion': async () => { await base.auth.signOut(); location.hash = ''; location.reload(); },
      'fermer': () => fermerPanneau(),
      'tickets-effacer': () => { etat.filtresTickets = { portee: 'tous', projet: '', theme: '', ouverts: false }; etat.recherche = null; etat.texteRecherche = ''; etat.infoRecherche = ''; if (location.hash !== '#tickets') location.hash = '#tickets'; else dessinerFond(); },
      'importer': () => importer(action),
      'copier-reglage': async () => { await navigator.clipboard.writeText(etat.reglages[action.dataset.cle]); bulle('Requête copiée'); },
      'copier-message': async () => { await navigator.clipboard.writeText((etat.parCle.get(action.dataset.cle) || {}).action_message || ''); bulle('Message copié'); },
    };
    if (actions[action.dataset.action]) { evenement.stopPropagation(); tenter(actions[action.dataset.action]); return; }
  }
  if (cible.closest('a, button, input, select, textarea, form, label')) return;
  const carte = cible.closest('[data-aller]');
  if (carte) location.hash = `#${carte.dataset.aller}`;
});
// Les boutons du fil d'actualité portent data-aller sans data-action
document.addEventListener('click', (evenement) => {
  const bouton = evenement.target.closest('button[data-aller]');
  if (bouton) location.hash = `#${bouton.dataset.aller}`;
});

document.addEventListener('keydown', (evenement) => {
  if ((evenement.ctrlKey || evenement.metaKey) && evenement.key.toLowerCase() === 'k') {
    evenement.preventDefault();
    const champ = $('#recherche');
    if (champ) { fermerPanneau(); champ.focus(); champ.select(); }
    return;
  }
  if (evenement.key === 'Escape' && !$('#panneau').hidden) { fermerPanneau(); return; }
  if (evenement.key === 'Enter' || evenement.key === ' ') {
    const el = evenement.target;
    if (el.matches && el.matches('[data-aller][tabindex], .pari[role="button"]')) { evenement.preventDefault(); el.click(); }
  }
});

document.addEventListener('submit', (evenement) => {
  const formulaire = evenement.target;
  if (formulaire.id === 'form-connexion') return;
  evenement.preventDefault();
  const type = formulaire.dataset.form;
  tenter(async () => {
    if (type === 'tache') await ajouterTache(formulaire);
    else if (type === 'chantier') {
      const crees = await verifier(base.from('atlas_sujets').insert({ titre: formulaire.elements.titre.value.trim(), nature: formulaire.elements.nature.value }).select(), 'Création du chantier');
      etat.sujets.push(...crees);
      construire();
      redessiner();
    } else if (type === 'groupe') {
      const s = etat.sujets.find((x) => x.id === formulaire.dataset.sujet);
      const nom = formulaire.elements.nom.value.trim();
      if (nom && !(s.groupes || []).includes(nom)) await majSujet(s.id, { groupes: [...(s.groupes || []), nom], groupes_exclus: (s.groupes_exclus || []).filter((g) => g !== nom) });
    } else if (type === 'note') {
      const texte = formulaire.elements.texte.value.trim();
      if (!texte) return;
      const maintenant = new Date().toISOString();
      await verifier(base.from('atlas_notes').insert({
        ticket_cle: formulaire.dataset.ticket || null, sujet_id: formulaire.dataset.sujet || null, date_note: maintenant,
        auteur: moi() || null, provenance: 'saisie', texte, empreinte: empreinte(`${maintenant}|${texte}`),
      }), 'Enregistrement de la note');
      bulle('Note ajoutée');
      router();
    }
  });
});

document.addEventListener('change', (evenement) => {
  const el = evenement.target;
  if (el.dataset.filtre) {
    if (el.dataset.filtre === 'tri') etat.triTickets = el.value;
    else if (el.dataset.filtre === 'ouverts') etat.filtresTickets.ouverts = el.checked;
    else etat.filtresTickets[el.dataset.filtre] = el.value;
    if (el.dataset.filtre === 'portee') { location.hash = el.value === 'regul' ? '#tickets/regul' : '#tickets'; if (location.hash === etat.fond) dessinerFond(); return; }
    rafraichirListeTickets();
  } else if (el.dataset.action === 'demandes-finies') {
    etat.demandesFinies = el.checked;
    dessinerFond();
  } else if (el.dataset.action === 'etape-main') {
    tenter(() => majSujet(el.dataset.sujet, el.value ? { etape: el.value, etape_manuelle: true } : { etape: null, etape_manuelle: false }));
  }
});

document.addEventListener('input', (evenement) => {
  if (evenement.target.id !== 'recherche') return;
  etat.texteRecherche = evenement.target.value;
  clearTimeout(minuterieRecherche);
  minuterieRecherche = setTimeout(rechercher, 350);
});

// Glisser-déposer du tableau
let glisse = null;
document.addEventListener('dragstart', (evenement) => {
  const carte = evenement.target.closest && evenement.target.closest('.mini');
  if (!carte) return;
  glisse = carte.dataset.sujet;
  carte.classList.add('glisse');
  evenement.dataTransfer.effectAllowed = 'move';
  evenement.dataTransfer.setData('text/plain', glisse);
});
document.addEventListener('dragend', () => { glisse = null; document.querySelectorAll('.glisse, .survol').forEach((e) => e.classList.remove('glisse', 'survol')); });
document.addEventListener('dragover', (evenement) => {
  const colonne = evenement.target.closest && evenement.target.closest('.colonne');
  if (!colonne || !glisse) return;
  evenement.preventDefault();
  document.querySelectorAll('.colonne.survol').forEach((e) => e !== colonne && e.classList.remove('survol'));
  colonne.classList.add('survol');
});
document.addEventListener('drop', (evenement) => {
  const colonne = evenement.target.closest && evenement.target.closest('.colonne');
  if (!colonne || !glisse) return;
  evenement.preventDefault();
  const id = glisse;
  const d = etat.demandes.find((x) => x.id === id);
  if (d && d.etape !== colonne.dataset.etape) tenter(async () => { await majSujet(id, { etape: colonne.dataset.etape, etape_manuelle: true }); bulle(`${d.cle} placée en ${colonne.dataset.etape}`); });
});

$('#voile').addEventListener('click', fermerPanneau);
$('#form-connexion').addEventListener('submit', async (evenement) => {
  evenement.preventDefault();
  const erreur = $('#connexion-erreur');
  erreur.textContent = '';
  const { error } = await base.auth.signInWithPassword({ email: $('#connexion-adresse').value.trim(), password: $('#connexion-mdp').value });
  if (error) { erreur.textContent = 'Connexion refusée. Vérifie l\'adresse et le mot de passe.'; return; }
  $('#connexion-mdp').value = '';
  await ouvrirApplication();
});

window.addEventListener('hashchange', router);
demarrer().catch((e) => signaler(e.message));
