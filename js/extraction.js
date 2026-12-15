// Extraction du texte des documents déposés dans la bibliothèque, entièrement dans le navigateur.
// PDF (pdf.js), Word, PowerPoint et Excel (JSZip, lecture du XML). Les images ne sont pas lues :
// elles sont marquées « description à faire ».

const TAILLE_PASSAGE = 1500;

let pdfjs = null;
async function chargerPdf() {
  if (pdfjs) return pdfjs;
  pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  return pdfjs;
}
function chargerZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  return new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/jszip.min.js', import.meta.url).href;
    s.onload = () => ok(window.JSZip);
    s.onerror = () => ko(new Error('Impossible de charger le lecteur de fichiers Office'));
    document.head.append(s);
  });
}

export async function empreinteFichier(fichier) {
  const tampon = await fichier.arrayBuffer();
  const h = await crypto.subtle.digest('SHA-256', tampon);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Découpe un long texte en passages, sans couper au milieu d'un paragraphe quand c'est possible. */
function decouper(texte, repere) {
  const blocs = texte.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const passages = [];
  let courant = '';
  for (const b of blocs) {
    if (courant && courant.length + b.length > TAILLE_PASSAGE) { passages.push(courant); courant = ''; }
    if (b.length > TAILLE_PASSAGE * 1.5) {
      for (let i = 0; i < b.length; i += TAILLE_PASSAGE) passages.push(b.slice(i, i + TAILLE_PASSAGE));
    } else courant = courant ? `${courant}\n\n${b}` : b;
  }
  if (courant) passages.push(courant);
  return passages.map((t, i) => ({ repere: passages.length > 1 ? `${repere}, partie ${i + 1}` : repere, texte: t }));
}

const tous = (noeud, nom) => [...noeud.getElementsByTagNameNS('*', nom)];
const xml = (texte) => new DOMParser().parseFromString(texte, 'application/xml');
const texteDe = (noeud) => tous(noeud, 't').map((t) => t.textContent).join('');

async function extrairePdf(fichier) {
  const lib = await chargerPdf();
  const doc = await lib.getDocument({ data: await fichier.arrayBuffer() }).promise;
  const passages = [];
  let total = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const contenu = await page.getTextContent();
    let texte = '';
    for (const item of contenu.items) texte += item.str + (item.hasEOL ? '\n' : ' ');
    texte = texte.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    total += texte.length;
    if (texte) passages.push(...decouper(texte, `Page ${p}`));
  }
  const peu = total < 80 * doc.numPages;
  return { passages, extraction: !passages.length ? 'description_a_faire' : peu ? 'partielle' : 'ok' };
}

