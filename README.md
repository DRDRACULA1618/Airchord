# Airchord

Airchord est un studio vocal dans le navigateur. Fredonnez une mélodie ou imitez une percussion, arrangez vos prises sur une timeline et exportez la session en MIDI.

## Démarrer

Node.js 20.19+ ou 22.12+ est nécessaire.

```sh
npm ci
npm run dev
```

Ouvrez l’adresse affichée par Vite. Le microphone fonctionne sur `localhost` et sur une adresse HTTPS. Sur téléphone, utilisez une adresse HTTPS pour enregistrer. Vous pouvez également importer un fichier audio.

```sh
npm run build
npm run preview
```

Le dossier `dist` peut être servi par un hébergement statique HTTPS. Une fois la version compilée ouverte et mise en cache, le studio peut se rouvrir hors ligne dans les navigateurs compatibles avec les applications web installables.

## Utiliser le studio

- **Pistes**. Le bouton **+** ajoute une piste de voix ou un instrument virtuel. Les huit instruments sont préchargés dans la session de démonstration. Le bouton du projet ouvre **Mes idées**, où créer une session vierge.
- **Enregistrement**. Placez le curseur sur la timeline, puis cliquez sur **REC** devant la piste. Fredonnez une mélodie monophonique, ou imitez des frappes sur une piste de percussion. Arrêtez la prise pour lancer la transcription. La piste de voix joue la prise originale et conserve ses notes MIDI pour l’export.
- **Arrangement**. Cliquez sur le haut de la timeline pour changer de mesure. Sur ordinateur, faites glisser un clip pour déplacer sa position. Utilisez les boutons de mute et de solo pour écouter les pistes.
- **BPM et transposition**. Les clips suivent le tempo. La transposition déplace les notes mélodiques en demi-tons. Sur les pistes instrumentales, activez le **Portamento** pour restituer les glissés et modifier leur durée.
- **Export**. **Exporter MIDI** enregistre les notes de toutes les pistes, avec le tempo et la transposition. Les timbres synthétisés et le son des prises restent dans Airchord. Dans un logiciel de musique, le rendu dépend des instruments associés aux pistes MIDI.

Les projets et les prises sont stockés dans le navigateur de l’appareil. Airchord n’envoie aucun audio vers un serveur. L’effacement des données du site peut supprimer les sessions. L’export MIDI permet de conserver les notes hors du navigateur. Sélectionnez un clip enregistré pour télécharger aussi la prise originale.
