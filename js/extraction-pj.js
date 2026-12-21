// Texte des pièces jointes Jira, extrait dans le navigateur (aucun service payant).
// PDF, Word, PowerPoint, Excel et texte : le même extracteur que la bibliothèque de documents.
// Images : reconnaissance de texte (tesseract.js, chargé à la demande depuis jsDelivr, en français).
import { extraireDocument } from './extraction.js?v=75';

const TEXTE_MAX = 60000;
const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';

let ocr = null;
function chargerTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  return new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = TESSERACT;
    s.onload = () => (window.Tesseract ? ok(window.Tesseract) : ko(new Error('Lecteur d\'images absent')));
    s.onerror = () => ko(new Error('Impossible de charger le lecteur d\'images'));
    document.head.appendChild(s);
  });
}
async function lecteurImages() {
  if (!ocr) ocr = chargerTesseract().then((T) => T.createWorker('fra'));
  return ocr;
}
/** Libère le lecteur d'images (il occupe de la mémoire). */
export async function liberer() {
  if (!ocr) return;
  try { (await ocr).terminate(); } catch (e) { /* déjà arrêté */ }
  ocr = null;
}

const IMAGE = /\.(png|jpe?g|gif|bmp|webp)$/i;
const DOCUMENT = /\.(pdf|docx|pptx|xlsx|xlsm|txt|md|csv)$/i;

/** Indique si le format est lu. */
export function lisible(nom) { return IMAGE.test(nom || '') || DOCUMENT.test(nom || ''); }

/** Texte d'une pièce jointe ('' si rien n'a été trouvé), ou null si le format n'est pas lu. */
export async function extraireTexte(blob, nom) {
  let texte = '';
  if (IMAGE.test(nom || '')) {
    if (blob.size > 6 * 1024 * 1024) return null;
    texte = (await (await lecteurImages()).recognize(blob)).data.text;
  } else if (DOCUMENT.test(nom || '')) {
    const r = await extraireDocument(new File([blob], nom, { type: blob.type }));
    if (r.extraction === 'echec') throw new Error('lecture impossible');
    texte = r.passages.map((p) => p.texte).join('\n\n');
  } else return null;
  texte = String(texte || '').replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return texte.length > TEXTE_MAX ? `${texte.slice(0, TEXTE_MAX)}\n[…tronqué]` : texte;
}
