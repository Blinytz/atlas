// Rendu Markdown réduit pour les fiches de l'encyclopédie : titres, paragraphes, listes, tableaux,
// citations, gras, italique, code, liens, renvois aux sources [^n] et liens vers d'autres fiches [[slug]].
import { neutraliser as n } from './texte.js?v=85';

/** Titres des fiches et ancienneté des sources, fournis par l'application au moment du rendu. */
let titresConnus = new Map();
export function definirTitres(titres) { titresConnus = titres; }
let contexte = { titres: new Map(), anciennes: new Map() };

function enLigne(texte) {
  return n(texte)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/(?:\[\^\d+\])+/g, (m) => `<sup class="renvoi">${[...m.matchAll(/\d+/g)].map((x) => `<a href="#" data-source="${x[0]}"${contexte.anciennes.has(x[0]) ? ` class="ancienne" title="Source de ${n(contexte.anciennes.get(x[0]))}"` : ''}>${x[0]}</a>`).join('<span>,</span>')}</sup>`)
    .replace(/\[\[([a-z0-9-]+)(?:\|([^\]]+))?\]\]/g, (m, slug, libelle) => `<a class="lien-fiche" href="#fiche/${slug}">${libelle || n(contexte.titres.get(slug) || slug)}</a>`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

/** Schéma en ligne : une ligne par enchaînement, « Titre : détail > Titre : détail ». */
function schema(rangs) {
  return `<div class="schema-md">${rangs.map((r) => `<ol>${r.split(' > ').map((c) => { const k = c.indexOf(' : '); const [t, d] = k < 0 ? [c, ''] : [c.slice(0, k), c.slice(k + 3)]; return `<li><b>${enLigne(t.trim())}</b>${d ? `<span>${enLigne(d.trim())}</span>` : ''}</li>`; }).join('')}</ol>`).join('')}</div>`;
}

export function rendreMarkdown(source, donnees = {}) {
  contexte = { titres: donnees.titres || titresConnus, anciennes: donnees.anciennes || new Map() };
  const lignes = String(source || '').replace(/\r/g, '').split('\n');
  const html = [];
  let i = 0;
  while (i < lignes.length) {
    const l = lignes[i];
    if (!l.trim()) { i++; continue; }
    if (/^```schema\s*$/.test(l)) {
      const rangs = [];
      i++;
      while (i < lignes.length && !/^```/.test(lignes[i])) { if (lignes[i].trim()) rangs.push(lignes[i]); i++; }
      i++;
      html.push(schema(rangs));
      continue;
    }
    const titre = l.match(/^(#{1,4})\s+(.*)$/);
    if (titre) { const niv = Math.min(4, titre[1].length + 1); const ancre = titre[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); html.push(`<h${niv} id="s-${ancre}">${enLigne(titre[2])}</h${niv}>`); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lignes.length && /^\s*\|?\s*:?-{2,}/.test(lignes[i + 1])) {
      const cellules = (x) => x.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const tete = cellules(l);
      i += 2;
      const corps = [];
      while (i < lignes.length && /^\s*\|.*\|\s*$/.test(lignes[i])) corps.push(cellules(lignes[i++]));
      html.push(`<div class="tableau-md"><table><thead><tr>${tete.map((c) => `<th>${enLigne(c)}</th>`).join('')}</tr></thead><tbody>${corps.map((r) => `<tr>${r.map((c) => `<td>${enLigne(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l)) {
      const ordonnee = /^\s*\d+[.)]\s+/.test(l);
      // Un niveau d'imbrication : une puce indentée d'au moins deux espaces sous un élément devient une sous-liste.
      const items = [];
      while (i < lignes.length && (/^\s*[-*]\s+/.test(lignes[i]) || /^\s*\d+[.)]\s+/.test(lignes[i]) || (/^\s{2,}\S/.test(lignes[i]) && items.length))) {
        const m = lignes[i].match(/^(\s*)(?:[-*]|\d+[.)])\s+(.*)$/);
        if (m && m[1].length >= 2 && items.length) items[items.length - 1].sous.push(m[2]);
        else if (m) items.push({ texte: m[2], sous: [] });
        else {
          const dernier = items[items.length - 1];
          if (dernier.sous.length) dernier.sous[dernier.sous.length - 1] += ` ${lignes[i].trim()}`;
          else dernier.texte += ` ${lignes[i].trim()}`;
        }
        i++;
      }
      const balise = ordonnee ? 'ol' : 'ul';
      html.push(`<${balise}>${items.map((x) => `<li>${enLigne(x.texte)}${x.sous.length ? `<ul>${x.sous.map((s) => `<li>${enLigne(s)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</${balise}>`);
      continue;
    }
    if (/^>\s?/.test(l)) {
      const bloc = [];
      while (i < lignes.length && /^>\s?/.test(lignes[i])) bloc.push(lignes[i++].replace(/^>\s?/, ''));
      html.push(`<blockquote>${enLigne(bloc.join(' '))}</blockquote>`);
      continue;
    }
    const para = [];
    while (i < lignes.length && lignes[i].trim() && !/^(#{1,4}\s|```schema|>|\s*[-*]\s|\s*\d+[.)]\s|\s*\|)/.test(lignes[i])) para.push(lignes[i++].trim());
    if (para.length) html.push(`<p>${enLigne(para.join(' '))}</p>`); else i++;
  }
  return html.join('\n');
}
