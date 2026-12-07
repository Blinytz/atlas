// Règles métier d'Atlas, sans accès à la page ni à la base (testables seules).

export const ETAPES = ['Demande reçue', 'Analyse', 'Avis de faisabilité', 'Spécification', 'Réalisation', 'Recette', 'Livré'];
export const ETAPES_FINIES = new Set(['Livré', 'Abandonné']);

const NOMS_FILIALES = { 'SIDER': 'Sider', 'MIDI PILES SERVICES': 'MPS', 'BRICODEALTORRO': 'Bricodeal', 'QERYS': 'Qérys' };

const OUTILS = [
  ['Aquarelle', /^AQUARELLE$/i, /^AQUARELLE$/],
  ['M3', /^M3/i, /^(M3|M3DEV|M3PO)$/],
  ['BI', /^(QERBI|QERBUS|DSIBI)$/i, /^(QERBI|QERBUS|DSIBI)$/],
  ['Web', /^WEB/i, /^(EBB|EVOWEB|BRIC|BRIWEB|QWEB|SXO)$/],
  ['Akeneo', /^AKENEO$/i, /^AKENEO$/],
  ['Start Catalog', /^STRCATA$/i, /^STRCATA$/],
];

const ETIQUETTES_IGNOREES = /^(fc_|run_)|^(numevo|technique|chiffrage|gestion|interfaces|project_users)$/i;

/** Étape et marqueur d'attente d'un ticket, d'après la table de correspondance des états Jira. */
export function etapeTicket(ticket, etats) {
  if (ticket.etape_deduite) return { etape: ticket.etape_deduite, attente: false };
  const e = etats.get(ticket.etat_jira);
  return e ? { etape: e.etape, attente: !!e.attente } : { etape: null, attente: false };
}

export function ticketOuvert(ticket, etats) {
  if (ticket.resolu_le) return false;
  return !ETAPES_FINIES.has(etapeTicket(ticket, etats).etape);
}

/**
 * Construit la vue d'une demande à partir de son sujet et de ses tickets.
 * tickets : liste de { ...ticket, role } déjà rattachés au sujet.
 */
