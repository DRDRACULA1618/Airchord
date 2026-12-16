# Airchord

Airchord est un studio vocal dans le navigateur. Fredonnez une mélodie ou imitez une percussion, arrangez vos prises sur une timeline et exportez vos projets en MIDI ou en MP3. Sur téléphone, ouvrez directement [Airchord](https://drdracula1618.github.io/Airchord/) dans votre navigateur. Cette version conserve les projets sur l’appareil.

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
- Le bouton **+** ajoute une piste de voix ou un instrument. Placez le curseur sur la timeline, puis utilisez **REC** en face de la piste. Un décompte audible précède la prise : choisissez aucun, quatre ou huit temps avec **Décompte** ; **Stop** ou **REC** l’annule. Fredonnez une mélodie monophonique ou imitez des frappes sur une piste de percussion. La piste de voix conserve la prise originale et ses notes MIDI. La lecture utilise les notes transcrites si vous activez le glide ou la quantisation.
- Le **BPM** et la **transposition** sont enregistrés avec le projet. Pour régler le BPM, saisissez une valeur, utilisez + ou −, ou faites glisser le nombre vers la droite ou vers le haut pour l’augmenter, vers la gauche ou vers le bas pour le diminuer. Le tempo de la lecture et du métronome s’adapte pendant la lecture et l’enregistrement. Le **Métronome** et la **Boucle** sont activés au départ. **Lire** fait tourner au moins quatre temps et le métronome joue un rimshot, même dans un projet vide. Il reste audible pendant la prise quand il est activé.
- Le décompte et la prise partagent la même horloge ; Airchord tient également compte des délais audio communiqués par le navigateur lorsqu’ils sont disponibles. Si votre voix reste en retard avec votre micro ou vos écouteurs, ouvrez **Calage** et augmentez la correction en millisecondes pour les prochains enregistrements. Sélectionnez une prise existante pour régler aussi son audio et ses notes MIDI, sans modifier l’original. Une valeur négative retarde la prise. Réécoutez et affinez selon votre appareil.
- L’outil à quatre flèches active le déplacement des clips dans la timeline. Faites glisser un clip à la souris ou au doigt ; **Tout sélectionner** permet de déplacer tous les clips ensemble en gardant leurs écarts. Sur ordinateur, Maj-clic permet de choisir plusieurs clips et Ctrl ou Cmd + A les sélectionne tous. Sur une piste de voix, **Lire en MIDI** joue les notes transcrites sur un synthé. Le bouton de la prise originale permet toujours d’écouter l’audio enregistré.
- Double-cliquez sur un clip mélodique ou choisissez **Éditer les notes** pour ouvrir le piano roll. Dessinez des notes sur la grille, déplacez-les, redimensionnez-les ou scindez-les. **Tout sélectionner** ou Ctrl/Cmd + A sélectionne toutes les notes : faites-en glisser une pour déplacer le groupe, vers la gauche ou la droite et vers le haut ou le bas. Alignez une sélection au même départ et placez plusieurs hauteurs au même moment pour former un accord. Le bouton **Clip MIDI** crée un clip vierge sur la piste. **Précédent** et **Suivant** parcourent les clips de la piste. **Solo** joue le clip et **Ensemble** joue le même passage avec les autres pistes ; une barre indique la position de lecture. Le tempo, la quantisation, le glide, le solo de piste et le métronome restent accessibles dans le piano roll.
- **Upload Drum Kit** importe plusieurs one-shots ou un kit ZIP et crée une piste de percussion pour chaque son. Les noms courants comme *Kick*, *Snare* et *Closed Hi-Hat* aident à choisir la note General MIDI. Le MP3 joue vos samples importés.
- Sur une piste de percussion, **Boîte à rythmes** ou le double-clic sur son clip ouvre le step sequencer. Ajoutez ou retirez les frappes en touchant les pas, choisissez la grille et utilisez **Accent** pour les frappes plus fortes. Écoutez un son en touchant le nom de sa piste.
- Dans le piano roll, **Auto Velocity** varie les accents des notes. Sélectionnez des notes pour traiter cette sélection ou laissez la sélection vide pour traiter le clip. **Auto Strum** espace les attaques d’un accord avec un délai réglable en millisecondes et un sens de jeu. **Swing** règle le balancement des subdivisions, avec 50 % pour un rythme droit. **Auto Swing** propose une valeur adaptée au phrasé, que vous pouvez affiner.
- **Quantifier** cale le départ des notes sur une grille de 1/4, 1/8, 1/16 ou 1/32. Sélectionnez un clip pour traiter ce clip, ou sélectionnez la piste pour traiter ses clips. Retirez la quantisation avec le bouton × pour retrouver les timings d’origine.
- **Perfect Tune · Perfect Pitch** ajuste les tenues des notes MIDI à la hauteur chromatique la plus proche tout en conservant les mouvements de hauteur. Cette correction s’applique à la lecture et aux exports MIDI et MP3. La transcription filtre aussi les sons faibles et les erreurs de hauteur très brèves ; le résultat dépend de la voix et de l’environnement. Pour appliquer la nouvelle détection à une ancienne prise, sélectionnez son clip et choisissez **Nettoyer la prise**. La prise vocale originale reste accessible depuis le clip.
- **Glide** active le portamento de la piste. **Auto Glide** fait chevaucher les notes voisines d’une phrase monophonique et les joue sur une attaque continue. Il conserve les accords et les pauses marquées. Dans l’export MIDI, ces transitions utilisent le pitch bend.
- **Exporter** permet de choisir le projet entier ou la piste sélectionnée, puis MIDI, MP3 ou ZIP. Le nom reprend le titre, le BPM et, pour une piste, son nom. Le ZIP regroupe le MP3 et le MIDI lorsque des notes sont disponibles. **Partager le ZIP** ouvre le partage de fichiers si le navigateur le permet. Vous pouvez aussi télécharger le ZIP et le joindre dans votre messagerie. **Partager le lien du studio** propose des raccourcis pour WhatsApp, Facebook, Outlook et Gmail, ainsi que la copie du lien à coller dans Instagram.
- L’original audio d’une prise peut être écouté et téléchargé depuis le panneau du clip.
- Les boutons **Annuler** et **Rétablir** permettent de parcourir l’historique du projet pendant la session, y compris depuis le piano roll et le séquenceur de batterie.
- Pour ajouter des membres, ouvrez votre profil administrateur et créez un lien dans **Invitations**. Le lien permet aux destinataires de créer leur profil sur votre instance. Il est réutilisable pendant sept jours et vous pouvez le révoquer.
- Chaque membre voit ses propres projets. L’administrateur ouvre les projets des membres en lecture seule depuis l’onglet **Membres** de son profil. **Importer mes idées locales** permet de copier dans votre compte les projets déjà créés dans ce navigateur à la même adresse.

Les modifications sont enregistrées sur l’appareil dès que vous les validez. Avec un compte, Airchord synchronise le projet et ses prises sur le serveur. En cas de conflit entre deux appareils, une copie conserve les changements locaux. Les fragments de la prise en cours sont enregistrés pendant la capture et récupérés à la réouverture de la session. Les derniers fragments encore dans le microphone au moment de la fermeture peuvent manquer, et le décodage d’une prise interrompue dépend du navigateur.

## Héberger une instance accessible sur téléphone

Votre instance doit servir le site et l’API sur la même adresse HTTPS. Le micro fonctionne sur HTTPS et sur `localhost`. GitHub Pages peut servir le studio en mode navigateur depuis la branche `gh-pages`. Les projets de ce mode sont enregistrés sur l’appareil. Les profils, la vue administrateur et la synchronisation nécessitent le serveur Node.js.

- Sur un hôte Node.js 22.13+, compilez avec `npm ci && npm run build`.
- Démarrez avec `npm start`. Le serveur utilise le port `3000` ou la variable `PORT` fournie par l’hôte.
- Réglez `NODE_ENV=production` et `AIRCHORD_ORIGIN=https://votre-domaine`. Configurez la terminaison TLS chez l’hébergeur.
- Montez un disque persistant et définissez `AIRCHORD_DATA_DIR` sur son chemin. Ce dossier contient la base SQLite, les profils, les projets et les prises audio. Incluez-le dans vos sauvegardes et utilisez une seule instance du serveur avec ce disque.
- Définissez `AIRCHORD_SETUP_TOKEN` comme secret au premier démarrage. Après création du compte maître, retirez ce secret de la configuration de l’hébergeur.
- Avec le `Dockerfile`, montez le volume de données à `/data` et transmettez les variables d’environnement du déploiement. En production Docker, les cookies sécurisés nécessitent une adresse HTTPS.

Après le premier chargement du build de production, les navigateurs compatibles peuvent rouvrir le studio hors ligne. Les données en attente de synchronisation restent dans le navigateur du compte sur cet appareil. L’effacement des données du site peut supprimer les changements encore en attente.

## Éditer l’interface

`npm run dev` lance l’interface Vite en mode local. Utilisez `npm run build` puis `npm start` pour essayer les comptes et les invitations.

Les avis des bibliothèques utilisées pour le MP3 et le ZIP sont dans [public/third-party.txt](public/third-party.txt).