async function extraireDocx(fichier) {
  const JSZip = await chargerZip();
  const zip = await JSZip.loadAsync(fichier);
  const doc = xml(await zip.file('word/document.xml').async('string'));
  const corps = tous(doc, 'body')[0];
  const lignes = [];
  for (const el of corps ? [...corps.children] : []) {
    if (el.localName === 'p') {
      const style = (tous(el, 'pStyle')[0] || { getAttribute: () => '' }).getAttribute('w:val') || '';
      const t = texteDe(el).trim();
      if (t) lignes.push(/^(Titre|Heading)\d?/i.test(style) ? `\n${t}` : t);
    } else if (el.localName === 'tbl') {
      for (const tr of tous(el, 'tr')) lignes.push(tous(tr, 'tc').map((tc) => texteDe(tc).trim()).join(' | '));
      lignes.push('');
    }
  }
  const texte = lignes.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const images = Object.keys(zip.files).filter((f) => /^word\/media\//.test(f)).length;
  return { passages: decouper(texte, 'Document'), extraction: !texte ? 'description_a_faire' : images ? 'partielle' : 'ok' };
}

/** Une diapositive : le texte des formes dans l'ordre de lecture, les tableaux, puis les enchaînements tracés par les connecteurs. */
function lireDiapo(doc) {
  const formes = new Map();
  const ordre = [];
  for (const sp of tous(doc, 'sp')) {
    const cnv = tous(sp, 'cNvPr')[0];
    const id = cnv ? cnv.getAttribute('id') : null;
    const t = tous(sp, 'p').map((p) => texteDe(p).trim()).filter(Boolean).join(' / ');
    const off = tous(sp, 'off')[0];
    const y = off ? Number(off.getAttribute('y')) : 0;
    const x = off ? Number(off.getAttribute('x')) : 0;
    if (id) formes.set(id, t);
    if (t) ordre.push({ t, x, y });
  }
  ordre.sort((a, b) => (Math.abs(a.y - b.y) < 200000 ? a.x - b.x : a.y - b.y));
  const lignes = ordre.map((o) => o.t);
  for (const tbl of tous(doc, 'tbl')) {
    for (const tr of tous(tbl, 'tr')) lignes.push(tous(tr, 'tc').map((tc) => texteDe(tc).trim()).join(' | '));
  }
  const liens = [];
  for (const cx of tous(doc, 'cxnSp')) {
    const st = tous(cx, 'stCxn')[0];
    const fin = tous(cx, 'endCxn')[0];
    if (!st || !fin) continue;
    const a = formes.get(st.getAttribute('id')) || '?';
    const b = formes.get(fin.getAttribute('id')) || '?';
    const libelle = tous(cx, 'p').map((p) => texteDe(p).trim()).filter(Boolean).join(' ');
    liens.push(`${a.slice(0, 80)} → ${b.slice(0, 80)}${libelle ? ` (${libelle})` : ''}`);
  }
  if (liens.length) lignes.push('', 'Enchaînements :', ...liens.map((l) => `- ${l}`));
  return { texte: lignes.join('\n').trim(), images: tous(doc, 'pic').length };
}

async function extrairePptx(fichier) {
  const JSZip = await chargerZip();
  const zip = await JSZip.loadAsync(fichier);
  const diapos = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  const passages = [];
  let sansTexte = 0;
  for (const [i, chemin] of diapos.entries()) {
    const { texte, images } = lireDiapo(xml(await zip.file(chemin).async('string')));
    let notes = '';
    const rels = zip.file(chemin.replace('slides/', 'slides/_rels/') + '.rels');
    if (rels) {
      const cible = tous(xml(await rels.async('string')), 'Relationship').find((r) => /notesSlide$/.test(r.getAttribute('Type') || ''));
      if (cible) {
        const f = zip.file(`ppt/notesSlides/${cible.getAttribute('Target').split('/').pop()}`);
        if (f) notes = tous(xml(await f.async('string')), 'p').map((p) => texteDe(p).trim()).filter((t) => t && !/^\d+$/.test(t)).join('\n');
      }
    }
    if (!texte || (images && texte.length < 40)) sansTexte++;
    const complet = [texte, notes ? `Notes : ${notes}` : ''].filter(Boolean).join('\n\n');
    if (complet) passages.push(...decouper(complet, `Diapositive ${i + 1}`));
  }
  return { passages, extraction: !passages.length ? 'description_a_faire' : sansTexte ? 'partielle' : 'ok' };
}

async function extraireXlsx(fichier) {
  const JSZip = await chargerZip();
  const zip = await JSZip.loadAsync(fichier);
  const partages = zip.file('xl/sharedStrings.xml') ? tous(xml(await zip.file('xl/sharedStrings.xml').async('string')), 'si').map((si) => texteDe(si)) : [];
  const classeur = xml(await zip.file('xl/workbook.xml').async('string'));
  const rels = xml(await zip.file('xl/_rels/workbook.xml.rels').async('string'));
  const cibles = new Map(tous(rels, 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const passages = [];
  for (const feuille of tous(classeur, 'sheet')) {
    const nom = feuille.getAttribute('name');
    const rid = feuille.getAttribute('r:id') || [...feuille.attributes].find((a) => a.localName === 'id').value;
    const cible = (cibles.get(rid) || '').replace(/^\/?xl\//, '');
    const f = zip.file(`xl/${cible}`);
    if (!f) continue;
    const lignes = [];
    for (const row of tous(xml(await f.async('string')), 'row').slice(0, 5000)) {
      const cellules = tous(row, 'c').map((c) => {
        const t = c.getAttribute('t');
        if (t === 's') return partages[Number((tous(c, 'v')[0] || {}).textContent)] || '';
        if (t === 'inlineStr') return texteDe(c);
        return (tous(c, 'v')[0] || {}).textContent || '';
      });
      if (cellules.some((v) => v.trim())) lignes.push(cellules.join(' | '));
    }
    for (let i = 0; i < lignes.length; i += 40) passages.push({ repere: `${nom}, lignes ${i + 1} à ${Math.min(i + 40, lignes.length)}`, texte: lignes.slice(i, i + 40).join('\n') });
  }
  return { passages, extraction: passages.length ? 'ok' : 'echec' };
}

/** Point d'entrée : renvoie les passages et l'état de l'extraction d'un fichier. */
export async function extraireDocument(fichier) {
  const nom = fichier.name.toLowerCase();
  try {
    if (nom.endsWith('.pdf')) return await extrairePdf(fichier);
    if (nom.endsWith('.docx')) return await extraireDocx(fichier);
    if (nom.endsWith('.pptx')) return await extrairePptx(fichier);
    if (nom.endsWith('.xlsx') || nom.endsWith('.xlsm')) return await extraireXlsx(fichier);
    if (/\.(txt|md|csv)$/.test(nom)) return { passages: decouper(await fichier.text(), 'Texte'), extraction: 'ok' };
    if (/\.(png|jpe?g|gif|webp|svg|bmp)$/.test(nom)) return { passages: [], extraction: 'description_a_faire' };
    return { passages: [], extraction: 'echec' };
  } catch (e) {
    console.error(e);
    return { passages: [], extraction: 'echec' };
  }
}

/** Lit toutes les feuilles d'un classeur Excel en tableaux de lignes (valeurs texte). */
export async function lireClasseur(fichier) {
  const JSZip = await chargerZip();
  const zip = await JSZip.loadAsync(fichier);
  const partages = zip.file('xl/sharedStrings.xml') ? tous(xml(await zip.file('xl/sharedStrings.xml').async('string')), 'si').map((si) => texteDe(si)) : [];
  const classeur = xml(await zip.file('xl/workbook.xml').async('string'));
  const rels = xml(await zip.file('xl/_rels/workbook.xml.rels').async('string'));
  const cibles = new Map(tous(rels, 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const feuilles = [];
  const colonne = (ref) => { const l = String(ref || '').replace(/\d+/g, ''); let n = 0; for (const c of l) n = n * 26 + (c.charCodeAt(0) - 64); return n - 1; };
  for (const feuille of tous(classeur, 'sheet')) {
    const rid = [...feuille.attributes].find((a) => a.localName === 'id').value;
    const f = zip.file(`xl/${(cibles.get(rid) || '').replace(/^\/?xl\//, '')}`);
    if (!f) continue;
    const lignes = [];
    for (const row of tous(xml(await f.async('string')), 'row')) {
      const ligne = [];
      for (const c of tous(row, 'c')) {
        const t = c.getAttribute('t');
        const v = t === 's' ? partages[Number((tous(c, 'v')[0] || {}).textContent)] || '' : t === 'inlineStr' ? texteDe(c) : (tous(c, 'v')[0] || {}).textContent || '';
        ligne[colonne(c.getAttribute('r'))] = String(v).trim();
      }
      lignes.push(Array.from(ligne, (x) => x || ''));
    }
    feuilles.push({ nom: feuille.getAttribute('name'), lignes });
  }
  return feuilles;
}
