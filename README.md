# Atlas

Outil personnel de suivi de tickets et de tâches.

Page statique (HTML, CSS, JavaScript sans étape de construction). Les données sont dans une base Supabase protégée par connexion et par des règles d'accès. Ce dépôt ne contient aucune donnée.

- `index.html`, `style.css` : la page
- `js/app.js` : l'interface
- `js/modele.js` : règles de regroupement et de calcul des étapes
- `js/jira.js` : lecture des exports CSV de Jira
- `js/texte.js` : mise en forme sûre des textes importés
- `js/config.js` : adresse du projet Supabase et clé publique
- `vendor/supabase.js` : bibliothèque cliente Supabase (version 2.120.0)
- `vendor/fonts/` : polices Bricolage Grotesque et Instrument Sans (licence SIL Open Font)
