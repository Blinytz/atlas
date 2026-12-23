import { SUPABASE_URL, SUPABASE_CLE } from './config.js?v=85';
import { convertirExport, convertirApi, choisirTickets, filtrer, empreinte } from './jira.js?v=85';
import { neutraliser as n, rendreTexteJira, dateCourte, dateHeure } from './texte.js?v=85';
import { rendreMarkdown, definirTitres } from './markdown.js?v=85';
import { extraireDocument, empreinteFichier, lireClasseur } from './extraction.js?v=85';
import { extraireTexte, lisible, liberer } from './extraction-pj.js?v=85';
import { ETAPES, etapeTicket, ticketOuvert, vueDemande, inventaireGroupes, initiales, teintePersonne } from './modele.js?v=85';

const VERSION = '85';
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
  annuler: null, noteASupprimer: null, noteEnEdition: null, vues: {}, vuesDepuis: 0, anneau: null, vientDeCocher: null, origine: null, recap: null,
};

const COLONNES_TICKET = 'cle,projet,resume,type,etat_jira,etape_deduite,responsable,rapporteur,priorite,criticite,echeance,cree_le,maj_jira,resolu_le,origine,filiales,etiquettes,composants,themes,main_chez,main_depuis,action_type,action_destinataire,action_objet,action_message,action_maj,action_faite_le,attendu,relance,criticite_proposee,criticite_motif,regul_faite_le,regul_ignore,attente_depuis';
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
// Vrai quand une relecture de la base attend la fin d'une saisie pour s'afficher
let redessinEnAttente = false;
/** Message bref en bas d'écran. Avec "annuler", il propose de revenir sur l'action pendant quelques secondes. */
function bulle(message, erreur = false, annuler = null) {
  const zone = $('#bulle');
  zone.textContent = message;
  etat.annuler = annuler;
  if (annuler) {
    const bouton = document.createElement('button');
    bouton.className = 'bouton petit';
    bouton.dataset.action = 'annuler';
    bouton.textContent = 'Annuler';
    zone.append(' ', bouton);
  }
  zone.className = erreur ? 'erreur-bulle' : '';
  zone.hidden = false;
  clearTimeout(minuterieBulle);
  minuterieBulle = setTimeout(() => { zone.hidden = true; etat.annuler = null; }, annuler ? 9000 : (erreur ? 7000 : 2200));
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

// Types d'action : une liste fermée, chacun avec son pictogramme et sa couleur (définie dans la feuille de style)
const ACTIONS = { 'Répondre': 'repondre', 'Relancer': 'relancer', 'Tester': 'tester', 'Rédiger': 'rediger', 'Décider': 'decider', 'Organiser': 'organiser', 'Mettre à jour Jira': 'majjira', 'Attendre': 'attendre' };
const SYNONYMES_ACTION = { Trancher: 'Décider', Valider: 'Décider', Recetter: 'Tester', 'Écrire': 'Rédiger' };
function typeAction(nom) {
  const type = SYNONYMES_ACTION[nom] || nom;
  return ACTIONS[type] ? { nom: type, code: ACTIONS[type] } : { nom: nom || 'À traiter', code: 'autre' };
}

// Ce que j'ai déjà vu : pour chaque demande, la date de dernière activité au moment où je l'ai ouverte
function lireVues() {
  try {
    etat.vues = JSON.parse(localStorage.getItem('atlas-vues') || '{}') || {};
    etat.vuesDepuis = Number(localStorage.getItem('atlas-vues-depuis'));
    if (!etat.vuesDepuis) {
      etat.vuesDepuis = Date.now() - 3 * 86400000;
      localStorage.setItem('atlas-vues-depuis', String(etat.vuesDepuis));
    }
  } catch (e) { etat.vues = {}; etat.vuesDepuis = Date.now() - 3 * 86400000; }
}
function estNouvelle(d) {
  if (!d.derniereActivite) return false;
  const activite = Date.parse(d.derniereActivite);
  const vue = etat.vues[d.cle];
  return activite > (vue ? Date.parse(vue) : etat.vuesDepuis);
}
function marquerVue(d) {
  if (!d.derniereActivite || !estNouvelle(d)) return;
  etat.vues[d.cle] = d.derniereActivite;
  try { localStorage.setItem('atlas-vues', JSON.stringify(etat.vues)); } catch (e) { /* stockage indisponible : la pastille reviendra à la prochaine visite */ }
  document.querySelectorAll(`[data-aller="demande/${CSS.escape(d.cle)}"]`).forEach((carte) => { carte.classList.remove('nouveau'); const p = carte.querySelector('.neuf'); if (p) p.remove(); });
}
/** Les personnes citées dans un champ libre : "Etienne, Hana" ou "Etienne et Hana". */
function personnes(texte) {
  return String(texte || '').split(/\s*,\s*|\s+et\s+/).map((x) => x.trim()).filter(Boolean);
}
/** Nombre de jours ouvrés écoulés depuis une date (samedis et dimanches non comptés). */
function joursOuvres(depuis) {
  if (!depuis) return 0;
  const fin = new Date(`${aujourdhui()}T00:00:00`);
  const jour = new Date(`${jourLocal(depuis)}T00:00:00`);
  let compte = 0;
  while (jour < fin) {
    jour.setDate(jour.getDate() + 1);
    if (jour.getDay() !== 0 && jour.getDay() !== 6) compte++;
  }
  return compte;
}
const seuilRelance = () => Math.max(1, Number(etat.reglages.relance_jours) || 5);
/** L'attente en cours sur une demande : chez qui est la main, depuis combien de jours ouvrés, et s'il est temps de relancer. */
function attenteDemande(d) {
  const main = mainDemande(d);
  if (!main || main.qui === moi() || d.finie || estGelee(d)) return null;
  const jours = joursOuvres(main.depuis);
  return { ...main, jours, due: jours >= seuilRelance() };
}

/** Depuis quand la personne a la main, relances comprises : une relance ne remet pas ce compteur à zéro. */
function attenteCumulee(d) {
  const porteurs = [d.numevo, ...d.amoa].filter((t) => t && t.main_chez);
  if (!porteurs.length) return 0;
  porteurs.sort((a, b) => String(b.main_depuis || '').localeCompare(String(a.main_depuis || '')));
  return joursOuvres(porteurs[0].attente_depuis || porteurs[0].main_depuis);
}
const seuilMetier = () => Math.max(1, Number(etat.reglages.metier_jours) || 20);
/** Dernière fois que le métier a eu de mes nouvelles : mon dernier commentaire dans le NUMEVO, ou un avancement marqué Envoyé. */
function silenceMetier(d) {
  const dates = [(etat.dernierMot || new Map()).get(d.cle), d.sujet.metier_envoye_le].filter(Boolean).sort();
  const depuis = dates.pop() || null;
  return { depuis, jours: joursOuvres(depuis || (d.numevo && d.numevo.cree_le)), jamais: !depuis };
}
function sansNouvelles() {
  return etat.demandes.filter((d) => !d.finie && !estGelee(d) && d.numevo)
    .map((d) => ({ d, ...silenceMetier(d) }))
    .filter((x) => x.jours >= seuilMetier())
    .sort((a, b) => b.jours - a.jours);
}
/** Dernière routine : la plus récente entre l'historique « Ça a bougé » et les résumés rafraîchis. */
function derniereRoutine() {
  const dates = [etat.routines[0] && etat.routines[0].date, ...etat.sujets.map((x) => x.synthese_maj)].filter(Boolean);
  return dates.sort((a, b) => Date.parse(a) - Date.parse(b)).pop() || null;
}
function bandeauImport() {
  const imp = etat.dernierImport;
  const rout = derniereRoutine();
  const quand = (x) => (x ? new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(x)) : 'jamais');
  const aLancer = imp && (!rout || Date.parse(imp) > Date.parse(rout) + 60000);
  return `<div class="bandeau-import ${aLancer ? 'a-lancer' : ''}"><span>Dernier import ${n(quand(imp))}</span><span>Dernière routine ${n(quand(rout))}</span>${aLancer ? '<b>Routine à lancer</b>' : ''}<a class="pousse" href="#import">Importer</a></div>`;
}

/** Qui a la main sur une demande : la plus récente indication portée par le NUMEVO ou ses AMOA. */
function mainDemande(d) {
  const porteurs = [d.numevo, ...d.amoa].filter((t) => t && t.main_chez);
  if (!porteurs.length) return null;
  porteurs.sort((a, b) => String(b.main_depuis || '').localeCompare(String(a.main_depuis || '')));
  return { qui: porteurs[0].main_chez, depuis: porteurs[0].main_depuis };
}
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
/** Prénom connu d'une personne à partir de son identifiant Jira, à défaut l'identifiant. */
function nomDe(identifiant) {
  return (etat.noms && etat.noms.get(identifiant)) || identifiant || '';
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
  repondre: '<path d="M8 5 3.5 9.5 8 14M3.5 9.5H12a4.5 4.5 0 0 1 4.5 4.5v1" stroke-linecap="round" stroke-linejoin="round"/>',
  relancer: '<path d="M5 14V9a5 5 0 0 1 10 0v5l1.5 1.5h-13zM8.5 17.5a1.5 1.5 0 0 0 3 0" stroke-linejoin="round"/>',
  tester: '<path d="M7.5 3h5M8.5 3v5L4 15.5a1 1 0 0 0 .9 1.5h10.2a1 1 0 0 0 .9-1.5L11.5 8V3M6.5 12.5h7" stroke-linecap="round" stroke-linejoin="round"/>',
  rediger: '<path d="m4 16 1-4 9-9 3 3-9 9zM12.5 4.5l3 3" stroke-linejoin="round"/>',
  decider: '<path d="M10 17V9M10 9 5.5 4.5M10 9l4.5-4.5M3 4.5h3.5v3.5M17 4.5h-3.5v3.5" stroke-linecap="round" stroke-linejoin="round"/>',
  majjira: '<path d="M16 10a6 6 0 1 1-2-4.5M16.5 3v3.5H13" stroke-linecap="round" stroke-linejoin="round"/>',
  attendre: '<path d="M6 3h8M6 17h8M6.5 3c0 4 7 4 7 7s-7 3-7 7M13.5 3c0 4-7 4-7 7s7 3 7 7" stroke-linecap="round"/>',
  organiser: '<rect x="3" y="4.5" width="14" height="12.5" rx="2"/><path d="M3 8.5h14M7 2.5v4M13 2.5v4" stroke-linecap="round"/>',
  autre: '<circle cx="10" cy="10" r="7.5"/><path d="M10 6v4.5M10 13.5v.5" stroke-linecap="round"/>',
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
    lireVues();
    await charger();
    $('#ecran-connexion').hidden = true;
    $('#application').hidden = false;
    signaler('');
    router();
  } catch (e) {
    // Sans cela la page reste vide : on revient à l'écran de connexion avec la raison
    afficherConnexion();
    $('#connexion-erreur').textContent = `Atlas n'a pas pu charger ses données (${e.message}). Vérifie ta connexion réseau, puis recharge la page.`;
  }
}

async function charger() {
  const depuis = new Date(Date.now() - 10 * 86400000).toISOString();
  const [reglages, tickets, sujets, liaisons, taches, recents, personnesConnues, derniersImports, lignesRoutine, derniersMots, decisions, questions, fiches, glossaire, documents, casUsage, casFiliales, observations, versionsRegistre, ateliers, recettes, casTest, sourcesFiches] = await Promise.all([
    verifier(base.from('atlas_reglages').select('cle,valeur'), 'Lecture des réglages'),
    toutLire('atlas_tickets', COLONNES_TICKET, 'cle'),
    toutLire('atlas_sujets', '*', 'cree_le,id'),
    toutLire('atlas_sujet_tickets', 'sujet_id,ticket_cle,role', 'sujet_id,ticket_cle'),
    toutLire('atlas_taches', '*', 'cree_le,id'),
    verifier(base.from('atlas_notes').select('ticket_cle,date_note,auteur,texte,cree_le').eq('provenance', 'jira').order('date_note', { ascending: false }).limit(500), 'Lecture des nouveautés'),
    verifier(base.from('atlas_personnes').select('identifiant,nom'), 'Lecture des personnes'),
    verifier(base.from('atlas_imports').select('date_import').order('date_import', { ascending: false }).limit(2), 'Lecture du dernier import'),
    verifier(base.from('atlas_messages').select('id,date_msg,texte,sujet_id,ticket_cle').eq('type', 'routine').order('date_msg', { ascending: false }).limit(600), 'Lecture des routines'),
    verifier(base.from('atlas_dernier_mot').select('ticket_cle,dernier'), 'Lecture des derniers commentaires').catch(() => []),
    toutLire('atlas_decisions', '*', 'date_decision,id').catch(() => []),
    toutLire('atlas_questions', '*', 'posee_le,id').catch(() => []),
    toutLire('atlas_fiches', 'id,slug,titre,domaine,perimetre,filiales,chapeau,contenu,etat,sujets,version,verifiee_le,cree_le,maj_le', 'domaine,titre').catch(() => []),
    toutLire('atlas_glossaire', '*', 'terme').catch(() => []),
    toutLire('atlas_documents', '*', 'cree_le,id').catch(() => []),
    toutLire('atlas_cas_usage', '*', 'macro_process,process,code,libelle,id').catch(() => []),
    toutLire('atlas_cas_filiales', '*', 'cas_id,filiale').catch(() => []),
    toutLire('atlas_observations', '*', 'date_obs,cree_le,id').catch(() => []),
    verifier(base.from('atlas_registre_versions').select('*').order('cree_le', { ascending: false }).limit(5), 'Lecture des versions du registre').catch(() => []),
    toutLire('atlas_ateliers', '*', 'date_atelier,id').catch(() => []),
    toutLire('atlas_recettes', '*', 'cree_le,id').catch(() => []),
    toutLire('atlas_cas_test', '*', 'recette_id,numero').catch(() => []),
    toutLire('atlas_fiche_sources', 'fiche_id,numero,date_source', 'fiche_id,numero').catch(() => []),
  ]);
  const [sujetCas, dependances, livrables, gabarits] = await Promise.all([
    toutLire('atlas_sujet_cas', '*', 'sujet_id,id').catch(() => []),
    toutLire('atlas_dependances', '*', 'sujet_a,id').catch(() => []),
    toutLire('atlas_livrables', '*', 'sujet_id,id').catch(() => []),
    toutLire('atlas_gabarits', '*', 'type').catch(() => []),
  ]);
  etat.gabarits = new Map(gabarits.map((g) => [g.type, g]));
  // Demandes suivies où j'ai écrit dans Jira : j'y ai pris part, elles ne doivent pas rester sans prochaine action
  const monId = (reglages.find((x) => x.cle === 'jira_identifiant') || {}).valeur;
  const idsSuivis = new Set(sujets.filter((x) => x.suivi && !x.clos).map((x) => x.id));
  const clesSuivies = [...new Set(liaisons.filter((l) => idsSuivis.has(l.sujet_id)).map((l) => l.ticket_cle))];
  const lots = [];
  for (let i = 0; i < clesSuivies.length; i += 100) lots.push(clesSuivies.slice(i, i + 100));
  etat.mesParticipations = new Set(monId ? (await Promise.all(lots.map((lot) => verifier(base.from('atlas_notes').select('ticket_cle').eq('provenance', 'jira').eq('auteur', monId).in('ticket_cle', lot).limit(1000), 'Lecture de mes commentaires')))).flat().map((x) => x.ticket_cle) : []);
  etat.sujetCas = sujetCas;
  etat.dependances = dependances;
  etat.livrables = livrables;
  etat.dernierMot = new Map(derniersMots.map((x) => [x.ticket_cle, x.dernier]));
  etat.decisions = decisions;
  etat.questions = questions;
  etat.fiches = fiches;
  etat.agesFiches = agesFiches(sourcesFiches);
  etat.sectionsK = null;
  definirTitres(new Map(fiches.map((f) => [f.slug, f.titre])));
  etat.glossaire = glossaire;
  etat.documents = documents;
  etat.cas = casUsage;
  etat.casFiliales = casFiliales;
  etat.observations = observations;
  etat.versionsRegistre = versionsRegistre;
  etat.ateliers = ateliers;
  etat.recettes = recettes;
  etat.casTest = casTest;
  // Une routine = toutes les lignes écrites au même instant
  etat.routines = [];
  for (const l of lignesRoutine) {
    const derniere = etat.routines[etat.routines.length - 1];
    if (derniere && derniere.date === l.date_msg) derniere.lignes.push(l); else etat.routines.push({ date: l.date_msg, lignes: [l] });
  }
  etat.dernierImport = derniersImports[0] ? derniersImports[0].date_import : null;
  etat.importPrecedent = derniersImports[1] ? derniersImports[1].date_import : null;
  etat.commentaires = null;
  etat.noms = new Map(personnesConnues.map((x) => [x.identifiant, x.nom]));
  etat.reglages = Object.fromEntries(reglages.map((r) => [r.cle, r.valeur]));
  if (typeof etat.reglages.etats_geles === 'string') {
    try { etat.reglages.etats_geles = JSON.parse(etat.reglages.etats_geles); } catch (e) { etat.reglages.etats_geles = [etat.reglages.etats_geles]; }
  }
  // Tickets liés aux demandes ouvertes, absents d'Atlas ou d'un projet hors de la requête : ajoutés à la requête d'import
  try {
    const { data } = await base.from('atlas_tickets_a_suivre').select('cle');
    etat.aSuivre = (data || []).map((x) => x.cle).sort();
  } catch (e) { etat.aSuivre = []; }
  etat.tickets = tickets;
  etat.sujets = sujets;
  etat.liaisons = liaisons;
  etat.taches = taches;
  etat.recents = recents;
  if (etat.sauvegardeLe === undefined) { etat.sauvegardeLe = null; sauvegardeHebdo(); }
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
  // Une même étiquette écrite avec des casses différentes (IMPULSE, Impulse) ne fait qu'un groupe : la première graphie rencontrée sert pour toutes
  const graphies = new Map();
  for (const d of etat.demandes) {
    d.groupes.etiquette = [...new Set(d.groupes.etiquette.map((e) => { const cle = e.toLowerCase(); if (!graphies.has(cle)) graphies.set(cle, e); return graphies.get(cle); }))];
  }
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

/** Demandes ouvertes sans aucune tâche à venir. */
function sansTache() {
  return etat.demandes.filter((d) => !d.finie && d.numevo && !etat.taches.some((t) => t.sujet_id === d.id && t.statut !== 'fait'));
}
/** Demande suivie où j'ai une part : j'y ai commenté, elle porte une étiquette de projet ou j'y ai déjà eu une tâche. */
function jyParticipe(d) {
  return (d.sujet.groupes || []).length > 0 || etat.taches.some((t) => t.sujet_id === d.id)
    || etat.liaisons.some((l) => l.sujet_id === d.id && etat.mesParticipations.has(l.ticket_cle));
}

function aRegulariser() {
  const jour = aujourdhui();
  // Un sujet est à moi dès que son NUMEVO ou un de ses AMOA est à mon nom : ses deux niveaux sont alors à régulariser
  const duSujet = (t) => { const d = etat.demandeDuTicket.get(t.cle); return Boolean(d && !d.sujet.suivi && ((d.numevo && d.numevo.cle === t.cle) || d.amoa.some((x) => x.cle === t.cle))); };
  const miens = etat.tickets.filter((t) => (t.projet === 'NUMEVO' || t.projet === 'AMOA') && (t.responsable === moi() || duSujet(t)) && ticketOuvert(t, etat.etats));
  const reste = (t) => !regulFaite(t);
  // Un motif écarté à la main ne revient que si la situation du ticket change (autre échéance, autre état, autre suggestion)
  const retardsBruts = miens.filter((t) => t.echeance && t.echeance < jour);
  const critBruts = miens.filter((t) => t.criticite == null);
  const statutsBruts = etat.demandes.filter((d) => statutSuggere(d)).map((d) => d.numevo);
  const ignorees = new Map();
  const garde = (motif) => (t) => { if (!regulIgnore(t, motif)) return true; ignorees.set(t.cle, [...(ignorees.get(t.cle) || []), motif]); return false; };
  const retardsActifs = retardsBruts.filter(garde('retard'));
  const critActifs = critBruts.filter(garde('criticite'));
  const statuts = statutsBruts.filter(garde('statut'));
  const jira = [...retardsActifs, ...critActifs, ...statuts];
  const orphelines = sansTache();
  const sansAction = orphelines.filter((d) => !d.sujet.suivi || (!estGelee(d) && jyParticipe(d))).map((d) => d.numevo).filter(garde('action'));
  return {
    ignorees,
    // Régularisations déclarées faites dans Jira, en attente du prochain import qui les confirmera ou les fera revenir
    faites: [...new Map(jira.filter((t) => regulFaite(t)).map((t) => [t.cle, t])).values()],
    retards: retardsActifs.filter(reste),
    sansCriticite: critActifs.filter(reste),
    // Toute demande non terminée doit avoir une prochaine action : sinon son NUMEVO est à régulariser
    sansAction,
    // Le NUMEVO est resté à une étape antérieure à celle du sujet : son statut Jira est à corriger
    statuts: statuts.filter(reste),
  };
}
/** Signature de la situation d'un ticket pour un motif : tant qu'elle ne change pas, un motif écarté le reste. */
function signatureRegul(ticket, motif) {
  const t = (etat.parCle && etat.parCle.get(ticket.cle)) || ticket;
  if (motif === 'retard') return String(t.echeance || '');
  if (motif === 'criticite') return 'vide';
  if (motif === 'action') return String(t.etat_jira || '');
  const d = etat.demandeDuTicket.get(t.cle);
  const s = d ? statutSuggere(d) : null;
  return `${t.etat_jira || ''}>${s ? s.etat : ''}`;
}
function regulIgnore(ticket, motif) {
  const t = (etat.parCle && etat.parCle.get(ticket.cle)) || ticket;
  // « toujours » : écarté pour de bon, même si l'état du ticket change
  return Boolean(t.regul_ignore && t.regul_ignore[motif] != null && (t.regul_ignore[motif] === 'toujours' || t.regul_ignore[motif] === signatureRegul(t, motif)));
}
/** Une régularisation cochée reste « faite » jusqu'au prochain import, qui seul dit ce qu'il en est vraiment dans Jira. */
function regulFaite(ticket) {
  const t = (etat.parCle && etat.parCle.get(ticket.cle)) || ticket;
  return Boolean(t.regul_faite_le && (!etat.dernierImport || Date.parse(t.regul_faite_le) > Date.parse(etat.dernierImport)));
}
/** Statut Jira à donner au NUMEVO quand le sujet a avancé plus loin que lui (d'après ses AMOA, ses tickets techniques ou un placement à la main). */
function statutSuggere(d) {
  if (!d.numevo || d.sujet.suivi || d.numevo.responsable !== moi() || d.finie || estGelee(d) || !ticketOuvert(d.numevo, etat.etats)) return null;
  const rangNumevo = rangEtape(etapeTicket(d.numevo, etat.etats).etape);
  if (!rangNumevo || d.rang + 1 <= rangNumevo) return null;
  // L'état Jira le plus utilisé sur les NUMEVO pour cette étape, à défaut le premier de la table de correspondance
  const usages = new Map();
  for (const t of etat.tickets) if (t.projet === 'NUMEVO' && etapeTicket(t, etat.etats).etape === d.etape && !t.etape_deduite) usages.set(t.etat_jira, (usages.get(t.etat_jira) || 0) + 1);
  const etatJira = [...usages.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0])[0] || [...etat.etats.entries()].filter(([, e]) => e.etape === d.etape).map(([nom]) => nom)[0];
  if (!etatJira) return null;
  const moteur = d.origineEtape === 'main' ? null : [...d.amoa, ...d.techniques.filter((t) => ticketOuvert(t, etat.etats))].find((t) => etapeTicket(t, etat.etats).etape === d.etape);
  return { etat: etatJira, etape: d.etape, motif: d.origineEtape === 'main' ? 'sujet placé à la main' : (moteur ? `${moteur.cle} est en « ${moteur.etat_jira} »` : '') };
}

// ---------- Éléments communs ----------

const ESPACE_CONNAISSANCE = ['encyclopedie', 'glossaire', 'documents', 'decisions', 'cas', 'carnet'];
function afficherNav(actif) {
  const r = aRegulariser();
  const total = new Set([...r.retards, ...r.sansCriticite, ...r.sansAction, ...r.statuts].map((t) => t.cle)).size;
  const groupeTickets = ['demandes', 'tableau', 'suivis', 'tickets'].includes(actif);
  const ongletTickets = `<a class="entree ${groupeTickets ? 'ici' : ''}" href="#demandes"><span class="nom">Tickets</span></a>`;
  const onglet = (hash, nom) => `<a class="entree ${actif === hash ? 'ici' : ''}" href="#${hash}"><span class="nom">${nom}</span></a>`;
  $('#nav').innerHTML = `
    <a class="logo" href="#aujourdhui"><svg viewBox="0 0 28 28" fill="none" aria-hidden="true"><circle cx="14" cy="14" r="12.5" stroke="currentColor" stroke-width="2"/><path d="M18.8 9.2 15.6 15.6 9.2 18.8 12.4 12.4z" fill="#f4c64f" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>Atlas</a>
    <div class="espaces" role="tablist" aria-label="Espace"><a class="${ESPACE_CONNAISSANCE.includes(actif) ? '' : 'ici'}" href="#aujourdhui">Suivi</a><a class="${ESPACE_CONNAISSANCE.includes(actif) ? 'ici' : ''}" href="#encyclopedie">Connaissance</a></div>
    <label class="recherche">${icone('loupe')}<input type="search" id="recherche" placeholder="Chercher un ticket, une note" aria-label="Recherche" autocomplete="off"><kbd>Ctrl K</kbd></label>
    <div class="outils-nav">
      <button class="outil" data-action="note-rapide" title="Note rapide (touche N)" aria-label="Note rapide"><b aria-hidden="true">+</b></button>
      <a class="outil alerte ${actif === 'tickets/regul' ? 'ici' : ''}" href="#tickets/regul" title="À régulariser" aria-label="À régulariser${total ? ` : ${total}` : ''}">${icone('regul')}${total ? `<span class="compte">${total}</span>` : ''}</a>
      <a class="outil ${actif === 'import' ? 'ici' : ''}" href="#import" title="Importer Jira" aria-label="Importer Jira">${icone('import')}</a>
      <button class="outil" data-action="theme" title="Jour ou nuit" aria-label="Jour ou nuit">${icone('theme')}</button>
      <button class="outil" data-action="deconnexion" title="Déconnexion" aria-label="Déconnexion">${icone('sortie')}</button>
      <span class="version">v${VERSION}</span>
    </div>
    <i class="saut" aria-hidden="true"></i>
    <div class="onglets">${ESPACE_CONNAISSANCE.includes(actif) ? `${onglet('encyclopedie', 'Encyclopédie')}${onglet('glossaire', 'Glossaire')}${onglet('documents', 'Documents')}${onglet('decisions', 'Décisions')}${onglet('cas', 'Cas d\'usage')}` : `
      ${onglet('aujourdhui', 'Aujourd\'hui')}${onglet('taches', 'Tâches')}${ongletTickets}${onglet('projets', 'Projets')}${onglet('interlocuteurs', 'Interlocuteurs')}${onglet('metier', 'Métier')}${onglet('ateliers', 'Ateliers')}`}
    </div>`;
}

/** Bascule de l'onglet Tickets : les quatre façons de regarder le suivi des tickets. */
function barreTickets(ici) {
  const vues = [['demandes', '#demandes', 'Mes demandes'], ['tableau', '#tableau', 'Tableau'], ['suivis', '#suivis', 'Suivies'], ['tickets', '#tickets', 'Liste brute']];
  return `<nav class="barre-tickets" aria-label="Affichage des tickets">${vues.map(([cle, lien, nom]) => `<a class="${cle === ici ? 'ici' : ''}" href="${lien}">${nom}</a>`).join('')}</nav>`;
}
function entete(titre, sousTitre = '', droite = '') {
  return `<header class="haut"><div><h1>${n(titre)}</h1>${sousTitre ? `<p>${n(sousTitre)}</p>` : ''}</div>${droite}</header>`;
}

const COULEURS_FILIALES = { Sider: 'var(--f-sider)', MPS: 'var(--f-mps)', Bricodeal: 'var(--f-bricodeal)', 'Qérys': 'var(--f-qerys)' };
/** Couleurs d'une demande : celle de sa filiale (deux filiales : deux couleurs). */
function couleursDemande(d) {
  const c = d.groupes.filiale.map((f) => COULEURS_FILIALES[f]).filter(Boolean);
  if (c.length === 1) return [c[0], c[0]];
  if (c.length === 2) return c;
  return c.length > 2 ? ['var(--f-plusieurs)', 'var(--f-plusieurs)'] : ['var(--f-aucune)', 'var(--f-aucune)'];
}
function numeroDemande(cle) {
  const i = cle.lastIndexOf('-');
  return i < 0 ? ['', cle] : [cle.slice(0, i), cle.slice(i + 1)];
}
/** Petit dossard : le numéro de la demande, à la couleur de la filiale. */
function puceNumevo(d, lien = false) {
  const [c1, c2] = couleursDemande(d);
  const [prefixe, numero] = numeroDemande(d.cle);
  const titre = d.groupes.filiale.length ? d.groupes.filiale.join(', ') : 'Filiale non renseignée';
  const balise = lien ? `a href="#demande/${n(d.cle)}"` : 'span';
  return `<${balise} class="numevo" style="--cf:${c1};--cf2:${c2}" title="${n(titre)}">${n(prefixe)} <b>${n(numero)}</b></${lien ? 'a' : 'span'}>`;
}
// Couleurs des étiquettes : les plus courantes ont la leur, les autres en reçoivent une stable d'après leur nom
const COULEURS_GROUPES = { m3: '#d6417f', aquarelle: '#4f9a2a', rep: '#e07a1f', resah: '#7a4fd0', bi: '#1098ad', web: '#2f6fd6', akeneo: '#a23fb5', mvp: '#d92b2b', bdt: '#8a1050', edi: '#7c8a1a', horizon: '#b45309', impulse: '#6d28d9' };
const PALETTE_GROUPES = ['#d6417f', '#4f9a2a', '#e07a1f', '#7a4fd0', '#1098ad', '#2f6fd6', '#a23fb5', '#d92b2b', '#7c8a1a', '#b8860b'];
function couleurGroupe(famille, nom) {
  if (famille === 'filiale') return COULEURS_FILIALES[nom] || 'var(--f-aucune)';
  if (famille === 'etape') return `var(--e${rangEtape(nom) || 1})`;
  const cle = String(nom).toLowerCase();
  if (COULEURS_GROUPES[cle]) return COULEURS_GROUPES[cle];
  let h = 0;
  for (const c of cle) h = (h * 31 + c.charCodeAt(0)) % 9973;
  return PALETTE_GROUPES[h % PALETTE_GROUPES.length];
}
/** Une étiquette qui porte le nom d'un projet s'affiche en majuscules et en couleur pleine. */
function estProjet(famille, nom) {
  return famille === 'etiquette' && etat.projets.some((pr) => pr.nature === 'projet' && pr.titre.toLowerCase() === String(nom).toLowerCase());
}
/** Les projets auxquels une demande est rattachée, avec la raison du lien quand elle est renseignée. */
function projetsDe(d) {
  const raisons = d.sujet.raisons_projets || {};
  return etat.projets.filter((pr) => pr.demandes.some((x) => x.id === d.id)).map((pr) => ({ pr, raison: raisons[pr.titre.toLowerCase()] || '' }));
}
function ligneRaison(d, pr, raison, avecProjet) {
  return `<div class="raison" ${avecProjet ? '' : `data-aller="demande/${n(d.cle)}" tabindex="0"`}>
    ${avecProjet ? `<a class="groupe projet" style="--g:${couleurGroupe('etiquette', pr.titre)}" href="#projet/${pr.id}">${n(pr.titre.toUpperCase())}</a>` : puceNumevo(d)}
    <span>${avecProjet ? '' : `<b>${n(d.titre)}</b>`}<small class="${raison ? '' : 'doux'}">${n(raison || 'Raison du lien à préciser')}</small></span></div>`;
}
const libelleGroupe = (famille, nom) => (estProjet(famille, nom) ? String(nom).toUpperCase() : nom);

/** Une demande est gelée quand son NUMEVO est dans un état "non priorisé" (liste tenue dans les réglages). */
function estGelee(d) {
  const etats = etat.reglages.etats_geles;
  return Boolean(d.numevo && Array.isArray(etats) && etats.includes(d.numevo.etat_jira));
}

function legendeFiliales() {
  const item = (nom, fond) => `<span><i style="background:${fond}"></i>${nom}</span>`;
  return `<div class="legende">Couleur du numéro ${Object.entries(COULEURS_FILIALES).map(([nom, c]) => item(nom, c)).join('')}${item('Plus de deux filiales', 'var(--f-plusieurs)')}${item('Non renseignée', 'var(--f-aucune)')}</div>`;
}

/** Avancement en sept segments. "depuis" : rang avant le dernier import, pour animer les segments gagnés. */
function route(d, depuis = null) {
  const [c1] = couleursDemande(d);
  const segments = ETAPES.map((_, i) => {
    if (i > d.rang) return '<i></i>';
    if (depuis != null && i > depuis) return `<i class="plein gagne" style="animation-delay:${0.5 + (i - depuis - 1) * 0.3}s"></i>`;
    return '<i class="plein"></i>';
  }).join('');
  return `<div class="segs" style="--c:${c1}" role="img" aria-label="Étape ${d.rang + 1} sur 7">${segments}</div>`;
}

function pucesGroupes(d, filtres = [], familles = Object.keys(FAMILLES)) {
  const puces = [];
  for (const famille of familles) {
    for (const nom of d.groupes[famille]) {
      const actif = filtres.some((f) => f.famille === famille && f.nom === nom);
      puces.push(`<button class="groupe ${estProjet(famille, nom) ? 'projet' : ''} ${actif ? 'actif' : ''}" style="--g:${couleurGroupe(famille, nom)}" data-action="groupe" data-famille="${famille}" data-nom="${n(nom)}" title="Voir toutes les demandes ${n(FAMILLES[famille].toLowerCase())} ${n(nom)}">${n(libelleGroupe(famille, nom))}</button>`);
    }
  }
  return puces.length ? `<div class="groupes">${puces.join('')}</div>` : '';
}

/** Prochaine action d'un sujet : la tâche ouverte dont l'échéance est la plus proche (sans échéance : la plus ancienne). */
function prochaineAction(sujetId) {
  const ouvertes = etat.taches.filter((t) => t.sujet_id === sujetId && t.statut !== 'fait');
  if (!ouvertes.length) return null;
  ouvertes.sort((a, b) => String(a.echeance || '9999').localeCompare(String(b.echeance || '9999')) || String(a.cree_le || '').localeCompare(String(b.cree_le || '')));
  const t = ouvertes[0];
  return { titre: t.titre, echeance: t.echeance || null, retard: Boolean(t.echeance && t.echeance < aujourdhui()), autres: ouvertes.length - 1 };
}
/** "3 déc." : une date de jour, sans l'année tant que c'est l'année en cours. */
function jourCourt(jour) {
  const d = new Date(`${jour}T12:00:00`);
  return new Intl.DateTimeFormat('fr-FR', d.getFullYear() === new Date().getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}
function etiquetteEcheance(echeance, retard) {
  if (!echeance) return '';
  const texte = echeance === aujourdhui() ? 'aujourd\'hui' : jourCourt(echeance);
  return `<time class="${retard ? 'retard' : ''}">${retard ? 'en retard, ' : ''}${n(texte)}</time>`;
}
function blocProchaine(sujetId) {
  const p = prochaineAction(sujetId);
  if (!p) return '<div class="prochaine aucune"><small>Prochaine action</small><span>À définir</span></div>';
  return `<div class="prochaine ${p.retard ? 'retard' : ''}"><small>Prochaine action${p.autres ? `, puis ${p.autres} autre${p.autres > 1 ? 's' : ''}` : ''}</small><span>${n(p.titre)}</span>${etiquetteEcheance(p.echeance, p.retard)}</div>`;
}

/** Tampon posé sur le dossard, et indication "la carte attend quelqu'un d'autre". */
function tamponDemande(d) {
  const main = mainDemande(d);
  const ailleurs = Boolean(main && main.qui !== moi());
  if (!d.finie && estGelee(d)) return { html: '<span class="tampon gele">Dépriorisé</span>', attend: true, gelee: true, main };
  if (d.etape === 'Livré') return { html: '<span class="tampon livre">Livré</span>', attend: false, main };
  if (d.etape === 'Abandonné') return { html: '<span class="tampon abandon">Abandonné</span>', attend: true, main };
  if (ailleurs) {
    const attente = attenteDemande(d);
    return { html: `<span class="tampon" title="La main est chez ${n(main.qui)}">Attend ${n(main.qui)}</span>${attente && attente.due ? '<span class="tampon relance">À relancer</span>' : ''}`, attend: true, due: Boolean(attente && attente.due), main };
  }
  if (d.attente) return { html: '<span class="tampon">En attente</span>', attend: true, main };
  return { html: '', attend: false, main };
}

function carteDemande(d, filtres = [], depuis = null) {
  const [c1, c2] = couleursDemande(d);
  const [prefixe, numero] = numeroDemande(d.cle);
  const tampon = tamponDemande(d);
  const nouvelle = estNouvelle(d);
  const amoa = d.amoa.length
    ? d.amoa.map((a) => `<span class="cle">${n(a.cle)}</span>`).join('')
    : '<span>Pas encore de ticket AMOA</span>';
  const tech = d.techniques.length ? `<span class="cle">${d.techniques.length} ticket${d.techniques.length > 1 ? 's' : ''} technique${d.techniques.length > 1 ? 's' : ''}</span>` : '';
  const filiales = d.groupes.filiale.map((nom) => `<button class="filiale ${filtres.some((f) => f.famille === 'filiale' && f.nom === nom) ? 'actif' : ''}" data-action="groupe" data-famille="filiale" data-nom="${n(nom)}" title="Voir toutes les demandes ${n(nom)}">${n(nom)}</button>`).join('');
  let main = '';
  if (tampon.main && !d.finie) {
    main = tampon.main.qui === moi()
      ? '<div class="marque a-moi">La main est à toi</div>'
      : `<div class="marque ${tampon.due ? 'due' : ''}">${avatar(tampon.main.qui)}La main est chez ${n(tampon.main.qui)}${tampon.main.depuis ? `, ${joursOuvres(tampon.main.depuis)} j ouvrés` : ''}</div>`;
  }
  let porteur = '';
  if (d.numevo && d.numevo.responsable !== moi()) {
    const parts = d.amoa.filter((a) => a.responsable === moi()).map((a) => a.cle);
    porteur = `<div class="marque porteur">${avatar(d.numevo.responsable || '?')}Porté par ${n(nomDe(d.numevo.responsable) || 'personne')}${parts.length ? `, ta part ${n(parts.join(', '))}` : ''}</div>`;
  }
  return `<article class="carte sujet dossard cliquable ${tampon.attend ? 'attend' : ''} ${tampon.gelee ? 'gelee' : ''} ${nouvelle ? 'nouveau' : ''}" style="--cf:${c1};--cf2:${c2}" data-aller="demande/${n(d.cle)}" tabindex="0">
    ${nouvelle ? '<i class="neuf" title="A bougé depuis ta dernière visite"></i>' : ''}
    <div class="talon">
      <div class="no ${numero.length > 3 ? 'long' : ''}"><small>${n(prefixe)}</small><b>${n(numero)}</b></div>
      <div class="droite"><b class="teinte t${d.rang + 1}">${n(d.etape)}</b>${tampon.html}<span class="filiales">${filiales}</span></div>
    </div>
    <div class="corps">
      <h3>${n(d.titre)}</h3>
      ${route(d, depuis)}
      <div class="sous-segs"><span>${d.rang + 1} sur 7</span><span>${d.derniereActivite ? `a bougé ${n(ilYA(d.derniereActivite))}` : ''}</span></div>
      <div class="cles">${amoa}${tech}${lienJira(d.cle)}</div>
      ${d.finie ? '' : `<div class="dossier-points" title="Dossier : ${livrablesDe(d).map(({ libelle, l }) => `${libelle} ${ETATS_LIVRABLE[(l && l.etat) || 'vide']}`).join(', ')}">${livrablesDe(d).map(({ l }) => `<i class="${(l && l.etat) || 'vide'}"></i>`).join('')}<small>dossier</small></div>`}
      ${main}
      ${porteur}
      ${d.sujet.avancement_metier && !d.finie ? '<div class="marque envoi">Avancement à envoyer au métier</div>' : ''}
      ${d.finie ? '' : blocProchaine(d.id)}
      ${pucesGroupes(d, filtres, ['outil', 'etiquette'])}
    </div>
  </article>`;
}

function ligneTache(t, { contexte = false, action = null } = {}) {
  const faite = t.statut === 'fait';
  const jour = aujourdhui();
  let chip = '';
  if (contexte && t.sujet_id) {
    const d = etat.demandes.find((x) => x.id === t.sujet_id);
    const c = etat.projets.find((x) => x.id === t.sujet_id);
    if (d) chip = ` ${puceNumevo(d, true)}`;
    else if (c) chip = ` <span class="cle">${n(c.titre)}</span>`;
  } else if (contexte) chip = ' <span class="libre">Libre</span>';
  const prevue = t.jour_prevu === jour;
  return `<li class="tache ${faite ? 'faite' : ''} ${etat.vientDeCocher === t.id ? 'vient' : ''}">
    <button class="coche" data-action="tache-cocher" data-id="${t.id}" aria-label="${faite ? 'Rouvrir' : 'Terminer'} la tâche"></button>
    ${etat.tacheEnEdition === t.id
    ? `<form class="edition-tache" data-form="tache-titre" data-id="${t.id}"><input name="titre" value="${n(t.titre)}" aria-label="Intitulé de la tâche" required>${champRattachement(t.sujet_id || '')}<select name="recurrence" aria-label="Répétition"><option value="">Une seule fois</option>${Object.entries(RECURRENCES).map(([k, v]) => `<option value="${k}" ${t.recurrence === k ? 'selected' : ''}>${v}</option>`).join('')}</select><button class="bouton petit" type="submit">Enregistrer</button><button class="bouton second petit" type="button" data-action="tache-edition-annuler">Annuler</button></form>`
    : `<span class="nom">${n(t.titre)}${t.recurrence && !faite ? ` <span class="repete" title="Tâche répétitive">${n(RECURRENCES[t.recurrence] || '')}</span>` : ''}${chip}</span>`}
    <span class="outils">
      ${faite || etat.tacheEnEdition === t.id ? '' : `<button class="bouton second petit" data-action="tache-modifier" data-id="${t.id}">Modifier</button>`}
      ${faite ? '' : `<button class="bouton second petit" data-action="tache-jour" data-id="${t.id}">${prevue ? 'Plus tard' : 'Aujourd\'hui'}</button>`}
      ${!faite && t.echeance && t.echeance <= jour ? `<button class="bouton second petit" data-action="tache-reporter" data-id="${t.id}" data-report="semaine">+1 semaine</button><button class="bouton second petit" data-action="tache-reporter" data-id="${t.id}" data-report="lundi">Lundi</button>` : ''}
      <input type="date" class="date-tache" data-echeance="${t.id}" value="${n(t.echeance || '')}" aria-label="Échéance de la tâche" title="Échéance">
      <button class="bouton second petit" data-action="tache-supprimer" data-id="${t.id}" aria-label="Supprimer la tâche">×</button>
    </span>
    ${t.echeance ? etiquetteEcheance(t.echeance, !faite && t.echeance < jour) : ''}
    ${action && !faite ? `<div class="action-liee">${icone(typeAction(action.action_type).code)}<span>${n(action.action_objet || typeAction(action.action_type).nom)}</span>${action.action_message ? `<button class="bouton petit" data-action="copier-message" data-cle="${n(action.cle)}">Copier le message</button>` : ''}${typeAction(action.action_type).code === 'relancer' ? `<button class="bouton second petit" data-action="relance-faite" data-cle="${n(action.cle)}">Relance faite</button>` : ''}</div>` : ''}
  </li>`;
}
const RECURRENCES = { hebdo: 'Chaque semaine', quinzaine: 'Toutes les deux semaines', mensuel: 'Chaque mois' };
/** Prochaine date d'une tâche répétitive, à partir de son échéance (ou d'aujourd'hui si elle n'en a pas). */
function prochaineOccurrence(depuis, recurrence) {
  const d = new Date(`${depuis || aujourdhui()}T00:00:00`);
  if (recurrence === 'mensuel') d.setMonth(d.getMonth() + 1); else d.setDate(d.getDate() + (recurrence === 'quinzaine' ? 14 : 7));
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return jourLocal(d);
}
function formulaireTache(attributs, libelle = 'Ajouter une tâche') {
  return `<form class="ajout-tache" data-form="tache" ${attributs}><input type="text" name="titre" placeholder="${n(libelle)}" aria-label="${n(libelle)}" required><input type="date" name="echeance" aria-label="Échéance" title="Échéance (facultative)"><button class="bouton second" type="submit">Ajouter</button></form>`;
}

// ---------- Vue Aujourd'hui ----------

/** Ce qu'il y a à faire sur un ticket : type d'action, objet, destinataire, message prêt à copier. */
function carteAction(t, dansFiche = false) {
  const d = etat.demandeDuTicket.get(t.cle);
  const type = typeAction(t.action_type);
  return `<article class="carte action a-${type.code}">
    <div class="type">${icone(type.code)}<b>${n(type.nom)}</b><span>${t.action_maj ? `rédigé ${n(ilYA(t.action_maj))}` : ''}</span></div>
    <h3>${n(t.action_objet || '')}</h3>
    ${t.action_destinataire ? `<div class="pour">${avatar(t.action_destinataire)}Pour ${n(t.action_destinataire)}</div>` : ''}
    ${dansFiche && t.action_message ? `<div class="message">${n(avecTitre(t.action_message, t.cle))}</div>` : ''}
    ${dansFiche ? '' : `<div class="cles">${d ? puceNumevo(d, true) : `<a class="cle" href="#ticket/${n(t.cle)}">${n(t.cle)}</a>`}${d && d.cle !== t.cle ? `<a class="cle" href="#ticket/${n(t.cle)}">${n(t.cle)}</a>` : ''}${lienJira(t.cle)}</div>`}
    <div class="boutons">${t.action_message ? `<button class="bouton" data-action="copier-message" data-cle="${n(t.cle)}">Copier le message</button>` : ''}${type.code === 'relancer' ? `<button class="bouton second" data-action="relance-faite" data-cle="${n(t.cle)}">Relance faite</button>` : (dansFiche ? '' : `<button class="bouton second" data-action="action-faite" data-cle="${n(t.cle)}">Fait</button>`)}${dansFiche && t.action_message ? lienJira(t.cle, 'Ouvrir dans Jira') : ''}</div>
  </article>`;
}

function vueAujourdhui() {
  const jour = aujourdhui();
  const contrat = etat.taches.filter((t) => t.contrat && t.jour_prevu === jour).slice(0, 3);
  // Engagements non tenus du dernier jour de contrat : proposés à la reprise, jamais reportés d'office
  const anciens = etat.taches.filter((t) => t.contrat && t.jour_prevu && t.jour_prevu < jour && t.statut !== 'fait');
  const dernierJour = anciens.map((t) => t.jour_prevu).sort().pop();
  const reprises = contrat.length < 3 ? anciens.filter((t) => t.jour_prevu === dernierJour) : [];
  const enReprise = new Set(reprises.map((t) => t.id));
  const duJour = etat.taches.filter((t) => !(t.contrat && t.jour_prevu === jour) && !enReprise.has(t.id) && (
    (t.statut !== 'fait' && ((t.jour_prevu && t.jour_prevu <= jour) || (t.echeance && t.echeance <= jour)))
    || (t.statut === 'fait' && jourLocal(t.fait_le) === jour)));
  duJour.sort((a, b) => (a.statut === 'fait') - (b.statut === 'fait'));
  const ouvertes = duJour.filter((t) => t.statut !== 'fait').length + contrat.filter((t) => t.statut !== 'fait').length;
  const actives = etat.demandes.filter((d) => !d.finie).sort((a, b) => estGelee(a) - estGelee(b) || String(b.derniereActivite || '').localeCompare(String(a.derniereActivite || '')));
  const nouvelles = actives.filter(estNouvelle).length;
  const dateLongue = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const sousTitre = `${ouvertes ? `${ouvertes} tâche${ouvertes > 1 ? 's' : ''} à faire aujourd'hui` : 'Rien de prévu pour l\'instant'}. ${nouvelles ? `${nouvelles} demande${nouvelles > 1 ? 's ont' : ' a'} bougé depuis ta dernière visite.` : 'Rien de neuf sur tes demandes.'}`;

  const tenus = contrat.filter((t) => t.statut === 'fait').length;
  const part = contrat.length ? tenus / contrat.length : 0;
  const anneau = `<div class="anneau" data-p="${part}" style="--p:${part}" role="img" aria-label="Contrat du jour : ${tenus} sur ${contrat.length}">
    <div>${contrat.length ? `<b>${tenus}/${contrat.length}</b>contrat<br>du jour` : 'contrat<br>à choisir'}</div></div>`;

  const slots = [0, 1, 2].map((i) => {
    const t = contrat[i];
    if (t) return `<div class="pari ${t.statut === 'fait' ? 'tenu' : ''} ${etat.vientDeCocher === t.id ? 'vient' : ''}" role="button" tabindex="0" data-action="tache-cocher" data-id="${t.id}">
      <i class="rond"></i><span class="libelle">${n(t.titre)}</span>
      <button class="retirer" data-action="contrat-retirer" data-id="${t.id}" aria-label="Retirer du contrat">×</button></div>`;
    if (etat.slotOuvert === i) return `<div class="pari libre"><form data-form="tache" data-contrat="1" data-jour="${jour}"><input type="text" name="titre" placeholder="Chercher une tâche ou en écrire une" aria-label="Engagement du jour" autocomplete="off" required><button class="bouton" type="submit">Créer</button></form></div>`;
    return `<button class="pari libre" data-action="contrat-nouveau" data-slot="${i}">Choisir un engagement</button>`;
  }).join('');
  const candidats = etat.slotOuvert != null ? etat.taches.filter((t) => t.statut !== 'fait' && !(t.contrat && t.jour_prevu === jour))
    .sort((a, b) => String(a.echeance || a.jour_prevu || '9').localeCompare(String(b.echeance || b.jour_prevu || '9'))) : [];
  const choixContrat = etat.slotOuvert != null ? `<div class="choix-contrat">${candidats.map((t) => {
    const d = t.sujet_id ? etat.demandes.find((x) => x.id === t.sujet_id) : null;
    return `<button class="candidat" data-action="contrat-choisir" data-id="${t.id}" data-texte="${n(`${t.titre} ${d ? d.cle : ''}`.toLowerCase())}">${d ? puceNumevo(d) : '<span class="cle">Perso</span>'}<span>${n(t.titre)}</span>${t.echeance ? `<time class="${t.echeance < jour ? 'retard' : ''}">${n(jourCourt(t.echeance))}</time>` : ''}</button>`;
  }).join('') || '<p class="doux">Aucune tâche ouverte.</p>'}</div>` : '';
  const blocReprises = reprises.length ? `<div class="reprises"><span class="doux">Non tenu le ${n(jourCourt(dernierJour))}</span>${reprises.map((t) => `<span class="reprise">${n(t.titre)}
      <button class="bouton petit" data-action="contrat-reprendre" data-id="${t.id}">Reprendre</button>
      <button class="bouton second petit" data-action="contrat-laisser" data-id="${t.id}">Laisser</button></span>`).join('')}</div>` : '';

  const actions = etat.tickets.filter((t) => t.action_type && ticketOuvert(t, etat.etats));
  const aFaire = (t) => {
    if (typeAction(t.action_type).code === 'attendre') return false;
    if (t.action_faite_le && (!t.action_maj || new Date(t.action_faite_le) >= new Date(t.action_maj))) return false;
    const d = etat.demandeDuTicket.get(t.cle);
    if (!d) return true;
    const vises = String(t.action_destinataire || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (vises.length && etat.taches.some((x) => x.sujet_id === d.id && x.statut !== 'fait' && x.echeance && x.echeance > jour && x.personne && vises.includes(x.personne.toLowerCase()))) return false;
    const main = mainDemande(d);
    if (!main || main.qui === moi()) return true;
    const attente = attenteDemande(d);
    return Boolean(attente && attente.due);
  };
  // Fusion des tâches du jour et des actions écrites par la routine : une action se greffe sur une tâche ouverte
  // du jour de la même demande ; sans tâche, elle apparaît comme « proposée par la routine ».
  const aTraiter = actions.filter(aFaire);
  const actionDe = new Map();
  const proposees = [];
  for (const t of aTraiter) {
    const d = etat.demandeDuTicket.get(t.cle);
    const tache = d && duJour.find((x) => x.statut !== 'fait' && x.sujet_id === d.id && !actionDe.has(x.id));
    if (tache) actionDe.set(tache.id, t); else proposees.push(t);
  }
  const ouvertesJour = duJour.filter((t) => t.statut !== 'fait');
  const faitesJour = duJour.filter((t) => t.statut === 'fait');
  const ligneProposee = (t) => {
    const d = etat.demandeDuTicket.get(t.cle);
    const type = typeAction(t.action_type);
    return `<li class="tache proposee"><i class="icone-proposee">${icone(type.code)}</i>
      <span class="nom">${n(t.action_objet || type.nom)} ${d ? puceNumevo(d, true) : `<a class="cle" href="#ticket/${n(t.cle)}">${n(t.cle)}</a>`}<small class="origine">proposée par la routine${t.action_destinataire ? `, pour ${n(t.action_destinataire)}` : ''}</small></span>
      <span class="outils">${t.action_message ? `<button class="bouton petit" data-action="copier-message" data-cle="${n(t.cle)}">Copier le message</button>` : ''}${type.code === 'relancer' ? `<button class="bouton second petit" data-action="relance-faite" data-cle="${n(t.cle)}">Relance faite</button>` : `<button class="bouton second petit" data-action="action-faite" data-cle="${n(t.cle)}">Fait</button>`}<button class="bouton second petit" data-action="action-en-tache" data-cle="${n(t.cle)}">En faire une tâche</button></span></li>`;
  };

  // Commentaires des autres sur mes demandes et mes suivis : tous ceux arrivés avec le dernier import, et au moins les dix derniers
  const commentaires = etat.recents.filter((x) => etat.demandeDuTicket.has(x.ticket_cle) && x.auteur !== moi());
  const arrives = commentaires.filter((x) => estArrive(x)).length;
  const fil = commentaires.slice(0, Math.max(10, arrives)).map((x) => ligneCommentaire(x)).join('');

  const r = aRegulariser();
  const nbRegul = new Set([...r.retards, ...r.sansCriticite, ...r.sansAction, ...r.statuts].map((t) => t.cle)).size;
  const prets = etat.demandes.filter((d) => d.sujet.avancement_metier && !d.finie);
  const silences = sansNouvelles();
  const contradictions = (etat.questions || []).filter((q) => q.statut === 'ouverte' && q.nature === 'contradiction');
  const pluriel = (v, un, plusieurs) => `<li><b>${v}</b>${v > 1 ? plusieurs : un}</li>`;
  const widgetRegul = `<section class="carte bloc regul ${nbRegul ? '' : 'a-jour'}"><h2>À régulariser</h2>
    ${nbRegul ? `<ul>${r.retards.length ? pluriel(r.retards.length, 'échéance dépassée', 'échéances dépassées') : ''}${r.sansCriticite.length ? pluriel(r.sansCriticite.length, 'criticité manquante', 'criticités manquantes') : ''}${r.sansAction.length ? pluriel(r.sansAction.length, 'demande sans prochaine action', 'demandes sans prochaine action') : ''}${r.statuts.length ? pluriel(r.statuts.length, 'statut Jira à corriger', 'statuts Jira à corriger') : ''}</ul>
    <a class="bouton" href="#tickets/regul">Voir la liste</a>` : '<p>Rien à régulariser.</p>'}</section>`;
  const widgetMetier = `<section class="carte bloc metier-accueil"><h2>Métier</h2>
    ${prets.length ? `<h3>Avancements à envoyer <small>${prets.length}</small></h3><div class="puces-pretes">${prets.sort((a, b) => Number(b.cle.split('-')[1]) - Number(a.cle.split('-')[1])).map((d) => puceNumevo(d, true)).join('')}</div>` : ''}
    ${silences.length ? `<h3>Sans nouvelles depuis longtemps <small>${silences.length}</small></h3><div class="silences">${silences.slice(0, 6).map(({ d, jours, jamais }) => `<div class="silence" data-aller="demande/${n(d.cle)}" tabindex="0">${puceNumevo(d)}<span>${n(d.titre)}</span><time>${jamais ? 'jamais' : `${Math.round(jours / 5)} sem.`}</time></div>`).join('')}${silences.length > 6 ? `<p class="doux">et ${silences.length - 6} autre${silences.length - 6 > 1 ? 's' : ''}</p>` : ''}</div>` : ''}
    ${prets.length || silences.length ? '<a class="bouton second" href="#metier">Ouvrir les points métier</a>' : '<p class="doux">Le métier est à jour.</p>'}</section>`;
  const widgetContra = `<section class="carte bloc"><h2>Contradictions à trancher</h2>
    ${contradictions.length ? contradictions.map((q) => { const d = etat.demandes.find((x) => x.id === q.sujet_id); return `<div class="contra-accueil">${d ? puceNumevo(d, true) : ''}<p>${n(q.texte)}</p>${q.destinataire ? `<small class="doux">À ${n(q.destinataire)}</small>` : ''}</div>`; }).join('') : '<p class="doux">Aucune.</p>'}</section>`;

  const nbJour = ouvertesJour.length + proposees.length;
  return `${entete(dateLongue.charAt(0).toUpperCase() + dateLongue.slice(1), sousTitre, anneau)}
    ${bandeauImport()}
    <div class="contrat">${slots}</div>
    ${choixContrat}
    ${blocReprises}
    <div class="accueil-trois">
      <div class="acc-col">
        <section class="carte bloc aujourdhui-liste"><div class="titre-bloc"><h2>Aujourd'hui</h2><small>${nbJour ? `${nbJour} à faire` : 'rien d\'autre de prévu'}</small><a class="bouton second petit pousse" href="#taches">Toutes les tâches</a></div>
          ${ajoutRapide(jour)}
          <ul class="taches">${ouvertesJour.map((t) => ligneTache(t, { contexte: true, action: actionDe.get(t.id) })).join('')}${proposees.map(ligneProposee).join('')}${faitesJour.map((t) => ligneTache(t, { contexte: true })).join('')}</ul>
          ${!nbJour && !faitesJour.length ? '<p class="doux">Rien pour aujourd\'hui. Ajoute une tâche ci-dessus ou choisis tes engagements.</p>' : ''}</section>
      </div>
      <div class="acc-col">
        ${etat.routines.length ? `<section class="carte bloc"><h2>Ça a bougé</h2>${blocRoutine(etat.routines[0])}
          ${etat.routines.length > 1 ? '<a class="bouton second" href="#routines">Voir plus</a>' : ''}</section>` : ''}
        <section class="carte bloc"><h2>Derniers commentaires</h2><div class="fil">${fil || '<p class="doux" style="margin:0">Aucun commentaire.</p>'}</div>
          ${commentaires.length ? '<a class="bouton second" href="#commentaires">Voir plus</a>' : ''}</section>
      </div>
      <div class="acc-col">
        ${widgetRegul}
        ${widgetMetier}
        ${widgetContra}
      </div>
    </div>`;
}

// ---------- Vue À venir ----------

/** Libellé court d'un sujet (demande ou projet) pour le rattachement d'une tâche. */
function libelleSujet(id) {
  const d = etat.demandes.find((x) => x.id === id);
  if (d) return { cle: d.cle, titre: d.titre, d };
  const p = etat.projets.find((x) => x.id === id);
  return p ? { cle: p.titre, titre: 'Projet', d: null } : null;
}
/** Champ de rattachement d'une tâche : recherche d'une demande ou d'un ticket, ou aucune (tâche libre). */
function champRattachement(sujetId = '') {
  const l = sujetId ? libelleSujet(sujetId) : null;
  return `<div class="rattache">
    <input type="hidden" name="sujet" value="${n(sujetId || '')}">
    <span class="rattache-choisi" ${l ? '' : 'hidden'}>${l ? `${l.d ? puceNumevo(l.d) : `<span class="cle">${n(l.cle)}</span>`}<span class="titre-choisi">${n(l.titre)}</span>` : ''}<button type="button" class="retirer" data-action="rattache-retirer" aria-label="Retirer le rattachement" title="Retirer le rattachement">×</button></span>
    <input type="search" class="rattache-cherche" data-recherche-sujet placeholder="Rattacher à une demande ou un ticket (facultatif)" aria-label="Rattacher à une demande ou un ticket" autocomplete="off" ${l ? 'hidden' : ''}>
    <div class="rattache-suggestions" hidden></div></div>`;
}
/** Demandes et projets qui correspondent à une recherche (numéro, clé de ticket, mots du titre). */
function chercherSujets(q) {
  const mots = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!mots.length) return [];
  const candidats = [
    ...etat.demandes.map((d) => ({ id: d.id, d, ouvert: !d.finie, texte: [d.cle, d.titre, ...[d.numevo, ...d.amoa, ...d.techniques].filter(Boolean).map((t) => t.cle)].join(' ').toLowerCase() })),
    ...etat.projets.map((p) => ({ id: p.id, d: null, p, ouvert: true, texte: `projet ${p.titre}`.toLowerCase() })),
  ];
  return candidats.filter((c) => mots.every((m) => c.texte.includes(m)))
    .sort((a, b) => Number(b.ouvert) - Number(a.ouvert) || Number(b.texte.split(' ')[0].endsWith(mots[0])) - Number(a.texte.split(' ')[0].endsWith(mots[0])))
    .slice(0, 8);
}
/** Ajout rapide d'une tâche, avec rattachement facultatif. dateDefaut : date proposée (aujourd'hui sur l'accueil). */
function ajoutRapide(dateDefaut = '') {
  return `<form class="ajout-rapide" data-form="tache" autocomplete="off">
    <input type="text" name="titre" placeholder="Nouvelle tâche" aria-label="Nouvelle tâche" required>
    ${champRattachement()}
    <input type="date" name="echeance" value="${n(dateDefaut)}" aria-label="Échéance" title="Échéance (facultative)">
    <button class="bouton" type="submit">Ajouter</button></form>`;
}

function vueTaches() {
  const jour = aujourdhui();
  const filtre = etat.filtreTaches || 'toutes';
  const garder = (t) => filtre === 'toutes' || (filtre === 'libres' ? !t.sujet_id : Boolean(t.sujet_id));
  const ouvertes = etat.taches.filter((t) => t.statut !== 'fait' && garder(t));
  const dateDe = (t) => t.echeance || t.jour_prevu || null;
  const lundi = new Date(`${jour}T00:00:00`); lundi.setDate(lundi.getDate() - ((lundi.getDay() + 6) % 7));
  const finSemaine = jourLocal(new Date(lundi.getTime() + 6 * 86400000));
  const finProchaine = jourLocal(new Date(lundi.getTime() + 13 * 86400000));
  const tri = (a, b) => String(dateDe(a)).localeCompare(String(dateDe(b)));
  const groupes = [
    ['En retard', ouvertes.filter((t) => dateDe(t) && dateDe(t) < jour).sort(tri), 'retard'],
    ['Aujourd\'hui', ouvertes.filter((t) => dateDe(t) === jour), 'jour'],
    ['Cette semaine', ouvertes.filter((t) => dateDe(t) > jour && dateDe(t) <= finSemaine).sort(tri), ''],
    ['Semaine prochaine', ouvertes.filter((t) => dateDe(t) > finSemaine && dateDe(t) <= finProchaine).sort(tri), ''],
    ['Plus tard', ouvertes.filter((t) => dateDe(t) > finProchaine).sort(tri), ''],
    ['Sans date', ouvertes.filter((t) => !dateDe(t)), ''],
  ];
  const limite = new Date(Date.now() - 7 * 86400000).toISOString();
  const faites = etat.taches.filter((t) => t.statut === 'fait' && t.fait_le && t.fait_le >= limite && garder(t)).sort((a, b) => String(b.fait_le).localeCompare(String(a.fait_le)));
  const bouton = (v, lib) => `<button class="${filtre === v ? 'ici' : ''}" data-action="taches-filtre" data-valeur="${v}">${lib}</button>`;
  const libres = etat.taches.filter((t) => t.statut !== 'fait' && !t.sujet_id).length;
  return `${entete('Tâches', `${ouvertes.length} ouverte${ouvertes.length > 1 ? 's' : ''}${groupes[0][1].length ? `, dont ${groupes[0][1].length} en retard` : ''}`)}
    <section class="carte bloc ajout-taches">${ajoutRapide()}</section>
    <div class="filtres-taches" role="group" aria-label="Filtrer les tâches">${bouton('toutes', 'Toutes')}${bouton('liees', 'Liées à une demande')}${bouton('libres', `Libres${libres ? ` (${libres})` : ''}`)}</div>
    <div class="liste-taches">
    ${groupes.filter(([, l]) => l.length).map(([titre, l, classe]) => `<section class="carte bloc groupe-taches ${classe}"><h2>${titre} <small>${l.length}</small></h2><ul class="taches">${l.map((t) => ligneTache(t, { contexte: true, date: titre !== 'Aujourd\'hui' })).join('')}</ul></section>`).join('') || '<p class="vide">Aucune tâche ouverte.</p>'}
    ${faites.length ? `<details class="carte bloc groupe-taches faites"><summary><h2>Faites ces 7 derniers jours <small>${faites.length}</small></h2></summary><ul class="taches">${faites.map((t) => ligneTache(t, { contexte: true })).join('')}</ul></details>` : ''}
    </div>`;
}

function vueAgenda() {
  const jour = aujourdhui();
  const ouvertes = etat.taches.filter((t) => t.statut !== 'fait');
  const dateDe = (t) => t.echeance || t.jour_prevu || null;
  const retards = ouvertes.filter((t) => dateDe(t) && dateDe(t) < jour).sort((a, b) => dateDe(a).localeCompare(dateDe(b)));
  const parJour = new Map();
  for (const t of ouvertes) { const d = dateDe(t); if (d && d >= jour) { if (!parJour.has(d)) parJour.set(d, []); parJour.get(d).push(t); } }
  const sansDate = ouvertes.filter((t) => !dateDe(t));
  // Trois semaines à partir du lundi courant, puis les dates plus lointaines qui portent des tâches
  const lundi = new Date(`${jour}T00:00:00`); lundi.setDate(lundi.getDate() - ((lundi.getDay() + 6) % 7));
  const semaines = [];
  for (let s = 0; s < 3; s++) {
    const jours = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(lundi); d.setDate(lundi.getDate() + s * 7 + i);
      const cle = jourLocal(d);
      if (cle < jour) continue;
      if ((i >= 5) && !parJour.has(cle)) continue;
      jours.push(cle);
    }
    semaines.push(jours);
  }
  const couverts = new Set(semaines.flat());
  const plusTard = [...parJour.keys()].filter((d) => !couverts.has(d)).sort();
  const libelle = (cle) => { const t = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${cle}T00:00:00`)); return t.charAt(0).toUpperCase() + t.slice(1); };
  const blocJour = (cle) => { const ts = parJour.get(cle) || []; return `<div class="jour-agenda ${cle === jour ? 'aujourdhui' : ''} ${ts.length ? '' : 'libre'}"><h3>${n(libelle(cle))}${cle === jour ? ' <small>aujourd\'hui</small>' : ''}<span class="compte">${ts.length || ''}</span></h3>${ts.length ? `<ul class="taches">${ts.map((t) => ligneTache(t, { contexte: true })).join('')}</ul>` : ''}</div>`; };
  const total = ouvertes.filter((t) => dateDe(t) && dateDe(t) >= jour).length;
  return `${entete('À venir', `${total} tâche${total > 1 ? 's' : ''} datée${total > 1 ? 's' : ''} à venir${retards.length ? `, ${retards.length} en retard` : ''}`)}
    ${retards.length ? `<section class="carte bloc agenda-retards"><h2>En retard</h2><ul class="taches">${retards.map((t) => ligneTache(t, { contexte: true })).join('')}</ul></section>` : ''}
    ${semaines.map((jours, i) => (jours.length ? `<section class="carte bloc semaine-agenda"><h2>${i === 0 ? 'Cette semaine' : i === 1 ? 'Semaine prochaine' : `Semaine du ${n(jourCourt(jours[0]))}`}</h2>${jours.map(blocJour).join('')}</section>` : '')).join('')}
    ${plusTard.length ? `<section class="carte bloc semaine-agenda"><h2>Plus tard</h2>${plusTard.map(blocJour).join('')}</section>` : ''}
    ${sansDate.length ? `<section class="carte bloc semaine-agenda"><h2>Sans date <small class="doux">${sansDate.length}</small></h2><ul class="taches">${sansDate.map((t) => ligneTache(t, { contexte: true })).join('')}</ul></section>` : ''}`;
}

// ---------- Décisions et questions ouvertes ----------

function decisionsDe(d) {
  return (etat.decisions || []).filter((x) => x.sujet_id === d.id || (x.sujets_touches || []).includes(d.id))
    .sort((a, b) => String(b.date_decision || '').localeCompare(String(a.date_decision || '')));
}
function questionsDe(d, nom = null) {
  return (etat.questions || []).filter((q) => q.sujet_id === d.id && q.statut === 'ouverte' && (!nom || personnes(q.destinataire || '').some((p) => p.toLowerCase() === nom.toLowerCase())));
}
function periodeDecision(x) {
  if (!x.periode_debut && !x.periode_fin) return '';
  if (x.periode_debut && x.periode_fin) return `du ${jourCourt(x.periode_debut)} au ${jourCourt(x.periode_fin)}`;
  return x.periode_fin ? `jusqu'au ${jourCourt(x.periode_fin)}` : `à partir du ${jourCourt(x.periode_debut)}`;
}
function decisionEnVigueur(x) {
  const j = aujourdhui();
  return x.statut === 'active' && (x.periode_debut || x.periode_fin) && (!x.periode_debut || x.periode_debut <= j) && (!x.periode_fin || x.periode_fin >= j);
}
function carteDecision(x, { avecSujet = true } = {}) {
  const sujetsLies = [x.sujet_id, ...(x.sujets_touches || [])].filter((v, i, t) => v && t.indexOf(v) === i).map((id) => etat.demandes.find((d) => d.id === id)).filter(Boolean);
  const periode = periodeDecision(x);
  return `<article class="decision ${x.statut !== 'active' ? 'inactive' : ''}" data-texte="${n(`${x.texte} ${x.detail || ''} ${x.decide_par || ''} ${sujetsLies.map((d) => `${d.cle} ${d.titre}`).join(' ')}`.toLowerCase())}">
    <div class="quand">${x.date_decision ? n(jourCourt(x.date_decision)) : 'Date ?'}</div>
    <div class="corps"><p class="texte">${n(x.texte)}</p>${x.detail ? `<p class="doux">${n(x.detail)}</p>` : ''}
      <div class="meta">${periode ? `<span class="periode ${decisionEnVigueur(x) ? 'vigueur' : ''}">${n(periode)}</span>` : ''}${x.decide_par ? `<span>Par ${n(x.decide_par)}</span>` : ''}${x.source ? `<span>${n(x.source)}</span>` : ''}${x.ticket_cle ? lienJira(x.ticket_cle, n(x.ticket_cle)) : ''}${x.statut === 'levee' ? '<span class="statut">Levée</span>' : x.statut === 'remplacee' ? '<span class="statut">Remplacée</span>' : ''}</div>
      ${avecSujet && sujetsLies.length ? `<div class="sujets-lies">${sujetsLies.map((d) => puceNumevo(d, true)).join('')}</div>` : ''}</div>
    <div class="outils-decision">${x.statut === 'active' ? `<button class="bouton second petit" data-action="decision-lever" data-decision="${x.id}">Lever</button>` : `<button class="bouton second petit" data-action="decision-reactiver" data-decision="${x.id}">Réactiver</button>`}</div>
  </article>`;
}
function ligneQuestion(q) {
  return `<div class="question ${q.nature === 'contradiction' ? 'contradiction' : ''}"><p>${q.nature === 'contradiction' ? '<span class="tampon a-trancher">À trancher</span> ' : ''}${n(q.texte)}</p><div class="meta">${q.destinataire ? `<span>À ${n(q.destinataire)}</span>` : ''}${q.posee_le ? `<span>posée le ${n(jourCourt(q.posee_le))}</span>` : ''}${q.bloque ? `<span>bloque ${n(q.bloque)}</span>` : ''}${q.ticket_cle ? lienJira(q.ticket_cle, n(q.ticket_cle)) : ''}</div>
    <div class="boutons"><button class="bouton second petit" data-action="question-repondue" data-question="${q.id}">Répondue</button><button class="bouton second petit" data-action="question-abandonner" data-question="${q.id}">Abandonner</button></div></div>`;
}
const LIVRABLES = [
  ['diagnostic', 'Diagnostic de l\'existant'], ['exigences', 'Exigences fonctionnelles'], ['avis', 'Avis de faisabilité'],
  ['specification', 'Spécification fonctionnelle'], ['cas_test', 'Cas de test'], ['recette', 'Recette métier'], ['mise_en_production', 'Mise en production'],
];
const ETATS_LIVRABLE = { vide: 'À faire', ebauche: 'Ébauche', a_completer: 'À compléter', pret: 'Prêt', valide: 'Validé', sans_objet: 'Sans objet' };
const NATURES_DEP = { bloque: 'Bloque', impacte: 'Impacte', recouvre: 'Recouvre', partage: 'Partage' };
function casDe(d) {
  return (etat.sujetCas || []).filter((x) => x.sujet_id === d.id).map((x) => ({ ...x, cas: (etat.cas || []).find((c) => c.id === x.cas_id) })).filter((x) => x.cas)
    .sort((a, b) => (a.role === 'principal' ? 0 : 1) - (b.role === 'principal' ? 0 : 1) || libelleCas(a.cas).localeCompare(libelleCas(b.cas), 'fr'));
}
function dependancesDe(d) {
  return (etat.dependances || []).filter((x) => x.active && (x.sujet_a === d.id || x.sujet_b === d.id))
    .map((x) => ({ ...x, autre: etat.demandes.find((o) => o.id === (x.sujet_a === d.id ? x.sujet_b : x.sujet_a)) })).filter((x) => x.autre);
}
function livrablesDe(d) {
  const par = new Map((etat.livrables || []).filter((x) => x.sujet_id === d.id).map((x) => [x.type, x]));
  return LIVRABLES.map(([type, libelle]) => ({ type, libelle, l: par.get(type) || null }));
}
function blocCasDependances(d) {
  const cas = casDe(d);
  const deps = dependancesDe(d);
  const ligneCas = (x) => `<div class="ligne-cas ${x.role}"><span class="tampon ${x.role === 'principal' ? 'principal' : ''}">${x.role === 'principal' ? 'Principal' : 'Secondaire'}</span><a href="#cas/${x.cas.id}"><b>${n(libelleCas(x.cas))}</b></a><small class="doux">${n(x.cas.macro_process || '')}${x.cas.process ? `, ${n(x.cas.process)}` : ''}</small><span class="confiance ${x.confiance}" title="${n(x.motif || '')}">Confiance ${n(x.confiance)}</span>${x.cas.statut === 'retire' ? '<span class="tampon">Retiré du registre</span>' : ''}</div>`;
  const ligneDep = (x) => `<div class="ligne-dep" data-aller="demande/${n(x.autre.cle)}" tabindex="0">${puceNumevo(x.autre)}<span class="quoi"><b>${n(x.autre.titre)}</b><small><span class="nature">${n(NATURES_DEP[x.nature] || x.nature)}</span> ${n(x.raison)}</small></span></div>`;
  const impact = d.sujet.analyse_impact ? `<div class="section"><h3>Analyse d'impact <small>${d.sujet.analyse_impact_maj ? dateCourte(d.sujet.analyse_impact_maj) : ''}</small></h3><div class="carte contenu-fiche">${rendreMarkdown(d.sujet.analyse_impact)}</div></div>` : '';
  return `${impact}<div class="section"><h3>Cas d'usage <small>${cas.length || ''}</small></h3><div class="carte">${cas.map(ligneCas).join('') || '<p class="doux" style="margin:0">Pas encore rattachée à un cas d\'usage.</p>'}</div></div>
    ${deps.length ? `<div class="section"><h3>Dépendances <small>${deps.length}</small></h3><div class="carte">${deps.map(ligneDep).join('')}</div></div>` : ''}`;
}
function blocDossier(d) {
  const ls = livrablesDe(d);
  const faits = ls.filter((x) => x.l && ['pret', 'valide', 'sans_objet'].includes(x.l.etat)).length;
  return `<div class="section"><h3>Dossier <small>${faits} sur ${ls.length}</small></h3><div class="carte dossier">${ls.map(({ type, libelle, l }) => {
    const e = (l && l.etat) || 'vide';
    return `<details class="livrable ${e}"><summary><span class="etat-livrable ${e}">${n(ETATS_LIVRABLE[e])}</span><b>${n(libelle)}</b>${l && l.version > 1 ? `<small class="doux">v${l.version}</small>` : ''}${l && l.maj_le ? `<small class="doux">${n(jourCourt(String(l.maj_le).slice(0, 10)))}</small>` : ''}</summary>
      ${l && l.manques ? `<div class="manques"><span class="etiq">Manque</span>${rendreMarkdown(l.manques)}</div>` : ''}
      ${l && l.contenu ? `<div class="contenu-fiche">${rendreMarkdown(l.contenu)}</div><div class="boutons"><button class="bouton second petit" data-action="livrable-copier" data-livrable="${l.id}">Copier</button></div>` : '<p class="doux">Rien de rédigé pour l\'instant.</p>'}
      ${l && l.sources ? `<p class="doux sources-livrable">Sources : ${n(l.sources)}</p>` : ''}
      ${((g) => (g ? `<details class="gabarit"><summary>Gabarit ${g.origine === 'qerys' ? 'Qérys' : 'Atlas'} : ${n(g.titre)}</summary><p class="doux">${n(g.source || '')}</p><div class="contenu-fiche">${rendreMarkdown(g.contenu)}</div></details>` : ''))(etat.gabarits && etat.gabarits.get(type))}
    </details>`;
  }).join('')}</div></div>`;
}
function blocDecisionsQuestions(d) {
  const decs = decisionsDe(d);
  const qs = questionsDe(d);
  return `<div class="section"><h3>Questions ouvertes <small>${qs.length || ''}</small></h3><div class="carte">
      ${qs.map(ligneQuestion).join('') || '<p class="doux" style="margin:0 0 8px">Aucune question en suspens.</p>'}
      <form class="ajout-question" data-form="question" data-sujet="${d.id}"><input type="text" name="texte" placeholder="Nouvelle question" aria-label="Nouvelle question" autocomplete="off" required><input type="text" name="destinataire" placeholder="À qui" aria-label="Posée à" autocomplete="off"><select name="nature" aria-label="Nature"><option value="question">Question</option><option value="contradiction">Contradiction à trancher</option></select><button class="bouton second" type="submit">Ajouter</button></form></div></div>
    <div class="section"><h3>Décisions <small>${decs.length || ''}</small></h3>
      ${decs.length ? `<div class="pile-decisions">${decs.map((x) => carteDecision(x, { avecSujet: false })).join('')}</div>` : ''}
      <form class="ajout-question" data-form="decision" data-sujet="${d.id}"><input type="text" name="texte" placeholder="Nouvelle décision" aria-label="Nouvelle décision" autocomplete="off" required><input type="date" name="date" aria-label="Date de la décision" value="${aujourdhui()}"><button class="bouton second" type="submit">Ajouter</button></form></div>`;
}
// ---------- Espace Connaissance : gabarit commun ----------

/** En-tête commun aux pages de l'espace Connaissance : titre, compteurs, recherche et actions toujours au même endroit. */
function enteteK(titre, compteurs = [], { recherche = null, actions = '' } = {}) {
  const champ = recherche ? `<label class="k-cherche">${icone('loupe')}<input type="search" id="${recherche.id}" placeholder="${n(recherche.texte)}" aria-label="${n(recherche.texte)}" value="${n(recherche.valeur || '')}" autocomplete="off"></label>` : '';
  return `<header class="k-tete"><div class="k-titre"><h1>${n(titre)}</h1>${compteurs.length ? `<p>${compteurs.filter(Boolean).map((c) => `<span>${c}</span>`).join('')}</p>` : ''}</div><div class="k-outils">${champ}${actions}</div></header>`;
}
/** Petit menu déroulant d'action (formulaire court derrière un bouton). */
function menuK(libelle, contenu, { principal = false, id = '' } = {}) {
  return `<details class="k-menu" ${id ? `id="${id}"` : ''}><summary class="bouton ${principal ? '' : 'second'}">${libelle}</summary><div class="k-menu-corps">${contenu}</div></details>`;
}
function entreeRail(libelle, compte, actif, attrs) {
  return `<button class="k-rail-entree ${actif ? 'ici' : ''}" ${attrs}><span>${libelle}</span>${compte !== '' && compte !== null ? `<small>${compte}</small>` : ''}</button>`;
}

function vueDecisions() {
  const toutes = (etat.decisions || []).slice().sort((a, b) => String(b.date_decision || '').localeCompare(String(a.date_decision || '')));
  const actives = toutes.filter((x) => x.statut === 'active');
  const vigueur = actives.filter(decisionEnVigueur);
  const autres = toutes.filter((x) => x.statut !== 'active');
  const mois = new Map();
  for (const x of actives) {
    const cle = x.date_decision ? String(x.date_decision).slice(0, 7) : 'sans';
    if (!mois.has(cle)) mois.set(cle, []);
    mois.get(cle).push(x);
  }
  const nomMois = (cle) => (cle === 'sans' ? 'Sans date' : new Date(`${cle}-01T12:00:00`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }).replace(/^./, (c) => c.toUpperCase()));
  return `${enteteK('Décisions', [`<b>${actives.length}</b> active${actives.length > 1 ? 's' : ''}`, vigueur.length ? `<b>${vigueur.length}</b> en vigueur sur une période` : '', autres.length ? `${autres.length} levée${autres.length > 1 ? 's' : ''} ou remplacée${autres.length > 1 ? 's' : ''}` : ''], { recherche: { id: 'filtre-decisions', texte: 'Filtrer les décisions' } })}
    ${vigueur.length ? `<section class="k-bandeau"><h2>En vigueur en ce moment</h2><div class="pile-decisions">${vigueur.map((x) => carteDecision(x)).join('')}</div></section>` : ''}
    <div class="k-colonne">
      ${[...mois].map(([cle, liste]) => `<section class="k-groupe"><h2 class="k-groupe-titre">${n(nomMois(cle))} <small>${liste.length}</small></h2><div class="k-liste pile-decisions">${liste.map((x) => carteDecision(x)).join('')}</div></section>`).join('') || '<p class="vide">Aucune décision enregistrée.</p>'}
      ${autres.length ? `<details class="k-replie"><summary>Levées ou remplacées <small>${autres.length}</small></summary><div class="k-liste pile-decisions">${autres.map((x) => carteDecision(x)).join('')}</div></details>` : ''}
    </div>`;
}

// ---------- Encyclopédie ----------

// Une fiche n'est signalée que lorsqu'une de ses sources est contredite (état a_verifier, posé par la routine).
const ETATS_FICHE = { brouillon: 'Brouillon', a_verifier: 'Contradiction à trancher', validee: 'À jour' };
const ETATS_SOURCE = { confirmee: 'Confirmée', a_verifier: 'À vérifier', contredite: 'Contredite' };
const NATURES_SOURCE = { ticket: 'Ticket', document: 'Document', decision: 'Décision', note: 'Note', echange: 'Échange', autre: 'Autre' };
function slugDe(texte) {
  return String(texte).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'fiche';
}
function pastilleEtatFiche(e) { return `<span class="etat-fiche ${n(e)}">${n(ETATS_FICHE[e] || e)}</span>`; }
function pointEtat(e) { return e === 'validee' ? '' : `<i class="k-point ${n(e)}" title="${n(ETATS_FICHE[e] || e)}"></i>`; }
// ---------- Périmètre, tri et nouveautés de l'espace Connaissance ----------

const PERIMETRES = [['avant_vente', 'Avant-vente'], ['commerce', 'Commerce'], ['achats', 'Achats'], ['transverse', 'Transverse'], ['autre', 'Autres']];
const LIB_PERIMETRE = Object.fromEntries(PERIMETRES);
const RANG_PERIMETRE = Object.fromEntries(PERIMETRES.map(([k], i) => [k, i]));
function lireLocal(cle) { try { return localStorage.getItem(cle); } catch (e) { return null; } }
function ecrireLocal(cle, v) { try { localStorage.setItem(cle, v); } catch (e) { /* préférence perdue au rechargement, sans gravité */ } }
const FILIALES_K = ['Sider', 'Bricodeal', 'MPS', 'ACD', 'ESF', 'Lumergy', 'Cazabox', 'Domotelec', 'Youpalo', 'Groupe'];
const COULEUR_FILIALE_K = { Sider: 'var(--f-sider)', Bricodeal: 'var(--f-bricodeal)', MPS: 'var(--f-mps)', ACD: 'var(--f-mps)', ESF: 'var(--f-mps)', Lumergy: 'var(--f-mps)', Groupe: 'var(--f-qerys)' };
/** Filiales pour lesquelles une fiche est vraie. Sans filiale renseignée, la fiche le dit. */
function etiquettesFiliales(liste) {
  const l = (liste || []).filter(Boolean);
  return `<span class="k-filiales">${l.length ? l.map((f) => `<i style="--cf:${COULEUR_FILIALE_K[f] || 'var(--f-aucune)'}">${n(f)}</i>`).join('') : '<i class="a-preciser">Filiale à préciser</i>'}</span>`;
}
function vueFiliale() { return etat.vueFiliale || lireLocal('atlas-filiale-k') || 'toutes'; }
function dansFiliale(f) { const v = vueFiliale(); const l = f.filiales || []; return v === 'toutes' || l.includes(v) || l.includes('Groupe') || (['MPS', 'ACD', 'ESF'].includes(v) && l.includes('Lumergy')) || (v === 'Lumergy' && l.includes('MPS')); }
function classePer(x) { return x.perimetre ? `p-${perimetreDe(x)}` : ''; }
function vuePerimetre() { return etat.vuePerimetre || lireLocal('atlas-perimetre') || 'mien'; }
function perimetreDe(x) { return x.perimetre && LIB_PERIMETRE[x.perimetre] ? x.perimetre : 'autre'; }
// Un élément pas encore classé (document tout juste déposé) reste visible dans « Mon périmètre » pour qu'on le classe
function dansPerimetre(x) { const v = vuePerimetre(); if (!x.perimetre) return v === 'tout' || v === 'mien'; const p = perimetreDe(x); return v === 'tout' || (v === 'mien' ? p !== 'autre' : p === v); }
/** Périmètre proposé pour un cas d'usage du registre : d'après son lead, et pour le commerce d'après son libellé. */
function perimetreCas(c) {
  const lead = String(c.lead || '');
  if (/^achat/i.test(lead)) return 'achats';
  if (lead === 'Commerce') return /(devis|prospect|offre|tarif|prix|promo|op[ée]ration commerciale|animation|segment|assortiment|catalogue|plan de vente|ouverture|remise|accord|condition|contrat|mercuriale|march|visite|rfa|d[ée]rog|suspect|commerciaux)/i.test(`${c.libelle} ${c.process || ''}`) ? 'avant_vente' : 'commerce';
  return 'autre';
}
function triK() { return etat.triK || lireLocal('atlas-tri-k') || 'pertinence'; }
function trierK(liste, titre, date) {
  const t = triK();
  const alpha = (a, b) => String(titre(a)).localeCompare(String(titre(b)), 'fr', { numeric: true });
  return liste.slice().sort((a, b) => (t === 'recent' ? String(date(b) || '').localeCompare(String(date(a) || '')) || alpha(a, b) : t === 'alpha' ? alpha(a, b) : (RANG_PERIMETRE[perimetreDe(a)] - RANG_PERIMETRE[perimetreDe(b)]) || alpha(a, b)));
}
/** Choix du périmètre affiché (avec les nombres) et du tri, en tête des listes. */
function barrePerimetre(items, { tri = true, filiale = false } = {}) {
  const v = vuePerimetre();
  const compte = (p) => items.filter((x) => perimetreDe(x) === p).length;
  const puce = (val, lib, c) => `<button class="k-per-choix ${v === val ? 'ici' : ''} ${LIB_PERIMETRE[val] ? `p-${val}` : ''}" data-action="k-perimetre" data-valeur="${val}">${lib}<small>${c}</small></button>`;
  return `<div class="k-barre"><div class="k-per-choix-groupe" role="group" aria-label="Périmètre">${puce('mien', 'Mon périmètre', items.filter((x) => !x.perimetre || perimetreDe(x) !== 'autre').length)}${PERIMETRES.filter(([k]) => compte(k)).map(([k, l]) => puce(k, l, compte(k))).join('')}${puce('tout', 'Tout', items.length)}</div>
    <div class="k-barre-droite">${filiale ? `<label class="k-tri">Filiale<select id="filiale-k"><option value="toutes">Toutes</option>${FILIALES_K.filter((f) => f !== 'Groupe').map((f) => `<option ${vueFiliale() === f ? 'selected' : ''}>${f}</option>`).join('')}</select></label>` : ''}
    ${tri ? `<label class="k-tri">Trier<select id="tri-k">${[['pertinence', 'Par périmètre'], ['recent', 'Plus récents'], ['alpha', 'De A à Z']].map(([k, l]) => `<option value="${k}" ${triK() === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}</div></div>`;
}
/** Sélecteur de périmètre d'un élément, pour le reclasser en un clic. */
function choixPerimetre(table, id, valeur) {
  return `<select class="k-select-per p-${n(valeur || 'autre')}" data-k-classer="${table}" data-id="${id}" data-champ="perimetre" aria-label="Périmètre">${PERIMETRES.map(([k, l]) => `<option value="${k}" ${(valeur || 'autre') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
}
function vuLe() {
  // Première visite : on part de maintenant, pour ne pas marquer toute la base comme nouvelle
  if (!etat.reglages.connaissance_vue_le) {
    etat.reglages.connaissance_vue_le = new Date().toISOString();
    tenter(() => verifier(base.from('atlas_reglages').upsert([{ cle: 'connaissance_vue_le', valeur: etat.reglages.connaissance_vue_le }], { onConflict: 'cle' }), 'Nouveautés'));
  }
  return etat.reglages.connaissance_vue_le;
}
/** Fiches dont une demande liée a bougé depuis leur dernière mise à jour : elles sont à revoir. */
function demandesBougees(f) {
  return (f.sujets || []).map((id) => etat.demandes.find((d) => d.id === id)).filter((d) => d && d.derniereActivite && f.maj_le && String(d.derniereActivite) > String(f.maj_le));
}
function marqueNouveau(date, cree) {
  if (!date || String(date) <= String(vuLe())) return '';
  return `<i class="k-nouveau">${cree && String(cree) > String(vuLe()) ? 'Nouveau' : 'Modifié'}</i>`;
}

// ---------- Âge des informations et recherche dans l'encyclopédie ----------

const MOIS_COURTS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
function moisAn(d) { const [a, m] = String(d).split('-'); return `${MOIS_COURTS[Number(m) - 1]} ${a}`; }
/** Une source est ancienne au-delà de deux ans. */
function estAncienne(d) { const l = new Date(); l.setFullYear(l.getFullYear() - 2); return Boolean(d) && String(d).slice(0, 10) < l.toISOString().slice(0, 10); }
/** Pour chaque fiche : date de sa source la plus récente, nombre de sources anciennes et de sources sans date. */
function agesFiches(sources) {
  const ages = new Map();
  for (const x of sources) {
    const a = ages.get(x.fiche_id) || { derniere: null, anciennes: 0, sansDate: 0, total: 0 };
    a.total++;
    if (!x.date_source) a.sansDate++;
    else { if (!a.derniere || x.date_source > a.derniere) a.derniere = x.date_source; if (estAncienne(x.date_source)) a.anciennes++; }
    ages.set(x.fiche_id, a);
  }
  return ages;
}
function ageCourt(f) {
  const a = (etat.agesFiches || new Map()).get(f.id);
  if (!a) return '<span class="k-age"></span>';
  return a.derniere ? `<span class="k-age ${estAncienne(a.derniere) ? 'ancien' : ''}" title="Source la plus récente">${moisAn(a.derniere)}</span>` : '<span class="k-age sans" title="Aucune source datée">non daté</span>';
}
const MOTS_VIDES = new Set('a au aux avec ce ces cette chez comment dans de des du elle en est et fait il ils je la le les leur ma marche mes mon ne nos notre nous on ou par pas pour quand que quel quelle quels quelles qui quoi sa se ses son sont sur telle tel un une vos votre y passe passer fonctionne fonctionnent'.split(' '));
function motsCherches(q) { return [...new Set(normaliser(q).split(/[^a-z0-9]+/).filter((m) => m.length > 1 && !MOTS_VIDES.has(m)).map((m) => (m.length > 4 ? m.replace(/[sx]$/, '') : m)))]; }
/** Le mot cherché doit commencer un mot du texte : « stock » ne trouve pas « déstockage ». */
const contientMot = (texte, m) => ` ${texte}`.includes(` ${m}`);
function sectionsFiche(f) {
  if (etat.sectionsK && etat.sectionsK.get(f.id)) return etat.sectionsK.get(f.id);
  const sections = [];
  let titre = '';
  let ancre = '';
  let lignes = [];
  const fermer = () => { if (lignes.length) sections.push({ titre, ancre, lignes }); lignes = []; };
  for (const l of String(f.contenu || '').split('\n')) {
    const m = l.match(/^#{2,3}\s+(.*)$/);
    if (m) { fermer(); titre = m[1].replace(/\*\*|`/g, ''); ancre = `s-${normaliser(m[1]).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`; } else if (l.trim() && !/^\|[\s:|-]+\|$/.test(l)) lignes.push(l);
  }
  fermer();
  if (!etat.sectionsK) etat.sectionsK = new Map();
  const r = sections.filter((x) => !/^(Voir aussi|Historique)$/.test(x.titre)).map((x) => ({ ...x, texte: normaliser(`${x.titre} ${x.lignes.join(' ').replace(/\[\[[^\]]*\]\]/g, '')}`), normales: x.lignes.map((l) => normaliser(l.replace(/\[\[[^\]]*\]\]/g, ''))) }));
  etat.sectionsK.set(f.id, r);
  return r;
}
function propre(l) { return l.replace(/\[\^\d+\]/g, '').replace(/\[\[([a-z0-9-]+)(?:\|([^\]]+))?\]\]/g, (m, x, y) => y || (etat.fiches.find((f) => f.slug === x) || {}).titre || x).replace(/\*\*|`/g, '').replace(/^\s*(?:[-*]|\d+\.)\s+/, '').replace(/^\s*\|\s*\|?\s*|\s*\|\s*$/g, '').replace(/\s*\|\s*/g, ' · ').trim(); }
/** Cherche tous les mots dans les fiches entières, et donne pour chacune le passage le plus proche. */
function chercherFiches(q) {
  const mots = motsCherches(q);
  if (!mots.length) return [];
  const trouvees = [];
  for (const f of (etat.fiches || []).filter(dansFiliale)) {
    const titre = normaliser(f.titre); const chapeau = normaliser(f.chapeau || ''); const filiales = normaliser((f.filiales || []).join(' '));
    const sections = sectionsFiche(f);
    let score = 0; let tous = true;
    for (const m of mots) {
      const ici = (contientMot(titre, m) || contientMot(filiales, m) ? 12 : 0) + (contientMot(chapeau, m) ? 5 : 0) + Math.min(4, sections.filter((x) => contientMot(x.texte, m)).length);
      if (!ici) { tous = false; break; }
      score += ici;
    }
    if (!tous) continue;
    let meilleure = null; let point = -1;
    for (const x of sections) {
      const p = mots.filter((m) => contientMot(x.texte, m)).length * 10 + mots.filter((m) => contientMot(normaliser(x.titre), m)).length * 8;
      if (p > point) { point = p; meilleure = x; }
    }
    let extrait = '';
    if (meilleure) {
      let mieux = -1;
      meilleure.normales.forEach((l, i) => { const p = mots.filter((m) => contientMot(l, m)).length; if (p > mieux) { mieux = p; extrait = meilleure.lignes[i]; } });
    }
    if (f.domaine === 'Immersions') score -= 4;
    trouvees.push({ f, score: score + point / 5, section: meilleure, extrait: propre(extrait) });
  }
  return trouvees.sort((a, b) => b.score - a.score).slice(0, 15);
}
function resultatsK(q) {
  const mots = motsCherches(q);
  const r = chercherFiches(q);
  const termes = (etat.glossaire || []).filter((t) => mots.length && mots.every((m) => contientMot(normaliser(`${t.terme} ${(t.synonymes || []).join(' ')}`), m))).slice(0, 3);
  const court = (t) => (t.length > 260 ? `${t.slice(0, 257)}…` : t);
  return `${termes.map((t) => `<div class="k-trouve-terme"><b>${n(t.terme)}</b><span>${n(t.definition)}</span></div>`).join('')}${r.map((x) => `<a class="k-trouve ${classePer(x.f)}" href="#fiche/${n(x.f.slug)}" data-section="${n(x.section ? x.section.ancre : '')}"><span class="k-trouve-tete"><b>${n(x.f.titre)}</b>${etiquettesFiliales(x.f.filiales)}${ageCourt(x.f)}</span>${x.section && x.section.titre ? `<small>${n(x.section.titre)}</small>` : ''}<span class="k-trouve-extrait">${n(court(x.extrait))}</span></a>`).join('')}`;
}

/** Dans la fiche d'une demande : ce que la base de connaissance sait de ce sujet. */
function blocConnaissanceLiee(d) {
  const fs = (etat.fiches || []).filter((f) => (f.sujets || []).includes(d.id));
  const ds = (etat.documents || []).filter((x) => x.statut === 'actif' && (x.sujets || []).includes(d.id));
  const cs = (etat.cas || []).filter((c) => c.statut === 'actif' && (c.sujets || []).includes(d.id));
  if (!fs.length && !ds.length && !cs.length) return `<div class="section"><h3>Connaissance liée</h3><p class="doux petit">Aucune fiche ni document rattaché à cette demande pour l'instant.</p></div>`;
  return `<div class="section"><h3>Connaissance liée <small>${fs.length + ds.length + cs.length}</small></h3><div class="carte k-connaissance">
    ${fs.map((f) => `<a class="k-lien-connaissance" href="#fiche/${n(f.slug)}"><span class="k-format f-fiche">Fiche</span><span><b>${n(f.titre)}</b><small>${n(f.domaine)}${demandesBougees(f).some((x) => x.id === d.id) ? ' <i class="k-nouveau">À revoir</i>' : ''}</small></span></a>`).join('')}
    ${cs.map((c) => `<a class="k-lien-connaissance" href="#cas/${c.id}"><span class="k-format f-cas">Cas</span><span><b>${n(c.libelle)}</b><small>${n([c.macro_process, c.code].filter(Boolean).join(' '))}</small></span></a>`).join('')}
    ${ds.map((x) => `<a class="k-lien-connaissance" href="#document/${x.id}"><span class="k-format f-${formatDoc(x)}">${formatDoc(x) === 'lien' ? 'Lien' : formatDoc(x).toUpperCase()}</span><span><b>${n(nomSansExtension(x.nom))}</b><small>${n(x.type_doc || 'Document')}</small></span></a>`).join('')}
  </div></div>`;
}
function vueEncyclopedie() {
  const toutes = etat.fiches || [];
  const fiches = toutes.filter(dansPerimetre).filter(dansFiliale);
  const domaines = [...new Set(fiches.map((f) => f.domaine))].sort((a, b) => a.localeCompare(b, 'fr'));
  const aRelire = fiches.filter((f) => f.etat === 'a_verifier');
  const choix = etat.filtreDomaine && (etat.filtreDomaine === 'relire' || domaines.includes(etat.filtreDomaine)) ? etat.filtreDomaine : 'tous';
  const visibles = choix === 'relire' ? aRelire : choix === 'tous' ? fiches : fiches.filter((f) => f.domaine === choix);
  const ordonner = (l) => trierK(l, (f) => f.titre, (f) => f.maj_le);
  const nouveautes = [...toutes.filter((f) => String(f.maj_le || '') > String(vuLe())).map((f) => ({ type: 'fiche', x: f, date: f.maj_le })), ...(etat.documents || []).filter((d) => d.statut === 'actif' && String(d.cree_le || '') > String(vuLe())).map((d) => ({ type: 'doc', x: d, date: d.cree_le }))].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const aRevoir = toutes.filter((f) => demandesBougees(f).length);
  const ligne = (f) => `<a class="k-ligne k-ligne-fiche ${classePer(f)}" href="#fiche/${n(f.slug)}" data-texte="${n(`${f.titre} ${f.chapeau || ''} ${f.domaine}`.toLowerCase())}"><span class="k-nom">${n(f.titre)}${marqueNouveau(f.maj_le, f.cree_le)}</span><span class="k-resume">${n(texteBrut(f.chapeau || '', 160))}</span>${etiquettesFiliales(f.filiales)}${ageCourt(f)}${pointEtat(f.etat)}</a>`;
  // Domaines rangés par périmètre dominant, puis par nom
  const rangDomaine = (d) => Math.min(...fiches.filter((f) => f.domaine === d).map((f) => RANG_PERIMETRE[perimetreDe(f)]));
  const domainesTries = domaines.slice().sort((a, b) => rangDomaine(a) - rangDomaine(b) || a.localeCompare(b, 'fr'));
  const carte = (d) => {
    const l = ordonner(fiches.filter((f) => f.domaine === d));
    const p = perimetreDe(l.slice().sort((a, b) => RANG_PERIMETRE[perimetreDe(a)] - RANG_PERIMETRE[perimetreDe(b)])[0]);
    return `<article class="k-carte-domaine p-${p}"><header><h2>${n(d)}</h2><small>${l.length} fiche${l.length > 1 ? 's' : ''}</small></header>${l.slice(0, 4).map((f) => `<a href="#fiche/${n(f.slug)}">${n(f.titre)}${marqueNouveau(f.maj_le, f.cree_le)}${etiquettesFiliales(f.filiales)}</a>`).join('')}${l.length > 4 ? `<button class="lien-bouton" data-action="k-domaine" data-domaine="${n(d)}">Voir les ${l.length} fiches</button>` : ''}</article>`;
  };
  const nouvelle = `<form class="k-form" data-form="fiche-nouvelle"><label>Titre<input type="text" name="titre" placeholder="Promotions chez Sider" required autocomplete="off"></label><label>Domaine<input type="text" name="domaine" list="liste-domaines" required autocomplete="off"></label><datalist id="liste-domaines">${[...new Set(toutes.map((f) => f.domaine))].map((d) => `<option value="${n(d)}">`).join('')}</datalist><button class="bouton" type="submit">Créer la fiche</button></form>`;
  const paquet = `<p class="doux petit">Fichier préparé par Claude. Une fiche qui existe déjà reçoit une nouvelle version.</p><label class="bouton second k-fichier"><input type="file" id="paquet-connaissance" accept=".json">Choisir le fichier</label><div id="journal-paquet" class="journal-docs" aria-live="polite"></div>`;
  const listeGroupee = (l) => [...new Set(l.map((f) => f.domaine))].sort((a, b) => rangDomaine(a) - rangDomaine(b) || a.localeCompare(b, 'fr')).map((g) => `<section class="k-groupe"><h2 class="k-groupe-titre">${n(g)} <small>${l.filter((f) => f.domaine === g).length}</small></h2><div class="k-liste">${ordonner(l.filter((f) => f.domaine === g)).map(ligne).join('')}</div></section>`).join('');
  return `${enteteK('Encyclopédie', [`<b>${fiches.length}</b> fiche${fiches.length > 1 ? 's' : ''} dans ce périmètre`, aRelire.length ? `<b class="k-a-relire">${aRelire.length}</b> à relire` : ''], { recherche: { id: 'filtre-fiches', texte: 'Commande Bricodeal, avoir MPS…' }, actions: `${menuK('Importer', paquet)}${menuK('Nouvelle fiche', nouvelle, { principal: true })}` })}
    ${barrePerimetre(toutes.filter(dansFiliale), { filiale: true })}
    <div class="k-cadre">
      <nav class="k-rail" aria-label="Domaines">
        ${entreeRail('Vue d\'ensemble', '', choix === 'tous', 'data-action="k-domaine" data-domaine="tous"')}
        ${aRelire.length ? entreeRail('<i class="k-point a_verifier"></i>Contradictions', aRelire.length, choix === 'relire', 'data-action="k-domaine" data-domaine="relire"') : ''}
        <h3>Domaines</h3>
        ${domainesTries.map((d) => entreeRail(`<i class="k-per p-${perimetreDe(fiches.filter((f) => f.domaine === d).sort((a, b) => RANG_PERIMETRE[perimetreDe(a)] - RANG_PERIMETRE[perimetreDe(b)])[0])}"></i>${n(d)}`, fiches.filter((f) => f.domaine === d).length, choix === d, `data-action="k-domaine" data-domaine="${n(d)}"`)).join('')}
        <h3>Ailleurs</h3>
        <a class="k-rail-entree" href="#glossaire"><span>Glossaire</span><small>${(etat.glossaire || []).length}</small></a>
        <a class="k-rail-entree" href="#documents"><span>Documents</span><small>${(etat.documents || []).filter((d) => d.statut === 'actif').length}</small></a>
      </nav>
      <div class="k-principal">
        ${choix === 'tous' ? `<div class="k-vue-ensemble">
          ${nouveautes.length || aRevoir.length ? `<div class="k-alertes">
            ${nouveautes.length ? `<section class="k-encart k-encart-nouveau"><header><h2>Depuis ta dernière visite <small>${nouveautes.length}</small></h2><button class="lien-bouton" data-action="k-vu">Tout marquer comme vu</button></header>${nouveautes.slice(0, 6).map((x) => (x.type === 'fiche' ? `<a href="#fiche/${n(x.x.slug)}"><span>${n(x.x.titre)}</span><small>Fiche, ${n(ilYA(x.date))}</small></a>` : `<a href="#document/${x.x.id}"><span>${n(nomSansExtension(x.x.nom))}</span><small>Document, ${n(ilYA(x.date))}</small></a>`)).join('')}${nouveautes.length > 6 ? `<p class="doux petit">et ${nouveautes.length - 6} autre${nouveautes.length - 6 > 1 ? 's' : ''}</p>` : ''}</section>` : ''}
            ${aRevoir.length ? `<section class="k-encart k-encart-revoir"><header><h2>À revoir <small>${aRevoir.length}</small></h2></header><p class="doux petit">Une demande liée a bougé depuis la dernière mise à jour de ces fiches. Je les reprends à la prochaine routine.</p>${aRevoir.slice(0, 5).map((f) => `<a href="#fiche/${n(f.slug)}"><span>${n(f.titre)}</span><small>${demandesBougees(f).map((d) => n(d.cle)).join(', ')}</small></a>`).join('')}</section>` : ''}
          </div>` : ''}
          <div class="k-cartes">${domainesTries.map(carte).join('') || '<p class="vide">Aucune fiche dans ce périmètre.</p>'}</div>
        </div>
        ` : listeGroupee(visibles) || '<p class="vide">Aucune fiche.</p>'}
        <div class="k-resultats" hidden></div>
        <p class="vide k-aucun" hidden>Aucune fiche ne correspond.</p>
      </div>
    </div>`;
}
/** Paquet préparé par Claude : { fiches: [{ slug, titre, domaine, chapeau, contenu, etat, numevos }], sources: [{ slug, numero, … }], glossaire: [{ terme, … }] }. */
async function importerPaquet(paquet) {
  const journal = (t) => { const z = $('#journal-paquet'); if (z) z.insertAdjacentHTML('beforeend', `<div>${n(t)}</div>`); };
  const idDe = (cles) => (cles || []).map((c) => (etat.parNumevo.get(c) || {}).id).filter(Boolean);
  let creees = 0; let versions = 0;
  for (const f of paquet.fiches || []) {
    const [existante] = await verifier(base.from('atlas_fiches').select('*').eq('slug', f.slug), 'Lecture de la fiche');
    const champs = { titre: f.titre, domaine: f.domaine, chapeau: f.chapeau || null, contenu: f.contenu || '', etat: f.etat || 'a_verifier', sujets: idDe(f.numevos), maj_le: new Date().toISOString() };
    if (existante) {
      await verifier(base.from('atlas_fiches_versions').insert({ fiche_id: existante.id, version: existante.version, titre: existante.titre, chapeau: existante.chapeau, contenu: existante.contenu, motif: f.motif || 'Mise à jour par paquet', auteur: 'Claude' }), 'Archivage');
      await verifier(base.from('atlas_fiches').update({ ...champs, version: existante.version + 1 }).eq('id', existante.id), 'Mise à jour de la fiche');
      versions++;
    } else {
      await verifier(base.from('atlas_fiches').insert({ slug: f.slug, ...champs, version: 1 }), 'Création de la fiche');
      creees++;
    }
  }
  const fiches = await verifier(base.from('atlas_fiches').select('id,slug'), 'Lecture des fiches');
  const idFiche = new Map(fiches.map((x) => [x.slug, x.id]));
  const parFiche = new Map();
  for (const x of paquet.sources || []) { if (!parFiche.has(x.slug)) parFiche.set(x.slug, []); parFiche.get(x.slug).push(x); }
  for (const [slug, liste] of parFiche) {
    const id = idFiche.get(slug);
    if (!id) continue;
    await verifier(base.from('atlas_fiche_sources').delete().eq('fiche_id', id), 'Remplacement des sources');
    await verifier(base.from('atlas_fiche_sources').insert(liste.map((x) => ({ fiche_id: id, numero: x.numero, nature: x.nature, ref: x.ref || null, libelle: x.libelle || null, extrait: x.extrait || null, date_source: x.date_source || null, etat: x.etat || 'confirmee' }))), 'Enregistrement des sources');
  }
  const connus = new Map((etat.glossaire || []).map((t) => [t.terme.toLowerCase(), t]));
  let termes = 0;
  for (const t of paquet.glossaire || []) {
    const ligne = { terme: t.terme, definition: t.definition, domaine: t.domaine || null, synonymes: t.synonymes || [], source: t.source || null, fiche_slug: t.fiche_slug || null, maj_le: new Date().toISOString() };
    const ancien = connus.get(t.terme.toLowerCase());
    if (ancien) await verifier(base.from('atlas_glossaire').update(ligne).eq('id', ancien.id), 'Glossaire');
    else await verifier(base.from('atlas_glossaire').insert(ligne), 'Glossaire');
    termes++;
  }
  journal(`${creees} fiche${creees > 1 ? 's' : ''} créée${creees > 1 ? 's' : ''}, ${versions} mise${versions > 1 ? 's' : ''} à jour, ${(paquet.sources || []).length} sources, ${termes} termes.`);
  bulle(`Paquet importé : ${creees} fiche${creees > 1 ? 's' : ''} créée${creees > 1 ? 's' : ''}, ${versions} mise${versions > 1 ? 's' : ''} à jour, ${termes} termes`);
  etat.ficheCache = {};
  await charger();
  const garde = ($('#journal-paquet') || {}).innerHTML || '';
  dessinerFond();
  if ($('#journal-paquet')) $('#journal-paquet').innerHTML = garde;
}
async function chargerFiche(slug) {
  const [f] = await verifier(base.from('atlas_fiches').select('*').eq('slug', slug), 'Lecture de la fiche');
  if (!f) { etat.ficheCache[slug] = { absente: true }; return; }
  const [sources, versions] = await Promise.all([
    verifier(base.from('atlas_fiche_sources').select('*').eq('fiche_id', f.id).order('numero'), 'Lecture des sources'),
    verifier(base.from('atlas_fiches_versions').select('id,version,motif,auteur,cree_le').eq('fiche_id', f.id).order('version', { ascending: false }), 'Lecture des versions'),
  ]);
  etat.ficheCache[slug] = { fiche: f, sources, versions };
}
function vueFiche() {
  const slug = decodeURIComponent(etat.fond.slice(7));
  etat.ficheCache = etat.ficheCache || {};
  const c = etat.ficheCache[slug];
  if (!c) {
    tenter(async () => { await chargerFiche(slug); if (etat.fond === `#fiche/${slug}` || decodeURIComponent(etat.fond.slice(7)) === slug) dessinerFond(); });
    return '<p class="doux" style="padding:40px 0">Chargement de la fiche…</p>';
  }
  if (c.absente) return `${enteteK('Fiche introuvable')}<p><a href="#encyclopedie">Retour à l'encyclopédie</a></p>`;
  const { fiche: f, sources, versions } = c;
  const dates = sources.map((x) => x.date_source).filter(Boolean).sort();
  const anciennes = new Map(sources.filter((x) => estAncienne(x.date_source)).map((x) => [String(x.numero), moisAn(x.date_source)]));
  const lies = (f.sujets || []).map((id) => etat.demandes.find((d) => d.id === id)).filter(Boolean);
  const decs = (etat.decisions || []).filter((x) => x.statut === 'active' && lies.some((d) => x.sujet_id === d.id));
  if (etat.ficheEdition === slug) {
    return `${enteteK(`Modifier : ${f.titre}`)}
      <form class="carte bloc edition-fiche" data-form="fiche" data-slug="${n(slug)}">
        <div class="k-deux"><label>Titre<input type="text" name="titre" value="${n(f.titre)}" required></label>
        <label>Domaine<input type="text" name="domaine" value="${n(f.domaine)}" required></label></div>
        <label>Chapeau<textarea name="chapeau" rows="2">${n(f.chapeau || '')}</textarea></label>
        <label>Contenu<textarea name="contenu" rows="26" class="code">${n(f.contenu)}</textarea><small class="doux">Titres avec ##, listes avec -, renvois aux sources avec [^1], liens vers une fiche avec [[nom-de-fiche]].</small></label>
        <label>Motif de la modification<input type="text" name="motif" placeholder="Ce qui change et pourquoi" autocomplete="off"></label>
        <div class="boutons"><button class="bouton" type="submit">Enregistrer la version ${f.version + 1}</button><button class="bouton second" type="button" data-action="fiche-annuler">Annuler</button></div>
      </form>`;
  }
  const sommaire = String(f.contenu || '').split('\n').map((l) => l.match(/^##\s+(.*)$/)).filter(Boolean).map((m) => ({ titre: m[1].replace(/\*\*|`/g, ''), ancre: `s-${m[1].toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}` }));
  const resume = (etat.fiches || []).find((x) => x.id === f.id) || f;
  const bougees = demandesBougees({ ...resume, maj_le: f.maj_le });
  const voisines = trierK((etat.fiches || []).filter((x) => x.domaine === f.domaine), (x) => x.titre, (x) => x.maj_le);
  const rangIci = voisines.findIndex((x) => x.slug === f.slug);
  const avant = rangIci > 0 ? voisines[rangIci - 1] : null;
  const apres = rangIci >= 0 && rangIci < voisines.length - 1 ? voisines[rangIci + 1] : null;
  const citeePar = (etat.fiches || []).filter((x) => x.slug !== f.slug && String(x.contenu || '').includes(`[[${f.slug}`));
  const etats = Object.entries(ETATS_FICHE).map(([k, v]) => `<label class="${f.etat === k ? 'ici' : ''}"><input type="radio" name="etat-fiche" value="${k}" data-fiche-etat="${n(slug)}" ${f.etat === k ? 'checked' : ''}>${v}</label>`).join('');
  const ligneSource = (x) => `<div class="source ${n(x.etat)}" id="src-${x.numero}"><b>${x.numero}</b><div><span class="nature">${n(NATURES_SOURCE[x.nature] || x.nature)}</span> ${x.nature === 'ticket' && x.ref ? lienJira(x.ref, n(x.ref)) : x.nature === 'document' && x.ref && (etat.documents || []).some((d) => d.id === x.ref) ? `<a href="#document/${n(x.ref)}">${n(x.libelle || 'Document')}</a>` : n(x.libelle || x.ref || '')}${x.date_source ? ` <small class="${estAncienne(x.date_source) ? 'k-anciennes' : 'doux'}">${n(estAncienne(x.date_source) ? moisAn(x.date_source) : jourCourt(x.date_source))}</small>` : ' <small class="doux">sans date</small>'}${x.etat !== 'confirmee' ? ` <span class="etat-source">${n(ETATS_SOURCE[x.etat])}</span>` : ''}${x.nature === 'ticket' && x.libelle ? `<p>${n(x.libelle)}</p>` : ''}${x.extrait ? `<p class="doux">${n(x.extrait)}</p>` : ''}${x.commentaire ? `<p class="commentaire-source">${n(x.commentaire)}</p>` : ''}</div></div>`;
  return `<header class="k-fiche-tete">
      <nav class="k-fil"><a href="#encyclopedie">Encyclopédie</a><span>/</span><a href="#encyclopedie" data-action="k-domaine" data-domaine="${n(f.domaine)}">${n(f.domaine)}</a></nav>
      <div class="k-fiche-ligne"><div><h1>${n(f.titre)}</h1>${f.chapeau ? `<p class="k-chapeau">${n(f.chapeau)}</p>` : ''}
        <div class="k-meta"><span class="k-classement">${choixPerimetre('atlas_fiches', f.id, (etat.fiches.find((x) => x.id === f.id) || f).perimetre)}<input type="text" class="k-input-domaine" list="liste-domaines-fiche" value="${n(f.domaine)}" data-k-classer="atlas_fiches" data-id="${f.id}" data-champ="domaine" aria-label="Domaine"><datalist id="liste-domaines-fiche">${[...new Set((etat.fiches || []).map((x) => x.domaine))].map((d) => `<option value="${n(d)}">`).join('')}</datalist></span><details class="k-menu k-menu-filiales"><summary>${etiquettesFiliales(resume.filiales)}</summary><div class="k-menu-corps"><p class="doux petit">Pour quelles filiales cette fiche est-elle vraie ?</p>${FILIALES_K.map((x) => `<label class="k-case"><input type="checkbox" data-k-filiale="${f.id}" value="${x}" ${(resume.filiales || []).includes(x) ? 'checked' : ''}>${x}</label>`).join('')}</div></details><span class="k-age-fiche">${dates.length ? `Dernière information : <b>${moisAn(dates[dates.length - 1])}</b>` : 'Sources non datées'}</span>${anciennes.size ? `<span class="k-anciennes">${anciennes.size} source${anciennes.size > 1 ? 's' : ''} de plus de deux ans</span>` : ''}<span>Version ${f.version}</span><span>mise à jour ${n(ilYA(f.maj_le))}</span>${f.verifiee_le ? `<span>vérifiée le ${n(jourCourt(f.verifiee_le))}</span>` : ''}<span>${sources.length} source${sources.length > 1 ? 's' : ''}</span></div></div>
        <div class="k-fiche-actions">${f.etat === 'a_verifier' ? `<div class="k-segments etat-a_verifier"><label class="ici">Contradiction à trancher</label><button type="button" class="bouton second petit" data-action="fiche-tranchee" data-slug="${n(slug)}">Tranchée</button></div>` : ''}<button class="bouton second" data-action="fiche-modifier" data-slug="${n(slug)}">Modifier</button></div></div>
    </header>
    ${bougees.length ? `<p class="k-avis">${bougees.map((d) => puceNumevo(d, true)).join(' ')} a bougé depuis la dernière mise à jour de cette fiche. Je la reprends à la prochaine routine.</p>` : ''}
    <div class="k-fiche ${sommaire.length > 1 ? 'avec-sommaire' : ''}">
      ${sommaire.length > 1 ? `<nav class="k-sommaire" aria-label="Sommaire"><h3>Sommaire</h3>${sommaire.map((s) => `<a href="#" data-ancre="${s.ancre}">${n(s.titre)}</a>`).join('')}</nav>` : ''}
      <div class="k-lecture"><article class="contenu-fiche">${rendreMarkdown(f.contenu, { anciennes }) || '<p class="doux">Fiche vide. Clique sur Modifier pour la rédiger.</p>'}</article>
        ${avant || apres ? `<nav class="k-suite" aria-label="Fiches voisines">${avant ? `<a href="#fiche/${n(avant.slug)}"><small>Précédente dans ${n(f.domaine)}</small>${n(avant.titre)}</a>` : '<span></span>'}${apres ? `<a class="apres" href="#fiche/${n(apres.slug)}"><small>Suivante dans ${n(f.domaine)}</small>${n(apres.titre)}</a>` : ''}</nav>` : ''}</div>
      <aside class="k-cote">
        <section><h3>Sources <small>${sources.length}</small></h3>${sources.map(ligneSource).join('') || '<p class="doux petit">Aucune source.</p>'}</section>
        ${lies.length ? `<section><h3>Demandes liées <small>${lies.length}</small></h3>${lies.map((d) => `<a class="k-demande" href="#demande/${n(d.cle)}">${puceNumevo(d)}<span><b>${n(d.titre)}</b><small>${pastilleEtape(d.etape, d.attente)}${d.numevo && d.numevo.main_chez ? ` main chez ${n(d.numevo.main_chez)}` : ''}</small></span></a>`).join('')}</section>` : ''}
        ${citeePar.length ? `<section><h3>Citée par</h3>${citeePar.map((x) => `<a class="k-lien-fiche" href="#fiche/${n(x.slug)}">${n(x.titre)}<small>${n(x.domaine)}</small></a>`).join('')}</section>` : ''}
        ${decs.length ? `<section><h3>Décisions liées</h3><div class="pile-decisions">${decs.map((x) => carteDecision(x, { avecSujet: false })).join('')}</div></section>` : ''}
        ${voisines.length > 1 ? `<details class="k-replie"><summary>Dans le même domaine <small>${voisines.length - 1}</small></summary>${voisines.filter((x) => x.slug !== f.slug).map((x) => `<a class="k-lien-fiche" href="#fiche/${n(x.slug)}">${n(x.titre)}</a>`).join('')}</details>` : ''}
        ${versions.length ? `<details class="k-replie"><summary>Historique <small>${versions.length}</small></summary>${versions.map((v) => `<div class="version"><b>v${v.version}</b> ${n(ilYA(v.cree_le))}${v.motif ? ` <span class="doux">${n(v.motif)}</span>` : ''}</div>`).join('')}</details>` : ''}
      </aside>
    </div>`;
}
function vueGlossaire() {
  const termes = (etat.glossaire || []).slice().sort((a, b) => a.terme.localeCompare(b.terme, 'fr'));
  const lettre = (t) => { const l = t.terme.normalize('NFD').replace(/[̀-ͯ]/g, '').charAt(0).toUpperCase(); return /[A-Z]/.test(l) ? l : '#'; };
  const lettres = [...new Set(termes.map(lettre))];
  const titres = new Map((etat.fiches || []).map((f) => [f.slug, f.titre]));
  const ajout = `<form class="k-form" data-form="terme"><label>Terme ou sigle<input type="text" name="terme" required autocomplete="off"></label><label>Définition<textarea name="definition" rows="3" required></textarea></label><button class="bouton" type="submit">Ajouter</button></form>`;
  return `${enteteK('Glossaire', [`<b>${termes.length}</b> termes`], { recherche: { id: 'filtre-glossaire', texte: 'Filtrer le glossaire' }, actions: menuK('Ajouter un terme', ajout, { principal: true }) })}
    <nav class="k-alphabet" aria-label="Lettres">${lettres.map((l) => `<a href="#" data-ancre="lettre-${l}">${l}</a>`).join('')}</nav>
    <div class="k-colonne glossaire">
      ${lettres.map((l) => `<section class="k-groupe k-lettre" id="lettre-${l}"><h2 class="k-grande-lettre">${l}</h2><dl class="k-termes">${termes.filter((t) => lettre(t) === l).map((t) => `<div class="terme" data-texte="${n(`${t.terme} ${(t.synonymes || []).join(' ')} ${t.definition} ${t.domaine || ''}`.toLowerCase())}"><dt>${n(t.terme)}${(t.synonymes || []).length ? `<small>${n(t.synonymes.join(', '))}</small>` : ''}</dt><dd>${n(t.definition)}<span class="k-terme-meta">${t.domaine ? `<span>${n(t.domaine)}</span>` : ''}${t.fiche_slug ? `<a href="#fiche/${n(t.fiche_slug)}">${n(titres.get(t.fiche_slug) || 'Fiche')}</a>` : ''}</span></dd></div>`).join('')}</dl></section>`).join('') || '<p class="vide">Aucun terme.</p>'}
      <p class="vide k-aucun" hidden>Aucun terme ne correspond.</p>
    </div>`;
}

// ---------- Bibliothèque de documents ----------

const EXTRACTIONS = { ok: 'Texte copié', partielle: 'Texte copié, sans les images', description_a_faire: 'Description à faire', echec: 'Illisible' };
function tailleLisible(o) { if (!o) return ''; if (o < 1024 * 1024) return `${Math.max(1, Math.round(o / 1024))} Ko`; return `${(o / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`; }
function formatDoc(doc) {
  if (doc.lien && !doc.chemin) return 'lien';
  const ext = (String(doc.nom).match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (/^pptx?$/.test(ext)) return 'ppt';
  if (/^docx?$/.test(ext)) return 'doc';
  if (/^xls[xm]?$|^csv$/.test(ext)) return 'xls';
  if (/^(png|jpe?g|gif|webp|svg)$/.test(ext)) return 'img';
  return ext || 'doc';
}
function nomSansExtension(nom) { return String(nom).replace(/\.[a-z0-9]{2,4}$/i, ''); }
function ligneDocument(doc) {
  const lies = (doc.sujets || []).map((id) => etat.demandes.find((d) => d.id === id)).filter(Boolean);
  return `<div class="document ${doc.statut === 'remplace' ? 'remplace' : ''}"><div class="doc-nom"><b>${n(doc.nom)}</b><div class="meta">${[doc.type_doc, doc.filiale, doc.domaine, doc.date_doc ? jourCourt(doc.date_doc) : '', tailleLisible(doc.taille)].filter(Boolean).map((x) => `<span>${n(x)}</span>`).join('')}${!doc.classe ? '<span class="a-classer">À classer</span>' : ''}<span class="extraction ${n(doc.extraction)}">${n(EXTRACTIONS[doc.extraction] || doc.extraction)}</span>${doc.statut === 'remplace' ? '<span>Remplacé</span>' : ''}</div>${doc.resume ? `<p class="doux">${n(doc.resume)}</p>` : ''}${lies.length ? `<div class="sujets-lies">${lies.map((d) => puceNumevo(d, true)).join('')}</div>` : ''}</div>
    <div class="doc-actions">${doc.chemin ? `<button class="bouton second petit" data-action="doc-ouvrir" data-doc="${doc.id}">Ouvrir</button>` : ''}${doc.lien ? `<a class="bouton second petit" href="${n(doc.lien)}" target="_blank" rel="noopener">Ouvrir le lien</a>` : ''}<a class="bouton second petit" href="#document/${doc.id}">Texte</a></div></div>`;
}
function ligneDocK(doc) {
  const f = formatDoc(doc);
  return `<div class="k-ligne k-doc ${classePer(doc)} ${doc.statut === 'remplace' ? 'remplace' : ''}" data-texte="${n(`${doc.nom} ${doc.resume || ''} ${doc.type_doc || ''} ${doc.domaine || ''}`.toLowerCase())}">
    <span class="k-format f-${f}">${f === 'lien' ? 'Lien' : f.toUpperCase()}</span>
    <a class="k-doc-nom" href="#document/${doc.id}"><span class="k-nom">${n(nomSansExtension(doc.nom))}</span><span class="k-resume">${n(doc.resume || doc.description || '')}</span></a>
    <span class="k-col">${n(doc.type_doc || '')}</span><span class="k-col">${n(doc.filiale || '')}</span><span class="k-col k-date">${doc.date_doc ? n(jourCourt(doc.date_doc)) : ''}</span>
    <span class="k-doc-etat">${!doc.classe ? '<i class="k-pastille">À classer</i>' : ''}${doc.extraction === 'description_a_faire' && !doc.description ? '<i class="k-pastille">À décrire</i>' : doc.extraction === 'partielle' ? '<i class="k-pastille douce" title="Une partie du contenu (images) n\'a pas pu être lue">Partiel</i>' : ''}${doc.statut === 'remplace' ? '<i class="k-pastille douce">Remplacé</i>' : ''}</span>
    <span class="k-doc-actions">${doc.chemin ? `<button class="bouton second petit" data-action="doc-ouvrir" data-doc="${doc.id}">Ouvrir</button>` : ''}${doc.lien ? `<a class="bouton second petit" href="${n(doc.lien)}" target="_blank" rel="noopener">Ouvrir</a>` : ''}</span></div>`;
}
function vueDocuments() {
  const complets = etat.documents || [];
  const tous = trierK(complets.filter(dansPerimetre), (d) => d.nom, (d) => d.date_doc || d.cree_le);
  const actifs = tous.filter((d) => d.statut === 'actif');
  const fac = etat.facettesDocs || {};
  const statuts = { tous: ['Tous', (d) => d.statut === 'actif'], classer: ['À classer', (d) => d.statut === 'actif' && !d.classe], decrire: ['À décrire', (d) => d.statut === 'actif' && d.extraction === 'description_a_faire' && !d.description], remplaces: ['Remplacés', (d) => d.statut === 'remplace'] };
  const statut = statuts[fac.statut] ? fac.statut : 'tous';
  const pool = tous.filter(statuts[statut][1]);
  const liste = pool.filter((d) => (!fac.type || d.type_doc === fac.type) && (!fac.domaine || d.domaine === fac.domaine) && (!fac.filiale || d.filiale === fac.filiale));
  const facette = (cle, titre) => {
    const valeurs = [...new Set(pool.map((d) => d[cle === 'type' ? 'type_doc' : cle]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
    if (!valeurs.length) return '';
    return `<h3>${titre}</h3>${valeurs.map((v) => entreeRail(n(v), pool.filter((d) => d[cle === 'type' ? 'type_doc' : cle] === v).length, fac[cle] === v, `data-action="docs-facette" data-cle="${cle}" data-valeur="${n(v)}"`)).join('')}`;
  };
  const resultats = etat.resultatsDocs;
  const lien = `<form class="k-form" data-form="doc-lien"><label>Nom<input type="text" name="nom" placeholder="Tableau Miro Tarifs" required autocomplete="off"></label><label>Adresse<input type="url" name="lien" required autocomplete="off"></label><button class="bouton" type="submit">Ajouter le lien</button></form>`;
  const filtresActifs = ['type', 'domaine', 'filiale'].filter((k) => fac[k]);
  return `${enteteK('Documents', [`<b>${actifs.length}</b> documents`, actifs.filter((d) => !d.classe).length ? `${actifs.filter((d) => !d.classe).length} à classer` : ''], { actions: `${menuK('Ajouter un lien', lien)}<label class="bouton k-fichier"><input type="file" id="fichiers-docs" multiple accept=".pdf,.docx,.pptx,.xlsx,.xlsm,.txt,.md,.csv,.png,.jpg,.jpeg,.gif,.webp,.svg">Déposer des fichiers</label>` })}
    <div id="journal-docs" class="journal-docs k-journal" aria-live="polite"></div>
    ${barrePerimetre(complets.filter((d) => d.statut === 'actif'))}
    <div class="k-cadre">
      <nav class="k-rail" aria-label="Filtres">
        ${Object.entries(statuts).map(([k, [lib, f]]) => { const c = tous.filter(f).length; return k === 'tous' || c ? entreeRail(lib, c, statut === k, `data-action="docs-facette" data-cle="statut" data-valeur="${k}"`) : ''; }).join('')}
        ${facette('type', 'Type')}${facette('domaine', 'Domaine')}${facette('filiale', 'Filiale')}
      </nav>
      <div class="k-principal">
        <form class="k-recherche-docs" data-form="doc-recherche"><label class="k-cherche large">${icone('loupe')}<input type="search" name="q" id="filtre-docs" placeholder="Filtrer par nom, ou Entrée pour chercher dans le texte des documents" aria-label="Chercher dans les documents" value="${n(etat.texteRechercheDocs || '')}" autocomplete="off"></label></form>
        ${resultats ? `<section class="k-resultats"><div class="k-resultats-tete"><h2 class="k-groupe-titre">Passages trouvés pour « ${n(etat.texteRechercheDocs)} » <small>${resultats.length}</small></h2><button class="lien-bouton" data-action="docs-effacer">Effacer</button></div>${resultats.length ? resultats.map((r) => `<a class="resultat-doc" href="#document/${r.document_id}"><b>${n(nomSansExtension(r.nom))}</b><small class="doux">${n(r.repere || '')}</small><p>${n(r.extrait).replace(/«/g, '<mark>').replace(/»/g, '</mark>')}</p></a>`).join('') : '<p class="doux">Aucun passage ne correspond.</p>'}</section>` : ''}
        ${filtresActifs.length ? `<div class="k-puces">${filtresActifs.map((k) => `<button class="k-puce" data-action="docs-facette" data-cle="${k}" data-valeur="${n(fac[k])}">${n(fac[k])} <span aria-hidden="true">×</span></button>`).join('')}</div>` : ''}
        <div class="k-tableau-docs"><div class="k-entetes"><span></span><span>Nom</span><span>Type</span><span>Filiale</span><span>Date</span><span></span><span></span></div>
        <div class="k-liste">${liste.map(ligneDocK).join('') || '<p class="doux" style="padding:14px">Aucun document.</p>'}</div></div>
        <p class="vide k-aucun" hidden>Aucun document ne correspond. Appuie sur Entrée pour chercher dans leur texte.</p>
      </div>
    </div>
    <div class="k-depot-voile" aria-hidden="true"><div>Dépose les fichiers pour les ajouter à la bibliothèque</div></div>`;
}
async function panneauDocument(id) {
  const doc = (etat.documents || []).find((d) => d.id === id);
  if (!doc) { ouvrirPanneau('<p class="doux">Ce document n\'existe plus.</p><button class="bouton second" data-action="fermer">Fermer</button>'); return; }
  let passages = [];
  try { passages = await verifier(base.from('atlas_doc_passages').select('ordre,repere,texte').eq('document_id', id).order('ordre'), 'Lecture du texte'); } catch (e) { bulle(e.message, true); }
  if (location.hash !== `#document/${id}`) return;
  const liesDoc = (doc.sujets || []).map((x) => etat.demandes.find((d) => d.id === x)).filter(Boolean);
  const f = formatDoc(doc);
  const infos = [['Type', doc.type_doc], ['Domaine', doc.domaine], ['Filiale', doc.filiale], ['Date', doc.date_doc ? jourCourt(doc.date_doc) : ''], ['Taille', tailleLisible(doc.taille)], ['Texte', EXTRACTIONS[doc.extraction] || doc.extraction]].filter(([, v]) => v);
  ouvrirPanneau(`<div class="panneau-tete"><div class="gros k-doc-tete"><span class="k-format f-${f}">${f === 'lien' ? 'Lien' : f.toUpperCase()}</span><div><h2>${n(nomSansExtension(doc.nom))}</h2>${doc.resume ? `<p class="doux">${n(doc.resume)}</p>` : ''}</div></div><div class="boutons">${doc.chemin ? `<button class="bouton" data-action="doc-ouvrir" data-doc="${doc.id}">Ouvrir le fichier</button>` : ''}${doc.lien ? `<a class="bouton" href="${n(doc.lien)}" target="_blank" rel="noopener">Ouvrir le lien</a>` : ''}<button class="bouton second" data-action="fermer">Fermer</button></div></div>
    <dl class="k-infos"><div><dt>Périmètre</dt><dd>${choixPerimetre('atlas_documents', doc.id, doc.perimetre)}</dd></div><div><dt>Domaine</dt><dd><input type="text" class="k-input-domaine" list="liste-domaines-doc" value="${n(doc.domaine || '')}" data-k-classer="atlas_documents" data-id="${doc.id}" data-champ="domaine" aria-label="Domaine"><datalist id="liste-domaines-doc">${[...new Set([...(etat.documents || []).map((x) => x.domaine), ...(etat.fiches || []).map((x) => x.domaine)].filter(Boolean))].map((d) => `<option value="${n(d)}">`).join('')}</datalist></dd></div>${infos.filter(([k]) => k !== 'Domaine').map(([k, v]) => `<div><dt>${k}</dt><dd>${n(v)}</dd></div>`).join('')}${!doc.classe ? '<div><dt>Classement</dt><dd><i class="k-pastille">À classer</i></dd></div>' : ''}${doc.statut === 'remplace' ? '<div><dt>Statut</dt><dd>Remplacé par une version plus récente</dd></div>' : ''}</dl>
    ${liesDoc.length ? `<div class="section"><h3>Demandes liées</h3><div class="sujets-lies">${liesDoc.map((d) => puceNumevo(d, true)).join('')}</div></div>` : ''}
    ${doc.description ? `<div class="section"><h3>Description</h3><div class="carte contenu-fiche">${rendreMarkdown(doc.description)}</div></div>` : (doc.extraction === 'description_a_faire' ? '<div class="section"><p class="marque gel">Ce document n\'a pas de texte lisible. Montre-le à Claude dans une conversation pour qu\'il en écrive la description.</p></div>' : '')}
    <div class="section"><h3>Texte extrait <small>${passages.length} passage${passages.length > 1 ? 's' : ''}</small></h3>${passages.map((x) => `<div class="passage"><small class="doux">${n(x.repere || '')}</small><pre>${n(x.texte)}</pre></div>`).join('') || '<p class="doux">Aucun texte.</p>'}</div>`);
}
function journalDocs(texte) {
  const zone = $('#journal-docs');
  if (zone) zone.insertAdjacentHTML('beforeend', `<div>${n(texte)}</div>`);
}
/** Un fichier en échec n'arrête pas les suivants : la liste des échecs reste affichée à la fin. */
async function deposerFichiers(fichiers) {
  const echecs = [];
  for (const fichier of fichiers) {
    try {
      journalDocs(`${fichier.name} : copie du texte…`);
      const empreinte = await empreinteFichier(fichier);
      if ((etat.documents || []).some((d) => d.empreinte === empreinte)) { journalDocs(`${fichier.name} : déjà dans la bibliothèque, ignoré.`); continue; }
      const { passages, extraction } = await extraireDocument(fichier);
      const nomSur = fichier.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '_');
      const chemin = `${empreinte.slice(0, 2)}/${empreinte}/${nomSur}`;
      const envoi = await base.storage.from('atlas-docs').upload(chemin, fichier, { contentType: fichier.type || 'application/octet-stream', upsert: false });
      if (envoi.error && !/exists/i.test(envoi.error.message)) { throw new Error(envoi.error.message); }
      const [doc] = await verifier(base.from('atlas_documents').insert({ nom: fichier.name, empreinte, taille: fichier.size, mime: fichier.type || null, chemin, extraction, classe: false, statut: 'actif', sujets: [] }).select(), 'Enregistrement du document');
      // Même nom, contenu différent : c'est une nouvelle version, l'ancienne est marquée remplacée sans être supprimée
      const anciennes = (etat.documents || []).filter((d) => d.statut === 'actif' && d.nom.toLowerCase() === fichier.name.toLowerCase());
      for (const a of anciennes) { await verifier(base.from('atlas_documents').update({ statut: 'remplace', remplace_par: doc.id }).eq('id', a.id), 'Remplacement'); Object.assign(a, { statut: 'remplace', remplace_par: doc.id }); }
      const lignes = passages.map((x, i) => ({ document_id: doc.id, ordre: i + 1, repere: x.repere, texte: x.texte }));
      for (let i = 0; i < lignes.length; i += 100) await verifier(base.from('atlas_doc_passages').insert(lignes.slice(i, i + 100)), 'Enregistrement du texte');
      etat.documents.push(doc);
      journalDocs(`${fichier.name} : ${EXTRACTIONS[extraction].toLowerCase()}, ${passages.length} passage${passages.length > 1 ? 's' : ''}${anciennes.length ? ', remplace la version précédente' : ''}.`);
    } catch (e) {
      const illisible = e && (e.name === 'NotReadableError' || e.name === 'NotFoundError');
      echecs.push(fichier.name);
      journalDocs(`${fichier.name} : non déposé. ${illisible ? 'Le navigateur ne peut pas ouvrir le fichier. Ferme-le dans Word ou PowerPoint, vérifie qu\'il est bien téléchargé sur ton poste, puis redépose-le.' : (e && e.message) || 'Erreur inconnue.'}`);
    }
  }
  if (echecs.length) {
    journalDocs(`À redéposer (${echecs.length}) : ${echecs.join(', ')}.`);
    bulle(`${echecs.length} fichier${echecs.length > 1 ? 's' : ''} non déposé${echecs.length > 1 ? 's' : ''}, détail en haut de la page`, true);
  }
  const zone = $('#journal-docs');
  const garde = zone ? zone.innerHTML : '';
  dessinerFond();
  if ($('#journal-docs')) $('#journal-docs').innerHTML = garde;
}

// ---------- Cas d'usage et carnet d'immersion ----------

function filialesCas() {
  let l = etat.reglages.filiales_cas;
  if (typeof l === 'string') { try { l = JSON.parse(l); } catch (e) { l = l.split(','); } }
  return (Array.isArray(l) && l.length ? l : ['Sider', 'Bricodeal', 'MPS']).map((x) => String(x).trim()).filter(Boolean);
}
const normaliser = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function cleCas(c) { return c.code ? c.code.trim() : `x:${normaliser(`${c.macro_process || ''} ${c.process || ''} ${c.libelle} ${c.lead || ''}`).replace(/ /g, '-')}`; }
function descriptionFiliale(cas, filiale) { return (etat.casFiliales || []).find((x) => x.cas_id === cas.id && x.filiale === filiale); }
function libelleCas(c) { return `${c.code ? `${c.code} ` : ''}${c.libelle}`; }
function vueCas() {
  const filiales = filialesCas();
  const tousActifs = (etat.cas || []).filter((c) => c.statut === 'actif');
  const actifs = tousActifs.filter(dansPerimetre);
  const macros = [...new Set(actifs.map((c) => c.macro_process || 'Sans macro process'))].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
  const choix = etat.filtreMacro && macros.includes(etat.filtreMacro) ? etat.filtreMacro : null;
  const obsPar = new Map();
  for (const o of etat.observations || []) if (o.cas_id) obsPar.set(o.cas_id, (obsPar.get(o.cas_id) || 0) + 1);
  const estDecrit = (c) => filiales.some((f) => { const d = descriptionFiliale(c, f); return d && d.pratique; });
  const decrits = actifs.filter(estDecrit).length;
  const version = (etat.versionsRegistre || [])[0];
  const libMacro = (mp) => (actifs.find((c) => (c.macro_process || 'Sans macro process') === mp && c.macro_libelle) || {}).macro_libelle || '';
  const groupe = (mp) => {
    const cas = actifs.filter((c) => (c.macro_process || 'Sans macro process') === mp);
    const procs = [...new Set(cas.map((c) => c.process || 'Process non défini'))].sort((a, b) => (a === 'Process non défini') - (b === 'Process non défini') || a.localeCompare(b, 'fr', { numeric: true }));
    return `<section class="k-groupe macro"><h2 class="k-groupe-titre"><span class="k-mp">${n(mp)}</span> ${n(libMacro(mp))} <small>${cas.length}</small></h2><div class="k-liste">${procs.map((pr) => `<div class="k-process"><h3 class="process">${n(pr)}</h3>${cas.filter((c) => (c.process || 'Process non défini') === pr).sort((a, b) => String(a.code || '~').localeCompare(String(b.code || '~'), 'fr', { numeric: true })).map((c) => `<a class="k-ligne ligne-cas ${classePer(c)}" href="#cas/${c.id}" data-texte="${n(normaliser(`${c.code || ''} ${c.libelle} ${c.lead || ''} ${pr}`))}"><span class="code">${n(c.code || '')}</span><span class="k-nom">${n(c.libelle)}</span><span class="k-col">${n(c.lead || '')}</span><span class="couverture">${estDecrit(c) ? filiales.map((f) => { const d = descriptionFiliale(c, f); return `<i class="${d && d.pratique ? (d.fiabilite === 'constate' ? 'plein' : 'demi') : ''}" title="${n(f)}">${n(f.slice(0, 1))}</i>`; }).join('') : ''}</span><span class="obs">${obsPar.get(c.id) ? `${obsPar.get(c.id)} obs.` : ''}</span></a>`).join('')}</div>`).join('')}</div></section>`;
  };
  const registre = `<p class="doux petit">Fichier Excel du registre. Les nouveaux cas sont ajoutés, les modifiés gardent leur historique, les disparus sont marqués retirés.</p><label class="bouton second k-fichier"><input type="file" id="fichier-registre" accept=".xlsx,.xlsm">Choisir le fichier Excel</label>`;
  return `${enteteK('Cas d\'usage', [`<b>${actifs.length}</b> cas d'usage`, `${decrits} décrit${decrits > 1 ? 's' : ''} pour une filiale au moins`, version ? `registre « ${n(version.libelle)} »` : ''], { recherche: { id: 'filtre-cas', texte: 'Filtrer les cas d\'usage' }, actions: menuK('Nouvelle version du registre', registre, { id: 'menu-registre' }) })}
    <div id="apercu-registre">${etat.apercuRegistre ? apercuRegistre() : ''}</div>
    ${tousActifs.length ? barrePerimetre(tousActifs, { tri: false }) : ''}
    ${actifs.length ? `<div class="k-cadre">
      <nav class="k-rail" aria-label="Macro-processus">
        ${entreeRail('Tous', actifs.length, !choix, 'data-action="cas-macro" data-macro="Tous"')}
        <h3>Macro-processus</h3>
        ${macros.map((m) => entreeRail(`<b class="k-mp">${n(m)}</b> <span class="k-rail-lib">${n(libMacro(m))}</span>`, actifs.filter((c) => (c.macro_process || 'Sans macro process') === m).length, m === choix, `data-action="cas-macro" data-macro="${n(m)}" title="${n(`${m} ${libMacro(m)}`)}"`)).join('')}
        ${decrits ? `<p class="k-legende">${filiales.map((f) => `<b>${n(f.slice(0, 1))}</b> ${n(f)}`).join('<br>')}<br><i class="k-plein"></i> constaté, <i class="k-demi"></i> à confirmer</p>` : `<p class="k-legende">Ouvre un cas pour décrire comment chaque filiale le pratique.</p>`}
      </nav>
      <div class="k-principal">${(choix ? [choix] : macros).map(groupe).join('')}<p class="vide k-aucun" hidden>Aucun cas d'usage ne correspond.</p></div>
    </div>` : `<p class="vide">${tousActifs.length ? 'Aucun cas d\'usage dans ce périmètre.' : 'Le registre n\'est pas encore importé. Utilise « Nouvelle version du registre ».'}</p>`}`;
}
/** Lit les lignes du registre dans un classeur : repère la ligne d'en-tête et les colonnes par leur nom. */
function lireRegistre(feuilles) {
  const lignes = [];
  const entetesVus = [];
  for (const f of feuilles) {
    const iTete = f.lignes.slice(0, 15).findIndex((l) => l.some((c) => /cas\s*d.?\s*usage|use\s*cases?/i.test(c)));
    if (iTete < 0) continue;
    const tete = f.lignes[iTete].map((c) => normaliser(c));
    entetesVus.push(`${f.nom} : ${f.lignes[iTete].filter(Boolean).join(', ')}`);
    const col = (test) => tete.findIndex(test);
    const cCode = col((h) => h === 'id uc' || h === 'code' || h === 'id');
    const cLib = col((h) => /cas d ?usage|use cases?/.test(h));
    const cIdMacro = col((h) => h === 'id mp');
    const cMacro = col((h) => /^macro process/.test(h));
    const cIdProc = col((h) => /^id process/.test(h));
    const cProc = col((h) => h === 'processus' || h === 'process');
    const cLead = col((h) => /lead/.test(h));
    const cResp = col((h) => /^responsable/.test(h));
    const cPrio = col((h) => /^priorite/.test(h));
    const cStatut = col((h) => /^statut/.test(h));
    const cComm = col((h) => /^commentaire/.test(h));
    const cEq = col((h) => h === 'id eq');
    const v = (l, c) => (c >= 0 ? String(l[c] || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim() : '');
    let macroCourant = '';
    for (const l of f.lignes.slice(iTete + 1)) {
      const lib = v(l, cLib);
      if (!lib) continue;
      const code = v(l, cCode);
      let macroTexte = [v(l, cIdMacro), v(l, cMacro)].filter(Boolean).join(' ');
      if (macroTexte) macroCourant = macroTexte; else macroTexte = macroCourant;
      const mp = (macroTexte.match(/MP\s*\d+/i) || f.nom.match(/MP\s*\d+/i) || (code.match(/^(\d+)\./) ? [`MP${code.match(/^(\d+)\./)[1]}`] : null) || [''])[0].replace(/\s+/g, '').toUpperCase();
      const proc = [v(l, cIdProc), v(l, cProc)].filter(Boolean).join(' ');
      const attributs = Object.fromEntries([['responsable', v(l, cResp)], ['priorite', v(l, cPrio)], ['statut', v(l, cStatut)], ['commentaire', v(l, cComm)], ['id_eq', v(l, cEq)]].filter(([, x]) => x));
      lignes.push({ code: code || null, libelle: lib, macro_process: mp || null, macro_libelle: macroTexte.replace(/MP\s*\d+\s*[-:.]?\s*/i, '').trim() || null, process: proc || null, lead: v(l, cLead) || null, attributs });
    }
  }
  return { lignes, entetesVus };
}
function comparerRegistre(lignes) {
  const existants = etat.cas || [];
  const parCle = new Map(existants.map((c) => [c.cle, c]));
  const vus = new Set();
  const ajouts = []; const modifs = []; const memes = [];
  for (const l of lignes) {
    let cle = cleCas(l);
    if (vus.has(cle)) continue;
    let ancien = parCle.get(cle);
    if (!ancien && !l.code) ancien = existants.find((c) => !c.code && c.macro_process === l.macro_process && normaliser(c.libelle) === normaliser(l.libelle));
    if (ancien) cle = ancien.cle;
    vus.add(cle);
    if (!ancien) { ajouts.push({ ...l, cle }); continue; }
    const champs = ['libelle', 'process', 'lead', 'macro_process', 'macro_libelle'].filter((k) => (l[k] || null) !== (ancien[k] || null));
    if (JSON.stringify(l.attributs || {}) !== JSON.stringify(ancien.attributs || {})) champs.push('attributs');
    if (champs.length || ancien.statut !== 'actif') modifs.push({ ancien, nouveau: { ...l, cle }, champs }); else memes.push(ancien);
  }
  const retraits = existants.filter((c) => c.statut === 'actif' && !vus.has(c.cle));
  return { ajouts, modifs, retraits, memes };
}
function apercuRegistre() {
  const a = etat.apercuRegistre;
  if (a.erreur) return `<p class="marque gel">${n(a.erreur)}</p>`;
  const { ajouts, modifs, retraits, memes } = a.diff;
  return `<div class="apercu"><p><b>${n(a.fichier)}</b> : ${a.total} cas lus. ${ajouts.length} nouveau${ajouts.length > 1 ? 'x' : ''}, ${modifs.length} modifié${modifs.length > 1 ? 's' : ''}, ${retraits.length} retiré${retraits.length > 1 ? 's' : ''}, ${memes.length} inchangé${memes.length > 1 ? 's' : ''}.</p>
    <details><summary>Colonnes reconnues</summary><p class="doux">${a.entetes.map(n).join('<br>')}</p></details>
    ${ajouts.length ? `<details><summary>Nouveaux</summary><ul>${ajouts.slice(0, 200).map((c) => `<li>${n(libelleCas(c))}</li>`).join('')}</ul></details>` : ''}
    ${modifs.length ? `<details><summary>Modifiés</summary><ul>${modifs.slice(0, 200).map((m) => `<li>${n(libelleCas(m.nouveau))} <small class="doux">(${n(m.champs.join(', ') || 'réactivé')})</small></li>`).join('')}</ul></details>` : ''}
    ${retraits.length ? `<details><summary>Retirés</summary><ul>${retraits.slice(0, 200).map((c) => `<li>${n(libelleCas(c))}</li>`).join('')}</ul></details>` : ''}
    <label class="reserve">Nom de cette version<input type="text" id="libelle-version-registre" value="${n(a.fichier.replace(/\.xlsx?m?$/i, ''))} du ${n(jourCourt(aujourdhui()))}" autocomplete="off"></label>
    <div class="boutons"><button class="bouton" data-action="registre-appliquer">Appliquer</button><button class="bouton second" data-action="registre-annuler">Annuler</button></div></div>`;
}
async function appliquerRegistre() {
  const a = etat.apercuRegistre;
  if (!a || !a.diff) return;
  const libelle = ($('#libelle-version-registre') || {}).value || a.fichier;
  const { ajouts, modifs, retraits } = a.diff;
  const maintenant = new Date().toISOString();
  for (let i = 0; i < ajouts.length; i += 200) await verifier(base.from('atlas_cas_usage').insert(ajouts.slice(i, i + 200).map((c) => ({ cle: c.cle, code: c.code, libelle: c.libelle, macro_process: c.macro_process, macro_libelle: c.macro_libelle, process: c.process, lead: c.lead, attributs: c.attributs || {}, perimetre: perimetreCas(c), statut: 'actif', version_registre: libelle, historique: [] }))), 'Ajout des cas d\'usage');
  for (const m of modifs) {
    const avant = Object.fromEntries(m.champs.map((k) => [k, m.ancien[k]]));
    const historique = [...(m.ancien.historique || []), { date: maintenant, version: libelle, avant, statut: m.ancien.statut }];
    await verifier(base.from('atlas_cas_usage').update({ libelle: m.nouveau.libelle, process: m.nouveau.process, lead: m.nouveau.lead, macro_process: m.nouveau.macro_process, macro_libelle: m.nouveau.macro_libelle, attributs: m.nouveau.attributs || {}, statut: 'actif', version_registre: libelle, historique, maj_le: maintenant }).eq('id', m.ancien.id), 'Mise à jour des cas d\'usage');
  }
  for (const c of retraits) await verifier(base.from('atlas_cas_usage').update({ statut: 'retire', historique: [...(c.historique || []), { date: maintenant, version: libelle, retire: true }], maj_le: maintenant }).eq('id', c.id), 'Retrait des cas d\'usage');
  await verifier(base.from('atlas_registre_versions').insert({ libelle, fichier: a.fichier, ajoutes: ajouts.length, modifies: modifs.length, retires: retraits.length }), 'Enregistrement de la version');
  etat.apercuRegistre = null;
  await charger();
  bulle(`Registre à jour : ${ajouts.length} ajoutés, ${modifs.length} modifiés, ${retraits.length} retirés`);
  dessinerFond();
}
function panneauCas(id) {
  const c = (etat.cas || []).find((x) => x.id === id);
  if (!c) { ouvrirPanneau('<p class="doux">Ce cas d\'usage n\'existe plus.</p><button class="bouton second" data-action="fermer">Fermer</button>'); return; }
  const filiales = filialesCas();
  const obs = (etat.observations || []).filter((o) => o.cas_id === id).sort((a, b) => String(b.date_obs).localeCompare(String(a.date_obs)));
  const champ = (f, nom, lib, d) => `<label>${lib}<textarea rows="3" data-cas="${c.id}" data-filiale="${n(f)}" data-champ="${nom}">${n((d && d[nom]) || '')}</textarea></label>`;
  ouvrirPanneau(`<div class="panneau-tete"><div class="gros"><div><span class="cle">${n(c.macro_process || '')}</span>${c.code ? ` <span class="cle">${n(c.code)}</span>` : ''}${c.statut === 'retire' ? ' <span class="cle">Retiré du registre</span>' : ''}</div><h2>${n(c.libelle)}</h2><p class="doux">${n(c.process || 'Process non défini')}${c.lead ? `, lead ${n(c.lead)}` : ''}${Object.entries(c.attributs || {}).map(([k, x]) => `, ${n({ responsable: 'responsable', priorite: 'priorité', statut: 'statut', commentaire: 'commentaire', id_eq: 'ID EQ' }[k] || k)} ${n(x)}`).join('')}</p></div><button class="bouton second" data-action="fermer">Fermer</button></div>
    <dl class="k-infos"><div><dt>Périmètre</dt><dd>${choixPerimetre('atlas_cas_usage', c.id, c.perimetre)}</dd></div><div class="large"><dt>Demandes liées</dt><dd><input type="text" data-k-cas-sujets="${c.id}" value="${n((c.sujets || []).map((id) => (etat.demandes.find((d) => d.id === id) || {}).cle).filter(Boolean).map((k) => k.split('-')[1]).join(', '))}" placeholder="Numéros de NUMEVO, par exemple 736, 711" autocomplete="off" aria-label="Demandes liées"></dd></div></dl>
    <div class="comparaison" style="--n:${filiales.length}">${filiales.map((f) => { const d = descriptionFiliale(c, f); return `<div class="colonne-filiale carte"><h3>${n(f)}</h3>
      ${champ(f, 'pratique', 'Comment c\'est fait', d)}${champ(f, 'outils', 'Outils et écrans', d)}${champ(f, 'ecarts', 'Écarts avec les autres filiales', d)}${champ(f, 'irritants', 'Irritants', d)}
      <label>Fiabilité<select data-cas="${c.id}" data-filiale="${n(f)}" data-champ="fiabilite"><option value="a_confirmer" ${!d || d.fiabilite !== 'constate' ? 'selected' : ''}>À confirmer</option><option value="constate" ${d && d.fiabilite === 'constate' ? 'selected' : ''}>Constaté</option></select></label>
      <label>Source<input type="text" data-cas="${c.id}" data-filiale="${n(f)}" data-champ="source" value="${n((d && d.source) || '')}" placeholder="Immersion, atelier, ticket" autocomplete="off"></label></div>`; }).join('')}</div>
    ${((rat) => (rat.length ? `<div class="section"><h3>Demandes rattachées <small>${rat.length}</small></h3><div class="carte">${rat.map((x) => `<div class="ligne-dep" data-aller="demande/${n(x.d.cle)}" tabindex="0">${puceNumevo(x.d)}<span class="quoi"><b>${n(x.d.titre)}</b><small>${x.role === 'principal' ? 'Cas principal' : 'Cas secondaire'}, confiance ${n(x.confiance)}${x.motif ? `. ${n(x.motif)}` : ''}</small></span></div>`).join('')}</div></div>` : ''))((etat.sujetCas || []).filter((x) => x.cas_id === c.id).map((x) => ({ ...x, d: etat.demandes.find((o) => o.id === x.sujet_id) })).filter((x) => x.d))}
    <div class="section"><h3>Observations rattachées <small>${obs.length}</small></h3>${obs.map(ligneObservation).join('') || '<p class="doux">Aucune observation.</p>'}</div>
    ${(c.historique || []).length ? `<div class="section"><h3>Historique dans le registre</h3>${c.historique.map((h) => `<div class="version">${n(jourCourt(String(h.date).slice(0, 10)))} ${n(h.version || '')} : ${h.retire ? 'retiré' : n(Object.entries(h.avant || {}).map(([k, v]) => `${k} était « ${v || 'vide'} »`).join(', ') || 'réactivé')}</div>`).join('')}</div>` : ''}`);
}
function ligneObservation(o) {
  const c = o.cas_id ? (etat.cas || []).find((x) => x.id === o.cas_id) : null;
  return `<div class="observation"><div class="meta"><b>${n(jourCourt(o.date_obs))}</b>${o.filiale ? `<span>${n(o.filiale)}</span>` : ''}${o.service ? `<span>${n(o.service)}</span>` : ''}${o.immersion ? `<span>${n(o.immersion)}</span>` : ''}</div><p>${n(o.texte)}</p>
    ${c ? `<a class="lien-fiche" href="#cas/${c.id}">${n(libelleCas(c))}</a>` : `<label class="rattacher">Rattacher à un cas d'usage<input type="text" list="liste-cas" data-observation="${o.id}" placeholder="Tape quelques mots du cas" autocomplete="off"></label>`}</div>`;
}
function datalistCas() { return `<datalist id="liste-cas">${(etat.cas || []).filter((c) => c.statut === 'actif').map((c) => `<option value="${n(libelleCas(c))}">`).join('')}</datalist>`; }
function vueCarnet() {
  const filiales = filialesCas();
  const obs = (etat.observations || []).slice().sort((a, b) => String(b.date_obs).localeCompare(String(a.date_obs)) || String(b.cree_le).localeCompare(String(a.cree_le)));
  const aRattacher = obs.filter((o) => !o.cas_id).length;
  const services = [...new Set(obs.map((o) => o.service).filter(Boolean))];
  const immersions = [...new Set(obs.map((o) => o.immersion).filter(Boolean))];
  const parJour = new Map();
  for (const o of obs) { const k = o.date_obs || ''; if (!parJour.has(k)) parJour.set(k, []); parJour.get(k).push(o); }
  return `${enteteK('Carnet d\'immersion', [`<b>${obs.length}</b> observation${obs.length > 1 ? 's' : ''}`, aRattacher ? `${aRattacher} à rattacher à un cas d'usage` : ''])}
    ${datalistCas()}<datalist id="liste-services">${services.map((x) => `<option value="${n(x)}">`).join('')}</datalist><datalist id="liste-immersions">${immersions.map((x) => `<option value="${n(x)}">`).join('')}</datalist>
    <div class="k-colonne">
    <section class="k-saisie"><form class="saisie-observation" data-form="observation">
      <textarea name="texte" rows="3" placeholder="Ce que tu observes : la tâche, l'outil, le contournement, la règle implicite" aria-label="Observation" required></textarea>
      <div class="ligne"><input type="date" name="date" value="${aujourdhui()}" aria-label="Date"><select name="filiale" aria-label="Filiale">${filiales.map((f) => `<option ${etat.derniereFiliale === f ? 'selected' : ''}>${n(f)}</option>`).join('')}</select><input type="text" name="service" list="liste-services" placeholder="Service" aria-label="Service" value="${n(etat.dernierService || '')}" autocomplete="off"><input type="text" name="immersion" list="liste-immersions" placeholder="Immersion" aria-label="Immersion" value="${n(etat.derniereImmersion || '')}" autocomplete="off"></div>
      <div class="ligne"><input type="text" name="cas" list="liste-cas" placeholder="Cas d'usage, facultatif" aria-label="Cas d'usage" autocomplete="off"><button class="bouton" type="submit">Noter</button></div></form></section>
    ${obs.length ? [...parJour].map(([j, l]) => `<section class="k-groupe"><h2 class="k-groupe-titre">${j ? n(new Date(`${j}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })) : 'Sans date'} <small>${l.length}</small></h2><div class="k-liste pile-obs">${l.map(ligneObservation).join('')}</div></section>`).join('') : '<p class="vide">Le carnet est vide. Chaque observation notée pendant une immersion apparaîtra ici, prête à être rattachée à un cas d\'usage.</p>'}
    </div>`;
}

async function enregistrerCasFiliale(casId, filiale, champ, valeur) {
  const existant = descriptionFiliale({ id: casId }, filiale);
  const modif = { [champ]: valeur || (champ === 'fiabilite' ? 'a_confirmer' : null), maj_le: new Date().toISOString() };
  if (existant) {
    await verifier(base.from('atlas_cas_filiales').update(modif).eq('id', existant.id), 'Enregistrement');
    Object.assign(existant, modif);
  } else {
    const [cree] = await verifier(base.from('atlas_cas_filiales').insert({ cas_id: casId, filiale, ...modif }).select(), 'Enregistrement');
    etat.casFiliales.push(cree);
  }
}

// ---------- Ateliers ----------

const STATUTS_ATELIER = { prevu: 'Prévu', tenu: 'Tenu, à dépouiller', depouille: 'Dépouillé' };
function demandesDe(ids) { return (ids || []).map((id) => etat.demandes.find((d) => d.id === id)).filter(Boolean); }
function lireNumevos(texte) {
  return [...new Set(String(texte || '').match(/\d{1,5}/g) || [])].map((num) => etat.demandes.find((d) => String(d.cle).split('-')[1] === num)).filter(Boolean);
}
function vueAteliers() {
  const tous = (etat.ateliers || []).slice().sort((a, b) => String(b.date_atelier || '').localeCompare(String(a.date_atelier || '')));
  const groupes = [['tenu', 'À dépouiller'], ['prevu', 'À venir'], ['depouille', 'Dépouillés']];
  const ligne = (a) => `<a class="ligne-atelier" href="#atelier/${a.id}"><time>${a.date_atelier ? n(jourCourt(a.date_atelier)) : 'Sans date'}</time><b>${n(a.titre)}</b><span class="doux">${n((a.participants || []).join(', '))}</span><span class="sujets-lies">${demandesDe(a.sujets).map((d) => puceNumevo(d)).join('')}</span></a>`;
  return `${entete('Ateliers', `${tous.filter((a) => a.statut === 'prevu').length} à venir, ${tous.filter((a) => a.statut === 'tenu').length} à dépouiller`)}
    <section class="carte bloc"><h2>Préparer un atelier</h2><form class="ajout-question" data-form="atelier"><input type="text" name="titre" placeholder="Objet, par exemple Point Lumergy" aria-label="Objet" required autocomplete="off"><input type="date" name="date" aria-label="Date" value="${aujourdhui()}"><input type="text" name="participants" placeholder="Participants, séparés par des virgules" aria-label="Participants" autocomplete="off"><input type="text" name="sujets" placeholder="NUMEVO, par exemple 736, 711" aria-label="NUMEVO concernés" autocomplete="off"><button class="bouton" type="submit">Préparer</button></form></section>
    ${groupes.map(([st, lib]) => { const l = tous.filter((a) => a.statut === st); return l.length ? `<section class="carte bloc"><h2>${lib}</h2>${l.map(ligne).join('')}</section>` : ''; }).join('')}`;
}
/** Ce qu'Atlas sait d'un atelier : demandes choisies, demandes déduites des participants, et date du dernier atelier avec eux. */
function contexteAtelier(a) {
  const parts = (a.participants || []).map((p) => p.toLowerCase());
  const concerne = (texte) => personnes(texte || '').some((p) => parts.includes(p.toLowerCase()));
  const choisies = demandesDe(a.sujets);
  const deduites = etat.demandes.filter((d) => !(a.sujets || []).includes(d.id) && !d.finie && !estGelee(d) && (
    questionsDe(d).some((q) => concerne(q.destinataire)) || ((at) => at && concerne(at.qui))(attenteDemande(d))));
  const precedent = (etat.ateliers || []).filter((x) => x.id !== a.id && x.date_atelier && (!a.date_atelier || x.date_atelier < a.date_atelier) && (x.participants || []).some((p) => parts.includes(p.toLowerCase())))
    .sort((x, y) => String(y.date_atelier).localeCompare(String(x.date_atelier)))[0] || null;
  return { parts, concerne, choisies, deduites, depuis: precedent ? precedent.date_atelier : null };
}
/** Ce qui a bougé sur une demande depuis une date : commentaires Jira récents (hors les miens) et décisions. */
function bougeDepuis(d, depuis) {
  const cles = new Set([d.numevo, ...d.amoa, ...d.techniques].filter(Boolean).map((t) => t.cle));
  const borne = depuis || new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
  const coms = (etat.recents || []).filter((x) => cles.has(x.ticket_cle) && String(x.date_note).slice(0, 10) >= borne && x.auteur !== moi());
  const decs = decisionsDe(d).filter((x) => String(x.date_decision || '') >= borne);
  return { borne, coms, decs };
}
/** Ordre du jour assemblé à partir des demandes : ce qui a bougé, ce qu'on attend des participants, questions et contradictions, décisions, dossier. */
function ordreDuJour(a) {
  const cx = contexteAtelier(a);
  const lignes = [`# ${a.titre}`, '', a.date_atelier ? `Le ${jourCourt(a.date_atelier)}${(a.participants || []).length ? `, avec ${a.participants.join(', ')}` : ''}.` : '', a.objectif ? `\nObjectif. ${a.objectif}` : ''];
  const bloc = (d) => {
    lignes.push('', `## ${d.cle} (${d.titre})`);
    if (d.sujet.contexte_court) lignes.push(d.sujet.contexte_court);
    const b = bougeDepuis(d, cx.depuis);
    if (b.coms.length || b.decs.length) {
      lignes.push('', `### Ce qui a bougé depuis le ${jourCourt(b.borne)}`);
      for (const c of b.coms.slice(0, 5)) lignes.push(`- ${nomDe(c.auteur)} le ${jourCourt(String(c.date_note).slice(0, 10))} : ${texteBrut(c.texte, 160)}`);
      for (const x of b.decs) lignes.push(`- Décidé : ${x.texte}`);
    }
    const at = attenteDemande(d);
    const porteur = [d.numevo, ...d.amoa].find((t) => t && t.main_chez);
    if (at && cx.concerne(at.qui)) lignes.push('', `### Attendu de ${at.qui}`, `- ${(porteur && (porteur.attendu || porteur.action_objet)) || 'Un retour'} (depuis ${at.jours} j ouvrés)`);
    const qs = questionsDe(d).sort((x, y) => Number(!cx.concerne(x.destinataire)) - Number(!cx.concerne(y.destinataire)));
    const contra = qs.filter((q) => q.nature === 'contradiction');
    const quest = qs.filter((q) => q.nature !== 'contradiction');
    if (contra.length) { lignes.push('', '### Contradictions à trancher'); for (const q of contra) lignes.push(`- ${q.texte}${q.destinataire ? ` (${q.destinataire})` : ''}`); }
    if (quest.length) { lignes.push('', '### Questions'); for (const q of quest) lignes.push(`- ${q.texte}${q.destinataire ? ` (${q.destinataire})` : ''}`); }
    const decs = decisionsDe(d).filter((x) => x.statut === 'active').slice(0, 4);
    if (decs.length) { lignes.push('', '### Déjà décidé'); for (const x of decs) lignes.push(`- ${x.texte}${x.date_decision ? ` (${jourCourt(x.date_decision)})` : ''}`); }
    const deps = dependancesDe(d);
    if (deps.length) { lignes.push('', '### Demandes liées'); for (const x of deps) lignes.push(`- ${x.autre.cle} (${NATURES_DEP[x.nature] || x.nature}) : ${x.raison}`); }
    const manques = livrablesDe(d).filter((x) => x.l && x.l.manques && !['valide', 'sans_objet'].includes(x.l.etat));
    if (manques.length) { lignes.push('', '### Manque au dossier'); for (const x of manques) lignes.push(`- ${x.libelle} : ${texteBrut(x.l.manques, 200)}`); }
    const venir = String(d.sujet.a_venir || '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (venir.length) { lignes.push('', '### Prochaines étapes connues'); for (const v of venir) lignes.push(`- ${v}`); }
  };
  cx.choisies.forEach(bloc);
  if (cx.deduites.length) { lignes.push('', '# Autres demandes où les participants sont attendus'); cx.deduites.forEach(bloc); }
  return lignes.filter((x, i, t) => !(x === '' && t[i - 1] === '')).join('\n').trim();
}
function vueAtelier() {
  const id = etat.fond.slice(9);
  const a = (etat.ateliers || []).find((x) => x.id === id);
  if (!a) return `${entete('Atelier introuvable')}<p><a href="#ateliers">Retour aux ateliers</a></p>`;
  const demandes = demandesDe(a.sujets);
  const parts = (a.participants || []).map((p) => p.toLowerCase());
  const cx = contexteAtelier(a);
  const autres = cx.deduites;
  return `<header class="haut fiche-tete"><div><a class="retour" href="#ateliers">Ateliers</a><h1>${n(a.titre)}</h1><p>${a.date_atelier ? n(jourCourt(a.date_atelier)) : 'Sans date'}${(a.participants || []).length ? `, avec ${n(a.participants.join(', '))}` : ''}</p></div>
      <div class="actions-fiche"><span class="etat-fiche ${a.statut === 'depouille' ? 'validee' : a.statut === 'tenu' ? 'a_verifier' : ''}">${n(STATUTS_ATELIER[a.statut])}</span></div></header>
    <div class="fiche-corps">
      <div>
        <section class="carte bloc"><h2>Ordre du jour</h2><textarea class="texte-metier code" rows="14" data-atelier="${a.id}" data-champ-atelier="ordre_du_jour">${n(a.ordre_du_jour || '')}</textarea>
          <div class="boutons"><button class="bouton second" data-action="atelier-assembler" data-atelier="${a.id}">${a.ordre_du_jour ? 'Réassembler depuis les demandes' : 'Assembler depuis les demandes'}</button><button class="bouton second" data-action="atelier-copier" data-atelier="${a.id}" data-champ="ordre_du_jour">Copier</button></div></section>
        <section class="carte bloc"><h2>Notes prises pendant l'atelier</h2><textarea class="texte-metier" rows="10" data-atelier="${a.id}" data-champ-atelier="notes_brutes" placeholder="Tes notes brutes, ou la transcription. Ensuite, demande à Claude de dépouiller l'atelier : compte rendu, décisions, questions et tâches.">${n(a.notes_brutes || '')}</textarea>
          ${a.statut === 'prevu' ? `<div class="boutons"><button class="bouton" data-action="atelier-tenu" data-atelier="${a.id}">Atelier tenu</button></div>` : ''}
          ${a.statut === 'tenu' ? '<p class="marque gel">À dépouiller avec Claude dans une conversation.</p>' : ''}</section>
        ${a.cr ? `<section class="carte bloc"><h2>Compte rendu</h2><div class="contenu-fiche">${rendreMarkdown(a.cr)}</div><div class="boutons"><button class="bouton second" data-action="atelier-copier" data-atelier="${a.id}" data-champ="cr">Copier le compte rendu</button></div></section>` : ''}
      </div>
      <aside class="cote">
        ${demandes.map((d) => `<section class="carte bloc"><h2>${puceNumevo(d, true)}</h2><p><b>${n(d.titre)}</b></p>${d.sujet.contexte_court ? `<p class="doux">${n(d.sujet.contexte_court)}</p>` : ''}${questionsDe(d).map((q) => `<div class="question"><p>${n(q.texte)}</p><div class="meta">${q.destinataire ? `<span>À ${n(q.destinataire)}</span>` : ''}</div></div>`).join('')}</section>`).join('')}
        ${autres.length ? `<section class="carte bloc"><h2>Autres demandes où les participants sont attendus</h2>${autres.map((d) => { const at = attenteDemande(d); const porteur = [d.numevo, ...d.amoa].find((t) => t && t.main_chez); return `<div class="question">${puceNumevo(d, true)} <b>${n(d.titre)}</b>${at && cx.concerne(at.qui) ? `<p><span class="etiq">Attendu de ${n(at.qui)}</span>${n((porteur && (porteur.attendu || porteur.action_objet)) || 'Un retour')}</p>` : ''}${questionsDe(d).filter((q) => cx.concerne(q.destinataire)).map((q) => `<p>${q.nature === 'contradiction' ? '<span class="tampon a-trancher">À trancher</span> ' : ''}${n(q.texte)} <small class="doux">(${n(q.destinataire)})</small></p>`).join('')}</div>`; }).join('')}</section>` : ''}
      </aside>
    </div>`;
}
async function majAtelier(id, modif) {
  const a = etat.ateliers.find((x) => x.id === id);
  await verifier(base.from('atlas_ateliers').update({ ...modif, maj_le: new Date().toISOString() }).eq('id', id), 'Enregistrement de l\'atelier');
  if (a) Object.assign(a, modif);
}

// ---------- Recettes ----------

const STATUTS_TEST = { a_tester: 'À tester', ok: 'OK', ko: 'KO', bloque: 'Bloqué', non_applicable: 'Sans objet' };
function bilanRecette(r) {
  const cas = (etat.casTest || []).filter((c) => c.recette_id === r.id);
  const compte = Object.fromEntries(Object.keys(STATUTS_TEST).map((k) => [k, cas.filter((c) => c.statut === k).length]));
  return { cas, compte, total: cas.length, faits: cas.length - compte.a_tester };
}
function barreRecette(r) {
  const { compte, total } = bilanRecette(r);
  if (!total) return '<span class="doux">Aucun cas de test</span>';
  return `<span class="barre-recette">${['ok', 'ko', 'bloque', 'non_applicable', 'a_tester'].map((k) => (compte[k] ? `<i class="${k}" style="flex:${compte[k]}" title="${STATUTS_TEST[k]} : ${compte[k]}"></i>` : '')).join('')}</span><small>${compte.ok} OK, ${compte.ko} KO, ${compte.bloque} bloqué${compte.bloque > 1 ? 's' : ''}, ${compte.a_tester} à tester</small>`;
}
function vueRecettes() {
  const toutes = (etat.recettes || []).slice().sort((a, b) => (a.statut === 'terminee') - (b.statut === 'terminee') || String(b.maj_le).localeCompare(String(a.maj_le)));
  return `${entete('Recettes', `${toutes.filter((r) => r.statut !== 'terminee').length} en cours`)}
    <section class="carte bloc"><h2>Nouvelle recette</h2><form class="ajout-question" data-form="recette"><input type="text" name="titre" placeholder="Objet, par exemple Éditions remises hors BPU" aria-label="Objet" required autocomplete="off"><input type="text" name="numevo" placeholder="NUMEVO" aria-label="NUMEVO" autocomplete="off" style="flex:0 1 8em"><input type="text" name="environnement" placeholder="Environnement (TST, préprod)" aria-label="Environnement" autocomplete="off" style="flex:0 1 12em"><button class="bouton" type="submit">Créer</button></form></section>
    <section class="carte bloc">${toutes.map((r) => { const d = etat.demandes.find((x) => x.id === r.sujet_id); return `<a class="ligne-recette ${r.statut}" href="#recette/${r.id}">${d ? puceNumevo(d) : '<span></span>'}<b>${n(r.titre)}</b><span class="doux">${n(r.environnement || '')}</span><span class="bilan">${barreRecette(r)}</span></a>`; }).join('') || '<p class="doux">Aucune recette.</p>'}</section>`;
}
function vueRecette() {
  const id = etat.fond.slice(9);
  const r = (etat.recettes || []).find((x) => x.id === id);
  if (!r) return `${entete('Recette introuvable')}<p><a href="#recettes">Retour aux recettes</a></p>`;
  const d = etat.demandes.find((x) => x.id === r.sujet_id);
  const { cas } = bilanRecette(r);
  return `<header class="haut fiche-tete"><div><a class="retour" href="#recettes">Recettes</a><h1>${n(r.titre)}</h1><p>${d ? `${puceNumevo(d, true)} ` : ''}${n(r.environnement || '')}</p></div>
      <div class="actions-fiche"><select data-recette-statut="${r.id}" aria-label="Statut de la recette">${[['preparation', 'En préparation'], ['en_cours', 'En cours'], ['terminee', 'Terminée']].map(([k, v]) => `<option value="${k}" ${r.statut === k ? 'selected' : ''}>${v}</option>`).join('')}</select><button class="bouton second" data-action="recette-copier" data-recette="${r.id}">Copier l'état pour le métier</button></div></header>
    <section class="carte bloc"><div class="bilan-large">${barreRecette(r)}</div>
      <div class="cas-tests">${cas.map((c) => `<details class="cas-test ${c.statut}" ${etat.casOuvert === c.id ? 'open' : ''} data-cas-test="${c.id}"><summary><b>${c.numero}</b><span>${n(c.titre)}</span>${c.anomalie ? `<span class="cle">${n(c.anomalie)}</span>` : ''}<select data-test="${c.id}" data-champ-test="statut" aria-label="Statut du cas">${Object.entries(STATUTS_TEST).map(([k, v]) => `<option value="${k}" ${c.statut === k ? 'selected' : ''}>${v}</option>`).join('')}</select></summary>
        <div class="detail-test">${c.preconditions ? `<p><span class="etiq">Préconditions</span>${n(c.preconditions)}</p>` : ''}${c.etapes ? `<div><span class="etiq">Étapes</span><div class="contenu-fiche">${rendreMarkdown(c.etapes)}</div></div>` : ''}${c.resultat_attendu ? `<p><span class="etiq">Attendu</span>${n(c.resultat_attendu)}</p>` : ''}
          <label>Résultat obtenu<textarea rows="2" data-test="${c.id}" data-champ-test="resultat_obtenu">${n(c.resultat_obtenu || '')}</textarea></label>
          <div class="ligne-test"><label>Anomalie (ticket)<input type="text" data-test="${c.id}" data-champ-test="anomalie" value="${n(c.anomalie || '')}" autocomplete="off"></label><label>Testé par<input type="text" data-test="${c.id}" data-champ-test="testeur" value="${n(c.testeur || '')}" autocomplete="off"></label><label>Le<input type="date" data-test="${c.id}" data-champ-test="teste_le" value="${n(c.teste_le || '')}"></label></div></div></details>`).join('') || '<p class="doux">Aucun cas de test. Ajoute-les ici, ou demande à Claude de les rédiger à partir de la spécification.</p>'}</div>
      <form class="ajout-test" data-form="cas-test" data-recette="${r.id}"><input type="text" name="titre" placeholder="Nouveau cas de test" aria-label="Intitulé du cas" required autocomplete="off"><textarea name="etapes" rows="2" placeholder="Étapes (facultatif)" aria-label="Étapes"></textarea><input type="text" name="attendu" placeholder="Résultat attendu (facultatif)" aria-label="Résultat attendu" autocomplete="off"><button class="bouton second" type="submit">Ajouter</button></form></section>`;
}
function etatRecettePourMetier(r) {
  const { cas, compte, total } = bilanRecette(r);
  const d = etat.demandes.find((x) => x.id === r.sujet_id);
  const lignes = [`${d ? `Pour le ${d.cle}, la` : 'La'} recette « ${r.titre} » compte ${total} cas de test : ${compte.ok} validé${compte.ok > 1 ? 's' : ''}, ${compte.ko} en anomalie, ${compte.bloque} bloqué${compte.bloque > 1 ? 's' : ''} et ${compte.a_tester} restant${compte.a_tester > 1 ? 's' : ''} à tester.`];
  const pb = cas.filter((c) => c.statut === 'ko' || c.statut === 'bloque');
  if (pb.length) { lignes.push('', 'Points à corriger ou à débloquer'); for (const c of pb) lignes.push(`- ${c.numero}. ${c.titre}${c.resultat_obtenu ? `, ${c.resultat_obtenu}` : ''}${c.anomalie ? ` (${c.anomalie})` : ''}`); }
  return lignes.join('\n').replace(/ : /g, ', ');
}

// ---------- Vue Points métier ----------

function vueMetier() {
  const prets = etat.demandes.filter((d) => d.sujet.avancement_metier && !d.finie).sort((a, b) => Number(b.cle.split('-')[1]) - Number(a.cle.split('-')[1]));
  const cartes = prets.map((d) => `<article class="carte point-metier">
      <div class="tete-sujet">${puceNumevo(d, true)}<b>${n(d.titre)}</b>${d.sujet.avancement_metier_maj ? `<time>rédigé ${n(ilYA(d.sujet.avancement_metier_maj))}</time>` : ''}</div>
      <textarea class="texte-metier" data-avancement="${d.id}" rows="4" aria-label="Point d'avancement à envoyer">${n(d.sujet.avancement_metier)}</textarea>
      <label class="reserve">À ne pas dire au métier<input type="text" data-reserve="${d.id}" value="${n(d.sujet.metier_reserve || '')}" placeholder="Par exemple, pas de remise quantitative" autocomplete="off"></label>
      <div class="boutons"><button class="bouton" data-action="metier-copier" data-sujet="${d.id}">Copier</button><button class="bouton second" data-action="avancement-envoye" data-sujet="${d.id}">Envoyé</button><button class="bouton second" data-action="metier-ecarter" data-sujet="${d.id}">Écarter</button>${lienJira(d.cle, 'Ouvrir dans Jira')}</div>
    </article>`).join('');
  const reserves = etat.demandes.filter((d) => !d.finie && d.sujet.metier_reserve && !d.sujet.avancement_metier);
  return `${entete('Points métier', prets.length ? `${prets.length} point${prets.length > 1 ? 's' : ''} prêt${prets.length > 1 ? 's' : ''} à envoyer` : '')}
    <section class="pile-large">${cartes || '<p class="vide">Aucun point d\'avancement à envoyer.</p>'}</section>
    ${((silences) => (silences.length ? `<section class="carte bloc" id="sans-nouvelles"><h2>Sans nouvelles au métier <small>${silences.length}</small></h2><div class="silences">${silences.map(({ d, jours, jamais }) => `<div class="silence" data-aller="demande/${n(d.cle)}" tabindex="0">${puceNumevo(d)}<span>${n(d.titre)}</span><time>${jamais ? 'jamais' : `${Math.round(jours / 5)} sem.`}</time></div>`).join('')}</div></section>` : ''))(sansNouvelles())}
    ${reserves.length ? `<section class="carte bloc"><h2>Réserves en place</h2>${reserves.map((d) => `<div class="tete-sujet ligne-reserve">${puceNumevo(d, true)}<label class="reserve">${n(d.titre)}<input type="text" data-reserve="${d.id}" value="${n(d.sujet.metier_reserve)}" autocomplete="off"></label></div>`).join('')}</section>` : ''}`;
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
  const visibles = etat.demandes.filter((d) => !d.sujet.suivi && (etat.demandesFinies || !d.finie));
  const liste = visibles.filter((d) => passeFiltres(d, filtres)).sort((a, b) => Number(String(b.cle).split('-')[1] || 0) - Number(String(a.cle).split('-')[1] || 0));
  const tous = inventaireGroupes(visibles);
  const restants = inventaireGroupes(liste);
  const estActif = (famille, nom) => filtres.some((f) => f.famille === famille && f.nom === nom);
  const puce = (famille, nom, compte) => `<button class="groupe ${famille === 'etape' ? 'clair' : ''} ${estProjet(famille, nom) ? 'projet' : ''} ${estActif(famille, nom) ? 'actif' : ''}" style="--g:${couleurGroupe(famille, nom)}${compte || estActif(famille, nom) ? '' : ';opacity:.4'}" data-action="groupe" data-famille="${famille}" data-nom="${n(nom)}">${n(libelleGroupe(famille, nom))}<small>${compte}</small></button>`;
  const lignes = Object.entries(FAMILLES).map(([famille, libelle]) => {
    const noms = [...tous[famille].keys()].sort((a, b) => (tous[famille].get(b) - tous[famille].get(a)) || a.localeCompare(b, 'fr'));
    if (!noms.length) return '';
    return `<div><span class="famille">${libelle}</span>${noms.map((nom) => puce(famille, nom, restants[famille].get(nom) || 0)).join('')}</div>`;
  }).join('');
  const etapes = `<div><span class="famille">Étape</span>${ETAPES.filter((e) => visibles.some((d) => d.etape === e)).map((e) => puce('etape', e, liste.filter((d) => d.etape === e).length)).join('')}</div>`;
  const resume = filtres.length ? `${liste.length} demande${liste.length > 1 ? 's' : ''} pour ${filtres.map((f) => f.nom).join(' et ')}` : `${liste.length} demande${liste.length > 1 ? 's' : ''}, une carte par NUMEVO`;
  return `${entete('Tickets', resume)}${barreTickets('demandes')}
    <div class="filtres">${lignes}${etapes}
      <div><label class="case"><input type="checkbox" data-action="demandes-finies" ${etat.demandesFinies ? 'checked' : ''}> Montrer aussi les demandes livrées ou abandonnées</label>
      ${filtres.length ? '<a class="bouton second petit" href="#demandes">Effacer les filtres</a>' : ''}</div>
    </div>
    ${legendeFiliales()}
    <section class="grille" style="margin-top:12px">${liste.map((d) => carteDemande(d, filtres)).join('') || '<p class="vide">Aucune demande ne correspond à tous ces filtres. <a href="#demandes">Effacer les filtres</a></p>'}</section>
    ${filtres.length ? '' : sansDemande()}`;
}

function sansDemande() {
  const orphelins = etat.tickets.filter((t) => t.responsable === moi() && t.projet !== 'NUMEVO' && ticketOuvert(t, etat.etats) && !etat.demandeDuTicket.has(t.cle) && !etat.projetDuTicket.has(t.cle));
  if (!orphelins.length) return '';
  return `<div class="titre"><h2>Tickets à toi sans demande</h2></div>
    <section>${orphelins.map((t) => ligneTicket(t)).join('')}</section>`;
}

function ligneTicket(t) {
  const e = etapeTicket(t, etat.etats);
  return `<div class="ligne-ticket"><a class="cle" href="#ticket/${n(t.cle)}">${n(t.cle)}</a><span class="resume">${n(t.resume || '')}</span>${pastilleEtape(e.etape, e.attente)}${lienJira(t.cle)}</div>`;
}

// ---------- Vue Tableau ----------

const MODES_TABLEAU = { etape: 'Par avancement', filiale: 'Par filiale', etiquette: 'Par groupe', outil: 'Par outil' };
const SANS_GROUPE = { filiale: 'Sans filiale', etiquette: 'Sans groupe', outil: 'Sans outil' };

function miniDemande(d, parEtape) {
  const tampon = tamponDemande(d);
  return `<article class="mini ${tampon.attend ? 'attend' : ''} ${tampon.gelee ? 'gelee' : ''}" ${parEtape ? 'draggable="true"' : ''} data-sujet="${d.id}" data-aller="demande/${n(d.cle)}" tabindex="0">
    ${puceNumevo(d)}<p>${n(d.titre)}</p>
    <div class="pied">${parEtape ? '' : `<b class="teinte t${d.rang + 1}">${n(d.etape)}</b>`}${tampon.html}${d.sujet.avancement_metier && !d.finie ? '<span class="tampon envoi">À envoyer</span>' : ''}${((p) => (p ? etiquetteEcheance(p.echeance, p.retard) : ''))(prochaineAction(d.id))}${parEtape && d.origineEtape === 'main' ? '<span>placée à la main</span>' : ''}</div></article>`;
}

function vueTableau() {
  const demande = (location.hash.match(/^#tableau\/(\w+)/) || [])[1];
  const mode = MODES_TABLEAU[demande] ? demande : 'etape';
  const bascule = `<div class="bascule">${Object.entries(MODES_TABLEAU).map(([m, nom]) => `<a class="${m === mode ? 'ici' : ''}" href="#tableau${m === 'etape' ? '' : `/${m}`}">${nom}</a>`).join('')}</div>`;
  let colonnes;
  let nombre = 7;
  if (mode === 'etape') {
    const actives = etat.demandes.filter((d) => !d.sujet.suivi && d.etape !== 'Abandonné');
    colonnes = ETAPES.map((etape, i) => {
      const cartes = actives.filter((d) => d.etape === etape).sort((a, b) => Number(String(b.cle).split('-')[1] || 0) - Number(String(a.cle).split('-')[1] || 0));
      return `<section class="colonne t${i + 1}" data-etape="${n(etape)}">
        <header>${n(etape)}<span>${cartes.length}</span></header>
        ${cartes.map((d) => miniDemande(d, true)).join('')}
      </section>`;
    }).join('');
  } else {
    // Une demande qui touche plusieurs filiales, groupes ou outils apparaît dans chacune des colonnes concernées
    const actives = etat.demandes.filter((d) => !d.sujet.suivi && !d.finie);
    const effectifs = inventaireGroupes(actives)[mode];
    const noms = [...effectifs.keys()].sort((a, b) => effectifs.get(b) - effectifs.get(a) || a.localeCompare(b, 'fr'));
    const tri = (a, b) => Number(String(b.cle).split('-')[1] || 0) - Number(String(a.cle).split('-')[1] || 0);
    const colonne = (nom, cartes, couleur) => `<section class="colonne" style="--t:${couleur}"><header>${n(libelleGroupe(mode, nom))}<span>${cartes.length}</span></header>${cartes.sort(tri).map((d) => miniDemande(d, false)).join('')}</section>`;
    const sans = actives.filter((d) => !d.groupes[mode].length);
    colonnes = noms.map((nom) => colonne(nom, actives.filter((d) => d.groupes[mode].includes(nom)), couleurGroupe(mode, nom))).join('')
      + (sans.length ? colonne(SANS_GROUPE[mode], sans, 'var(--f-aucune)') : '');
    nombre = noms.length + (sans.length ? 1 : 0);
  }
  return `${entete('Tickets', '', bascule)}${barreTickets('tableau')}
    ${legendeFiliales()}
    <div class="tableau" style="margin-top:12px;grid-template-columns:repeat(${Math.max(nombre, 1)}, minmax(${mode === 'etape' ? 168 : 200}px, 1fr))">${colonnes}</div>`;
}

// ---------- Vue Interlocuteurs ----------

/** Pour chaque personne dont j'attends quelque chose : les demandes concernées, de la plus ancienne attente à la plus récente. */
function interlocuteurs() {
  const parNom = new Map();
  for (const d of etat.demandes) {
    const attente = attenteDemande(d);
    if (!attente) continue;
    const porteur = [d.numevo, ...d.amoa].find((t) => t && t.main_chez) || d.numevo;
    const relais = porteur && typeAction(porteur.action_type).code === 'relancer' ? personnes(porteur.action_destinataire) : [];
    // Si la relance passe par quelqu'un d'autre que celui qui a la main (un prestataire, par exemple), le sujet figure chez le relais
    const noms = relais.length ? relais : personnes(attente.qui);
    for (const nom of noms) {
      if (!parNom.has(nom)) parNom.set(nom, []);
      parNom.get(nom).push({ d, attente, porteur, direct: personnes(attente.qui).includes(nom) });
    }
  }
  // Prévu : mes tâches à venir qui visent quelqu'un qui n'a pas encore la main sur le sujet
  const prevus = new Map();
  for (const t of etat.taches) {
    if (t.statut === 'fait' || !t.personne || !t.sujet_id) continue;
    const d = etat.demandes.find((x) => x.id === t.sujet_id);
    if (!d || d.finie || estGelee(d)) continue;
    for (const nom of personnes(t.personne)) {
      if ((parNom.get(nom) || []).some((x) => x.d.id === d.id)) continue;
      if (!prevus.has(nom)) prevus.set(nom, []);
      prevus.get(nom).push({ d, tache: t });
    }
  }
  // À lui demander : les questions ouvertes adressées à la personne, même quand elle n'a la main sur rien
  const aDemander = new Map();
  for (const q of etat.questions || []) {
    if (q.statut !== 'ouverte' || !q.destinataire) continue;
    const d = etat.demandes.find((x) => x.id === q.sujet_id);
    if (d && (d.finie || estGelee(d))) continue;
    for (const nom of personnes(q.destinataire)) {
      if (!aDemander.has(nom)) aDemander.set(nom, []);
      aDemander.get(nom).push({ q, d });
    }
  }
  const noms = new Set([...parNom.keys(), ...prevus.keys(), ...aDemander.keys()]);
  const direct = (x) => x.direct;
  return [...noms].map((nom) => {
    const sujets = (parNom.get(nom) || []).sort((a, b) => b.attente.jours - a.attente.jours);
    const aVenir = (prevus.get(nom) || []).sort((a, b) => String(a.tache.echeance || '9').localeCompare(String(b.tache.echeance || '9')));
    const cumul = sujets.reduce((t, x) => t + (direct(x) ? attenteCumulee(x.d) : 0), 0);
    const questions = (aDemander.get(nom) || []).sort((a, b) => (b.q.nature === 'contradiction') - (a.q.nature === 'contradiction') || String(a.q.posee_le || '').localeCompare(String(b.q.posee_le || '')));
    return { nom, sujets, prevus: aVenir, questions, cumul, due: sujets.some((x) => x.attente.due) };
  }).sort((a, b) => b.due - a.due || b.sujets.length - a.sujets.length || b.questions.length - a.questions.length || b.prevus.length - a.prevus.length || a.nom.localeCompare(b.nom, 'fr'));
}
/** Ajoute le titre du ticket entre parenthèses après la première mention de sa clé. */
function avecTitre(texte, cle) {
  const titre = ((etat.parCle.get(cle) || {}).resume || '').trim();
  if (!texte || !titre) return texte || '';
  const i = texte.indexOf(cle);
  if (i < 0 || /^\s*\(/.test(texte.slice(i + cle.length))) return texte;
  return `${texte.slice(0, i + cle.length)} (${titre})${texte.slice(i + cle.length)}`;
}
/** Copie un texte en deux formats : texte brut, et HTML où les adresses deviennent des liens cliquables (pour les messageries). */
async function copierRiche(texte) {
  const html = n(texte).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, '<br>');
  try {
    await navigator.clipboard.write([new ClipboardItem({
      'text/plain': new Blob([texte], { type: 'text/plain' }),
      'text/html': new Blob([`<div>${html}</div>`], { type: 'text/html' }),
    })]);
  } catch { await navigator.clipboard.writeText(texte); }
}
/** Message de relance groupé, en phrases : pour chaque sujet, le numéro, le paragraphe rédigé (contexte et question) et le lien Jira. */
function messageRelance(nom, sujets) {
  const adresse = etat.reglages.jira_adresse || '';
  return sujets.map(({ d, porteur }) => {
    const texte = (porteur && porteur.relance) || `Pour le ${d.cle}, est-ce qu'il y a du nouveau de ton côté ?`;
    return `${avecTitre(texte, d.cle)}${adresse ? `\n${adresse}${d.cle}` : ''}`;
  }).join('\n\n');
}
function vueInterlocuteurs() {
  const liste = interlocuteurs();
  const seuil = seuilRelance();
  const reglage = `<label class="reglage">Relancer après <input type="number" min="1" max="60" value="${seuil}" data-reglage="relance_jours" aria-label="Délai de relance en jours ouvrés"> jours ouvrés</label>`;
  const cartes = liste.map(({ nom, sujets, prevus, questions, due }) => `<article class="carte interlocuteur ${due ? 'due' : ''}">
      <div class="tete">${avatar(nom)}<h3>${n(nom)}</h3><span>${[sujets.length ? `${sujets.length} en attente` : '', questions.length ? `${questions.length} à lui demander` : '', prevus.length ? `${prevus.length} prévu${prevus.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ')}</span>${due ? '<span class="tampon relance">À relancer</span>' : ''}<a class="bouton second petit pousse" href="#personne/${encodeURIComponent(nom)}">Fiche</a></div>
      ${sujets.length ? `<div class="sujets">${sujets.map(({ d, attente, porteur, direct }) => `<div class="attente ${attente.due ? 'due' : ''}" data-aller="demande/${n(d.cle)}" tabindex="0">
        ${puceNumevo(d)}<span class="quoi"><b>${n(d.titre)}</b><small>${n((porteur && (porteur.attendu || porteur.action_objet)) || '')}${direct ? '' : ` (côté ${n(attente.qui)})`}</small></span>
        <time class="${attente.due ? 'retard' : ''}">${attente.jours} j ouvrés</time>${lienJira(d.cle)}</div>`).join('')}</div>` : ''}
      ${questions.length ? `<h4 class="titre-prevus">À lui demander</h4><div class="sujets prevus">${questions.map(({ q, d }) => `<div class="attente prevue ${q.nature === 'contradiction' ? 'contradiction' : ''}" ${d ? `data-aller="demande/${n(d.cle)}" tabindex="0"` : ''}>
        ${d ? puceNumevo(d) : ''}<span class="quoi"><b>${n(q.texte)}</b><small>${q.nature === 'contradiction' ? 'Contradiction à trancher' : ''}${d ? `${q.nature === 'contradiction' ? ', ' : ''}${n(d.titre)}` : ''}</small></span>
        <time>${q.posee_le ? n(jourCourt(q.posee_le)) : ''}</time>${d ? lienJira(d.cle) : ''}</div>`).join('')}</div>` : ''}
      ${prevus.length ? `<h4 class="titre-prevus">Prévu</h4><div class="sujets prevus">${prevus.map(({ d, tache }) => `<div class="attente prevue" data-aller="demande/${n(d.cle)}" tabindex="0">
        ${puceNumevo(d)}<span class="quoi"><b>${n(tache.titre)}</b><small>${n(d.titre)}</small></span>
        <time>${tache.echeance ? n(jourCourt(tache.echeance)) : ''}</time>${lienJira(d.cle)}</div>`).join('')}</div>` : ''}
      ${sujets.length ? `<details><summary>Message de relance</summary><div class="message">${n(messageRelance(nom, sujets))}</div></details>
      <div class="boutons"><button class="bouton" data-action="copier-relance" data-nom="${n(nom)}">Copier la relance</button><button class="bouton second" data-action="relance-faite" data-nom="${n(nom)}">Relance faite</button></div>` : ''}
    </article>`).join('');
  const avecCumul = liste.filter((x) => x.cumul > 0).sort((a, b) => b.cumul - a.cumul);
  const plus = Math.max(1, ...avecCumul.map((x) => x.cumul));
  const barres = avecCumul.length ? `<section class="carte bloc cumul"><h2>Attente cumulée</h2>
      ${avecCumul.map((x) => `<a class="barre" href="#personne/${encodeURIComponent(x.nom)}"><span class="qui">${n(x.nom)}</span><span class="piste"><i style="width:${Math.max(3, Math.round((x.cumul / plus) * 100))}%"></i></span><span class="val">${x.cumul} j sur ${x.sujets.filter((s) => s.direct).length} sujet${x.sujets.filter((s) => s.direct).length > 1 ? 's' : ''}</span></a>`).join('')}</section>` : '';
  return `${entete('Interlocuteurs', '', reglage)}
    ${barres}
    <section class="pile-large">${cartes || '<p class="vide">Tu n\'attends personne en ce moment.</p>'}</section>`;
}

/** Fiche d'un interlocuteur, à garder ouverte pendant un point : chaque sujet, son contexte et la question à lui poser. */
function panneauPersonne(nom) {
  const x = interlocuteurs().find((i) => i.nom === nom);
  if (!x) { ouvrirPanneau(`<p class="doux">Plus rien en attente chez ${n(nom)}.</p><button class="bouton second" data-action="fermer">Fermer</button>`); return; }
  const bloc = ({ d, attente, porteur, direct }) => {
    const question = (porteur && (porteur.relance || porteur.attendu)) || '';
    return `<article class="carte sujet-fiche">
      <div class="tete-sujet">${puceNumevo(d, true)}<b>${n(d.titre)}</b><time class="${attente.due ? 'due' : ''}">${((total) => (direct && total > attente.jours ? `${total} j ouvrés d'attente (${attente.jours} depuis la dernière relance)` : `${attente.jours} j ouvrés`))(attenteCumulee(d))}${direct ? '' : ` (côté ${n(attente.qui)})`}</time></div>
      ${d.sujet.contexte_court ? `<p class="doux">${n(d.sujet.contexte_court)}</p>` : ''}
      ${porteur && porteur.attendu ? `<p><span class="etiq">Attendu</span>${n(porteur.attendu)}</p>` : ''}
      ${question && question !== (porteur && porteur.attendu) ? `<p><span class="etiq">Relance</span>${n(question)}</p>` : ''}
      ${questionsDe(d, nom).map((q) => `<p><span class="etiq">Question</span>${n(q.texte)}${q.posee_le ? ` <small class="doux">(${n(jourCourt(q.posee_le))})</small>` : ''}</p>`).join('')}
    </article>`;
  };
  ouvrirPanneau(`
    <div class="panneau-tete"><div class="gros">${avatar(nom)}<h2>${n(nom)}</h2></div><button class="bouton second" data-action="fermer">Fermer</button></div>
    ${x.sujets.length ? `<div class="section"><h3>En attente <small>${x.sujets.length}</small></h3><div class="pile">${x.sujets.map(bloc).join('')}</div></div>` : ''}
    ${x.questions.length ? `<div class="section"><h3>À lui demander <small>${x.questions.length}</small></h3><div class="pile">${x.questions.map(({ q, d }) => `<article class="carte sujet-fiche"><div class="tete-sujet">${d ? puceNumevo(d, true) : ''}<b>${d ? n(d.titre) : ''}</b><time>${q.posee_le ? n(jourCourt(q.posee_le)) : ''}</time></div>${ligneQuestion(q)}${d && d.sujet.contexte_court ? `<p class="doux">${n(d.sujet.contexte_court)}</p>` : ''}</article>`).join('')}</div></div>` : ''}
    ${x.prevus.length ? `<div class="section"><h3>Prévu <small>${x.prevus.length}</small></h3><div class="pile">${x.prevus.map(({ d, tache }) => `<article class="carte sujet-fiche"><div class="tete-sujet">${puceNumevo(d, true)}<b>${n(d.titre)}</b><time>${tache.echeance ? n(jourCourt(tache.echeance)) : ''}</time></div><p>${n(tache.titre)}</p>${d.sujet.contexte_court ? `<p class="doux">${n(d.sujet.contexte_court)}</p>` : ''}</article>`).join('')}</div></div>` : ''}`);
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
      <div class="cles">${pr.demandes.length ? `${pr.demandes.length} demande${pr.demandes.length > 1 ? 's' : ''} ${pr.demandes.map((d) => puceNumevo(d, true)).join('')}` : `Aucune demande étiquetée ${n(pr.titre.toUpperCase())}`}</div>
      ${maitres.length ? `<details class="tickets-projet"><summary>${maitres.length} ticket${maitres.length > 1 ? 's' : ''} du projet Jira</summary>${maitres.map((t) => ligneTicket(t)).join('')}</details>` : ''}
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
    
    ${formulaireTache('', 'Ajouter une tâche personnelle')}</article>`;
}

function vueProjets() {
  return `${entete('Projets')}
    <div class="titre"><h2>Nouveau projet</h2></div>
    <form class="carte nouveau-chantier" data-form="chantier">
      <input type="text" name="titre" placeholder="Nom du projet ou de l'immersion" aria-label="Nom" required>
      <select name="nature" aria-label="Nature"><option value="projet">Projet</option><option value="immersion">Immersion</option></select>
      <button class="bouton" type="submit">Créer</button>
    </form>
    <div class="titre"><h2>En cours</h2></div>
    <section class="grille">${cartesProjets() || '<p class="vide">Aucun projet pour l\'instant.</p>'}</section>`;
}

/** Tickets que je suis sans les porter : j'en suis observateur, rapporteur ou nommé, mais ils ne font partie d'aucune de mes demandes. */
function ticketsSuivis() {
  return etat.tickets.filter((t) => t.origine === 'suivi' && t.responsable !== moi() && ticketOuvert(t, etat.etats) && !etat.demandeDuTicket.has(t.cle) && !etat.projetDuTicket.has(t.cle))
    .sort((a, b) => String(b.maj_jira || '').localeCompare(String(a.maj_jira || '')));
}
function vueSuivis() {
  const demandes = etat.demandes.filter((d) => d.sujet.suivi && !d.finie)
    .sort((a, b) => String(b.derniereActivite || '').localeCompare(String(a.derniereActivite || '')));
  const seuls = ticketsSuivis();
  return `${entete('Tickets', `${demandes.length} demande${demandes.length > 1 ? 's' : ''} suivie${demandes.length > 1 ? 's' : ''}`)}${barreTickets('suivis')}
    <section class="grille">${demandes.map((d) => carteDemande(d)).join('') || '<p class="vide">Aucune demande suivie.</p>'}</section>
    ${seuls.length ? `<div class="titre"><h2>Tickets seuls</h2></div><section class="carte liste-tickets">${seuls.map((t) => {
    const e = etapeTicket(t, etat.etats);
    return `<div class="rang suivi" data-aller="ticket/${n(t.cle)}" tabindex="0">
      <span class="cles"><span class="cle">${n(t.cle)}</span>${lienJira(t.cle, 'Jira')}</span>
      <span class="resume">${n(t.resume || '')}<small>${avatar(t.responsable || '?')} ${n(nomDe(t.responsable) || 'Sans responsable')}</small></span>
      <span class="masque-mobile">${pastilleEtape(e.etape, e.attente)}</span>
      <time>${t.maj_jira ? n(ilYA(t.maj_jira)) : ''}</time></div>`;
  }).join('')}</section>` : ''}`;
}

/** Un commentaire est « arrivé » quand il est entré dans Atlas avec le dernier import. */
function estArrive(x) {
  return Boolean(etat.importPrecedent && x.cree_le && Date.parse(x.cree_le) > Date.parse(etat.importPrecedent));
}
function ligneCommentaire(x, longueur = 110) {
  const d = etat.demandeDuTicket.get(x.ticket_cle);
  return `<button class="${estArrive(x) ? 'arrive' : ''}" data-aller="${d ? `demande/${n(d.cle)}` : `ticket/${n(x.ticket_cle)}`}">
      ${avatar(x.auteur)}<span class="qui"><b>${n(nomDe(x.auteur) || 'Inconnu')}</b>${d ? puceNumevo(d) : `<span class="cle">${n(x.ticket_cle)}</span>`}${d && d.cle !== x.ticket_cle ? `<span class="cle">${n(x.ticket_cle)}</span>` : ''}<time>${n(ilYA(x.date_note))}</time></span>
      <p>${n(texteBrut(x.texte, longueur))}</p></button>`;
}
/** Historique complet des commentaires des autres sur mes demandes, chargé par pages. */
async function chargerCommentaires() {
  const cles = [...etat.demandeDuTicket.keys()];
  const acquis = etat.commentaires ? etat.commentaires.liste : [];
  if (!cles.length) { etat.commentaires = { liste: [], fini: true }; return; }
  let requete = base.from('atlas_notes').select('ticket_cle,date_note,auteur,texte,cree_le').eq('provenance', 'jira').in('ticket_cle', cles);
  if (moi()) requete = requete.neq('auteur', moi());
  const page = await verifier(requete.order('date_note', { ascending: false }).range(acquis.length, acquis.length + 49), 'Lecture des commentaires');
  etat.commentaires = { liste: [...acquis, ...page], fini: page.length < 50 };
}
function vueCommentaires() {
  if (!etat.commentaires) {
    tenter(async () => { await chargerCommentaires(); if (etat.fond.startsWith('#commentaires')) dessinerFond(); });
    return `${entete('Derniers commentaires')}<p class="doux">Chargement…</p>`;
  }
  const { liste, fini } = etat.commentaires;
  return `${entete('Derniers commentaires')}
    <section class="carte fil historique-fil">${liste.map((x) => ligneCommentaire(x, 400)).join('') || '<p class="doux" style="margin:0">Aucun commentaire.</p>'}</section>
    ${fini ? '' : '<p style="margin-top:14px"><button class="bouton second" data-action="commentaires-plus">Voir plus</button></p>'}`;
}

/** Ce qu'une routine a relevé : une ligne par demande, datée du passage. */
function blocRoutine(routine) {
  const quand = new Date(routine.date);
  const jour = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(quand);
  const heure = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(quand);
  const lignes = [...routine.lignes].sort((a, b) => (a.sujet_id ? 0 : 1) - (b.sujet_id ? 0 : 1)).map((l) => {
    const d = l.sujet_id ? etat.demandes.find((x) => x.id === l.sujet_id) : null;
    return `<div class="ligne-routine ${d ? 'cliquable' : ''}" ${d ? `data-aller="demande/${n(d.cle)}" tabindex="0"` : ''}>${d ? puceNumevo(d) : (l.ticket_cle ? `<span class="cle">${n(l.ticket_cle)}</span>` : '')}<p>${n(l.texte)}</p></div>`;
  }).join('');
  return `<div class="routine"><time>${n(jour)}, ${n(heure)}</time>${lignes}</div>`;
}
function vueRoutines() {
  return `${entete('Ça a bougé', `${etat.routines.length} passage${etat.routines.length > 1 ? 's' : ''}`)}
    <section class="pile-large historique">${etat.routines.map((r) => `<article class="carte">${blocRoutine(r)}</article>`).join('') || '<p class="vide">Aucun passage enregistré.</p>'}</section>`;
}

function vueHors() {
  return `${entete('Hors tickets')}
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
    <div class="section"><h3>Demandes liées <small>${pr.demandes.length}</small></h3>
      ${pr.demandes.length ? pr.demandes.map((d) => ligneRaison(d, pr, (d.sujet.raisons_projets || {})[pr.titre.toLowerCase()] || '', false)).join('') : `<p class="doux" style="margin:0">Aucune. Ajoute l'étiquette ${n(pr.titre.toUpperCase())} sur une demande pour la relier à ce projet.</p>`}</div>
    <div class="section"><h3>Tâches</h3><div class="carte"><ul class="taches">${taches.map((t) => ligneTache(t)).join('')}</ul>${formulaireTache(`data-sujet="${pr.id}"`)}</div></div>
    ${blocNotes(notes, `data-sujet="${pr.id}"`)}
    ${pr.sujet.code ? '' : `<div class="section"><button class="lien-bouton" data-action="chantier-clore" data-id="${pr.id}">Archiver ce projet</button></div>`}`);
}

// ---------- Vue Tous les tickets ----------

function ticketsFiltres() {
  const f = etat.filtresTickets;
  let regul = null;
  if (f.portee === 'regul') {
    const r = aRegulariser();
    regul = new Set([...[...r.retards, ...r.sansCriticite, ...r.sansAction, ...r.statuts, ...r.faites].map((t) => t.cle), ...r.ignorees.keys()]);
    etat.regulIgnorees = r.ignorees;
    etat.regulRetards = new Set(r.retards.map((t) => t.cle));
    etat.regulCrit = new Set(r.sansCriticite.map((t) => t.cle));
    etat.regulFaites = new Set(r.faites.map((t) => t.cle));
    etat.statuts = new Set(r.statuts.map((t) => t.cle));
    etat.sansAction = new Set(r.sansAction.map((t) => t.cle));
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

/** Ce qu'il faut saisir pour régulariser un ticket : l'échéance de la prochaine action, la criticité du sujet, l'action proposée. */
function suggestionsRegul(t, d, retard) {
  const jour = aujourdhui();
  const liste = [];
  const prochaine = d ? prochaineAction(d.id) : null;
  // Un AMOA s'aligne sur l'échéance de son NUMEVO. Si celle-ci est dépassée aussi, les deux prennent la date de la prochaine action
  const racine = d && d.numevo && d.numevo.cle !== t.cle ? d.numevo : null;
  if (retard && t.projet === 'AMOA' && racine && racine.echeance && racine.echeance >= jour) liste.push(`Échéance suggérée <b>${n(jourCourt(racine.echeance))}</b> (celle de ${n(racine.cle)})`);
  else if (retard && prochaine && prochaine.echeance && prochaine.echeance >= jour) liste.push(`Échéance suggérée <b>${n(jourCourt(prochaine.echeance))}</b> (${t.projet === 'AMOA' && racine ? `comme ${n(racine.cle)}, ` : ''}${n(prochaine.titre)})`);
  if (!(d && d.sujet.suivi) && t.criticite == null && !regulIgnore(t, 'criticite')) {
    const modele = d ? [d.numevo, ...d.amoa].find((x) => x && x.criticite != null) : null;
    if (modele) liste.push(`Criticité suggérée <b>${modele.criticite}</b>, comme ${n(modele.cle)}`);
    else if (t.criticite_proposee != null) liste.push(`Criticité suggérée <b>${t.criticite_proposee}</b>${t.criticite_motif ? `, ${n(t.criticite_motif)}` : ''}`);
  }
  if (d && etat.sansAction && etat.sansAction.has(t.cle) && d.sujet.action_proposee) {
    liste.push(`Action suggérée <b>${n(d.sujet.action_proposee)}</b>${d.sujet.action_proposee_echeance ? `, pour le ${n(jourCourt(d.sujet.action_proposee_echeance))}` : ''} <button class="bouton petit" data-action="action-creer" data-sujet="${d.id}">Créer la tâche</button>`);
  }
  const statut = d && etat.statuts && etat.statuts.has(t.cle) ? statutSuggere(d) : null;
  if (statut) liste.push(`Statut suggéré <b>${n(statut.etat)}</b>${statut.motif ? ` (${n(statut.motif)})` : ''}`);
  return liste;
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
  // Les lignes déjà régularisées passent en bas de liste
  const estFaite = (t) => Boolean(etat.regulFaites && etat.regulFaites.has(t.cle) && !(etat.sansAction && etat.sansAction.has(t.cle)));
  const inactive = (t) => estFaite(t) || Boolean(etat.regulIgnorees && etat.regulIgnorees.has(t.cle) && !(etat.regulRetards.has(t.cle) || etat.regulCrit.has(t.cle) || etat.statuts.has(t.cle) || etat.sansAction.has(t.cle)));
  if (enRegul) lignes.sort((a, b) => inactive(a) - inactive(b));
  const html = lignes.map((t) => {
    const e = etapeTicket(t, etat.etats);
    const d = etat.demandeDuTicket.get(t.cle);
    const retard = t.echeance && t.echeance < jour && ticketOuvert(t, etat.etats);
    const trouve = etat.recherche ? `Trouvé dans : ${[...etat.recherche.get(t.cle)].join(', ')}` : [t.responsable, t.criticite != null ? `criticité ${t.criticite}` : (etat.filtresTickets.portee === 'regul' ? 'sans criticité' : '')].filter(Boolean).join(', ');
    if (enRegul) {
      const puce = (texte, motif) => `<span class="cle" style="background:var(--retard-fond);color:var(--retard)">${texte}</span>${motif ? `<button class="lien-bouton ecarter" data-action="regul-ignorer" data-cle="${n(t.cle)}" data-motif="${motif}">Écarter</button>` : ''}`;
      const ecartes = (etat.regulIgnorees && etat.regulIgnorees.get(t.cle)) || [];
      const nomsMotifs = { retard: 'Échéance écartée', criticite: 'Criticité écartée', statut: 'Statut écarté', action: 'Prochaine action écartée' };
      const enRetard = Boolean(etat.regulFaites && etat.regulFaites.has(t.cle) ? retard && !ecartes.includes('retard') : etat.regulRetards && etat.regulRetards.has(t.cle));
      const suivie = Boolean(d && d.sujet.suivi);
      const sansCrit = !suivie && t.criticite == null && !ecartes.includes('criticite');
      const statutFaux = Boolean(etat.statuts && etat.statuts.has(t.cle));
      const motifs = [enRetard ? puce(`Échéance dépassée le ${dateCourte(t.echeance)}`, 'retard') : '', sansCrit ? puce('Criticité à donner', 'criticite') : '', etat.sansAction && etat.sansAction.has(t.cle) ? puce(suivie ? 'Demande suivie sans tâche à venir' : 'Prochaine action à définir', suivie ? 'action' : '') : '', statutFaux ? puce('Statut Jira à corriger', 'statut') : '',
        ...ecartes.map((m) => `<span class="cle ecartee">${nomsMotifs[m]}</span><button class="lien-bouton ecarter" data-action="regul-ignorer" data-cle="${n(t.cle)}" data-motif="${m}">Rétablir</button>`)].join('');
      const adresse = etat.reglages.jira_adresse ? n(etat.reglages.jira_adresse + encodeURIComponent(t.cle)) : '';
      const suggestions = suggestionsRegul(t, d, enRetard).map((x) => `<span>${x}</span>`).join('');
      const aJira = enRetard || sansCrit || statutFaux || (etat.regulFaites && etat.regulFaites.has(t.cle));
      const faite = estFaite(t) || (!aJira && !(etat.sansAction && etat.sansAction.has(t.cle)));
      const jiraFait = Boolean(etat.regulFaites && etat.regulFaites.has(t.cle));
      const coche = jiraFait
        ? `<span class="tampon fait">${faite ? 'Fait' : 'Jira fait'}</span><button class="bouton second petit" data-action="regul-faite" data-cle="${n(t.cle)}">Annuler</button>`
        : (aJira ? `<button class="bouton second petit" data-action="regul-faite" data-cle="${n(t.cle)}">Fait</button>` : '');
      // Une fois la partie Jira cochée, il ne reste à l'écran que ce qui se règle dans Atlas
      const motifsVisibles = jiraFait && !faite ? '<span class="cle" style="background:var(--retard-fond);color:var(--retard)">Prochaine action à définir</span>' : motifs;
      return `<div class="rang regul-rang ${faite ? 'regul-faite' : ''}" data-aller="ticket/${n(t.cle)}" tabindex="0">
        <span class="cle">${n(t.cle)}</span>
        <span class="resume">${n(t.resume || '')}<small>${motifsVisibles}</small>${suggestions && !faite ? `<small class="suggestions">${suggestions}</small>` : ''}</span>
        <span class="masque-mobile">${pastilleEtape(e.etape, e.attente)}</span>
        <span class="actions-regul">${adresse && !faite ? `<a class="bouton petit" href="${adresse}" target="_blank" rel="noopener noreferrer">Ouvrir dans Jira</a>` : ''}${coche}</span></div>`;
    }
    return `<div class="rang" data-aller="ticket/${n(t.cle)}" tabindex="0">
      <span class="cles"><span class="cle">${n(t.cle)}</span>${lienJira(t.cle, 'Jira')}</span>
      <span class="resume">${n(t.resume || '')}<small>${n([trouve, ...(t.themes || [])].filter(Boolean).join(', '))}${d && d.cle !== t.cle ? ` ${puceNumevo(d, true)}` : ''}</small></span>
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
  return `${f.portee === 'regul' && !etat.recherche ? entete('À régulariser', '') : `${entete('Tickets', '')}${barreTickets('tickets')}`}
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
    <section class="liste-tickets" id="liste-tickets">${html}</section>
    ${f.portee === 'regul' && !etat.recherche ? ((v) => (v ? `<p class="doux regul-reste">${v} autre${v > 1 ? 's' : ''} demande${v > 1 ? 's' : ''} suivie${v > 1 ? 's' : ''} sans tâche, où tu es simple observateur. <a href="#suivis">Voir les demandes suivies</a></p>` : ''))(sansTache().filter((d) => d.sujet.suivi && !estGelee(d) && !jyParticipe(d)).length) : ''}`;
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
      verifier(base.from('atlas_pieces_jointes').select('ticket_cle').or(`nom.ilike.${motif.replace(/[,()]/g, ' ')},texte.ilike.${motif.replace(/[,()]/g, ' ')}`).limit(500), 'Recherche dans les pièces jointes'),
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
  if (/^#(demande|ticket|projet|personne|document|cas)\//.test(location.hash)) history.replaceState(null, '', etat.fond);
}
function ouvrirPanneau(html) {
  const p = $('#panneau');
  const dejaOuvert = !p.hidden;
  const defilement = p.scrollTop;
  const colonnes = [...p.querySelectorAll('.fiche > div')].map((c) => c.scrollTop);
  p.innerHTML = html;
  p.hidden = false;
  $('#voile').hidden = false;
  if (!dejaOuvert) {
    p.classList.toggle('eclot', Boolean(etat.origine));
    if (etat.origine) {
      const cadre = p.getBoundingClientRect();
      p.style.setProperty('--ox', `${Math.round(etat.origine.x - cadre.left)}px`);
      p.style.setProperty('--oy', `${Math.round(etat.origine.y)}px`);
    }
    etat.origine = null;
  }
  const memeFiche = dejaOuvert && p.dataset.cle === location.hash;
  p.scrollTop = memeFiche ? defilement : 0;
  if (memeFiche) p.querySelectorAll('.fiche > div').forEach((c, i) => { c.scrollTop = colonnes[i] || 0; });
  else { etat.noteASupprimer = null; etat.noteEnEdition = null; }
  const enEdition = p.querySelector('.modif-note textarea');
  if (enEdition && document.activeElement !== enEdition) { enEdition.focus(); enEdition.setSelectionRange(enEdition.value.length, enEdition.value.length); }
  p.dataset.cle = location.hash;
}

/** Résumé rédigé par Claude : le sujet, où on en est, ce qui vient ou qui est attendu. */
function blocResume(sujet, derniereActivite = null) {
  const lignes = String(sujet.a_venir || '').split('\n').map((l) => l.replace(/^[-•]\s*/, '').trim()).filter(Boolean);
  if (!sujet.synthese && !sujet.avancement && !lignes.length) return '<div class="section carte resume-ia"><div><h3>Résumé</h3><p class="doux">Pas encore rédigé.</p></div></div>';
  return `<div class="section carte resume-ia">
    ${sujet.synthese ? `<div><h3>Le sujet</h3><p>${n(sujet.synthese)}</p></div>` : ''}
    ${sujet.avancement ? `<div><h3>Où on en est</h3><p>${n(sujet.avancement)}</p></div>` : ''}
    ${lignes.length ? `<div><h3>À venir ou en attente</h3><ul>${lignes.map((l) => `<li>${n(l)}</li>`).join('')}</ul></div>` : ''}
    ${sujet.synthese_maj ? `<small class="doux">Résumé du ${dateCourte(sujet.synthese_maj)}</small>` : ''}</div>`;
}

/** Point d'avancement rédigé pour le métier, à coller dans le NUMEVO. */
function blocAvancementMetier(d) {
  if (!d.sujet.avancement_metier || d.finie) return '';
  return `<div class="section carte avancement-metier"><h3>Avancement à envoyer au métier</h3>
    <p>${n(d.sujet.avancement_metier)}</p>
    <div class="boutons"><button class="bouton" data-action="avancement-copier" data-sujet="${d.id}">Copier</button><button class="bouton second" data-action="avancement-envoye" data-sujet="${d.id}">Envoyé</button>${lienJira(d.cle, 'Ouvrir dans Jira')}</div></div>`;
}

/** Mes notes (propres à Atlas, supprimables) et les commentaires Jira (lecture seule) sont deux blocs distincts. */
function blocNotes(notes, cibleNote) {
  const miennes = notes.filter((x) => x.provenance !== 'jira');
  const jira = notes.filter((x) => x.provenance === 'jira');
  const origines = { saisie: 'Note', reunion: 'Note de réunion', claude: 'Note de Claude', planner: 'Reprise de Planner' };
  const listeMiennes = miennes.map((x) => `<div class="note perso">
      <div class="note-tete"><b>${origines[x.provenance] || 'Note'}</b>${dateHeure(x.date_note)}${x.ticket_cle ? `<a class="cle" href="#ticket/${n(x.ticket_cle)}">${n(x.ticket_cle)}</a>` : ''}
        ${etat.noteEnEdition === x.id ? '' : `<span class="pousse"><button class="bouton second petit" data-action="note-modifier" data-id="${x.id}">Modifier</button>
        <button class="bouton second petit" data-action="note-supprimer" data-id="${x.id}">${etat.noteASupprimer === x.id ? 'Confirmer la suppression' : 'Supprimer'}</button></span>`}</div>
      ${etat.noteEnEdition === x.id
    ? `<form class="modif-note" data-form="note-modif" data-id="${x.id}"><textarea name="texte" aria-label="Texte de la note" required>${n(x.texte)}</textarea>
        <div><button type="submit" class="bouton petit">Enregistrer</button> <button type="button" class="bouton second petit" data-action="note-annuler">Annuler</button></div></form>`
    : `<div class="texte-jira">${rendreTexteJira(x.texte)}</div>`}</div>`).join('');
  const listeJira = jira.map((x) => `<div class="note jira ${x.auteur && x.auteur === moi() ? 'de-moi' : ''}">
      <div class="note-tete">${avatar(x.auteur)}<b>${n(nomDe(x.auteur) || 'Inconnu')}</b>${x.auteur && x.auteur === moi() ? '<span class="toi">Toi</span>' : ''}${dateHeure(x.date_note)}${x.ticket_cle ? `<a class="cle" href="#ticket/${n(x.ticket_cle)}">${n(x.ticket_cle)}</a>` : ''}</div>
      <div class="texte-jira">${rendreTexteJira(x.texte)}</div></div>`).join('');
  return `<div class="section mes-notes"><h3>Mes notes <small>${miennes.length}</small></h3>
      <form id="form-note" data-form="note" ${cibleNote}>
        <textarea name="texte" placeholder="Ajouter une note datée (appel, décision, avancement)" aria-label="Nouvelle note" required></textarea>
        <button type="submit" class="bouton">Ajouter la note</button></form>
      ${listeMiennes}</div>
    <div class="section"><h3>Commentaires Jira <small>${jira.length}</small></h3>${listeJira || '<p class="doux">Aucun commentaire.</p>'}</div>`;
}

async function panneauDemande(cle) {
  const d = etat.parNumevo.get(cle);
  if (!d) { ouvrirPanneau(`<p class="doux">La demande ${n(cle)} n'est pas dans Atlas.</p><button class="bouton second" data-action="fermer">Fermer</button>`); return; }
  const cles = [d.numevo, ...d.amoa, ...d.techniques].filter(Boolean).map((t) => t.cle);
  marquerVue(d);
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
  const planner = notes.filter((x) => x.provenance === 'planner');
  notes = notes.filter((x) => x.provenance !== 'planner');

  const taches = etat.taches.filter((t) => t.sujet_id === d.id).sort((a, b) => (a.statut === 'fait') - (b.statut === 'fait'));
  const manuelles = d.sujet.groupes || [];
  const autos = Object.keys(FAMILLES).flatMap((famille) => d.groupes[famille].map((nom) => {
    const retirable = famille === 'etiquette' && manuelles.includes(nom);
    return `<span class="groupe ${estProjet(famille, nom) ? 'projet' : ''}" style="--g:${couleurGroupe(famille, nom)}"><button class="lien-bouton" style="text-decoration:none;font-weight:600" data-action="groupe" data-famille="${famille}" data-nom="${n(nom)}">${n(libelleGroupe(famille, nom))}</button>${retirable ? ` <button class="lien-bouton" style="text-decoration:none" data-action="groupe-retirer" data-sujet="${d.id}" data-nom="${n(nom)}" aria-label="Retirer l'étiquette ${n(nom)}">×</button>` : ''}</span>`;
  })).join('');
  const connues = new Map();
  for (const e of [...inventaireGroupes(etat.demandes).etiquette.keys(), ...etat.projets.map((pr) => pr.titre), ...etat.tickets.flatMap((t) => t.themes || [])]) if (!connues.has(e.toLowerCase())) connues.set(e.toLowerCase(), e);
  const portees = new Set(d.groupes.etiquette.map((e) => e.toLowerCase()));
  const suggestions = [...connues.values()].filter((e) => !portees.has(e.toLowerCase())).sort((a, b) => a.localeCompare(b, 'fr'));

  const ls = livrablesDe(d);
  const remplis = ls.filter((x) => x.l && x.l.etat !== 'vide').length;
  const qs = questionsDe(d);
  const decs = decisionsDe(d).filter((x) => x.statut === 'active');
  const cas = casDe(d);
  const deps = dependancesDe(d);
  const nbTickets = [d.numevo, ...d.amoa, ...d.techniques].filter(Boolean).length;
  const sansTitre = (html) => html.replace(/^\s*<div class="section">\s*<h3>[\s\S]*?<\/h3>/, '<div class="section">');
  const tiroir = (cle, titre, resume, contenu, ouvert = false) => (contenu.trim() ? `<details class="tiroir" data-tiroir="${cle}" ${ouvert ? 'open' : ''}><summary><span class="t-titre">${titre}</span><span class="t-resume">${resume}</span><i class="t-chevron" aria-hidden="true"></i></summary><div class="t-corps">${contenu}</div></details>` : '');
  const main = mainDemande(d);
  const attente = attenteDemande(d);
  const prochaine = taches.filter((t) => t.statut !== 'fait').sort((a, b) => String(a.echeance || a.jour_prevu || '9').localeCompare(String(b.echeance || b.jour_prevu || '9')))[0];
  const etatDossier = `<div class="dossier-apercu">${ls.map(({ type, libelle, l }) => { const e = (l && l.etat) || 'vide'; return `<button type="button" class="pastille-livrable ${e}" data-action="tiroir-ouvrir" data-tiroir="dossier" title="${n(libelle)} : ${n(ETATS_LIVRABLE[e])}">${n(libelle.split(' ')[0])}<small>${n(ETATS_LIVRABLE[e])}</small></button>`; }).join('')}</div>`;

  ouvrirPanneau(`
    <div class="panneau-tete"><div class="gros"><div class="tete-liens">${puceNumevo(d)}<span class="liens-jira"><span>Jira</span>${[d.numevo, ...d.amoa, ...d.techniques].filter(Boolean).map((t) => lienJira(t.cle, n(t.cle))).join('')}</span></div><h2>${n(d.titre)}</h2></div>
      <button class="bouton second" data-action="fermer">Fermer</button></div>

    <div class="fiche"><div>
    <div class="section carte situation">
      ${route(d)}
      <div class="situation-ligne"><b class="teinte t${d.rang + 1}">${n(d.etape)}</b>
        ${estGelee(d) ? '<span class="marque gel">Dépriorisé, gelé</span>' : (d.attente ? '<span class="marque attente"><i class="point"></i>En attente</span>' : '')}
        ${main ? `<span class="marque">${avatar(main.qui)}La main est chez ${n(nomDe(main.qui) || main.qui)}${main.depuis ? `, ${joursOuvres(main.depuis)} j ouvrés` : ''}${attente && attente.due ? ' <b class="du">à relancer</b>' : ''}</span>` : ''}
        ${prochaine ? `<span class="marque prochaine">Prochaine action : ${n(prochaine.titre)}${prochaine.echeance ? `, ${n(jourCourt(prochaine.echeance))}` : ''}</span>` : '<span class="marque sans">Aucune prochaine action</span>'}</div>
      <div class="situation-dossier"><span class="doux">Dossier</span>${etatDossier}</div>
    </div>
    ${blocResume(d.sujet, (notes.find((x) => x.provenance !== 'claude' && x.provenance !== 'planner') || {}).date_note || null)}
    ${[d.numevo, ...d.amoa].filter((t) => t && t.action_type).map((t) => `<div class="section">${carteAction(t, true)}</div>`).join('')}
    ${blocAvancementMetier(d)}
    <div class="section"><h3>Tâches</h3><div class="carte">
      <ul class="taches">${taches.map((t) => ligneTache(t)).join('')}</ul>${formulaireTache(`data-sujet="${d.id}"`)}</div></div>

    <div class="tiroirs"><p class="tiroirs-titre">Tout le reste de la demande</p>
    ${tiroir('dossier', 'Dossier', `${remplis} livrable${remplis > 1 ? 's' : ''} commencé${remplis > 1 ? 's' : ''} sur ${ls.length}`, sansTitre(blocDossier(d)))}
    ${tiroir('impact', 'Analyse d\'impact', d.sujet.analyse_impact_maj ? `mise à jour le ${n(jourCourt(String(d.sujet.analyse_impact_maj).slice(0, 10)))}` : '', d.sujet.analyse_impact ? `<div class="carte contenu-fiche">${rendreMarkdown(d.sujet.analyse_impact)}</div>` : '')}
    ${tiroir('cas', 'Cas d\'usage et dépendances', `${cas.length} cas d'usage, ${deps.length} dépendance${deps.length > 1 ? 's' : ''}`, blocCasDependances({ ...d, sujet: { ...d.sujet, analyse_impact: null } }))}
    ${tiroir('decisions', 'Décisions et questions', `${decs.length} décision${decs.length > 1 ? 's' : ''}, ${qs.length} question${qs.length > 1 ? 's' : ''} ouverte${qs.length > 1 ? 's' : ''}`, blocDecisionsQuestions(d))}
    ${tiroir('tickets', 'Tickets', `${nbTickets} ticket${nbTickets > 1 ? 's' : ''}`, `${d.numevo ? ligneTicket(d.numevo) : ''}${d.amoa.map((a) => ligneTicket(a)).join('') || '<p class="doux" style="margin:6px 0 0">Pas encore de ticket AMOA lié.</p>'}${d.techniques.map((t) => ligneTicket(t)).join('')}`)}
    ${tiroir('groupes', 'Groupes et projets', `${d.groupes.etiquette.length + projetsDe(d).length} étiquette${d.groupes.etiquette.length + projetsDe(d).length > 1 ? 's' : ''}`, `<div class="section"><div class="groupes">${autos}</div>
      <div class="groupes" style="margin-top:10px"><span class="doux" style="font-size:13px">Ajouter</span>
        ${suggestions.map((e) => `<button class="groupe suggestion" style="--g:${couleurGroupe('etiquette', e)}" data-action="groupe-ajouter" data-sujet="${d.id}" data-nom="${n(e)}">+ ${n(libelleGroupe('etiquette', e))}</button>`).join('')}
        <form class="ajout-groupe" data-form="groupe" data-sujet="${d.id}"><input type="text" name="nom" placeholder="Autre étiquette" aria-label="Nouvelle étiquette" autocomplete="off" required><button class="bouton second petit" type="submit">Ajouter</button></form></div>
      <label class="doux" style="font-size:13px;display:block;margin-top:12px">Étape placée à la main
        <select data-action="etape-main" data-sujet="${d.id}"><option value="">Automatique</option>${ETAPES.map((e) => `<option ${d.origineEtape === 'main' && d.etape === e ? 'selected' : ''}>${n(e)}</option>`).join('')}</select></label></div>
      ${projetsDe(d).length ? `<div class="section"><h3>Projets</h3>${projetsDe(d).map(({ pr, raison }) => ligneRaison(d, pr, raison, true)).join('')}</div>` : ''}`)}
    ${tiroir('connaissance', 'Connaissance liée', 'fiches, documents, cas d\'usage', blocConnaissanceLiee(d))}
    ${((rs, ats) => tiroir('ateliers', 'Ateliers et recettes', `${ats.length} atelier${ats.length > 1 ? 's' : ''}`, rs.length || ats.length ? `<div class="carte">${rs.map((r) => `<a class="ligne-recette" href="#recette/${r.id}"><b>${n(r.titre)}</b><span class="bilan">${barreRecette(r)}</span></a>`).join('')}${ats.map((a) => `<a class="ligne-fiche" href="#atelier/${a.id}"><b>${n(a.titre)}</b><small>${a.date_atelier ? n(jourCourt(a.date_atelier)) : ''}, ${n(STATUTS_ATELIER[a.statut])}</small></a>`).join('')}</div>` : ''))((etat.recettes || []).filter((r) => r.sujet_id === d.id), (etat.ateliers || []).filter((a) => (a.sujets || []).includes(d.id)))}
    ${tiroir('descriptif', 'Descriptif Jira', 'le texte d\'origine de la demande', `<div class="texte-jira carte">${rendreTexteJira(descriptif || 'Aucun descriptif.')}</div>`)}
    ${tiroir('planner', 'Repris de Planner', `${planner.length} note${planner.length > 1 ? 's' : ''}`, planner.map((x) => `<div class="note planner"><div class="texte-jira">${rendreTexteJira(x.texte)}</div></div>`).join(''))}
    </div>
    </div><div>
    ${blocNotes(notes, `data-sujet="${d.id}" data-ticket="${n(d.cle)}"`)}
    </div></div>`);
}

// ---------- Panneau : ticket ----------

async function panneauTicket(cle) {
  try {
    // Un ticket suivi ouvert n'est plus signalé comme nouveau
    const suivi = etat.parCle.get(cle);
    if (suivi && suivi.maj_jira && !etat.demandeDuTicket.has(cle)) { etat.vues[cle] = suivi.maj_jira; try { localStorage.setItem('atlas-vues', JSON.stringify(etat.vues)); } catch (e) { /* sans stockage, la marque reviendra */ } }
    const [tickets, notes, pieces, sortants, entrants] = await Promise.all([
      verifier(base.from('atlas_tickets').select('*').eq('cle', cle), 'Lecture du ticket'),
      verifier(base.from('atlas_notes').select('id,ticket_cle,date_note,auteur,provenance,texte').eq('ticket_cle', cle).order('date_note', { ascending: false }), 'Lecture des notes'),
      verifier(base.from('atlas_pieces_jointes').select('date_pj,auteur,nom,url,chemin,texte').eq('ticket_cle', cle).order('date_pj', { ascending: false }), 'Lecture des pièces jointes'),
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
      if (p.chemin) return `<div class="ligne-ticket"><a class="resume" href="#" data-action="piece-ouvrir" data-chemin="${n(p.chemin)}">${n(p.nom)}</a><span class="doux" style="font-size:12.5px">${dateCourte(p.date_pj)}${p.auteur ? `, ${n(p.auteur)}` : ''}</span>${sur ? `<a class="jira" href="${n(p.url)}" target="_blank" rel="noopener noreferrer">Jira</a>` : ''}</div>${p.texte ? `<details class="texte-pj"><summary>Texte lu</summary><pre>${n(p.texte)}</pre></details>` : ''}`;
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
      ${blocNotes(notes.map((x) => ({ ...x, ticket_cle: null })), `data-ticket="${n(t.cle)}"`)}
      ${listePieces ? `<div class="section"><h3>Pièces jointes <small>${pieces.length}</small></h3>${listePieces}</div>` : ''}
      ${champs ? `<div class="section"><h3>Champs métier</h3><div class="carte"><dl class="infos">${champs}</dl></div></div>` : ''}`);
  } catch (e) {
    ouvrirPanneau(`<p class="erreur">${n(e.message)}</p><button class="bouton second" data-action="fermer">Fermer</button>`);
  }
}

// ---------- Vue Import ----------

/** Requête effective : la requête d'import courant reçoit en plus les tickets liés à suivre. */
function requete(cle) {
  const jql = etat.reglages[cle] || '';
  if (cle !== 'jql_hebdo' || !etat.aSuivre || !etat.aSuivre.length) return jql;
  const m = jql.match(/^(.*?)\s*(ORDER BY .*)?$/is);
  return `(${m[1]}) OR key in (${etat.aSuivre.join(', ')})${m[2] ? ` ${m[2]}` : ''}`;
}

function vueImport() {
  const libelles = { jql_hebdo: 'Import courant (tout ce qui a bougé en 7 jours, et les tickets liés à tes demandes qui manquent ou sont hors des projets listés)', jql_init: 'Mise en place (tes tickets ouverts)' };
  // Toute requête enregistrée dans les réglages (clé commençant par jql_) apparaît ici, avec son export direct
  const cles = Object.keys(etat.reglages).filter((cle) => cle.startsWith('jql_') && etat.reglages[cle]).sort((a, b) => (a in libelles ? 0 : 1) - (b in libelles ? 0 : 1) || a.localeCompare(b));
  const requetes = cles.map((cle) => `
    <div class="requete"><strong>${n(libelles[cle] || cle.slice(4).replace(/_/g, ' '))}</strong><code>${n(requete(cle))}</code>
      <div class="boutons">${adresseRecherche(requete(cle)) ? `<button type="button" class="bouton petit" data-action="jira-ouvrir" data-cle="${cle}">Importer depuis Jira</button>` : ''}${adresseRecherche(requete(cle)) ? `<a class="bouton second petit" href="${n(adresseRecherche(requete(cle)))}" target="_blank" rel="noopener noreferrer">Ouvrir dans Jira</a>` : ''}${adresseExport(requete(cle)) ? `<button type="button" class="bouton second petit" data-action="copier-export" data-cle="${cle}">Copier l'adresse du CSV</button>` : ''}<button type="button" class="bouton second petit" data-action="copier-reglage" data-cle="${cle}">Copier</button></div></div>`).join('');
  return `${entete('Importer Jira')}
    <div id="recap-import">${recapImport()}</div>
    <div class="pile">
      <div class="carte import-direct"><h2>Importer depuis Jira</h2>
        <p class="doux">Ouvre Jira sur l'import courant. Dans l'onglet Jira, clique ensuite sur le favori « 📥 Import Atlas » : les tickets, commentaires et pièces jointes arrivent ici sans fichier.</p>
        <div class="boutons"><button type="button" class="bouton" data-action="jira-ouvrir" data-cle="jql_hebdo">Ouvrir Jira pour l'import</button><button type="button" class="bouton second" data-action="pj-extraire">Lire le texte des pièces jointes</button></div>
        <pre id="journal-import" class="journal" hidden></pre>
        <details class="favori"><summary>Installer le favori « 📥 Import Atlas » (une seule fois)</summary>
          <p>Affiche la barre de favoris d'Edge (Ctrl+Maj+B), puis fais glisser ce bouton dedans :</p>
          <p><a class="bouton second" href="${n(codeFavori())}" data-favori>📥 Import Atlas</a></p>
          <p class="doux">Si le glisser ne marche pas : ajoute un favori quelconque, modifie-le, nomme-le « 📥 Import Atlas » et colle ce code à la place de l'adresse.</p>
          <button type="button" class="bouton second petit" data-action="favori-copier">Copier le code du favori</button></details></div>
      <details class="carte autres-methodes"><summary><h2>Autres méthodes</h2><span class="doux">Export CSV, requêtes Jira</span></summary>
        <h3>Déposer un export</h3>
        <p class="doux">Export Jira au format CSV (tous les champs).</p>
        <input type="file" id="fichiers" accept=".csv,text/csv,.json,application/json" multiple>
        <label class="case"><input type="checkbox" id="import-tout"> Garder tous les tickets du fichier, sans filtrer</label>
        <button type="button" class="bouton" data-action="importer">Importer</button>
        <h3>Requêtes Jira</h3>${requetes}</details>
      <div class="carte"><h2>Sauvegarde</h2>
        <p class="doux">${etat.sauvegardeLe ? `Dernière le ${dateCourte(etat.sauvegardeLe)}` : 'Aucune pour le moment'}</p>
        <button type="button" class="bouton second" data-action="sauvegarde-telecharger">Télécharger une sauvegarde</button></div>
      <div class="carte"><h2>Derniers imports</h2><table class="historique" id="historique-imports"><tbody><tr><td class="doux">Chargement</td></tr></tbody></table></div>
    </div>`;
}
/** Adresse qui renvoie directement le CSV Jira (tous les champs) d'une requête. Le réglage jira_export permet un autre modèle, avec {jql}. */
function adresseExport(jql) {
  const modele = etat.reglages.jira_export || (etat.reglages.jira_adresse ? `${etat.reglages.jira_adresse.replace(/browse\/?$/, '')}sr/jira.issueviews:searchrequest-csv-all-fields/temp/SearchRequest.csv?jqlQuery={jql}` : '');
  return modele ? modele.replace('{jql}', encodeURIComponent(jql)) : '';
}
/** Adresse de la recherche Jira pour une requête (page ordinaire, d'où l'on exporte). Le réglage jira_recherche permet un autre modèle, avec {jql}. */
function adresseRecherche(jql) {
  const modele = etat.reglages.jira_recherche || (etat.reglages.jira_adresse ? `${etat.reglages.jira_adresse.replace(/browse\/?$/, '')}issues/?jql={jql}` : '');
  return modele ? modele.replace('{jql}', encodeURIComponent(jql)) : '';
}
/** Une sauvegarde complète de la base est prise chaque semaine, à l'ouverture d'Atlas. Elle ne doit jamais bloquer l'application. */
async function sauvegardeHebdo() {
  try {
    const lignes = await verifier(base.from('atlas_sauvegardes').select('cree_le').order('cree_le', { ascending: false }).limit(1), 'Lecture des sauvegardes');
    etat.sauvegardeLe = lignes[0] ? lignes[0].cree_le : null;
    if (!etat.sauvegardeLe || Date.now() - Date.parse(etat.sauvegardeLe) > 7 * 86400000) {
      await verifier(base.rpc('atlas_sauvegarder'), 'Sauvegarde');
      etat.sauvegardeLe = new Date().toISOString();
    }
  } catch (e) { /* sans effet sur le reste */ }
}
/** Ce que le dernier import a changé : demandes qui ont avancé, livrées, nouvelles. */
function recapImport() {
  const r = etat.recap;
  if (!r) return '';
  const avancees = r.avancees.map((cle) => etat.parNumevo.get(cle) || etat.demandes.find((d) => d.cle === cle)).filter(Boolean);
  const nouvelles = r.nouvelles.map((cle) => etat.demandes.find((d) => d.cle === cle)).filter(Boolean);
  const chiffre = (v, un, plusieurs) => `<div><b>${v}</b>${v > 1 ? plusieurs : un}</div>`;
  const cartes = [...avancees.map((d) => carteDemande(d, [], r.avant[d.cle])), ...nouvelles.map((d) => carteDemande(d, [], -1))].join('');
  return `<section class="recap">
    <div class="chiffres">${chiffre(avancees.length, 'demande a avancé', 'demandes ont avancé')}${chiffre(r.livrees, 'demande livrée', 'demandes livrées')}${chiffre(nouvelles.length, 'nouvelle demande', 'nouvelles demandes')}${chiffre(r.notes, 'commentaire ajouté', 'commentaires ajoutés')}</div>
    ${cartes ? `<div class="grille">${cartes}</div>` : ''}</section>`;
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
/** Complément de notes rattachées à des demandes : { notes: [{ numevo, date, provenance, texte, empreinte }] }. Sans doublon. */
async function importerComplement(donnees) {
  const parNumevo = new Map(etat.sujets.filter((x) => x.numevo_cle).map((x) => [x.numevo_cle, x.id]));
  const lignes = (donnees.notes || []).filter((x) => parNumevo.has(x.numevo) && x.texte && x.empreinte)
    .map((x) => ({ sujet_id: parNumevo.get(x.numevo), date_note: x.date, provenance: x.provenance, texte: x.texte, empreinte: x.empreinte }));
  if (!lignes.length) return 0;
  const connues = new Set((await verifier(base.from('atlas_notes').select('empreinte').in('sujet_id', [...new Set(lignes.map((x) => x.sujet_id))]), 'Lecture des notes')).map((x) => x.empreinte));
  const nouvelles = lignes.filter((x) => !connues.has(x.empreinte));
  for (let i = 0; i < nouvelles.length; i += 50) await verifier(base.from('atlas_notes').insert(nouvelles.slice(i, i + 50)), 'Ajout des notes');
  return nouvelles.length;
}
/** Enregistre des tickets convertis (export CSV ou API Jira). Retourne le lot retenu et le nombre de commentaires ajoutés. */
async function enregistrerTickets(donnees, nom, toutGarder, journal, complet = false) {
  const connues = new Set((await toutLire('atlas_tickets', 'cle', 'cle')).map((t) => t.cle));
  const retenues = toutGarder
    ? new Set(donnees.tickets.map((t) => t.cle))
    : choisirTickets(donnees, connues, await toutLire('atlas_liens', 'source,cible,type', 'source,cible,type'));
  const lot = filtrer(donnees, retenues);
  const ecartes = donnees.tickets.length - lot.tickets.length;
  journal(`  ${donnees.tickets.length} tickets lus, ${lot.tickets.length} retenus${ecartes ? `, ${ecartes} écartés (sans rapport avec tes tickets)` : ''}.`);
  if (!lot.tickets.length) { journal('  Rien à importer.'); return { lot, notes: 0 }; }
  const nommes = new Set(lot.nommes);
  const tickets = lot.tickets.map((t) => ({ ...t, origine: nommes.has(t.cle) ? 'suivi' : 'lie', importe_le: new Date().toISOString() }));
  const crees = tickets.filter((t) => !connues.has(t.cle)).length;
  await envoyerParLots('atlas_tickets', tickets, { onConflict: 'cle', retour: 'cle' }, 100);
  await envoyerParLots('atlas_liens', lot.liens, { onConflict: 'source,cible,type', ignoreDuplicates: true, retour: 'source' });
  const notes = await envoyerParLots('atlas_notes', lot.notes, { onConflict: 'ticket_cle,empreinte', ignoreDuplicates: true, retour: 'id' });
  if (complet) await retirerVersionsModifiees(lot, journal);
  const pieces = await envoyerParLots('atlas_pieces_jointes', lot.piecesJointes, { onConflict: 'ticket_cle,url', ignoreDuplicates: true, retour: 'id' });
  await verifier(base.from('atlas_imports').insert({ fichier: nom, tickets_crees: crees, tickets_maj: tickets.length - crees, notes_ajoutees: notes }), 'Enregistrement de l\'import');
  journal(`  ${crees} tickets créés, ${tickets.length - crees} mis à jour, ${notes} commentaires ajoutés, ${pieces} pièces jointes ajoutées.`);
  return { lot, notes };
}
/**
 * Commentaire modifié dans Jira : l'ancienne version reste en base avec une autre empreinte.
 * L'API renvoie tous les commentaires d'un ticket ; une note Jira de même ticket, auteur et minute
 * qui n'y figure plus est une version périmée, retirée.
 */
async function retirerVersionsModifiees(lot, journal) {
  const actuelles = new Set(lot.notes.map((x) => `${x.ticket_cle}|${x.empreinte}`));
  const cles = new Set(lot.notes.map((x) => `${x.ticket_cle}|${x.auteur}|${Date.parse(x.date_note)}`));
  const tickets = [...new Set(lot.notes.map((x) => x.ticket_cle))];
  const perimees = [];
  for (let i = 0; i < tickets.length; i += 100) {
    const lignes = await verifier(base.from('atlas_notes').select('id,ticket_cle,auteur,date_note,empreinte').eq('provenance', 'jira').in('ticket_cle', tickets.slice(i, i + 100)), 'Lecture des commentaires');
    for (const l of lignes) if (!actuelles.has(`${l.ticket_cle}|${l.empreinte}`) && cles.has(`${l.ticket_cle}|${l.auteur}|${Date.parse(l.date_note)}`)) perimees.push(l.id);
  }
  for (let i = 0; i < perimees.length; i += 100) await verifier(base.from('atlas_notes').delete().in('id', perimees.slice(i, i + 100)), 'Versions périmées');
  if (perimees.length) journal(`  ${perimees.length} ancienne(s) version(s) de commentaires modifiés retirée(s).`);
}
/** Après l'enregistrement : demandes reconstruites, rechargement et récapitulatif. */
async function finirImport(avant, notesAjoutees, journal) {
  const demandes = await verifier(base.rpc('atlas_rattacher'), 'Rattachement des demandes');
  journal(`Demandes reconstruites : ${demandes}.`);
  await charger();
  const avancees = etat.demandes.filter((d) => d.cle in avant && d.etape !== 'Abandonné' && d.rang > avant[d.cle]);
  etat.recap = {
    avant,
    avancees: avancees.map((d) => d.cle),
    livrees: avancees.filter((d) => d.etape === 'Livré').length,
    nouvelles: etat.demandes.filter((d) => !(d.cle in avant)).map((d) => d.cle),
    notes: notesAjoutees,
  };
  afficherNav('import');
  const zoneRecap = $('#recap-import');
  if (zoneRecap) { zoneRecap.innerHTML = recapImport(); zoneRecap.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  await chargerHistorique();
  return etat.recap;
}
function journalImport() {
  const zone = $('#journal-import');
  if (zone) zone.textContent = '';
  return (ligne) => { const z = $('#journal-import'); if (!z) return; z.hidden = false; z.textContent += `${ligne}\n`; };
}
async function importer(bouton) {
  const fichiers = [...$('#fichiers').files];
  if (!fichiers.length) { bulle('Choisis au moins un fichier.', true); return; }
  const journal = journalImport();
  bouton.disabled = true;
  const toutGarder = $('#import-tout').checked;
  const avant = Object.fromEntries(etat.demandes.map((d) => [d.cle, d.rang]));
  let notesAjoutees = 0;
  try {
    for (const fichier of fichiers) {
      journal(`Lecture de ${fichier.name}…`);
      if (/\.json$/i.test(fichier.name)) {
        const ajoutees = await importerComplement(JSON.parse(await fichier.text()));
        notesAjoutees += ajoutees;
        journal(`  ${ajoutees} notes ajoutées.`);
        continue;
      }
      notesAjoutees += (await enregistrerTickets(convertirExport(await fichier.text(), moi()), fichier.name, toutGarder, journal)).notes;
    }
    await finirImport(avant, notesAjoutees, journal);
    journal('Import terminé.');
  } catch (e) {
    journal(`Erreur : ${e.message}`);
  } finally {
    bouton.disabled = false;
  }
}

// ---------- Import direct depuis Jira ----------
// Atlas ouvre Jira dans un onglet ; le favori « Import Atlas » y charge pont-jira.js, qui lit les tickets
// par l'API de Jira (session de l'utilisateur) et les renvoie ici par postMessage.

const TAILLE_MAX_PIECE = 15 * 1024 * 1024;
const PIECES_PAR_IMPORT = 150;
let pontJira = null;

/** Code du favori à poser dans la barre de favoris. */
function codeFavori() {
  const adresse = new URL('pont-jira.js', location.href).href;
  return `javascript:(()=>{const s=document.createElement('script');s.src='${adresse}?t='+Date.now();s.onerror=()=>alert('Atlas : le script d\\'import n\\'a pas pu être chargé.');document.body.appendChild(s);})()`;
}
function ouvrirJiraImport(cle) {
  const adresse = adresseRecherche(requete(cle));
  if (!adresse) { bulle('Adresse de Jira absente des réglages (jira_adresse).', true); return; }
  const fenetre = window.open(adresse, 'atlas-jira');
  if (!fenetre) { bulle('Le navigateur a bloqué l\'ouverture de Jira. Autorise les fenêtres pour Atlas.', true); return; }
  pontJira = { fenetre, origine: new URL(adresse).origin, cle, attentePieces: null };
  const journal = journalImport();
  journal('Jira est ouvert dans un nouvel onglet.');
  journal('Une fois la liste des tickets affichée, clique sur le favori « 📥 Import Atlas » dans cet onglet.');
}
function versPont(message) { if (pontJira && pontJira.fenetre && !pontJira.fenetre.closed) pontJira.fenetre.postMessage(message, pontJira.origine); }

async function recevoirJira(paquet) {
  const journal = journalImport();
  versPont({ type: 'atlas-recu' });
  const avant = Object.fromEntries(etat.demandes.map((d) => [d.cle, d.rang]));
  try {
    if (paquet.moi && moi() && paquet.moi !== moi()) journal(`Attention : Jira est ouvert au nom de ${paquet.moi}, Atlas attend ${moi()}.`);
    journal(`Reçu de Jira : ${(paquet.tickets || []).length} tickets.`);
    const nom = `Jira direct (${pontJira ? pontJira.cle.replace(/^jql_/, '') : 'requête'})`;
    const { lot, notes } = await enregistrerTickets(convertirApi(paquet, moi()), nom, false, journal, true);
    versPont({ type: 'atlas-etape', texte: 'Atlas enregistre les pièces jointes…' });
    const copiees = await copierPieces(lot.piecesJointes, journal);
    const recap = await finirImport(avant, notes, journal);
    journal('Import terminé.');
    versPont({ type: 'atlas-fini', texte: `Import terminé : ${recap.avancees.length} demande(s) ont avancé, ${recap.nouvelles.length} nouvelle(s), ${notes} commentaire(s), ${copiees} pièce(s) jointe(s) copiée(s).` });
    await extrairePiecesEnAttente(journal);
  } catch (e) {
    journal(`Erreur : ${e.message}`);
    versPont({ type: 'atlas-erreur', texte: e.message });
  }
}
/** Demande au pont les pièces jointes pas encore gardées dans Atlas, et les range dans le stockage. */
async function copierPieces(pieces, journal) {
  if (!pieces.length || !pontJira) return 0;
  const urls = pieces.map((p) => p.url);
  const deja = new Set();
  for (let i = 0; i < urls.length; i += 100) {
    const lignes = await verifier(base.from('atlas_pieces_jointes').select('url').in('url', urls.slice(i, i + 100)).not('chemin', 'is', null), 'Lecture des pièces jointes');
    lignes.forEach((l) => deja.add(l.url));
  }
  const aCopier = pieces.filter((p) => !deja.has(p.url) && (p.taille == null || p.taille <= TAILLE_MAX_PIECE)).slice(0, PIECES_PAR_IMPORT);
  const tropGrosses = pieces.filter((p) => !deja.has(p.url) && p.taille > TAILLE_MAX_PIECE).length;
  if (tropGrosses) journal(`  ${tropGrosses} pièce(s) jointe(s) de plus de 15 Mo laissée(s) dans Jira.`);
  if (!aCopier.length) return 0;
  journal(`  Copie de ${aCopier.length} pièce(s) jointe(s)…`);
  const parUrl = new Map(aCopier.map((p) => [p.url, p]));
  let copiees = 0;
  await new Promise((fini) => {
    pontJira.attentePieces = {
      fini,
      async recevoir(m) {
        const p = parUrl.get(m.url);
        try {
          if (p && m.fichier && !m.erreur) {
            const id = (p.url.match(/attachment\/(\d+)/) || [])[1] || Date.now();
            const propre = (p.nom || 'fichier').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '_').slice(-120);
            const chemin = `jira/${p.ticket_cle}/${id}-${propre}`;
            const envoi = await base.storage.from('atlas-docs').upload(chemin, m.fichier, { contentType: p.type_mime || m.fichier.type || 'application/octet-stream', upsert: true });
            if (envoi.error) throw envoi.error;
            await verifier(base.from('atlas_pieces_jointes').update({ chemin, taille: m.fichier.size, type_mime: p.type_mime || m.fichier.type || null }).eq('ticket_cle', p.ticket_cle).eq('url', p.url), 'Pièce jointe');
            copiees += 1;
          } else if (p) journal(`  ${p.nom} non copiée (${m.erreur || 'vide'}).`);
        } catch (e) { journal(`  ${p ? p.nom : m.url} non copiée (${e.message}).`); }
        versPont({ type: 'atlas-piece-ok', url: m.url });
      },
    };
    versPont({ type: 'atlas-pieces', pieces: aCopier.map((p) => ({ url: p.url })) });
  });
  pontJira.attentePieces = null;
  journal(`  ${copiees} pièce(s) jointe(s) copiée(s) dans Atlas.`);
  return copiees;
}
/** Lit le texte des pièces jointes copiées qui ne l'ont pas encore été. Sans effet sur l'import s'il échoue. */
let extractionEnCours = false;
async function extrairePiecesEnAttente(journal = () => {}, limite = 200) {
  if (extractionEnCours) return;
  extractionEnCours = true;
  try {
    const pieces = await verifier(base.from('atlas_pieces_jointes').select('id,nom,chemin').not('chemin', 'is', null).is('texte_etat', null).order('date_pj', { ascending: false }).limit(limite), 'Lecture des pièces jointes');
    if (!pieces.length) return;
    journal(`Lecture du texte de ${pieces.length} pièce(s) jointe(s)…`);
    let lues = 0;
    for (const p of pieces) {
      let maj;
      if (!lisible(p.nom)) maj = { texte_etat: 'non_lu' };
      else {
        try {
          const { data, error } = await base.storage.from('atlas-docs').download(p.chemin);
          if (error) throw error;
          const texte = await extraireTexte(data, p.nom);
          maj = texte == null ? { texte_etat: 'non_lu' } : { texte: texte || null, texte_etat: texte ? 'ok' : 'vide' };
          if (texte) lues += 1;
        } catch (e) { maj = { texte_etat: 'erreur' }; }
      }
      await verifier(base.from('atlas_pieces_jointes').update({ ...maj, texte_le: new Date().toISOString() }).eq('id', p.id), 'Texte de la pièce jointe');
    }
    journal(`  Texte lu dans ${lues} pièce(s) jointe(s).`);
    const zone = $('#pj-attente');
    if (zone) zone.textContent = '';
  } catch (e) {
    journal(`  Lecture des pièces jointes interrompue : ${e.message}`);
  } finally {
    extractionEnCours = false;
    await liberer();
  }
}
window.addEventListener('message', (e) => {
  // Seul Jira (origine des réglages) est écouté. Atlas a pu être rechargé depuis l'ouverture de l'onglet : on reprend alors la fenêtre émettrice.
  let origineJira = null;
  try { origineJira = etat.reglages.jira_adresse ? new URL(etat.reglages.jira_adresse).origin : null; } catch (x) { origineJira = null; }
  if (!origineJira || e.origin !== origineJira || !e.source) return;
  const m = e.data || {};
  if (m.type === 'atlas-jira' && (!pontJira || pontJira.fenetre !== e.source)) pontJira = { fenetre: e.source, origine: e.origin, cle: 'jql_hebdo', attentePieces: null };
  if (!pontJira || e.source !== pontJira.fenetre) return;
  if (m.type === 'atlas-jira') recevoirJira(m);
  else if (m.type === 'atlas-piece' && pontJira.attentePieces) pontJira.attentePieces.recevoir(m);
  else if (m.type === 'atlas-pieces-fin' && pontJira.attentePieces) pontJira.attentePieces.fini();
});

// ---------- Écritures ----------

async function ajouterTache(formulaire) {
  const titre = formulaire.elements.titre.value.trim();
  if (!titre) return;
  const ligne = {
    titre,
    sujet_id: (formulaire.elements.sujet && formulaire.elements.sujet.value) || formulaire.dataset.sujet || null,
    jour_prevu: formulaire.dataset.jour || null,
    echeance: (formulaire.elements.echeance && formulaire.elements.echeance.value) || null,
    contrat: formulaire.dataset.contrat === '1',
  };
  const creees = await verifier(base.from('atlas_taches').insert(ligne).select(), 'Ajout de la tâche');
  etat.taches.push(...creees);
  etat.slotOuvert = null;
  redessiner();
}
async function majDecision(id, modification) {
  const x = etat.decisions.find((y) => y.id === id);
  const avant = x ? Object.fromEntries(Object.keys(modification).map((k) => [k, x[k]])) : null;
  await verifier(base.from('atlas_decisions').update({ ...modification, maj_le: new Date().toISOString() }).eq('id', id), 'Mise à jour de la décision');
  if (x) Object.assign(x, modification);
  router();
  if (avant) bulle('Décision mise à jour', false, () => majDecision(id, avant));
}
async function majQuestion(id, modification) {
  const x = etat.questions.find((y) => y.id === id);
  const avant = x ? Object.fromEntries(Object.keys(modification).map((k) => [k, x[k] ?? null])) : null;
  await verifier(base.from('atlas_questions').update(modification).eq('id', id), 'Mise à jour de la question');
  if (x) Object.assign(x, modification);
  router();
  if (avant) bulle(modification.statut === 'repondue' ? 'Question marquée répondue' : 'Question mise à jour', false, () => majQuestion(id, avant));
}
async function majTache(id, modification) {
  await verifier(base.from('atlas_taches').update(modification).eq('id', id), 'Mise à jour de la tâche');
  const t = etat.taches.find((x) => x.id === id);
  if (t) Object.assign(t, modification);
  redessiner();
}
/** Marque des relances comme envoyées : le compteur d'attente repart de zéro et une note datée garde la trace. Annulable. */
/** Date (AAAA-MM-JJ) dans n jours ouvrés. */
function dansJoursOuvres(nombre) {
  const d = new Date(`${aujourdhui()}T12:00:00`);
  for (let reste = nombre; reste > 0;) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) reste -= 1; }
  return d.toISOString().slice(0, 10);
}
async function relanceFaite(cibles) {
  if (!cibles.length) return;
  const maintenant = new Date().toISOString();
  const avant = cibles.map((c) => ({ cle: c.ticket.cle, main_depuis: c.ticket.main_depuis || null }));
  const notes = [];
  const prochaine = dansJoursOuvres(seuilRelance());
  const reports = [];
  for (const c of cibles) {
    if (c.d) {
      const noms = String(c.a || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
      const visees = etat.taches.filter((t) => t.sujet_id === c.d.id && t.statut !== 'fait' && t.personne && noms.includes(t.personne.toLowerCase()) && (!t.echeance || t.echeance < prochaine));
      for (const t of visees) {
        const ancienne = t.echeance || null;
        await verifier(base.from('atlas_taches').update({ echeance: prochaine }).eq('id', t.id), 'Report de la tâche');
        reports.push({ id: t.id, echeance: ancienne });
        t.echeance = prochaine;
      }
    }
    await verifier(base.from('atlas_tickets').update({ main_depuis: maintenant, derniere_relance: maintenant }).eq('cle', c.ticket.cle), 'Enregistrement de la relance');
    const reel = etat.parCle.get(c.ticket.cle);
    if (reel) reel.main_depuis = maintenant;
    if (c.d) {
      const texte = `Relance envoyée${c.a ? ` à ${c.a}` : ''}`;
      const creees = await verifier(base.from('atlas_notes').insert([{ sujet_id: c.d.id, date_note: maintenant, auteur: moi() || null, provenance: 'saisie', texte, empreinte: empreinte(`${maintenant}|${c.ticket.cle}|${texte}`) }]).select('id'), 'Note de relance');
      notes.push(...creees.map((x) => x.id));
    }
  }
  construire();
  redessiner();
  bulle(`${cibles.length > 1 ? `${cibles.length} relances notées` : 'Relance notée'}${reports.length ? `, ${reports.length} tâche${reports.length > 1 ? 's' : ''} reportée${reports.length > 1 ? 's' : ''} au ${jourCourt(prochaine)}` : ''}`, false, async () => {
    for (const a of avant) {
      await verifier(base.from('atlas_tickets').update({ main_depuis: a.main_depuis, derniere_relance: null }).eq('cle', a.cle), 'Annulation de la relance');
      const reel = etat.parCle.get(a.cle);
      if (reel) reel.main_depuis = a.main_depuis;
    }
    if (notes.length) await verifier(base.from('atlas_notes').delete().in('id', notes), 'Annulation de la relance');
    for (const r of reports) {
      await verifier(base.from('atlas_taches').update({ echeance: r.echeance }).eq('id', r.id), 'Annulation de la relance');
      const t = etat.taches.find((x) => x.id === r.id);
      if (t) t.echeance = r.echeance;
    }
    construire();
    redessiner();
  });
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
  if (hash.startsWith('#agenda') || hash.startsWith('#taches') || hash.startsWith('#hors')) return ['taches', vueTaches];
  if (hash.startsWith('#decisions')) return ['decisions', vueDecisions];
  if (hash.startsWith('#ateliers')) return ['ateliers', vueAteliers];
  if (hash.startsWith('#atelier/')) return ['ateliers', vueAtelier];
  if (hash.startsWith('#recettes')) return ['recettes', vueRecettes];
  if (hash.startsWith('#recette/')) return ['recettes', vueRecette];
  if (hash.startsWith('#encyclopedie')) return ['encyclopedie', vueEncyclopedie];
  if (hash.startsWith('#fiche/')) return ['encyclopedie', vueFiche];
  if (hash.startsWith('#glossaire')) return ['glossaire', vueGlossaire];
  if (hash.startsWith('#documents')) return ['documents', vueDocuments];
  if (hash.startsWith('#cas')) return ['cas', vueCas];
  if (hash.startsWith('#carnet')) return ['carnet', vueCarnet];
  if (hash.startsWith('#metier')) return ['metier', vueMetier];
  if (hash.startsWith('#tableau')) return ['tableau', vueTableau];
  if (hash.startsWith('#projets')) return ['projets', vueProjets];
  if (hash.startsWith('#interlocuteurs')) return ['interlocuteurs', vueInterlocuteurs];
  if (hash.startsWith('#suivis')) return ['suivis', vueSuivis];
  if (hash.startsWith('#routines')) return ['routines', vueRoutines];
  if (hash.startsWith('#commentaires')) return ['commentaires', vueCommentaires];
  if (hash.startsWith('#tickets/regul')) return ['tickets/regul', vueTickets];
  if (hash.startsWith('#tickets')) return ['tickets', vueTickets];
  if (hash.startsWith('#import')) return ['import', vueImport];
  return ['aujourdhui', vueAujourdhui];
}

function dessinerFond() {
  const [nom, vue] = vueDeBase(etat.fond);
  if (nom === 'tickets/regul') etat.filtresTickets.portee = 'regul';
  else if (nom === 'tickets' && etat.filtresTickets.portee === 'regul') etat.filtresTickets.portee = 'miens';
  const actif = document.activeElement && document.activeElement.id === 'recherche';
  afficherNav(nom);
  $('#vue').innerHTML = vue();
  etat.vientDeCocher = null;
  animerAnneau();
  const champ = $('#recherche');
  if (champ) {
    champ.value = etat.texteRecherche;
    if (actif) { champ.focus(); champ.setSelectionRange(champ.value.length, champ.value.length); }
  }
  if (nom === 'import') chargerHistorique();
  if (etat.sectionVoulue) {
    const ancre = etat.sectionVoulue;
    setTimeout(() => {
      const s = document.getElementById(ancre);
      if (!s || etat.sectionVoulue !== ancre) return;
      etat.sectionVoulue = null;
      window.scrollTo({ top: s.getBoundingClientRect().top + window.scrollY - 150 });
    }, 30);
  }
}

/** L'anneau du contrat se remplit depuis sa valeur précédente, et se ferme avec un effet quand tout est tenu. */
function animerAnneau() {
  const anneau = $('.anneau');
  if (!anneau) return;
  const part = Number(anneau.dataset.p);
  const avant = etat.anneau;
  etat.anneau = part;
  if (avant == null || avant === part) return;
  anneau.style.setProperty('--p', avant);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    anneau.style.setProperty('--p', part);
    if (part === 1 && avant < 1) anneau.classList.add('boucle');
  }));
}

function redessiner() {
  redessinEnAttente = false;
  dessinerFond();
  if (location.hash.startsWith('#demande/')) panneauDemande(decodeURIComponent(location.hash.slice(9)));
  else if (location.hash.startsWith('#projet/')) panneauProjet(decodeURIComponent(location.hash.slice(8)));
  else if (location.hash.startsWith('#personne/')) panneauPersonne(decodeURIComponent(location.hash.slice(10)));
  else if (location.hash.startsWith('#document/')) panneauDocument(decodeURIComponent(location.hash.slice(10)));
  else if (location.hash.startsWith('#cas/')) panneauCas(decodeURIComponent(location.hash.slice(5)));
}

function router() {
  if ($('#application').hidden) return;
  const hash = location.hash || '#aujourdhui';
  const m = hash.match(/^#(demande|ticket|projet|personne|document|cas)\/(.+)$/);
  if (m) {
    if (!$('#vue').innerHTML) dessinerFond();
    const cle = decodeURIComponent(m[2]);
    if (m[1] === 'personne') { panneauPersonne(cle); return; }
    if (m[1] === 'document') { panneauDocument(cle); return; }
    if (m[1] === 'cas') { if (!$('#vue').innerHTML || !etat.fond) { etat.fond = '#cas'; dessinerFond(); } panneauCas(cle); return; }
    if ($('#panneau').hidden) ouvrirPanneau('<p class="doux">Chargement…</p>');
    // Un ticket qui est la racine d'une demande, ou l'un de ses AMOA, s'ouvre sur la fiche complète de la demande (résumé, tâches, notes)
    const demande = m[1] === 'ticket' ? etat.demandeDuTicket.get(cle) : null;
    const porte = demande && (demande.cle === cle || demande.amoa.some((a) => a.cle === cle));
    if (porte) history.replaceState(null, '', `#demande/${demande.cle}`);
    if (m[1] === 'demande' || porte) panneauDemande(porte ? demande.cle : cle); else if (m[1] === 'projet') panneauProjet(cle); else panneauTicket(cle);
    return;
  }
  $('#panneau').hidden = true;
  $('#voile').hidden = true;
  if (!hash.startsWith('#tickets') && etat.recherche) { etat.recherche = null; etat.texteRecherche = ''; etat.infoRecherche = ''; }
  etat.fond = hash;
  dessinerFond();
  window.scrollTo(0, 0);
}

/** Filtre en direct les listes de l'espace Connaissance, et masque les groupes devenus vides. */
function filtrerK(id, valeur) {
  const zone = $('.k-resultats');
  if (id === 'filtre-fiches' && zone) {
    const actif = Boolean(valeur.trim());
    zone.innerHTML = actif ? resultatsK(valeur) : '';
    zone.hidden = !actif;
    document.querySelectorAll('.k-vue-ensemble, .k-principal > .k-groupe').forEach((e) => { e.hidden = actif; });
    document.querySelectorAll('.k-aucun').forEach((a) => { a.hidden = !actif || zone.innerHTML !== ''; });
    return;
  }
  const q = id === 'filtre-cas' ? normaliser(valeur) : valeur.trim().toLowerCase();
  const ligne = { 'filtre-fiches': '.k-ligne-fiche', 'filtre-glossaire': '.glossaire .terme', 'filtre-cas': '.ligne-cas', 'filtre-decisions': '.pile-decisions .decision', 'filtre-docs': '.k-doc' }[id];
  let visibles = 0;
  document.querySelectorAll(ligne).forEach((el) => { el.hidden = Boolean(q) && !(el.dataset.texte || '').includes(q); if (!el.hidden) visibles++; });
  document.querySelectorAll('.k-process').forEach((p) => { p.hidden = Boolean(q) && !p.querySelector('.ligne-cas:not([hidden])'); });
  document.querySelectorAll('.k-groupe, .k-bandeau').forEach((g) => { g.hidden = Boolean(q) && !g.querySelector(`${ligne}:not([hidden])`); });
  document.querySelectorAll('.k-recentes, .k-vue-ensemble').forEach((r) => { r.hidden = Boolean(q); });
  document.querySelectorAll('.k-tout').forEach((r) => { r.hidden = !q; });
  document.querySelectorAll('.k-aucun').forEach((a) => { a.hidden = !q || visibles > 0; });
}

// ---------- Événements ----------

const surDocuments = () => location.hash.startsWith('#documents') || location.hash.startsWith('#document/');
const contientFichiers = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
document.addEventListener('dragover', (e) => { if (!surDocuments() || !contientFichiers(e)) return; e.preventDefault(); document.body.classList.add('k-depot-actif'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget || e.relatedTarget === document.documentElement) document.body.classList.remove('k-depot-actif'); });
document.addEventListener('drop', (e) => {
  if (!surDocuments() || !contientFichiers(e)) return;
  e.preventDefault();
  document.body.classList.remove('k-depot-actif');
  const fichiers = [...e.dataTransfer.files];
  if (fichiers.length) tenter(() => deposerFichiers(fichiers));
});
document.addEventListener('click', (evenement) => {
  const cible = evenement.target;
  if (!(cible.closest && cible.closest('.rattache'))) document.querySelectorAll('.rattache-suggestions').forEach((b) => { b.hidden = true; });
  if (cible.closest && cible.closest('[data-favori]')) { evenement.preventDefault(); bulle('Fais glisser ce bouton dans la barre de favoris, sans cliquer dessus.'); return; }
  const trouve = cible.closest && cible.closest('.k-trouve');
  if (trouve) etat.sectionVoulue = trouve.dataset.section || null;
  const renvoi = cible.closest && cible.closest('[data-source]');
  if (renvoi) {
    evenement.preventDefault();
    const s = document.getElementById(`src-${renvoi.dataset.source}`);
    if (s) { s.scrollIntoView({ behavior: 'smooth', block: 'center' }); s.classList.add('eclaire'); setTimeout(() => s.classList.remove('eclaire'), 1600); }
    return;
  }
  const ancre = cible.closest && cible.closest('[data-ancre]');
  if (ancre) {
    evenement.preventDefault();
    const s = document.getElementById(ancre.dataset.ancre);
    if (s) window.scrollTo({ top: s.getBoundingClientRect().top + window.scrollY - 150, behavior: 'smooth' });
    return;
  }
  document.querySelectorAll('details.k-menu[open]').forEach((m) => { if (!m.contains(cible)) m.open = false; });
  const action = cible.closest('[data-action]');
  if (action && action.tagName !== 'SELECT' && action.type !== 'checkbox') {
    evenement.preventDefault();
    const { id } = action.dataset;
    const tache = etat.taches.find((t) => t.id === id);
    const actions = {
      'tache-cocher': async () => {
        if (!tache) return null;
        if (tache.statut === 'fait') return majTache(id, { statut: 'a_faire', fait_le: null });
        etat.vientDeCocher = id;
        if (tache.recurrence && RECURRENCES[tache.recurrence]) {
          // La suivante porte la répétition : décocher puis recocher celle-ci n'en recrée pas une deuxième
          const suivante = { titre: tache.titre, sujet_id: tache.sujet_id || null, personne: tache.personne || null, recurrence: tache.recurrence, echeance: prochaineOccurrence(tache.echeance, tache.recurrence) };
          const creees = await verifier(base.from('atlas_taches').insert(suivante).select(), 'Création de la tâche suivante');
          etat.taches.push(...creees);
          await majTache(id, { statut: 'fait', fait_le: new Date().toISOString(), recurrence: null });
          bulle(`Prochaine le ${jourCourt(suivante.echeance)}`);
          return null;
        }
        return majTache(id, { statut: 'fait', fait_le: new Date().toISOString() });
      },
      'contrat-reprendre': () => {
        if (!tache) return null;
        if (etat.taches.filter((t) => t.contrat && t.jour_prevu === aujourdhui()).length >= 3) { bulle('Le contrat du jour est déjà complet.', true); return null; }
        return majTache(id, { jour_prevu: aujourdhui() });
      },
      'contrat-laisser': () => tache && majTache(id, { contrat: false }),
      'tache-modifier': () => { etat.tacheEnEdition = id; redessiner(); const champ = $('.edition-tache input'); if (champ) { champ.focus(); champ.select(); } },
      'tache-edition-annuler': () => { etat.tacheEnEdition = null; redessiner(); },
      'tache-reporter': () => {
        if (!tache) return null;
        const avant = tache.echeance;
        const d = new Date();
        d.setDate(d.getDate() + (action.dataset.report === 'lundi' ? ((8 - d.getDay()) % 7 || 7) : 7));
        const cible = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        return majTache(id, { echeance: cible }).then(() => bulle(`Reportée au ${jourCourt(cible)}`, false, () => majTache(id, { echeance: avant })));
      },
      'tache-jour': () => tache && majTache(id, { jour_prevu: tache.jour_prevu === aujourdhui() ? null : aujourdhui() }),
      'tache-supprimer': async () => {
        if (!tache) return;
        await verifier(base.from('atlas_taches').delete().eq('id', id), 'Suppression de la tâche');
        etat.taches = etat.taches.filter((t) => t.id !== id);
        redessiner();
        bulle('Tâche supprimée', false, async () => {
          const remises = await verifier(base.from('atlas_taches').insert({ ...tache }).select(), 'Rétablissement de la tâche');
          etat.taches.push(...remises);
          redessiner();
        });
      },
      'contrat-retirer': () => majTache(id, { contrat: false }),
      'contrat-choisir': () => {
        if (!tache) return null;
        if (etat.taches.filter((t) => t.contrat && t.jour_prevu === aujourdhui()).length >= 3) { bulle('Le contrat du jour est déjà complet.', true); return null; }
        etat.slotOuvert = null;
        return majTache(id, { contrat: true, jour_prevu: aujourdhui() });
      },
      'contrat-nouveau': () => { etat.slotOuvert = Number(action.dataset.slot); dessinerFond(); const champ = document.querySelector('.pari.libre input'); if (champ) champ.focus(); },
      'groupe': () => basculerFiltre(action.dataset.famille, action.dataset.nom),
      'groupe-ajouter': () => { const s = etat.sujets.find((x) => x.id === action.dataset.sujet); const nom = action.dataset.nom; return majSujet(s.id, { groupes: [...new Set([...(s.groupes || []), nom])], groupes_exclus: (s.groupes_exclus || []).filter((g) => g !== nom) }); },
      'groupe-retirer': () => { const s = etat.sujets.find((x) => x.id === action.dataset.sujet); return majSujet(s.id, { groupes: (s.groupes || []).filter((g) => g !== action.dataset.nom), groupes_exclus: [...new Set([...(s.groupes_exclus || []), action.dataset.nom])] }); },
      'chantier-clore': async () => { fermerPanneau(); await majSujet(id, { clos: true }); },
      'theme': () => {
        const suivant = document.documentElement.dataset.theme === 'nuit' ? 'jour' : 'nuit';
        document.documentElement.dataset.theme = suivant;
        try { localStorage.setItem('atlas-theme', suivant); } catch (e) { /* stockage indisponible : le choix vaut pour cette visite */ }
      },
      'deconnexion': async () => { await base.auth.signOut(); location.hash = ''; location.reload(); },
      'fermer': () => fermerPanneau(),
      'annuler': async () => {
        const retablir = etat.annuler;
        etat.annuler = null;
        clearTimeout(minuterieBulle);
        $('#bulle').hidden = true;
        if (retablir) { await retablir(); bulle('Annulé'); }
      },
      'note-modifier': () => { etat.noteEnEdition = id; etat.noteASupprimer = null; router(); },
      'note-annuler': () => { etat.noteEnEdition = null; router(); },
      'note-supprimer': async () => {
        if (etat.noteASupprimer !== id) { etat.noteASupprimer = id; router(); return; }
        const [note] = await verifier(base.from('atlas_notes').select('id,ticket_cle,sujet_id,date_note,auteur,provenance,texte,empreinte').eq('id', id), 'Lecture de la note');
        await verifier(base.from('atlas_notes').delete().eq('id', id).neq('provenance', 'jira'), 'Suppression de la note');
        etat.noteASupprimer = null;
        router();
        bulle('Note supprimée', false, note ? async () => {
          await verifier(base.from('atlas_notes').insert(note), 'Rétablissement de la note');
          router();
        } : null);
      },
      'tickets-effacer': () => { etat.filtresTickets = { portee: 'tous', projet: '', theme: '', ouverts: false }; etat.recherche = null; etat.texteRecherche = ''; etat.infoRecherche = ''; if (location.hash !== '#tickets') location.hash = '#tickets'; else dessinerFond(); },
      'importer': () => importer(action),
      'jira-ouvrir': () => ouvrirJiraImport(action.dataset.cle),
      'tiroir-ouvrir': () => { const t = document.querySelector(`details.tiroir[data-tiroir="${action.dataset.tiroir}"]`); if (t) { t.open = true; t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
      'action-en-tache': async () => {
        const t = etat.parCle.get(action.dataset.cle) || etat.tickets.find((x) => x.cle === action.dataset.cle);
        const d = etat.demandeDuTicket.get(action.dataset.cle);
        if (!t) return;
        const type = typeAction(t.action_type);
        const ligne = { titre: t.action_objet || `${type.nom} ${t.cle}`, sujet_id: d ? d.id : null, echeance: aujourdhui(), personne: t.action_destinataire || null };
        const creees = await verifier(base.from('atlas_taches').insert(ligne).select(), 'Ajout de la tâche');
        etat.taches.push(...creees);
        redessiner();
      },
      'rattache-choisir': () => {
        const r = action.closest('.rattache');
        const l = libelleSujet(action.dataset.sujet);
        r.querySelector('input[name="sujet"]').value = action.dataset.sujet;
        const choisi = r.querySelector('.rattache-choisi');
        choisi.innerHTML = `${l.d ? puceNumevo(l.d) : `<span class="cle">${n(l.cle)}</span>`}<span class="titre-choisi">${n(l.titre)}</span><button type="button" class="retirer" data-action="rattache-retirer" aria-label="Retirer le rattachement" title="Retirer le rattachement">×</button>`;
        choisi.hidden = false;
        const champ = r.querySelector('.rattache-cherche'); champ.value = ''; champ.hidden = true;
        r.querySelector('.rattache-suggestions').hidden = true;
      },
      'rattache-retirer': () => {
        const r = action.closest('.rattache');
        r.querySelector('input[name="sujet"]').value = '';
        r.querySelector('.rattache-choisi').hidden = true;
        const champ = r.querySelector('.rattache-cherche'); champ.hidden = false; champ.focus();
      },
      'taches-filtre': () => { etat.filtreTaches = action.dataset.valeur; dessinerFond(); },
      'fiche-tranchee': async () => { const f = (etat.fiches || []).find((x) => x.slug === action.dataset.slug); if (!f) return; await verifier(base.from('atlas_fiches').update({ etat: 'validee', verifiee_le: aujourdhui() }).eq('id', f.id), 'Fiche'); f.etat = 'validee'; dessinerFond(); bulle('Contradiction tranchée'); },
      'pj-extraire': async () => { action.disabled = true; const journal = journalImport(); await extrairePiecesEnAttente(journal, 500); journal('Lecture terminée.'); action.disabled = false; },
      'favori-copier': async () => { await navigator.clipboard.writeText(codeFavori()); bulle('Code du favori copié'); },
      'piece-ouvrir': async () => {
        const fenetre = window.open('', '_blank');
        const { data, error } = await base.storage.from('atlas-docs').createSignedUrl(action.dataset.chemin, 300);
        if (error) { if (fenetre) fenetre.close(); bulle(error.message, true); return; }
        if (fenetre) fenetre.location = data.signedUrl; else location.href = data.signedUrl;
      },
      'copier-export': async () => { await navigator.clipboard.writeText(adresseExport(requete(action.dataset.cle))); bulle('Adresse copiée'); },
      'note-rapide': () => ouvrirSaisie(),
      'commentaires-plus': async () => { const y = window.scrollY; await chargerCommentaires(); dessinerFond(); window.scrollTo(0, y); },
      'regul-ignorer': async () => {
        const ticket = etat.parCle.get(action.dataset.cle);
        if (!ticket) return;
        const { motif } = action.dataset;
        const ignore = { ...(ticket.regul_ignore || {}) };
        if (regulIgnore(ticket, motif)) delete ignore[motif]; else ignore[motif] = signatureRegul(ticket, motif);
        await verifier(base.from('atlas_tickets').update({ regul_ignore: ignore }).eq('cle', ticket.cle), 'Régularisation');
        ticket.regul_ignore = ignore;
        redessiner();
      },
      'regul-faite': async () => {
        const ticket = etat.parCle.get(action.dataset.cle);
        if (!ticket) return;
        const valeur = regulFaite(ticket) ? null : new Date().toISOString();
        await verifier(base.from('atlas_tickets').update({ regul_faite_le: valeur }).eq('cle', ticket.cle), 'Régularisation');
        ticket.regul_faite_le = valeur;
        redessiner();
      },
      'copier-reglage': async () => { await navigator.clipboard.writeText(requete(action.dataset.cle)); bulle('Requête copiée'); },
      'action-creer': async () => {
        const d = etat.demandes.find((x) => x.id === action.dataset.sujet);
        if (!d || !d.sujet.action_proposee) return;
        const creees = await verifier(base.from('atlas_taches').insert({ titre: d.sujet.action_proposee, sujet_id: d.id, echeance: d.sujet.action_proposee_echeance || null }).select(), 'Ajout de la tâche');
        etat.taches.push(...creees);
        redessiner();
        bulle('Tâche créée');
      },
      'avancement-copier': async () => {
        const d = etat.demandes.find((x) => x.id === action.dataset.sujet);
        if (!d) return;
        await navigator.clipboard.writeText(d.sujet.avancement_metier || '');
        bulle('Avancement copié');
      },
      'fiche-modifier': () => { etat.ficheEdition = action.dataset.slug; dessinerFond(); window.scrollTo(0, 0); },
      'fiche-annuler': () => { etat.ficheEdition = null; dessinerFond(); },
      'atelier-assembler': async () => {
        const a = etat.ateliers.find((x) => x.id === action.dataset.atelier);
        if (!a) return;
        const avant = a.ordre_du_jour || null;
        await majAtelier(a.id, { ordre_du_jour: ordreDuJour(a) });
        dessinerFond();
        if (avant) bulle('Ordre du jour réassemblé', false, async () => { await majAtelier(a.id, { ordre_du_jour: avant }); dessinerFond(); });
      },
      'atelier-copier': async () => {
        const a = etat.ateliers.find((x) => x.id === action.dataset.atelier);
        const champ = document.querySelector(`textarea[data-atelier="${action.dataset.atelier}"][data-champ-atelier="${action.dataset.champ}"]`);
        await navigator.clipboard.writeText(champ ? champ.value : ((a && a[action.dataset.champ]) || ''));
        bulle('Copié');
      },
      'atelier-tenu': async () => { await majAtelier(action.dataset.atelier, { statut: 'tenu' }); dessinerFond(); },
      'recette-copier': async () => {
        const r = etat.recettes.find((x) => x.id === action.dataset.recette);
        if (r) { await navigator.clipboard.writeText(etatRecettePourMetier(r)); bulle('État de la recette copié'); }
      },
      'cas-macro': () => { etat.filtreMacro = action.dataset.macro === 'Tous' ? null : action.dataset.macro; dessinerFond(); },
      'registre-appliquer': () => appliquerRegistre(),
      'registre-annuler': () => { etat.apercuRegistre = null; dessinerFond(); },
      'docs-facette': () => { const f = { ...(etat.facettesDocs || {}) }; const { cle, valeur } = action.dataset; f[cle] = f[cle] === valeur && cle !== 'statut' ? null : valeur; if (cle === 'statut') { f.type = null; f.domaine = null; f.filiale = null; } etat.facettesDocs = f; dessinerFond(); },
      'docs-effacer': () => { etat.resultatsDocs = null; etat.texteRechercheDocs = ''; dessinerFond(); },
      'k-perimetre': () => { etat.vuePerimetre = action.dataset.valeur; ecrireLocal('atlas-perimetre', action.dataset.valeur); etat.filtreDomaine = null; dessinerFond(); },
      'k-vu': async () => { const maintenant = new Date().toISOString(); await verifier(base.from('atlas_reglages').upsert([{ cle: 'connaissance_vue_le', valeur: maintenant }], { onConflict: 'cle' }), 'Nouveautés vues'); etat.reglages.connaissance_vue_le = maintenant; dessinerFond(); },
      'k-domaine': () => { evenement.preventDefault(); etat.filtreDomaine = action.dataset.domaine; if (!location.hash.startsWith('#encyclopedie')) location.hash = '#encyclopedie'; else { dessinerFond(); window.scrollTo(0, 0); } },
      'doc-ouvrir': async () => {
        const doc = etat.documents.find((x) => x.id === action.dataset.doc);
        if (!doc || !doc.chemin) return;
        const fenetre = window.open('', '_blank');
        const { data, error } = await base.storage.from('atlas-docs').createSignedUrl(doc.chemin, 300);
        if (error) { if (fenetre) fenetre.close(); bulle(error.message, true); return; }
        if (fenetre) fenetre.location = data.signedUrl; else location.href = data.signedUrl;
      },
      'decision-lever': () => majDecision(action.dataset.decision, { statut: 'levee' }),
      'decision-reactiver': () => majDecision(action.dataset.decision, { statut: 'active' }),
      'livrable-copier': async () => { const l = (etat.livrables || []).find((x) => x.id === action.dataset.livrable); if (l) { await navigator.clipboard.writeText(l.contenu || ''); bulle('Livrable copié'); } },
      'question-repondue': () => majQuestion(action.dataset.question, { statut: 'repondue', repondue_le: aujourdhui() }),
      'question-abandonner': () => majQuestion(action.dataset.question, { statut: 'abandonnee' }),
      'metier-copier': async () => {
        const champ = document.querySelector(`textarea[data-avancement="${action.dataset.sujet}"]`);
        const d = etat.demandes.find((x) => x.id === action.dataset.sujet);
        await navigator.clipboard.writeText(champ ? champ.value : ((d && d.sujet.avancement_metier) || ''));
        bulle('Point copié');
      },
      'metier-ecarter': async () => {
        const d = etat.demandes.find((x) => x.id === action.dataset.sujet);
        if (!d) return;
        const avant = { avancement_metier: d.sujet.avancement_metier, avancement_metier_maj: d.sujet.avancement_metier_maj || null };
        await majSujet(d.id, { avancement_metier: null });
        bulle('Point écarté', false, () => majSujet(d.id, avant));
      },
      'avancement-envoye': async () => {
        const d = etat.demandes.find((x) => x.id === action.dataset.sujet);
        if (!d) return;
        const avant = { avancement_metier: d.sujet.avancement_metier, avancement_metier_maj: d.sujet.avancement_metier_maj || null };
        avant.metier_envoye_le = d.sujet.metier_envoye_le || null;
        await majSujet(d.id, { avancement_metier: null, metier_envoye_le: new Date().toISOString() });
        bulle('Avancement retiré', false, () => majSujet(d.id, avant));
      },
      'sauvegarde-telecharger': async () => {
        await verifier(base.rpc('atlas_sauvegarder'), 'Sauvegarde');
        const lignes = await verifier(base.from('atlas_sauvegardes').select('cree_le,contenu').order('cree_le', { ascending: false }).limit(1), 'Lecture de la sauvegarde');
        if (!lignes.length) return;
        etat.sauvegardeLe = lignes[0].cree_le;
        const lien = document.createElement('a');
        lien.href = URL.createObjectURL(new Blob([JSON.stringify(lignes[0].contenu)], { type: 'application/json' }));
        lien.download = `atlas-sauvegarde-${aujourdhui()}.json`;
        lien.click();
        URL.revokeObjectURL(lien.href);
        redessiner();
        bulle('Sauvegarde téléchargée');
      },
      'action-faite': async () => {
        const ticket = etat.parCle.get(action.dataset.cle);
        if (!ticket) return;
        const avant = ticket.action_faite_le || null;
        const poser = async (valeur) => {
          await verifier(base.from('atlas_tickets').update({ action_faite_le: valeur }).eq('cle', ticket.cle), 'Enregistrement');
          ticket.action_faite_le = valeur;
          construire();
          redessiner();
        };
        await poser(new Date().toISOString());
        bulle('Action traitée', false, () => poser(avant));
      },
      'relance-faite': () => {
        let cibles = [];
        if (action.dataset.nom) {
          const fiche = interlocuteurs().find((x) => x.nom === action.dataset.nom);
          cibles = fiche ? fiche.sujets.map((x) => ({ ticket: x.porteur, d: x.d, a: action.dataset.nom })) : [];
        } else {
          const ticket = etat.parCle.get(action.dataset.cle);
          if (ticket) cibles = [{ ticket, d: etat.demandeDuTicket.get(ticket.cle), a: ticket.action_destinataire || ticket.main_chez || '' }];
        }
        return relanceFaite(cibles.filter((c) => c.ticket));
      },
      'copier-relance': async () => {
        const fiche = interlocuteurs().find((x) => x.nom === action.dataset.nom);
        if (!fiche) return;
        await copierRiche(messageRelance(fiche.nom, fiche.sujets));
        bulle('Relance copiée');
      },
      'copier-message': async () => { await copierRiche(avecTitre((etat.parCle.get(action.dataset.cle) || {}).action_message || '', action.dataset.cle)); bulle('Message copié'); },
    };
    if (actions[action.dataset.action]) { evenement.stopPropagation(); tenter(actions[action.dataset.action]); return; }
  }
  if (cible.closest('a, button, input, select, textarea, form, label')) return;
  const carte = cible.closest('[data-aller]');
  if (carte) { etat.origine = { x: evenement.clientX, y: evenement.clientY }; location.hash = `#${carte.dataset.aller}`; }
});
// Les boutons du fil d'actualité portent data-aller sans data-action
document.addEventListener('click', (evenement) => {
  const bouton = evenement.target.closest('button[data-aller]');
  if (bouton) etat.origine = { x: evenement.clientX, y: evenement.clientY };
  if (bouton) location.hash = `#${bouton.dataset.aller}`;
});

/** Saisie rapide : "486 Etienne a répondu" range la note sur le NUMEVO-486 sans ouvrir sa fiche. */
function lireSaisie(texte) {
  const m = String(texte).match(/^\s*(?:numevo[\s-]*)?(\d{1,5})\b[\s,;.-]*([\s\S]*)$/i);
  if (!m) return { d: null, texte: String(texte).trim() };
  const memes = etat.demandes.filter((x) => String(x.cle).split('-')[1] === m[1]);
  const d = memes.find((x) => String(x.cle).startsWith('NUMEVO-')) || memes[0] || null;
  if (!d) return { d: null, texte: String(texte).trim() };
  return { d, texte: m[2].trim() };
}
function ouvrirSaisie() {
  let boite = $('#saisie');
  if (!boite) {
    boite = document.createElement('dialog');
    boite.id = 'saisie';
    boite.innerHTML = '<form data-form="note-rapide"><input type="text" name="texte" placeholder="486 Etienne a répondu, ou Poser mes congés" aria-label="Note sur un NUMEVO (numéro puis texte) ou tâche personnelle (texte seul)" autocomplete="off" required><div class="cible" aria-live="polite"></div><div class="boutons"><button class="bouton" type="submit">Ajouter</button><button class="bouton second" type="button" data-action="saisie-fermer">Annuler</button></div></form>';
    document.body.append(boite);
    boite.querySelector('input').addEventListener('input', (e) => {
      const { d, texte } = lireSaisie(e.target.value);
      boite.querySelector('.cible').innerHTML = d ? `<span class="doux">Note sur</span>${puceNumevo(d)}<span>${n(d.titre)}</span>` : (texte ? '<span class="doux">Tâche personnelle</span>' : '');
    });
    boite.addEventListener('click', (e) => { if (e.target === boite || e.target.closest('[data-action="saisie-fermer"]')) boite.close(); });
  }
  boite.querySelector('input').value = '';
  boite.querySelector('.cible').innerHTML = '';
  boite.showModal();
}

document.addEventListener('keydown', (evenement) => {
  if (evenement.key.toLowerCase() === 'n' && !evenement.ctrlKey && !evenement.metaKey && !evenement.altKey && !evenement.target.closest('input, textarea, select, [contenteditable]') && !$('#application').hidden) {
    evenement.preventDefault();
    ouvrirSaisie();
    return;
  }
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
    else if (type === 'tache-titre') {
      const titre = formulaire.elements.titre.value.trim();
      const tache = etat.taches.find((x) => x.id === formulaire.dataset.id);
      etat.tacheEnEdition = null;
      // Un intitulé modifié peut viser quelqu'un d'autre : le rattachement à une personne est refait par la routine
      const recurrence = (formulaire.elements.recurrence && formulaire.elements.recurrence.value) || null;
      const modification = {};
      if (tache && titre && titre !== tache.titre) Object.assign(modification, { titre, personne: null });
      if (tache && recurrence !== (tache.recurrence || null)) modification.recurrence = recurrence;
      const sujet = (formulaire.elements.sujet && formulaire.elements.sujet.value) || null;
      if (tache && formulaire.elements.sujet && sujet !== (tache.sujet_id || null)) Object.assign(modification, { sujet_id: sujet, personne: null });
      if (tache && Object.keys(modification).length) await majTache(tache.id, modification); else redessiner();
    }
    else if (type === 'fiche-nouvelle') {
      const titre = formulaire.elements.titre.value.trim();
      const domaine = formulaire.elements.domaine.value.trim();
      let slug = slugDe(titre);
      if ((etat.fiches || []).some((f) => f.slug === slug)) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
      const [f] = await verifier(base.from('atlas_fiches').insert({ slug, titre, domaine, contenu: '', etat: 'brouillon', sujets: [], version: 1 }).select('id,slug,titre,domaine,chapeau,etat,sujets,version,verifiee_le,maj_le'), 'Création de la fiche');
      etat.fiches.push(f);
      etat.ficheCache = etat.ficheCache || {};
      delete etat.ficheCache[slug];
      etat.ficheEdition = slug;
      location.hash = `#fiche/${slug}`;
    } else if (type === 'fiche') {
      const slug = formulaire.dataset.slug;
      const c = etat.ficheCache[slug];
      if (!c) return;
      const f = { ...c.fiche };
      const suivante = f.version + 1;
      const nouveau = { titre: formulaire.elements.titre.value.trim(), domaine: formulaire.elements.domaine.value.trim(), chapeau: formulaire.elements.chapeau.value.trim() || null, contenu: formulaire.elements.contenu.value };
      await verifier(base.from('atlas_fiches_versions').insert({ fiche_id: f.id, version: f.version, titre: f.titre, chapeau: f.chapeau, contenu: f.contenu, motif: formulaire.elements.motif.value.trim() || null, auteur: 'Jérémy' }), 'Archivage de la version');
      await verifier(base.from('atlas_fiches').update({ ...nouveau, version: suivante, maj_le: new Date().toISOString() }).eq('id', f.id), 'Enregistrement de la fiche');
      const resume = (etat.fiches || []).find((x) => x.id === f.id);
      if (resume) Object.assign(resume, { titre: nouveau.titre, domaine: nouveau.domaine, chapeau: nouveau.chapeau, version: suivante });
      delete etat.ficheCache[slug];
      etat.ficheEdition = null;
      bulle(`Version ${suivante} enregistrée`);
      dessinerFond();
    } else if (type === 'terme') {
      const [t] = await verifier(base.from('atlas_glossaire').insert({ terme: formulaire.elements.terme.value.trim(), definition: formulaire.elements.definition.value.trim(), synonymes: [] }).select(), 'Ajout du terme');
      etat.glossaire.push(t);
      dessinerFond();
    } else if (type === 'doc-lien') {
      const [doc] = await verifier(base.from('atlas_documents').insert({ nom: formulaire.elements.nom.value.trim(), lien: formulaire.elements.lien.value.trim(), extraction: 'description_a_faire', classe: false, statut: 'actif', sujets: [] }).select(), 'Ajout du lien');
      etat.documents.push(doc);
      dessinerFond();
    } else if (type === 'doc-recherche') {
      const q = formulaire.elements.q.value.trim();
      etat.texteRechercheDocs = q;
      etat.resultatsDocs = q ? await verifier(base.rpc('atlas_chercher_docs', { q }), 'Recherche dans les documents') : null;
      dessinerFond();
    } else if (type === 'atelier') {
      const el = formulaire.elements;
      const sujets = lireNumevos(el.sujets.value).map((d) => d.id);
      const [a] = await verifier(base.from('atlas_ateliers').insert({ titre: el.titre.value.trim(), date_atelier: el.date.value || null, participants: el.participants.value.split(',').map((x) => x.trim()).filter(Boolean), sujets, statut: 'prevu' }).select(), 'Création de l\'atelier');
      a.ordre_du_jour = ordreDuJour(a);
      await majAtelier(a.id, { ordre_du_jour: a.ordre_du_jour });
      etat.ateliers.push(a);
      location.hash = `#atelier/${a.id}`;
    } else if (type === 'recette') {
      const el = formulaire.elements;
      const d = lireNumevos(el.numevo.value)[0];
      const [r] = await verifier(base.from('atlas_recettes').insert({ titre: el.titre.value.trim(), sujet_id: d ? d.id : null, environnement: el.environnement.value.trim() || null, statut: 'preparation' }).select(), 'Création de la recette');
      etat.recettes.push(r);
      location.hash = `#recette/${r.id}`;
    } else if (type === 'cas-test') {
      const el = formulaire.elements;
      const rid = formulaire.dataset.recette;
      const numero = Math.max(0, ...(etat.casTest || []).filter((c) => c.recette_id === rid).map((c) => c.numero)) + 1;
      const [c] = await verifier(base.from('atlas_cas_test').insert({ recette_id: rid, numero, titre: el.titre.value.trim(), etapes: el.etapes.value.trim() || null, resultat_attendu: el.attendu.value.trim() || null, statut: 'a_tester' }).select(), 'Ajout du cas de test');
      etat.casTest.push(c);
      dessinerFond();
      const champ = document.querySelector('.ajout-test input[name=titre]');
      if (champ) champ.focus();
    } else if (type === 'observation') {
      const el = formulaire.elements;
      const texte = el.texte.value.trim();
      if (!texte) return;
      const c = (etat.cas || []).find((x) => libelleCas(x) === el.cas.value);
      const [o] = await verifier(base.from('atlas_observations').insert({ date_obs: el.date.value || aujourdhui(), filiale: el.filiale.value || null, service: el.service.value.trim() || null, immersion: el.immersion.value.trim() || null, texte, cas_id: c ? c.id : null }).select(), 'Enregistrement de l\'observation');
      etat.observations.push(o);
      etat.derniereFiliale = el.filiale.value; etat.dernierService = el.service.value.trim(); etat.derniereImmersion = el.immersion.value.trim();
      dessinerFond();
      const zone = document.querySelector('.saisie-observation textarea');
      if (zone) zone.focus();
    } else if (type === 'question') {
      const texte = formulaire.elements.texte.value.trim();
      if (!texte) return;
      const creees = await verifier(base.from('atlas_questions').insert({ sujet_id: formulaire.dataset.sujet, texte, destinataire: formulaire.elements.destinataire.value.trim() || null, posee_le: aujourdhui(), statut: 'ouverte', nature: (formulaire.elements.nature && formulaire.elements.nature.value) || 'question' }).select(), 'Ajout de la question');
      etat.questions.push(...creees);
      router();
    } else if (type === 'decision') {
      const texte = formulaire.elements.texte.value.trim();
      if (!texte) return;
      const creees = await verifier(base.from('atlas_decisions').insert({ sujet_id: formulaire.dataset.sujet, texte, date_decision: formulaire.elements.date.value || aujourdhui(), source: 'Saisie', statut: 'active', sujets_touches: [] }).select(), 'Ajout de la décision');
      etat.decisions.push(...creees);
      router();
    }
    else if (type === 'chantier') {
      const crees = await verifier(base.from('atlas_sujets').insert({ titre: formulaire.elements.titre.value.trim(), nature: formulaire.elements.nature.value }).select(), 'Création du chantier');
      etat.sujets.push(...crees);
      construire();
      redessiner();
    } else if (type === 'groupe') {
      const s = etat.sujets.find((x) => x.id === formulaire.dataset.sujet);
      const nom = formulaire.elements.nom.value.trim();
      if (nom && !(s.groupes || []).includes(nom)) await majSujet(s.id, { groupes: [...(s.groupes || []), nom], groupes_exclus: (s.groupes_exclus || []).filter((g) => g !== nom) });
    } else if (type === 'note-modif') {
      const texte = formulaire.elements.texte.value.trim();
      if (!texte) return;
      await verifier(base.from('atlas_notes').update({ texte }).eq('id', formulaire.dataset.id).neq('provenance', 'jira'), 'Modification de la note');
      etat.noteEnEdition = null;
      bulle('Note modifiée');
      router();
    } else if (type === 'note-rapide') {
      const { d, texte } = lireSaisie(formulaire.elements.texte.value);
      if (!texte) { bulle('Il manque le texte', true); return; }
      if (!d) {
        const creees = await verifier(base.from('atlas_taches').insert({ titre: texte, sujet_id: null }).select(), 'Ajout de la tâche');
        etat.taches.push(...creees);
        $('#saisie').close();
        bulle('Tâche personnelle ajoutée');
        redessiner();
        return;
      }
      const maintenant = new Date().toISOString();
      await verifier(base.from('atlas_notes').insert({ ticket_cle: null, sujet_id: d.id, date_note: maintenant, auteur: moi() || null, provenance: 'saisie', texte, empreinte: empreinte(`${maintenant}|${texte}`) }), 'Enregistrement de la note');
      $('#saisie').close();
      bulle(`Note ajoutée au ${d.cle}`);
      router();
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
  if (el.id === 'filiale-k') { etat.vueFiliale = el.value; ecrireLocal('atlas-filiale-k', el.value); dessinerFond(); return; }
  if (el.dataset.kFiliale) {
    const f = (etat.fiches || []).find((x) => x.id === el.dataset.kFiliale);
    if (!f) return;
    const liste = [...document.querySelectorAll(`[data-k-filiale="${f.id}"]:checked`)].map((c) => c.value);
    tenter(async () => {
      await verifier(base.from('atlas_fiches').update({ filiales: liste }).eq('id', f.id), 'Filiales');
      f.filiales = liste;
      const sommaire = document.querySelector('.k-menu-filiales summary');
      if (sommaire) sommaire.innerHTML = etiquettesFiliales(liste);
    });
    return;
  }
  if (el.id === 'tri-k') { etat.triK = el.value; ecrireLocal('atlas-tri-k', el.value); dessinerFond(); return; }
  if (el.dataset.kCasSujets) {
    const ids = lireNumevos(el.value).map((d) => d.id);
    tenter(async () => {
      await verifier(base.from('atlas_cas_usage').update({ sujets: ids }).eq('id', el.dataset.kCasSujets), 'Demandes liées');
      const c = (etat.cas || []).find((x) => x.id === el.dataset.kCasSujets);
      if (c) c.sujets = ids;
      bulle(`${ids.length} demande${ids.length > 1 ? 's' : ''} liée${ids.length > 1 ? 's' : ''}`);
    });
    return;
  }
  if (el.dataset.kClasser) {
    const table = el.dataset.kClasser;
    const champ = el.dataset.champ;
    const valeur = el.value.trim();
    if (!valeur) return;
    tenter(async () => {
      await verifier(base.from(table).update({ [champ]: valeur, ...(table === 'atlas_documents' ? { maj_le: new Date().toISOString() } : {}) }).eq('id', el.dataset.id), 'Classement');
      const liste = { atlas_fiches: etat.fiches, atlas_documents: etat.documents, atlas_cas_usage: etat.cas }[table] || [];
      const x = liste.find((y) => y.id === el.dataset.id);
      if (x) x[champ] = valeur;
      for (const c of Object.values(etat.ficheCache || {})) if (c.fiche && c.fiche.id === el.dataset.id) c.fiche[champ] = valeur;
      bulle(champ === 'perimetre' ? `Classé en ${LIB_PERIMETRE[valeur]}` : `Déplacé dans ${valeur}`);
      if (location.hash.startsWith('#document/')) panneauDocument(el.dataset.id);
      else if (location.hash.startsWith('#cas/')) panneauCas(el.dataset.id);
      dessinerFond();
    });
    return;
  }
  if (el.dataset.filtre) {
    if (el.dataset.filtre === 'tri') etat.triTickets = el.value;
    else if (el.dataset.filtre === 'ouverts') etat.filtresTickets.ouverts = el.checked;
    else etat.filtresTickets[el.dataset.filtre] = el.value;
    if (el.dataset.filtre === 'portee') { location.hash = el.value === 'regul' ? '#tickets/regul' : '#tickets'; if (location.hash === etat.fond) dessinerFond(); return; }
    rafraichirListeTickets();
  } else if (el.dataset.reglage) {
    const valeur = String(Math.max(1, Math.min(60, Number(el.value) || 5)));
    tenter(async () => {
      await verifier(base.from('atlas_reglages').upsert([{ cle: el.dataset.reglage, valeur }], { onConflict: 'cle' }), 'Enregistrement du réglage');
      etat.reglages[el.dataset.reglage] = valeur;
      dessinerFond();
    });
  } else if (el.dataset.ficheEtat) {
    const slug = el.dataset.ficheEtat;
    const c = (etat.ficheCache || {})[slug];
    if (!c) return;
    const modif = { etat: el.value, ...(el.value === 'validee' ? { verifiee_le: aujourdhui() } : {}) };
    tenter(async () => {
      await verifier(base.from('atlas_fiches').update(modif).eq('id', c.fiche.id), 'État de la fiche');
      Object.assign(c.fiche, modif);
      const resume = etat.fiches.find((x) => x.id === c.fiche.id);
      if (resume) Object.assign(resume, modif);
      dessinerFond();
    });
  } else if (el.dataset.champAtelier) {
    tenter(() => majAtelier(el.dataset.atelier, { [el.dataset.champAtelier]: el.value }));
  } else if (el.dataset.recetteStatut) {
    tenter(async () => { await verifier(base.from('atlas_recettes').update({ statut: el.value, maj_le: new Date().toISOString() }).eq('id', el.dataset.recetteStatut), 'Statut de la recette'); const r = etat.recettes.find((x) => x.id === el.dataset.recetteStatut); if (r) r.statut = el.value; });
  } else if (el.dataset.test) {
    const champ = el.dataset.champTest;
    const modif = { [champ]: el.value.trim() || (champ === 'statut' ? 'a_tester' : null), maj_le: new Date().toISOString() };
    if (champ === 'statut' && el.value !== 'a_tester') { const c = etat.casTest.find((x) => x.id === el.dataset.test); if (c && !c.teste_le) modif.teste_le = aujourdhui(); }
    tenter(async () => {
      await verifier(base.from('atlas_cas_test').update(modif).eq('id', el.dataset.test), 'Enregistrement du test');
      const c = etat.casTest.find((x) => x.id === el.dataset.test);
      if (c) Object.assign(c, modif);
      const r = c && etat.recettes.find((x) => x.id === c.recette_id);
      if (r) { await verifier(base.from('atlas_recettes').update({ maj_le: new Date().toISOString(), ...(r.statut === 'preparation' ? { statut: 'en_cours' } : {}) }).eq('id', r.id), 'Recette'); if (r.statut === 'preparation') r.statut = 'en_cours'; }
      if (champ === 'statut') { etat.casOuvert = el.dataset.test; dessinerFond(); }
    });
  } else if (el.id === 'paquet-connaissance') {
    const fichier = el.files[0];
    if (fichier) tenter(async () => importerPaquet(JSON.parse(await fichier.text())));
  } else if (el.id === 'fichier-registre') {
    const fichier = el.files[0];
    if (fichier) tenter(async () => {
      const { lignes, entetesVus } = lireRegistre(await lireClasseur(fichier));
      etat.apercuRegistre = lignes.length ? { fichier: fichier.name, total: lignes.length, entetes: entetesVus, diff: comparerRegistre(lignes) } : { erreur: `Aucune colonne « Cas d'usage » trouvée dans ${fichier.name}.` };
      $('#apercu-registre').innerHTML = apercuRegistre();
      if ($('#menu-registre')) $('#menu-registre').open = false;
    });
  } else if (el.dataset.cas && el.dataset.champ) {
    tenter(() => enregistrerCasFiliale(el.dataset.cas, el.dataset.filiale, el.dataset.champ, el.value.trim()));
  } else if (el.dataset.observation) {
    const c = (etat.cas || []).find((x) => libelleCas(x) === el.value);
    if (c) tenter(async () => { await verifier(base.from('atlas_observations').update({ cas_id: c.id }).eq('id', el.dataset.observation), 'Rattachement'); const o = etat.observations.find((x) => x.id === el.dataset.observation); if (o) o.cas_id = c.id; bulle('Observation rattachée'); dessinerFond(); });
  } else if (el.id === 'fichiers-docs') {
    const fichiers = [...el.files];
    if (fichiers.length) tenter(() => deposerFichiers(fichiers));
  } else if (el.dataset.avancement) {
    const d = etat.demandes.find((x) => x.id === el.dataset.avancement);
    const texte = el.value.trim();
    if (d && texte && texte !== d.sujet.avancement_metier) tenter(() => majSujet(d.id, { avancement_metier: texte }));
  } else if (el.dataset.reserve) {
    tenter(() => majSujet(el.dataset.reserve, { metier_reserve: el.value.trim() || null }));
  } else if (el.dataset.echeance) {
    tenter(() => majTache(el.dataset.echeance, { echeance: el.value || null }));
  } else if (el.dataset.action === 'demandes-finies') {
    etat.demandesFinies = el.checked;
    dessinerFond();
  } else if (el.dataset.action === 'etape-main') {
    tenter(() => majSujet(el.dataset.sujet, el.value ? { etape: el.value, etape_manuelle: true } : { etape: null, etape_manuelle: false }));
  }
});

document.addEventListener('input', (evenement) => {
  if (evenement.target.matches && evenement.target.matches('[data-recherche-sujet]')) {
    const boite = evenement.target.closest('.rattache').querySelector('.rattache-suggestions');
    const res = chercherSujets(evenement.target.value.trim());
    boite.hidden = !res.length;
    boite.innerHTML = res.map((c) => `<button type="button" class="suggestion" data-action="rattache-choisir" data-sujet="${c.id}">${c.d ? puceNumevo(c.d) : '<span class="cle">Projet</span>'}<span>${n(c.d ? c.d.titre : c.p.titre)}</span>${c.d && c.d.finie ? '<small class="doux">terminée</small>' : ''}</button>`).join('');
    return;
  }
  if (evenement.target.closest && evenement.target.closest('.pari.libre')) {
    const q = evenement.target.value.trim().toLowerCase();
    document.querySelectorAll('.choix-contrat .candidat').forEach((b) => { b.hidden = Boolean(q) && !b.dataset.texte.includes(q); });
    return;
  }
  if (['filtre-fiches', 'filtre-glossaire', 'filtre-cas', 'filtre-decisions', 'filtre-docs'].includes(evenement.target.id)) {
    filtrerK(evenement.target.id, evenement.target.value);
    return;
  }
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
  if (error) {
    const refus = error.status >= 400 && error.status < 500;
    erreur.textContent = refus ? 'Connexion refusée. Vérifie l\'adresse et le mot de passe.' : `La base de données ne répond pas (${error.message || 'réseau'}). Ce n'est pas ton mot de passe : vérifie ta connexion réseau (VPN, proxy, pare-feu).`;
    return;
  }
  $('#connexion-mdp').value = '';
  await ouvrirApplication();
});

window.addEventListener('hashchange', router);
// Rafraîchissement au retour sur l'onglet : les écritures faites ailleurs (routine) apparaissent sans recharger la page.
let dernierChargement = Date.now();
let rafraichissementEnCours = false;
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || rafraichissementEnCours || $('#application').hidden) return;
  if (Date.now() - dernierChargement < 60000) return;
  if ([...document.querySelectorAll('#application form input[type="text"], #application form textarea, #panneau form input[type="text"], #panneau form textarea')].some((c) => c.value.trim() !== '')) return;
  if (location.hash.startsWith('#import') || etat.tacheEnEdition || ($('#saisie') && $('#saisie').open)) return;
  rafraichissementEnCours = true;
  try {
    await charger();
    dernierChargement = Date.now();
    // Ne jamais redessiner sous les doigts : si une saisie a commencé pendant la lecture, l'affichage attend qu'elle soit finie
    if (saisieEnCours()) redessinEnAttente = true; else redessiner();
  } catch (e) { /* silencieux : la page garde ses données */ } finally { rafraichissementEnCours = false; }
});
function saisieEnCours() {
  const actif = document.activeElement;
  if (actif && /^(INPUT|TEXTAREA|SELECT)$/.test(actif.tagName)) return true;
  return [...document.querySelectorAll('#application form input[type="text"], #application form textarea, #panneau form input[type="text"], #panneau form textarea')].some((c) => c.value.trim() !== '');
}
document.addEventListener('focusout', () => {
  if (!redessinEnAttente) return;
  setTimeout(() => { if (redessinEnAttente && !saisieEnCours()) { redessinEnAttente = false; redessiner(); } }, 300);
});
demarrer().catch((e) => signaler(e.message));
