# Changelog

## 1.3.0

### Ajouté
- « Définir comme combattant actif » suit maintenant la même séquence que le bouton Tour suivant : hook `combatTurn`, puis écriture en sens avant. SWADE Tools et les autres modules jouent leur début de tour, y compris en revenant en première position.
- Réglage du monde « Clic droit : déclencher le début de tour des modules » (actif par défaut) pour revenir à l'ancien comportement.

### Notes
- Le temps du monde n'avance pas lors d'un clic droit.

## 1.2.1

### Corrigé
- L'entrée « Définir comme combattant actif » n'apparaissait pas : les hooks de menu supposés ne sont pas appelés par le suivi de SWADE. Les méthodes de menu de la classe du suivi (`CONFIG.ui.combat`) sont maintenant enveloppées au hook `setup` ; les hooks restent en secours, sans doublon.

## 1.2.0

### Ajouté
- Suivi de combat, clic droit sur un combattant ou un en-tête de groupe : « Définir comme combattant actif » (MJ, combat lancé). Sur un groupe, le curseur va au meneur.
- API : `canSetActive`, `setActiveCombatant`, `rules.computeTurnChange`.
- Tests Node et lot Quench « SWADE Tweaks : curseur ».

## 1.1.0

### Refactorisation
- Découpage : `scripts/rules/` (règles pures), `scripts/services/` (accès Foundry), `scripts/main.js` (hooks), `scripts/api.js`.
- Tests Node (`npm test`) : règles, services avec faux objets Foundry, test de fumée de `main.js`. Tests Quench d'intégration.
- API publique `game.modules.get("swade-tweaks").api`, annoncée par le hook `swade-tweaks.ready` (voir API.md).
- CSS déplacé dans `styles/swade-tweaks.css`, variables préfixées `--swade-tweaks-*`.

### Changements de comportement
- Les tokens vidéo (webm, mp4) sont écartés : le groupe prend alors l'image suivante (token, puis portrait), sinon l'icône SWADE.
- Le MJ actif est déterminé par `game.users.activeGM?.isSelf`.
- Les écritures du module sont marquées et ignorées par ses propres hooks.
- Version affichée en console au démarrage.

### Retiré
- Variable globale de test `swadeTweaksSync` : utiliser `api.syncGroup`.

## 1.0.0
- Nom « Groupe de/d' + meneur » et image du meneur sur les groupes du Combat Tracker.
- Icône de groupe ronde, bordure, halo et badge.
