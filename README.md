# Airchord

Airchord est un studio vocal dans le navigateur. Fredonnez une mélodie ou imitez une percussion, arrangez vos prises sur une timeline et exportez vos projets en MIDI.

## Lancer le studio avec les comptes

Node.js 22.13 ou plus récent est nécessaire. L’archive prête à lancer contient déjà le dossier `dist`. Si vous partez du code source GitHub, compilez d’abord le site.

```sh
npm ci
npm run build
```

Pour le premier lancement, générez un code de configuration et gardez-le à votre disposition. Dans le même terminal, démarrez le serveur.

```sh
export AIRCHORD_SETUP_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")"
printf '%s\n' "$AIRCHORD_SETUP_TOKEN"
HOST=127.0.0.1 npm start
```

Ouvrez [Airchord en local](http://localhost:3000). Dans **Connexion**, créez le **compte administrateur** avec le code, votre adresse e-mail et un mot de passe. Le code sert à créer le premier compte maître. Aux démarrages suivants, `HOST=127.0.0.1 npm start` suffit avec le même dossier de données.

## Créer, retrouver et partager

- Le bouton du projet ouvre **Mes idées**. Vous pouvez créer autant de sessions distinctes que nécessaire et revenir à chacune.
- Le bouton **+** ajoute une piste de voix ou un instrument. Placez le curseur sur la timeline, puis utilisez **REC** en face de la piste. Fredonnez une mélodie monophonique ou imitez des frappes sur une piste de percussion. La piste de voix joue la prise originale et conserve aussi les notes MIDI.
- Le **BPM**, la **transposition** et le **portamento** sont enregistrés avec le projet. Faites glisser les clips sur ordinateur pour modifier l’arrangement. Le bouton **Exporter MIDI** télécharge les notes de la session. L’original audio d’un clip enregistré se télécharge depuis son panneau.
- Pour ajouter des membres, ouvrez votre profil administrateur et créez un lien dans **Invitations**. Le lien permet aux destinataires de créer leur profil sur votre instance. Il est réutilisable pendant sept jours et vous pouvez le révoquer.
- Chaque membre voit ses propres projets. L’administrateur ouvre les projets des membres en lecture seule depuis l’onglet **Membres** de son profil. **Importer mes idées locales** permet de copier dans votre compte les projets déjà créés dans ce navigateur à la même adresse.

Les modifications sont enregistrées sur l’appareil dès que vous les validez. Avec un compte, Airchord synchronise le projet et ses prises sur le serveur. En cas de conflit entre deux appareils, une copie conserve les changements locaux. Les fragments de la prise en cours sont enregistrés pendant la capture et récupérés à la réouverture de la session. Les derniers fragments encore dans le microphone au moment de la fermeture peuvent manquer, et le décodage d’une prise interrompue dépend du navigateur.

## Héberger une instance accessible sur téléphone

Votre instance doit servir le site et l’API sur la même adresse HTTPS. Le micro fonctionne sur HTTPS et sur `localhost`. GitHub Pages peut servir la version locale du studio, tandis que les profils et la synchronisation nécessitent le serveur Node.js.

- Sur un hôte Node.js 22.13+, compilez avec `npm ci && npm run build`.
- Démarrez avec `npm start`. Le serveur utilise le port `3000` ou la variable `PORT` fournie par l’hôte.
- Réglez `NODE_ENV=production` et `AIRCHORD_ORIGIN=https://votre-domaine`. Configurez la terminaison TLS chez l’hébergeur.
- Montez un disque persistant et définissez `AIRCHORD_DATA_DIR` sur son chemin. Ce dossier contient la base SQLite, les profils, les projets et les prises audio. Incluez-le dans vos sauvegardes et utilisez une seule instance du serveur avec ce disque.
- Définissez `AIRCHORD_SETUP_TOKEN` comme secret au premier démarrage. Après création du compte maître, retirez ce secret de la configuration de l’hébergeur.
- Avec le `Dockerfile`, montez le volume de données à `/data` et transmettez les variables d’environnement du déploiement. En production Docker, les cookies sécurisés nécessitent une adresse HTTPS.

Après le premier chargement du build de production, les navigateurs compatibles peuvent rouvrir le studio hors ligne. Les données en attente de synchronisation restent dans le navigateur du compte sur cet appareil. L’effacement des données du site peut supprimer les changements encore en attente.

## Éditer l’interface

`npm run dev` lance l’interface Vite en mode local. Utilisez `npm run build` puis `npm start` pour essayer les comptes et les invitations.
