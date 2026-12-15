#!/bin/sh
# Passe à la version suivante : le numéro figure dans les adresses des fichiers,
# ce qui oblige le navigateur à recharger la nouvelle version.
set -e
v=$(sed -n "s/^const VERSION = '\([0-9]*\)';/\1/p" js/app.js)
n=$((v + 1))
sed -i "s/^const VERSION = '$v';/const VERSION = '$n';/" js/app.js
sed -i "s/\.js?v=$v'/.js?v=$n'/g" js/*.js
sed -i "s/style\.css?v=$v/style.css?v=$n/; s/app\.js?v=$v/app.js?v=$n/" index.html
echo "version $n"
