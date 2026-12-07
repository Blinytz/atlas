// Mise en forme sûre du texte venu de Jira (descriptifs et commentaires).
// Tout le texte est d'abord neutralisé, puis seules quelques balises connues sont ajoutées.

export function neutraliser(texte) {
  return String(texte ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const lienSur = (url) => /^https?:\/\//i.test(url);

/** Retourne du HTML sûr à partir d'un texte au format Jira. */
export function rendreTexteJira(texte) {
  let t = neutraliser(texte).replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
  const reserves = [];
  const reserver = (html) => { reserves.push(html); return `\u0000${reserves.length - 1}\u0000`; };

  // Blocs de code
  t = t.replace(/\{(?:code|noformat)(?::[^}]*)?\}([\s\S]*?)\{(?:code|noformat)\}/g, (_, c) => reserver(`<pre>${c.trim()}</pre>`));
  // Balises de mise en forme sans intérêt ici
  t = t.replace(/\{color(?::[^}]*)?\}|\{quote\}/g, '');
  // Images et fichiers joints cités dans le texte
  t = t.replace(/!([^!\n|]+?\.(?:png|jpe?g|gif|bmp|webp))(?:\|[^!\n]*)?!/gi, (_, n) => reserver(`<span class="image-jira">Image : ${n}</span>`));
  t = t.replace(/\[\^([^\]\n]+)\]/g, (_, n) => reserver(`<span class="fichier-jira">Fichier : ${n}</span>`));
  // Mentions
  t = t.replace(/\[~([^\]\n]+)\]/g, (_, u) => reserver(`<span class="mention">@${u}</span>`));
  // Liens nommés [texte|adresse] et liens entre crochets [adresse]
  t = t.replace(/\[([^\]|\n]+)\|([^\]|\n]+)(?:\|[^\]\n]*)?\]/g, (tout, libelle, url) =>
    lienSur(url) ? reserver(`<a href="${url}" target="_blank" rel="noopener noreferrer">${libelle}</a>`) : tout);
  t = t.replace(/\[(https?:\/\/[^\]\s]+)\]/gi, (_, url) => reserver(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`));
  // Adresses seules
  t = t.replace(/https?:\/\/[^\s\u0000<)\]]+/gi, (url) => {
    const fin = url.match(/[.,;:!?]+$/);
    const propre = fin ? url.slice(0, -fin[0].length) : url;
    return reserver(`<a href="${propre}" target="_blank" rel="noopener noreferrer">${propre}</a>`) + (fin ? fin[0] : '');
  });
  // Titres et gras
  t = t.replace(/^h[1-6]\.\s*(.+)$/gm, '<strong>$1</strong>');
  t = t.replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s.,;:!?)]|$)/gm, '$1<strong>$2</strong>');
  // Lignes vides en série
  t = t.replace(/\n{3,}/g, '\n\n').trim();

  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => reserves[Number(i)]);
}

const FORMAT_DATE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const FORMAT_DATE_HEURE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function dateCourte(valeur) {
  if (!valeur) return '';
  const d = new Date(valeur.length === 10 ? `${valeur}T00:00:00` : valeur);
  return Number.isNaN(d.getTime()) ? '' : FORMAT_DATE.format(d);
}

export function dateHeure(valeur) {
  if (!valeur) return '';
  const d = new Date(valeur);
  return Number.isNaN(d.getTime()) ? '' : FORMAT_DATE_HEURE.format(d);
}