export function vueDemande(sujet, tickets, etats) {
  const numevo = tickets.find((t) => t.role === 'numevo') || null;
  const amoa = tickets.filter((t) => t.role === 'amoa');
  const techniques = tickets.filter((t) => t.role === 'technique');
  const rang = (etape) => ETAPES.indexOf(etape);

  let etape = null;
  let attente = false;
  let origineEtape = 'calcul';

  const eNumevo = numevo ? etapeTicket(numevo, etats) : { etape: null, attente: false };

  if (sujet.etape_manuelle && sujet.etape) {
    etape = sujet.etape;
    origineEtape = 'main';
  } else if (numevo && (numevo.resolu_le || eNumevo.etape === 'Livré')) {
    etape = 'Livré';
  } else if (eNumevo.etape === 'Abandonné') {
    etape = 'Abandonné';
  } else {
    let r = -1;
    for (const a of amoa) {
      const e = etapeTicket(a, etats);
      if (e.attente) attente = true;
      if (e.etape && e.etape !== 'Abandonné') r = Math.max(r, rang(e.etape));
    }
    // L'état du ticket maître compte aussi (par exemple "En test" posé sur la demande)
    if (eNumevo.etape && eNumevo.etape !== 'Abandonné') r = Math.max(r, rang(eNumevo.etape));
    if (r < 0) r = 0;
    // Les tickets techniques en cours font avancer la carte
    for (const t of techniques) {
      if (!ticketOuvert(t, etats)) continue;
      const e = etapeTicket(t, etats).etape;
      if (e === 'Recette') r = Math.max(r, rang('Recette'));
      else if (e === 'Réalisation') r = Math.max(r, rang('Réalisation'));
    }
    etape = ETAPES[r];
    // "En attente de support" est l'état normal d'une demande côté métier : ce n'est pas une attente
    if (numevo && eNumevo.attente && numevo.etat_jira !== 'En attente de support') attente = true;
  }

  const filiales = new Set();
  const outils = new Set();
  for (const t of tickets) {
    if (t.role !== 'technique') for (const f of t.filiales || []) filiales.add(NOMS_FILIALES[f] || f);
    for (const [nom, motifComposant, motifProjet] of OUTILS) {
      if (t.role === 'technique' && motifProjet.test(t.projet)) outils.add(nom);
      if ((t.composants || []).some((c) => motifComposant.test(c))) outils.add(nom);
    }
  }

  // Étiquettes : celles posées à la main sur la demande, plus les étiquettes Jira parlantes
  const etiquettes = new Map((sujet.groupes || []).map((e) => [e.toLowerCase(), e]));
  for (const t of tickets) {
    for (const e of t.etiquettes || []) {
      if (ETIQUETTES_IGNOREES.test(e) || outils.has(e) || [...outils].some((o) => o.toLowerCase() === e.toLowerCase())) continue;
      if (!etiquettes.has(e.toLowerCase())) etiquettes.set(e.toLowerCase(), e);
    }
  }

  const dates = tickets.map((t) => t.maj_jira).filter(Boolean).sort();
  const echeances = tickets.filter((t) => t.role !== 'technique' && t.echeance).map((t) => t.echeance).sort();

  return {
    id: sujet.id,
    sujet,
    cle: sujet.numevo_cle,
    titre: (numevo && numevo.resume) || sujet.titre,
    numevo,
    amoa,
    techniques,
    etape,
    rang: rang(etape),
    attente,
    origineEtape,
    finie: ETAPES_FINIES.has(etape),
    groupes: {
      filiale: [...filiales].sort(),
      outil: [...outils].sort(),
      etiquette: [...etiquettes.values()].sort((a, b) => a.localeCompare(b, 'fr')),
    },
    derniereActivite: dates.length ? dates[dates.length - 1] : null,
    echeance: echeances[0] || null,
    criticite: (numevo && numevo.criticite) ?? (amoa.find((a) => a.criticite != null) || {}).criticite ?? null,
  };
}

/** Tous les groupes présents dans une liste de demandes, avec leur effectif. */
export function inventaireGroupes(demandes) {
  const inventaire = { filiale: new Map(), outil: new Map(), etiquette: new Map() };
  for (const d of demandes) {
    for (const famille of Object.keys(inventaire)) {
      for (const nom of d.groupes[famille]) inventaire[famille].set(nom, (inventaire[famille].get(nom) || 0) + 1);
    }
  }
  return inventaire;
}

export function demandeDansGroupe(demande, filtre) {
  if (!filtre) return true;
  return (demande.groupes[filtre.famille] || []).includes(filtre.nom);
}

/** Nombre de jours consécutifs où le contrat du jour a été tenu (les jours sans contrat ne comptent pas). */
export function serieContrat(taches, aujourdhui) {
  const parJour = new Map();
  for (const t of taches) {
    if (!t.contrat || !t.jour_prevu || t.jour_prevu > aujourdhui) continue;
    if (!parJour.has(t.jour_prevu)) parJour.set(t.jour_prevu, []);
    parJour.get(t.jour_prevu).push(t.statut === 'fait');
  }
  const jours = [...parJour.keys()].sort().reverse();
  let serie = 0;
  for (const jour of jours) {
    const tenu = parJour.get(jour).every(Boolean);
    if (tenu) serie++;
    else if (jour === aujourdhui) continue; // la journée en cours n'est pas encore jouée
    else break;
  }
  return serie;
}

export function initiales(identifiant) {
  if (!identifiant) return '?';
  const propre = identifiant.replace(/-ext$/, '');
  return (propre[0] + (propre[1] || '')).toUpperCase();
}

/** Couleur stable (numéro de 1 à 7) pour une personne. */
export function teintePersonne(identifiant) {
  let h = 0;
  for (const c of String(identifiant || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (h % 7) + 1;
}
