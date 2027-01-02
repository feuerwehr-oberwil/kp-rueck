# Documentation KP Rück

Remplacement numérique du tableau magnétique du poste de commandement. Gère les interventions, le personnel et le matériel de manière centralisée et en temps réel.

## Les cinq tâches principales

Le tableau, les attributions et les statuts se gèrent sur l’ordinateur ou la tablette. Sur le téléphone, tu saisis de nouvelles interventions, tu consultes la situation et tu imprimes. Une intervention ouverte y montre, sous l’annonce, le bloc « Terrain » : l’état du rapport et, une fois déplié, ce que l’équipe a annoncé – en lecture seule.

### Saisir une intervention
1. Cliquer sur « Nouvelle intervention » ou appuyer sur `N`.
2. Saisir le lieu d’intervention. Sans lieu, l’intervention ne peut pas être créée.
3. Choisir le type et la priorité – haute, moyenne ou basse. « Basse » est présélectionnée.
4. Cliquer sur « Créer l’intervention ». La carte apparaît dans « Reçu ».

### Attribuer des moyens
1. Glisser une personne ou du matériel de la barre latérale sur la carte.
2. Ou : clic droit sur la carte → « Attribuer de l’effectif », « Attribuer un véhicule » ou « Attribuer du matériel ».
3. Pour un véhicule, on peut aussi cliquer sur la carte, puis appuyer sur le chiffre du véhicule (`1-9`).

### Changer le statut
1. Glisser la carte dans la colonne suivante.
2. Ou : cliquer sur la carte et choisir la colonne sous **Statut** dans le détail.
3. S’il manque quelque chose, KP Rück pose la question.

### Rapport
1. L’équipe remplit le rapport de place sinistrée sur le téléphone, par le lien terrain.
2. Ou tu l’écris au tableau : ouvrir l’intervention → onglet **Terrain**. Chaque saisie est enregistrée automatiquement.
3. Une fois la place sinistrée terminée, « Rapports » dans la barre du bas (`O`) montre s’il manque encore.

Un rapport n’existe qu’une fois l’intervention engagée.

### Imprimer
1. Cliquer sur « Imprimer » dans la barre du bas ou appuyer sur `D` ; sur le téléphone, sous « Plus ».
2. Choisir : impression thermique, impression A4 ou export en fichier.
3. Pour une seule intervention : clic droit sur la carte → « Imprimer la fiche d’intervention ». L’imprimante thermique doit être activée.

## Vues

### Tableau (Board) (`G B`)
Vue principale au chargement de l’application. Affiche toutes les interventions dans sept colonnes de statut (Reçu → Clôturé). À gauche la barre latérale du personnel, à droite le matériel et les véhicules.

**La vue reste telle qu’on l’a réglée.** Les barres latérales repliées, le panneau latéral et une liste de contrôle de mise en place masquée survivent à un rechargement – mémorisés par appareil, comme les autres réglages d’affichage.

**Les colonnes hors de l’écran apparaissent comme puces dans la barre du haut.** Ce qui a disparu à droite est nommé par une puce devant le champ de recherche – par exemple « Retour 2 › » ou « En intervention 2 · ^ 1 › » (le signe de priorité haute devant le nombre signale une priorité haute) ; une fois défilé vers la droite, les colonnes de gauche apparaissent en « ‹ … » juste après le nom de l’événement. Un clic (ou `Tab` + `Entrée`) amène la colonne à l’écran. On peut aussi glisser une carte directement sur une puce. Ce qui se passe quand la place manque figure sous [Puces de la barre du haut](#puces-de-la-barre-du-haut).

**« 3 pièces de matériel sur place » en tête de la barre du matériel.** Le matériel qu’une équipe a laissé quelque part est autrement invisible sur le tableau – il n’est ni libre ni visiblement en service. La liste dépliante indique l’engin, l’adresse et depuis quand, le plus ancien en haut ; un clic ouvre l’intervention correspondante. Elle n’apparaît que s’il y a réellement quelque chose dehors.

**« Filtre et tri » à côté de la recherche du personnel.** Un bouton avec le nombre de filtres choisis ouvre d’abord le **Tri** – *Grade* (ordre des réglages), *Nom* (ces deux en une seule liste) ou *Libres d’abord* (par défaut, groupes Libres · Engagés) –, puis les filtres **Statut** (Tous · Libre · Engagé), **Grade** (l’un d’eux) et **Tags** (tous ceux choisis). Les filtres s’ajoutent à la recherche ; une ligne sous le champ de recherche les nomme, son ✕ remet tout à zéro. Mémorisé par appareil.

**La même chose à côté de la recherche du matériel.** **Tri** : *Emplacement* (par défaut, les dépôts comme avant) ou *Type* (groupes par type, les dépôts à l’intérieur). Filtres : **Statut** (Tous · Libre · Engagé · Hors service), **Emplacement** et **Type** (l’un d’eux chacun). Résumé, ✕ et mémoire comme pour le personnel.

**« Temps de service » au pied de la barre latérale du personnel.** Qui est là, depuis quand et combien il a déjà fait – toutes les personnes présentes, celle qui est là depuis le plus longtemps en haut. Colonnes : **Nom · Depuis · Présent · Engagé · Pause · Interventions · Actuellement**. *Présent* compte depuis l’arrivée (jaune à partir du réglage « Fatigue du personnel », 4 h par défaut, rouge à partir d’une fois et demie cette durée), *Engagé* le temps passé sur une intervention ou une mission, *Pause* le temps de présence sans intervention ni mission ; *Interventions* compte les interventions de cet événement (une mission une fois, un glisser annulé dans les deux minutes pas du tout). Un clic sur un en-tête de colonne trie selon celle-ci, un second clic inverse – « qui en a fait le plus, qui le moins » tient en un clic. **Tous · Libres · Engagés** et une recherche par nom ou lieu restreignent la liste. Aussi via `Cmd/Ctrl+K` et, sur le téléphone, dans la feuille Personnel (champ de recherche et un menu entonnoir qui contient aussi le tri). Une vue, pas un plan de service – depuis ici, personne n’est affecté ni alarmé.

**« Rapports » dans la barre du bas (`O`).** Compte les places sinistrées terminées pour lesquelles le rapport de place sinistrée n’est pas encore clôturé, et ouvre la liste – **En attente** (le plus ancien en haut, car à la fin plus personne ne s’en souvient) et **Clôturés**. Un clic sur une ligne saute à l’intervention.

**« Journal » dans la barre du bas (`J`).** Le journal de l’événement (le « Verlauf » de KP Front), le plus récent en haut. Changements de statut, attributions et retraits, messages du terrain et vers l’équipe, rapports de reconnaissance, alarmes Divera, « sur place », « terminé » et récupérations s’y inscrivent d’eux-mêmes ; une intervention supprimée ou fusionnée garde ses lignes, marquées ; une intervention supprimée s’y [restaure](#restaurer-une-intervention-supprimée). En bas, une ligne pour tout ce qui n’appartient à aucune carte (« Syndic informé », « Courant coupé quartier nord ») – `#` suivi des premières lettres de l’adresse, ou le symbole de chaîne devant la ligne, lie une intervention ; elle s’affiche alors en tête de ligne, `⌫` dans la ligne vide la retire. **`E`** (« entrée », comme dans KP Front) ouvre le journal avec le curseur déjà dans la ligne (dans la palette de commandes : « Écrire dans le journal ») ; si une carte est sélectionnée, `E` écrit une [note](#notizen-eines-einsatzes) sur cette intervention. Chaque ligne porte la date et l’heure. Rien n’est effacé : une entrée erronée se corrige avec le crayon, la ligne indique alors « corrigé hh:mm » et, sur clic, l’ancien libellé. Filtres : Info (écrit à la main), Terrain, Statut, Ressources. Le journal PDF imprime exactement ces entrées. Ce qui est arrivé à une seule intervention se trouve dans son détail, onglet **Chronologie**. Sur le téléphone sous « Plus ».

<a id="notizen-eines-einsatzes"></a>**Notes d’une intervention (`E` sur la carte).** Les notes sont de courtes entrées avec l’heure et l’auteur. Sélectionner la carte et presser `E`, ou toucher le signe de note sur la carte : une petite liste s’ouvre à la carte, avec une ligne de texte libre (`Entrée` enregistre) et les textes fixes sur les touches `1`–`8` – « Kein Einsatz nötig », « Eigentümer erledigt selbst », « Rückruf folgt », « Fehlalarm », « An Werkhof übergeben », « An Förster übergeben », « Melder nicht erreichbar », « Vor Ort nichts festgestellt ». Un chiffre dans la ligne vide propose son texte : `Entrée` l’enregistre, `Tab` le met dans la ligne pour qu’une raison puisse suivre (« Eigentümer erledigt selbst – Laden flatterte nur »), continuer à écrire fait du chiffre le début d’une note libre (« 2 Pumpen laufen »), `⌫` ou `Échap` retire la proposition. Un clic sur un texte l’enregistre tout de suite. Après un texte choisi qui règle l’appel, la liste propose **« Clôturer l’intervention »** : `Entrée` l’accepte, `Échap` laisse l’intervention ouverte ; une note tapée à la main ne le propose jamais. La liste reste ouverte jusqu’à ce que la note soit enregistrée. Si l’enregistrement échoue, le texte reste dans la ligne : « Renvoyer » l’écrit une seule fois, « Rejeter » l’abandonne. Tant que la liste est ouverte, toutes les touches sont à elle, pas au tableau. La carte montre la note la plus récente avec son heure, le détail les montre toutes (« + » ouvre la même liste). Chaque note figure aussi dans le journal et dans la chronique et s’imprime dans le journal d’intervention et dans la feuille de situation ; elle se corrige dans le journal avec le crayon. Les « autres indications » de la prise d’alarme, une « nouvelle annonce » du terrain et le complément d’une annonce fusionnée sont des notes à part ; le texte d’avant les entrées porte « repris ». Le téléphone et le lien terrain lisent les notes sans en écrire ; les liens de partage n’en montrent aucune. Les textes fixes se règlent sous **Réglages**, près des textes rapides, un par ligne ; « * » à la fin d’une ligne propose ensuite « Clôturer l’intervention ».

**« Indicateurs » dans le menu utilisateur (`Z`).** En haut à droite, dans le menu de la personne, aussi via `Cmd/Ctrl+K` et, sur le téléphone, sous « Plus » – plus dans la barre du bas. Une fenêtre au-dessus de la page avec la situation en chiffres – total, en attente (par priorité), en cours, terminées – et les temps de réaction depuis la réception jusqu’à **Engagé**, **Sur place** et **Clôture**, en médiane et P90 par priorité, ainsi que la plus ancienne intervention « haute » encore en attente (un clic l’ouvre). Les mêmes valeurs que le tableau « Reaktionszeiten » (temps de réaction) du journal d’intervention (PDF, imprimé en allemand) ; le mode de calcul se trouve derrière le ⓘ. Pour un exercice, la vue s’appelle **Évaluation de l’exercice** ; pour un événement passé, elle se trouve sous **Événements → ⋯ → Indicateurs**, et au mur dans l’affichage d’état (`/display/status`), au-dessus des interventions.

### Vue carte (`G M`)
Vue d’ensemble géographique de tous les lieux d’intervention. Les marqueurs indiquent la priorité (gris/jaune/rouge).

**Comportement au clic :**
- **Marqueur / carte de la liste (simple clic)** : sélectionne l’intervention et la met en évidence. La carte ne bouge que si le marqueur n’est pas visible
- **Carte de la liste (double clic)** : ouvre la fenêtre de détail complète (modale)

**Légende de la carte :**
- **Priorité (remplissage) :** gris = basse, jaune = moyenne, rouge = haute
- **Statut (cadre) :** tirets = ouverte, trait plein = en cours, pointillés + estompé = retour et clôturées
- **Véhicules (GPS) :** une pastille par emplacement. Foncée avec un point vert = en ligne (émet), creuse à tirets gris = hors ligne. Plusieurs au même endroit partagent une pastille (« 6 véhicules | 4 hors ligne »). L’heure du dernier signal n’apparaît sur la pastille que lorsqu’il date de plus que le seuil réglé sous Réglages → GPS (10' par défaut) ; le survol ou un toucher affiche la liste de chaque véhicule. Une pastille posée sur un marqueur d’intervention s’écarte – un trait fin mène au point où le véhicule se trouve vraiment. Les lignes d’attribution partent seulement des véhicules en ligne.
- **Marqueur avec nombre :** plusieurs interventions à la même adresse – un marqueur à l’aspect de la plus urgente, une étiquette avec tous les numéros (« 6 · 7 · 9 Bahnhofstrasse 1 »). Le survol ou un clic affiche la liste ; un clic sur une ligne sélectionne cette intervention, un double-clic l’ouvre.
- **Bulle avec nombre :** plusieurs interventions dont les marqueurs se recouvrent ; marque et cadre de la plus urgente (priorité la plus haute). Un clic ou un toucher zoome sur le groupe. Dès le zoom de rue, les marqueurs se séparent à nouveau.

**Étiquettes (ordinateur) :** chaque adresse se trouve à côté de son marqueur, normalement à droite. Si une autre étiquette ou un marqueur occupe déjà la droite, elle passe à gauche – si la gauche est prise aussi, elle reste à droite et celle que l’on survole passe devant.

**Liste :** dans chaque groupe (ouvertes, en cours, …), les interventions sont triées par priorité – haute, moyenne, basse – et, à priorité égale, la plus ancienne d’abord, mesurée comme le temps affiché dans la ligne.

**Clavier :** `L` étiquettes, `I` lignes, `1-9` afficher un véhicule – voir [Raccourcis clavier](#raccourcis-clavier).

**Météo.** Le commutateur « Météo » dans « Couches » (sur `/map` et sur la carte murale `/display/map`) place le radar des précipitations de MétéoSuisse sous tous les marqueurs et lignes de mission. Le panneau en bas à gauche rejoue avec ▶ la dernière heure par pas de 5 minutes ; le curseur choisit une image et indique son âge (« il y a 40' »), avec l’opacité et l’échelle de couleurs. Les alertes officielles pour l’emplacement du corps – de MétéoSuisse et d’Alertswiss, p. ex. une interdiction cantonale de faire du feu – apparaissent comme pastille en haut à droite de la carte, même si le radar est éteint ; un toucher affiche le texte original avec la région, la validité et la source. Les données qui ne se mettent plus à jour apparaissent grisées avec leur heure (« Obsolète – état 17:05 ») au lieu de passer pour actuelles. La base est constituée des coordonnées sous Réglages → Général ; le serveur a besoin d’Internet pour cela.

**Couches.** Le bouton « Couches » en haut à droite de la carte (sur le téléphone, au bord droit) est le seul menu de la carte : carte ou photo aérienne de swisstopo, véhicules avec lignes, distance et trajets parcourus, fermetures, missions, météo, étiquettes, puis eau, eaux usées, dangers et gaz de KP Front, et enfin « Colorer par ». Sur le téléphone, on y choisit aussi les groupes de statut affichés. Au départ, seuls les véhicules, les fermetures et les interventions avec leurs étiquettes sont affichés, même lors d’un événement naturel : les cartes des dangers s’activent à la main. Le nombre sur le bouton dit combien d’éléments sont ajoutés ; « Masquer toutes les couches » les retire en un clic. Le nombre à côté de « Fermetures » dit combien l’événement en compte, même masquées ; qui en saisit une la voit tout de suite. L’appareil retient ces réglages ; les couches de KP Front et la photo aérienne valent jusqu’à la fermeture de l’onglet, par événement. Les marqueurs restent toujours au-dessus, et les noms de rues et de lieux au-dessus des couches. Les regards et les vannes n’apparaissent qu’en zoomant, les conduites sont pâles vues de loin. La légende explique les couleurs des crues. La carte et les marqueurs arrivent d’abord, puis les couches : d’ici là, la carte affiche « Chargement » avec leurs noms. La date des données des conduites figure en bas à droite. Si une couche activée ne se charge pas, la carte la nomme : une carte vide ne veut alors pas dire « aucun danger ». Ce qui est affiché s’imprime aussi sur l’A4. Les conduites et hydrants n’apparaissent que si un admin les active sous Réglages → Général, et seulement après connexion.

**Chercher une adresse et mesurer.** Le champ « Chercher une adresse ou un lieu … » au-dessus de la carte place une épingle sur l’adresse ; il ne crée pas d’intervention. Sur le téléphone, les adresses figurent sous les interventions trouvées. « Mesurer » : cliquer des points, la ligne jaune indique la distance à vol d’oiseau en mètres ; `Esc` termine.

**Interventions hors de la vue.** « 1 intervention hors de la vue » apparaît en haut quand une intervention n’est pas visible. Un clic les montre toutes.

**Ruissellement.** Le commutateur « Ruissellement » dans « Couches » (aussi sur la carte murale) place la carte de l’aléa de la Confédération (OFEV) sous les marqueurs : elle montre où l’eau s’accumule lors de fortes pluies rares et à quelle profondeur – jusqu’à 10 cm, 10–25 cm, plus de 25 cm. Les couleurs sont expliquées tout en haut de la légende. Le calcul ne tient pas compte des égouts, des passages d’eau ni des passages inférieurs, et les ruisseaux qui débordent n’y figurent pas : un endroit sans couleur n’est donc pas forcément sec. La carte est un aperçu général, pas pour des maisons isolées. Elle ne s’affiche jamais d’elle-même et nécessite Internet ; sur KP Rück Offline, le commutateur n’existe pas.

### Panneau latéral (kanban)
Sur les [écrans larges](#largeurs-décran), un panneau latéral apparaît à droite avec les **détails** de l’intervention sélectionnée (édition de l’intervention). Se replie et se déplie avec `I` ou `\`. Il n’y a plus de mini-carte dans le panneau – la carte est une page à part (`G M`), et `K` y ouvre l’intervention sélectionnée.

**Comportement au clic :**
- **Simple clic** : affiche les détails de l’intervention dans le panneau latéral
- **Double clic** : ouvre la fenêtre de détail complète (modale)

**Statut dans le détail :** sous les **Caractéristiques** se trouve la ligne **Statut** – une liste avec les colonnes du tableau, dans leur ordre. Un changement à cet endroit pose les mêmes questions que le déplacement de la carte (ressources manquantes au moment d’engager, reconnaissance, « Le statut vient d’être modifié »). Juste en dessous suivent les **Moyens**.

### Événements (`G E`)
Gérer, changer, archiver et exporter les événements.

**Sans événement choisi** (nouveau navigateur, après une déconnexion), le tableau montre les événements ouverts au cours des dernières 24 heures – le dernier actif en premier, « Ouvrir » ou `Entrée` y mène. On peut aussi y créer un nouvel événement, mais pas avec le bouton principal : à 3 h du matin, personne ne doit couper la soirée d’intempéries en cours en deux événements. Si aucun n’a été ouvert en 24 heures, « Choisir un événement » ne montre que deux boutons : « Nouvel événement » en crée un, « Afficher les événements » ouvre la liste de tous les événements. Sur le téléphone, il n’y a que « Afficher les événements ».

**L’archivage dit ce qui est encore ouvert.** La fenêtre liste ce que l’archivage couperait : les interventions non clôturées (avec « Afficher sur le tableau »), les récupérations ouvertes, le matériel encore sur une place sinistrée et les personnes encore présentes. La case « annoncer partantes automatiquement », cochée par défaut, annonce le départ de tout le monde à l’archivage – heure de départ = fin de l’événement. Tant que quelque chose est ouvert, le bouton s’appelle « Archiver quand même ». Si des interventions sont encore ouvertes, la fenêtre démarre sur « Annuler » : Entrée n’archive alors pas.

**Qui voit encore un événement archivé.** Seulement les éditeurs et les admins. Les lecteurs voient les événements en cours. Les téléphones sur le terrain, le code terrain et les liens de reco se terminent 48 heures après l’archivage. Ce qui n’y est pas encore envoyé reste sur le téléphone. Si tu rouvres l’événement, ils sont de nouveau valables tant que leur propre délai court.

### Réglages (`G S`)
Configuration du système : utilisateurs, imprimante, style de carte et plus encore. Les utilisateurs et le journal d’audit ne sont visibles que pour les admins. Qui se connecte avec Microsoft pour la première fois ne voit encore rien : un admin autorise le compte sous « Utilisateurs » en lui donnant un rôle. Une connexion dure 7 jours. Un admin configure un PC de la caserne sous « Utilisateurs », dans la liste **PC de la caserne** : il reste connecté 90 jours avec un compte sans droit d’admin et peut y être déconnecté à tout moment. Les coordonnées de la caserne (Général) s’affichent et s’enregistrent avec 6 décimales (≈ 10 cm) ; au-delà, elles sont arrondies en quittant le champ.

### Aide (`G H`)
Cette page de documentation.

**Réel vs exercice :** un événement peut être marqué « exercice ». Le badge « Exercice » apparaît ; interventions, annonces et rapports de l’exercice restent dans l’exercice – seules les positions simulées des véhicules valent partout (voir Mode exercice). Les interventions réelles arrivent par la réception des alarmes (Divera, FireHub, webhook, formulaire d’annonce) ou sont saisies à la main.

**Export d’audit :** menu utilisateur → « Export » → **Export d’audit (XLSX)**, pour l’événement choisi. Contient toutes les interventions, les attributions (historique compris), les changements de statut et les rapports de reconnaissance. Pour la facturation et le débriefing. Le journal d’audit est conservé en entier. Il n’est nettoyé que si la personne qui gère le serveur a fixé une durée de conservation (`AUDIT_RETENTION_DAYS`).

**Impression et export :** barre du bas → « Imprimer » ou touche `D` ouvre **un seul** panneau à trois colonnes – tout ce qui part sur papier ou dans un fichier au même endroit :
- **Impression thermique** – instantané du tableau sur l’[imprimante thermique](#imprimante-thermique)
- **Imprimer l’état (A4)** – aperçu avant impression avec options : filtrer les interventions par statut, vue d’ensemble cartographique (montre tous les lieux d’intervention sur une carte), afficher l’état des véhicules
- **Export** – journal d’intervention (PDF), feuille de situation (PDF) et audit (XLSX) comme fichier sur cet appareil. Le journal d’intervention demande d’abord la fin de l’intervention, le chef d’intervention, le retour à la centrale d’alarme, les partenaires et le rapport succinct de l’événement : ce que tu saisis y est imprimé et reste enregistré sur l’événement, un champ vide reste une ligne pour le stylo ; sans fin de l’intervention, un événement archivé imprime l’heure de l’archivage, un événement en cours une ligne.

---

## Vues d’affichage (multi-écrans)

Pour les postes de commandement dotés de plusieurs écrans, des pages d’affichage spéciales existent sous `/display`. Elles sont en lecture seule – aucune fonction d’édition.

**Accès :** menu utilisateur → « Affichage » → **Vue d’ensemble des affichages** (s’ouvre dans un nouvel onglet), ou directement `/display`. On y trouve les trois écrans muraux – carte de situation, tableau, état –, la page « Piquet » et le choix de l’événement ; on passe d’une page à l’autre en haut à droite. La même section du menu utilisateur contient les [Indicateurs](#tableau-board-g-b) (`Z`).

### Carte de situation (`/display/map`)
Carte plein écran sans barre latérale. Montre tous les lieux d’intervention, les positions GPS des véhicules et les lignes d’attribution animées (véhicule → intervention). Idéal pour un écran de situation central.

### Tableau (`/display/board`)
Tableau kanban sans possibilité d’édition. Les 7 colonnes de statut sont mises à l’échelle uniformément sur la largeur de la fenêtre – même sur un écran mural étroit, aucune colonne ne reste dehors. **Clôturé** est replié par défaut.

C’est **la même carte d’intervention qu’au poste de commandement**, seulement sans les commandes – mêmes blocs, même ordre, y compris la personne de reconnaissance, le marqueur de rapport, l’effectif et le matériel avec leurs noms, l’annonceur et une récupération en attente. Le détail montre en plus les messages radio du groupe.

Le mur ne suit **pas** la « Vue » de l’opérateur : *Compact* existe pour caser plus de cartes sur un tableau auquel on travaille – un mur, lui, doit être lisible à cinq mètres. La page d’affichage n’a pas de commutateur pour cela et montre donc toujours la carte complète.

**Composé pour la distance :** adresse et âge en grand, le message en entier et en couleur de premier plan (jamais coupé après trois lignes), le tout plus serré qu’au pupitre. Quand plusieurs étapes d’une même mission se trouvent dans une colonne, seule la première nomme l’effectif ; les suivantes indiquent « Effectif comme à l’étape 2 ». **La taille du texte suit la situation :** le mur choisit en continu la plus grande taille à laquelle chaque colonne tient entièrement à l’écran – avec peu d’interventions tout grandit, par une nuit de tempête tout rétrécit, mais jamais sous une taille minimale ; si même celle-ci ne suffit pas, la colonne pleine défile comme avant.

**Sur le téléphone** (les comptes lecteur arrivent ici), les colonnes sont empilées au lieu d’être côte à côte : les mêmes cartes, on fait défiler vers le bas, pas sur le côté. De même pour les quatre colonnes d’« État ».

### État (`/display/status`)
Vue à quatre colonnes : véhicules, interventions (groupées par statut), personnel (groupé par grade) et matériel (groupé par emplacement). Pour les ressources attribuées, le lieu d’intervention est indiqué. S’agrandit automatiquement sur les grands écrans. Au-dessus des interventions figurent, repliables, les [indicateurs](#tableau-board-g-b) – les quatre chiffres et la plus ancienne intervention « haute » en attente ; les temps de réaction (tableau et diagramme) forment une section à part, repliée par défaut, pour laisser plus de place aux interventions.

### Piquet (`/display/bereitschaft`)
Pour l’équipe qui attend une intervention au local – pensée pour une tablette partagée tenue en main, pas pour un mur. De haut en bas : où se trouvent les véhicules, ce qui est **prêt à partir** (reconnaissance terminée, avec l’effectif, la durée et les dangers du rapport de reconnaissance), ce qui est encore **en attente** et qui est **sur le terrain**. Chaque liste est triée par priorité, puis par la plus longue attente. Un appui ouvre le détail de l’intervention ; rien ne peut être modifié.

Sur une tablette, la flèche de retour et la recherche restent affichées (pas de masquage après 10 s), le choix de la page en haut est à la taille du doigt, et le tableau se fait défiler latéralement avec des colonnes plus larges.

### Replier des sections

Dans les vues d’affichage, chaque section peut être repliée – colonnes du tableau, groupes de statut, fonctions pour le personnel, catégories pour le matériel. Dans un corps plus grand, on ne ferait sinon que défiler.

- **L’état par défaut est déplié.** Rien ne se cache à quelqu’un qui vient de s’approcher. Seule exception : **CLÔTURÉ** démarre replié – c’est du travail fait.
- **Un en-tête replié continue d’indiquer le nombre et l’état :** le nombre d’entrées, pour le personnel et le matériel combien sont libres, et, dès qu’une intervention y est en retard, un signe : sur le tableau la puce d’ancienneté « ⏱ 2 ≥ 60' » (combien, à partir de quand ; jaune dès 60 minutes, rouge dès 120), sur « État » un point rouge. Replier, c’est cacher – et à 3 heures du matin, rien d’important n’a le droit de se cacher.
- **L’état est mémorisé par appareil**, comme les autres réglages d’affichage. L’écran mural, la tablette sur la table et le portable au fond ne sont pas à la même distance ; ce qui est replié appartient à l’écran, pas à l’intervention.

### Synchronisation entre fenêtres
Toutes les vues d’affichage se synchronisent avec la fenêtre de l’éditeur : lorsqu’une intervention est sélectionnée sur l’écran principal, la carte d’affichage saute au marqueur correspondant et le tableau d’affichage met la carte en évidence – et inversement.

### Style de carte
Sous Réglages → Général, ligne « Style de carte », on peut passer d’un style à l’autre : swisstopo (par défaut, la même carte que KP Front), OpenStreetMap, topographique (Esri), Voyager/clair (CARTO) et sombre (CARTO).

### Cartes hors ligne
La carte va normalement chercher ses tuiles sur Internet. Si la connexion tombe, elle reste vide – précisément dans la situation où l’on en a besoin. C’est à cela que sert le serveur de tuiles fourni.

Sous **Réglages → Général**, ligne « Mode de carte », trois réglages sont possibles :

- **Auto** (par défaut) : d’abord en ligne, bascule automatiquement hors ligne en cas d’erreur.
- **En ligne** : toujours depuis Internet.
- **Hors ligne** : toujours depuis le serveur de tuiles local.

Les tuiles hors ligne doivent être téléchargées une fois, et pour **votre** région – le réglage par défaut couvre Bâle-Campagne. C’est la personne qui s’occupe du serveur qui le fait, avec `just tiles-download` sur l’hôte Docker ; la marche à suivre est dans `docs/OFFLINE_MAPS.md`. Le téléchargement est volumineux et long : il se fait un après-midi calme, pas la veille d’un exercice.

**Tant qu’aucune tuile n’est installée, « Hors ligne uniquement » n’est pas sélectionnable.** Au premier démarrage, un fichier de tuiles de départ vide est créé, uniquement pour que le serveur de tuiles démarre – il ne contient rien. La page des réglages le vérifie et indique directement à côté du choix ce qui est réellement installé ; sans tuiles, « Auto » reste aussi en ligne et ne se replie sur rien en cas de panne.

En ligne de commande, `just tiles-status` distingue « uniquement les tuiles minimales de départ » de « vraies données hors ligne pour la région ».

---

## Recherche

La barre de recherche (`S` ou `/`) parcourt toutes les interventions par adresse, genre, priorité et statut (tels qu’ils figurent sur la carte, p. ex. « haute », « En intervention »), texte de l’annonce et **nom de mission** ; « reko » ou « reconnaissance » trouve les interventions dont la reconnaissance est terminée – qui cherche la mission en trouve les étapes. Idéal pour retrouver rapidement la bonne carte quand il y a beaucoup d’interventions.

Sur les pages d’affichage [Tableau](#tableau-displayboard) et [État](#état-displaystatus), la même recherche se trouve dans l’en-tête, avec les deux mêmes touches – qui passe du PC à l’écran mural n’a rien de second à retenir. Elle ne réagit pas tant qu’un champ a le curseur ou qu’une fenêtre est ouverte. Après 10 secondes sans souris ni touche, le champ de recherche et la flèche de retour s’estompent sur place (rien ne se déplace) ; le premier mouvement de souris ou `S` les fait revenir. Une recherche en cours reste affichée.

---

## Genres d’intervention

| Genre | Description |
|-----|-------------|
| Lutte contre le feu | Éteindre un feu, garde d’incendie |
| Événement naturel | Intempéries, inondation, tempête |
| Sauvetage routier | Accidents de la circulation, personnes coincées |
| Aide technique | Ouvertures de porte, sauvetage en ascenseur, dégâts d’eau |
| Défense contre les hydrocarbures | Traces d’huile, fuite de carburant |
| Défense chimique | Accidents chimiques, marchandises dangereuses |
| Défense contre les radiations | Matières radioactives |
| Intervention sur installations ferroviaires | Accidents sur les voies et dans les gares |
| DAI / fausses alarmes | Détection automatique d’incendie, fausses alarmes |
| Prestations de service | Essaims d’abeilles, chat dans un arbre |
| Interventions diverses | Tout le reste |
| Personnes sauvées | Documenter le sauvetage de personnes |
| Animaux sauvés | Documenter le sauvetage d’animaux |

---

## Cartes d’intervention

Chaque carte montre : numéro (en petit devant l’adresse), adresse, genre, ressources attribuées, priorité et un temps. Le genre n’apparaît que s’il diffère de celui de l’événement. Un clic sur le temps choisit lequel, pour toutes les cartes de cet appareil : « Dans ce statut » (par défaut), « Depuis l’alarme » ou « Heure de début ». Le numéro est compté par événement, n’est jamais réattribué et figure partout où une intervention est nommée – au mur, sur la carte de situation et sur l’impression d’état A4.

**Secteurs lors d’un grand événement.** Dans le détail de l’intervention, le champ **Secteur** suit la priorité – un nom court comme « Nord » ou « Village », tapé librement ou choisi parmi les secteurs que l’événement a déjà. Il est enregistré avec `Entrée` ou en quittant le champ ; `Échap` annule la modification, un champ vide retire le secteur. La carte l’affiche en gris au début de la ligne du temps. Dès qu’une intervention a un secteur, **Secteur Tous** apparaît à côté du champ de recherche : la liste montre « Tous », chaque secteur avec son nombre et « Sans secteur ». Un choix n’affiche que ce secteur ; l’ordre dans les colonnes reste le même. Tant que le filtre est actif, le champ reste bleu, et « × » affiche à nouveau tout. Le choix ne vaut que dans cette fenêtre ; un autre événement ou un rechargement affiche à nouveau tout. Sur la feuille de situation (Lageblatt), le secteur figure sur sa propre ligne. Un corps qui travaille avec plusieurs sites saisit ses secteurs sous Réglages → Général → **Secteurs** (par exemple « Oberwil, Biel-Benken, Therwil ») ; le champ de l’intervention les propose en premier.

### Priorités

| Niveau | Badge (carte) | Marqueur (carte) | Raccourci |
|-------|---------------|----------------|----------|
| Basse | Gris | Gris | `Shift+1` |
| Moyenne | Orange | Orange | `Shift+2` |
| Haute | Rouge | Rouge | `Shift+3` |

### Indicateurs d’ancienneté

La couleur du temps montre depuis combien de temps une intervention est dans son statut actuel – quel que soit le temps affiché :

- **Gris** = moins de 60 minutes
- **Jaune** = dès 60 minutes – ouverte depuis un moment
- **Rouge** = dès 120 minutes – demande de l’attention

### Entraide

Pour les interventions avec l’appui d’un corps voisin, « Entraide » peut être activée. Clic droit sur la carte → « Marquer comme entraide », ou le commutateur « Entraide » dans le détail. La carte affiche alors la mention « Entraide » avec une icône de bâtiment (et la note, s’il y en a une).

### Badge téléphone / guichet

Les alarmes saisies via le [lien d’alarme](#lien-dalarme-téléphone-guichet) affichent un **symbole de téléphone**, à droite dans la ligne du temps. Une intervention saisie avec « Par téléphone » le reçoit aussi. Il signale les annonces provenant d’une source non vérifiée, que la conduite de l’intervention devrait contrôler.

### Vue – ce qui figure sur les cartes

Le menu **Vue** se trouve dans la barre du bas. Il détermine les blocs qu’affiche une carte d’intervention : genre d’intervention, horaires, annonce, annonceur, effectif, véhicules, matériel, mission et reconnaissance – neuf commutateurs, plus trois modèles comme point de départ :

- **Compact** – seulement l’en-tête de la carte (le plus d’interventions possible à l’écran)
- **Standard** – tout sauf l’annonceur
- **Tout** – en plus l’annonceur et son numéro de téléphone

Un modèle règle les neuf commutateurs ; ensuite, un commutateur ne change que lui-même, rien ne revient en arrière. **L’adresse, la priorité et tous les avertissements** (récupération, rapport, annonce du terrain) ne peuvent pas être désactivés.

Le réglage vaut **par appareil** et survit à un rechargement – deux postes de travail sur le même événement ont le droit de diverger, et un clic ici ne repeint le tableau de personne d’autre. L’écran mural (`/display/board`) ne le suit pas : un mur doit être lisible à cinq mètres et montre toujours la carte complète.

### Icône de carte

Chaque carte d’intervention a une petite icône de carte, à droite dans la ligne du temps. Un clic dessus ouvre la vue carte avec l’intervention mise en évidence.

### Menu contextuel (clic droit)

Un clic droit sur une carte d’intervention ouvre un menu avec les options suivantes :

| Action | Description |
|--------|-------------|
| Modifier | Ouvre la fenêtre de détail |
| Attribuer la reconnaissance | Choisir un sapeur-pompier pour la reconnaissance (« Changer la reconnaissance » si quelqu’un est déjà attribué) |
| Attribuer un véhicule | Attribuer directement un véhicule |
| Marquer comme entraide | Marque l’intervention comme impliquant un corps voisin |
| Montrer sur la carte | Saute à la vue carte |
| Imprimer la fiche d’intervention | Imprime sur l’imprimante thermique (uniquement si activée) |

---

## Comment ça marche : déroulements types

### Liste de contrôle (au démarrage du PC arrière)

S’ouvre d’elle-même dès qu’un événement est sélectionné, puis reste accessible
par **« Checklist n/m »** dans la barre du bas. Elle guide, dans cet ordre, ce qui
doit se passer dans les premières minutes :

1. **Envoyer le message de mise en attente** – première information à l’effectif (WhatsApp ou message Divera)
2. **Envoyer le message de rappel** – appel à rejoindre la caserne
3. **Enregistrer l’arrivée du personnel** – distribuer le lien d’arrivée ; se coche toute seule dès 3 personnes présentes
4. **Partager le lien d’alarme**
5. **Partager le lien Terrain**
6. **Désigner les personnes de reconnaissance** – se coche toute seule dès la première personne de reconnaissance
7. **Attribuer les conducteurs aux véhicules** – se coche toute seule quand chaque véhicule a un conducteur
8. **Attribuer le personnel de la caserne** – le cas échéant ; se coche toute seule dès la première personne
9. **Imprimante prête** – se coche toute seule quand l’imprimante thermique est joignable ou désactivée dans les réglages
10. **Papier en cas de panne** – se coche toute seule dès qu’il est configuré

- **Certaines lignes se cochent toutes seules** dès que la situation le montre (voir
  ci-dessus). Toute autre ligne se coche et se décoche **à la main** – chaque
  appareil le retient pour lui-même. Une ligne cochée toute seule le reste tant que
  la situation le montre ; elle ne se décoche alors pas à la main.
- **Sous les lignes de lien figure à qui il est destiné et combien d’exemplaires
  imprimer** (« Pour chaque équipe qui part · 1 impression par véhicule »). Si une
  imprimante thermique est joignable, la ligne imprime le code QR ; sinon elle
  copie le lien.
- **Adaptable :** sous Réglages → Checklist, tu **masques** certaines étapes et
  adaptes leur note. Les étapes masquées ne comptent pas dans la progression.

### Une nouvelle intervention arrive

1. Appuyer sur `N` ou cliquer sur « Nouvelle intervention »
2. Saisir l’adresse et le genre
3. L’intervention apparaît dans « Reçu »
4. Définir la priorité (`Shift+1/2/3`)
5. Décider : engager directement ou d’abord reconnaître ?

Quand les annonces s’enchaînent : la flèche à côté de **Créer l’intervention** (ou `Ctrl ↵`) crée
l’intervention et laisse la fenêtre ouverte et vide, le curseur de retour dans le lieu. Le type
d’intervention et « Par téléphone » restent pour l’annonce suivante.

Si une intervention ouverte du même événement se trouve à moins de 50 m ou à la même adresse, la
fenêtre l’indique sous le lieu : « Peut-être identique à … ». **Fusionner** ajoute le message et
l’annonceur comme complément à cette intervention – sans deuxième carte. **Créer quand même** masque
l’indication. Les alarmes reçues automatiquement (Divera, lien d’alarme) ne sont jamais fusionnées
d’elles-mêmes : leur carte affiche « Doublon possible de … » avec **Fusionner** et **Pas un doublon**.

Si une alarme Divera revient avec une **autre adresse**, sa carte affiche « Nouvelle adresse ». Rien ne change
tout seul : **Modifier** la reprend et déplace le point sur la carte, **×** garde l’ancienne. La même adresse ne
pose ensuite plus la question. La chronologie note qui a décidé. Une alarme encore sans carte, dans les alarmes
entrantes, a tout de suite la nouvelle adresse.

Toute intervention **ouverte** peut être fusionnée, même une qui est déjà en cours. Ce qui est sur la
carte suit : équipe, véhicules, matériel, rapports de reconnaissance (avec photos), le rapport, les
messages vers l’équipe, les demandes du terrain et les indications aide de voisinage, en attente, à
pied. La carte demande d’abord et nomme ce qui suit.

- **Même personne ou même véhicule sur les deux cartes :** une seule attribution reste (celle de la
  carte qui reste).
- **Deux chefs d’intervention :** celui de la carte qui reste le reste.
- **Deux rapports :** les deux sont conservés ; le journal d’intervention (PDF, imprimé en allemand) imprime le second
  sous « Schadenplatz-Rapport von #7 (zusammengeführt) ».
- **Statut :** la carte qui reste garde son statut – sauf si l’autre était déjà plus avancée (p. ex.
  « En intervention »), elle reprend alors celui-ci.
- **Récupération :** si les deux cartes attendent, une seule reste ouverte, avec les deux notes.
- **Numéro :** la carte fusionnée garde son numéro (il n’est pas réattribué) et revient avec lui
  après **Séparer**.

Les interventions terminées ne sont jamais fusionnées, ni comme cible ni comme seconde carte. Le
journal note ce qui a été repris (« Repris de … »). Pour annuler : « Annuler » dans le message en bas
à droite, ou **Séparer** dans la chronologie de l’intervention – tout revient, sauf ce qui a été modifié
à la main entre-temps. Séparer n’est plus possible si l’intervention qui reste est terminée ou a
elle-même été fusionnée. Un lien de reconnaissance de la carte fusionnée continue de fonctionner et
aboutit sur la carte qui reste, une équipe sur `/feld` trouve la carte qui reste, et les photos sont
copiées, jamais déplacées ; les temps de réaction comptent dès le premier message.

### Alarmes entrantes (amener les alarmes sur le tableau)

Les alarmes du système d’alarme – Divera ou un autre système via l’interface webhook
ouverte (`docs/ALARM-INTEGRATIONS.md`) – arrivent d’abord dans les **Alarmes entrantes**.
Si le rattachement automatique est activé pour un événement, elles figurent en plus directement
comme carte dans « Reçu ». Une alarme déclenchée il y a plus de 24 heures n’est pas rattachée
automatiquement (Divera laisse souvent des alarmes ouvertes pendant des jours) : elle reste dans
les Alarmes entrantes et peut y être rattachée à la main.

- **Ouvrir :** le symbole de boîte de réception en haut, à côté de la cloche. Le chiffre qu’il
  porte compte les **nouvelles** alarmes des dernières 24 heures. Un deuxième clic dessus,
  `Échap` ou ✕ les referme. Aussi dans le menu utilisateur sous « Administration » et, sur le
  téléphone, sous « Annonces » ; les anciens liens vers `/divera-pool` arrivent sur le tableau avec
  les Alarmes entrantes ouvertes.
- **À côté du tableau, pas devant :** sur l’ordinateur, le panneau se tient à droite entre la
  barre du haut et celle du bas, sans assombrir le tableau – on continue de travailler, et une
  alarme rattachée apparaît aussitôt dans « Reçu ». Un clic sur le tableau ne le ferme pas.
  Sur le téléphone, c’est un panneau qui monte du bas.
- **Nouvelles** – ce qui n’est encore sur aucun tableau (24 heures au plus), la plus récente en
  haut, avec titre, adresse et message. **Rattacher** par ligne, **Tout rattacher** pour toutes
  les nouvelles d’un coup (sur le téléphone, en bas du panneau).
- **Attribuées aujourd’hui** – rattachées depuis minuit, en ligne courte avec le numéro de
  l’intervention qui en est issue (« → 14 »).
- **Plus anciennes** – repliées : jours précédents et archivées. Une alarme que personne n’a
  rattachée pendant un jour se trouve ici et peut encore être rattachée depuis là.
- **Recherche** sur le titre, le message, l’adresse, le numéro Divera et l’expéditeur ; pendant
  une recherche, « Plus anciennes » est déplié. Tant que les Alarmes entrantes sont ouvertes,
  une nouvelle alarme s’annonce par un message et un son.

**Rattacher** sur une ligne rattache l’alarme sans question à l’événement que montre cette
fenêtre ; le message nomme l’événement et le numéro d’intervention et propose **Annuler** –
l’alarme revient alors dans les alarmes entrantes, tant que personne n’a travaillé sur la nouvelle
carte. La question reste posée là où il y a quelque chose à décider : doublon possible, alarme
réelle vers un exercice, **Tout rattacher** et **Autre événement …** – l’événement de cette fenêtre
y est présélectionné. Les
alarmes d’exercice ne vont qu’à un exercice. Une alarme réelle peut aller à un exercice, mais
seulement après l’avertissement de ce que cela implique : l’alarme sortante est seulement
simulée, et les seuils de retard sont 50 % plus longs. Pour **une seule** alarme, la fenêtre
vérifie comme « Nouvelle intervention » s’il existe déjà une intervention ouverte à la même
adresse ou à moins de 50 m – « Peut-être identique à … » avec **Fusionner** (l’alarme devient un
complément de cette intervention) ou **Créer quand même**. Sans fusion, aussi avec « Tout
rattacher », la nouvelle carte porte « Doublon possible de … », comme une alarme rattachée
automatiquement.

Les éditeurs et les admins peuvent rattacher ; les observateurs ne voient pas les Alarmes
entrantes. En mode démo, aucun système d’alarme n’est raccordé, et les Alarmes entrantes le
disent.

### Faire une reconnaissance

1. Déplacer l’intervention dans « Reconnaissance » (glisser ou `>`)
2. Clic droit sur la carte d’intervention → « Attribuer la reconnaissance » : choisir un sapeur-pompier
3. Au besoin, copier le lien (détail, onglet *Reconnaissance* → « Lien direct ») et l’envoyer p. ex. par WhatsApp
4. Sur place, il touche « Je suis sur place » → le poste de commandement voit l’arrivée avec l’heure
5. Remplir le formulaire de reconnaissance, téléverser des photos
6. Sur la base du rapport : engager ou clôturer

**Où atterrit le résultat de la reconnaissance :** dans le détail de l’intervention – y compris dans les vues d’affichage sous `/display` – la rubrique **Résultat de la reconnaissance** donne l’appréciation, les dangers, les besoins en personnel et en temps, le texte de situation **et les photos téléversées**. Un clic sur une image l’ouvre en taille réelle. Les images sont **aussi** visibles via un lien de partage – sans connexion, pour toute personne qui détient le lien. Seules apparaissent alors les photos des rapports de reconnaissance **envoyés** de l’événement lié ; les photos d’un brouillon et celles du rapport de place sinistrée restent derrière l’authentification. Qui transmet le lien transmet les photos de reconnaissance avec.

**Sans téléphone dehors :** si la reconnaissance annonce par radio plutôt que par le lien,
le même rapport est saisi au PC – voir
[Tout saisir depuis le PC](#tout-saisir-depuis-le-pc-quand-les-téléphones-lâchent).

**État de la reconnaissance sur les cartes** (bloc « Reconnaissance » dans « Vue ») :
- Pas de ligne reconnaissance : aucune reconnaissance attribuée
- Ligne reconnaissance avec jumelles et nom : reconnaissance attribuée ; une fois sur place, « sur place HH:MM » suit le nom
- Bouton jumelles dans la ligne du temps : rapport de reconnaissance transmis (« Rapport de reconnaissance transmis ») ; un clic l’ouvre

### Attribuer des ressources et envoyer

1. Attribuer des véhicules : touches `1-9`
2. Faire glisser personnel et matériel depuis les barres latérales sur la carte d’intervention (glisser-déposer)
3. Déplacer l’intervention dans « Engagé »
4. Cliquer sur « Copier pour WhatsApp » → envoyer les détails dans le chat de groupe
5. Facultatif : cliquer sur « Convocation » → alarmer directement les personnes attribuées par push Divera
6. Dès que les sapeurs-pompiers annoncent être sur place → déplacer la carte dans « En intervention »

### Alarmement par Divera

En plus de WhatsApp et de l’imprimante, les personnes attribuées peuvent être alarmées directement via **Divera 24/7** (push). L’alarme contient comme **mot-clé** le genre d’intervention (p. ex. « KP: Événement naturel ») et comme texte les détails de l’intervention (annonce, véhicules, effectif, matériel) ; l’adresse est transmise comme champ Divera.

- **Où :** bouton **« Convocation »** dans le détail de l’intervention et **« Envoyer la convocation »** dans la fenêtre d’engagement.
- **Destinataires :** l’effectif attribué à l’intervention (présélectionné) ainsi que les **conducteurs** des véhicules attribués (listés, mais non présélectionnés). Vérifier la sélection, puis envoyer avec « Envoyer la convocation ».
- **Liaison :** seules les personnes **liées** à Divera peuvent être alarmées – les autres sont grisées. La liaison se fait par la synchronisation des personnes Divera (Réglages → Personnel → « Synchroniser depuis Divera »).
- **Activer :** sous Réglages → Alarmement sortant, tu actives « Alarmement ». Tu y envoies aussi une **alarme de test** à une seule personne. Si aucun fournisseur d’alarmement n’est configuré sur le serveur, le commutateur est **grisé** et la ligne le dit. Sans fournisseur ou avec l’alarmement désactivé, aucun bouton « Convocation » n’apparaît sur le tableau. Les domaines configurés figurent sous **Réglages → Intégrations**.
- **Divera FREE ou ALARM/PRO :** KP Rück traite tous les plans Divera de la même façon – convocation, message et réponses passent par les mêmes appels. Ce qu’un plan permet, c’est Divera qui le fixe.
- N’est **pas** déclenché en mode exercice ni en mode démo ; le pager n’est délibérément pas sollicité (push / pas de double alarmement).

### Message Divera (information, pas une alarme)

Le message de mise en attente de la liste de contrôle – « le PC arrière est
actif, prendre son téléphone » – peut partir directement comme **message
Divera** au lieu de passer par WhatsApp. Un message n’est délibérément **pas une
alarme** : il arrive comme notification dans l’app Divera, ne réveille personne
comme une convocation et ne sollicite aucun pager.

- **Où :** bouton **« Message Divera »** à côté de « Envoyer par WhatsApp » dans
  la liste de contrôle (sur les deux lignes de message). Il n’apparaît que si un
  fournisseur d’alarmement est configuré **et** que l’alarmement est activé.
- **Destinataires :** **rien** n’est présélectionné. Dans la fenêtre de
  confirmation, cocher les **groupes Divera** visés. « Tout le site » est aussi possible ;
  un avertissement apparaît alors (« Va à tous les pompiers … ») – un message destiné
  au piquet ne doit pas atteindre tout le corps par inadvertance.
- **Texte :** vient du modèle sous Réglages → Alarmement sortant → « Messages
  WhatsApp » et reste modifiable dans la fenêtre avant l’envoi.
- N’est **pas** réellement envoyé en mode exercice ni en mode démo.
- **Divera FREE :** un seul message toutes les cinq minutes.

### Arrivée du personnel

Scanner le code QR → marquer la personne comme présente. Celui qui n’a pas de téléphone
ou ne peut pas scanner est annoncé depuis le PC dans l’**appel** – voir ci-dessous.

**L’affiche fixe dans le local.** Un administrateur la crée sous **Réglages › Personnel ›
Affiche d’arrivée** et l’imprime en A4. Son code QR ouvre toujours la page d’arrivée de
l’événement réel en cours : saisir son nom, « Enregistrer mon arrivée », c’est fait – le
téléphone retient le nom. Si deux événements sont ouverts, la personne choisit. Si aucun ne
l’est, la page le dit. Les invités et les noms en double s’annoncent au PC. Le code n’expire
jamais, une photo fonctionne aussi ; « Remplacer » le rend aussitôt invalide.

**En route (Divera).** Si Divera est raccordé, l’appel et le haut de la liste de la barre latérale
du personnel montrent qui a répondu à l’alarme Divera : une ligne de chiffres
(« 4 viennent · 2 ne viennent pas »), puis toutes les personnes qui viennent et ne sont
pas encore présentes, avec leur grade et un clic (« présent ») pour les annoncer.
« Ne vient pas » figure en retrait dans un groupe à part, marqué ✕ – l’annonce reste
possible, au cas où quelqu’un se serait trompé de bouton. Seulement oui ou non : ni
heure de réponse, ni estimation d’arrivée. **Une réponse Divera n’annonce personne
d’elle-même.** Seules les alarmes des 6 dernières heures comptent ; qui est déjà présent
(ou déjà reparti) n’apparaît pas dans la liste, et les réponses de membres Divera sans
personne liée sont seulement comptées. Visible pour les éditeurs et les admins, pas pour
les observateurs. Sans Divera ou sans alarme Divera récente, rien de tout cela n’apparaît.

### Heures prévues : « arrive à » et « part à »

Qui arrive plus tard ou doit partir plus tôt le dit en général à l’avance. Dans l’appel, cela
se note ainsi : l’**horloge** au bout de la ligne ouvre les heures de la personne, tout en bas
se trouve **« Prévu »**. Pour une personne présente, le champ s’appelle **« Part à »**, pour
une personne pas encore là, **« Arrive à »**. Un appui ouvre la roue des heures ; « OK »
reprend l’heure, « pas d’heure » l’enlève.

Ce que **« Part à »** produit est écrit au même endroit : « Les listes de sélection
affichent « jusqu’à … ». 15 minutes avant, une annonce arrive dans la cloche. »
**« Arrive à »** figure comme « dès 20:00 » chez la personne et n’envoie rien dans la cloche.

- **Dans l’appel**, l’heure figure dans la ligne : « 18:47 – 22:00 » veut dire présent depuis
  18:47, part à 22:00 ; « dès 20:00 » figure chez une personne qui doit encore arriver. Dans
  la dernière heure avant « Part à », l’heure passe au jaune et décompte
  (« 18:47 – 22:00 · dans 29' »), ensuite on lit « 22:00 · échu ».
- **À l’attribution**, les listes de sélection de l’équipe, du conducteur et de la
  reconnaissance affichent « jusqu’à 22:00 » chez la personne. Si l’on choisit quelqu’un qui
  part dans l’heure, on lit en dessous « Part à 22:00 – dans 29'. L’attribution reste
  possible. » C’est un conseil, pas un blocage.
- **La cloche** affiche dès 15 minutes avant l’heure « Part à 22:00 » avec le nom – seulement
  pour les personnes annoncées présentes. La ligne se ferme d’elle-même quand la personne a
  été annoncée partante ou que l’heure a été modifiée. Elle fait partie des « Avertissements
  de ressources » (Réglages → Exploitation → Notifications) : s’ils sont désactivés, elle
  n’arrive pas.

L’heure est un plan, pas une inscription dans la présence : elle n’annonce personne, ni
présent ni partant. Les mêmes heures se règlent aussi dans la fenêtre d’une personne de la
liste du personnel, en bas, sous « dès » et « jusqu’à ». Le personnel les indique aussi
lui-même : qui est présent sur le lien d’arrivée, par « jusqu’à » à côté de son nom ; qui
n’est pas encore annoncé sur `/feld`, par « J’arrive à … ». Une fois l’heure réglée, le
bouton la porte – dans la fenêtre de la personne « arrive 20:00 » et « part 22:00 », sur le
lien d’arrivée « part 22:00 », sur `/feld` « J’arrive à 20:00 » –, et un toucher la modifie.

### Tout saisir depuis le PC (quand les téléphones lâchent)

Chaque lien sans connexion – arrivée, reconnaissance, terrain, alarme – est un **canal
d’entrée, pas l’endroit où les données habitent**. Par ce lien, le groupe saisit les
données directement dehors. Si ce n’est pas possible en route, le PC saisit les mêmes
données au tableau – après une annonce par radio, téléphone ou WhatsApp. Ce n’est pas du confort, c’est le
cas normal : pas de réseau à la cave, batterie vide, gants, ou un effectif qui à 02h00
n’ouvre aucune application – alors le groupe dicte par radio, et le PC est le seul
appareil de saisie qu’il reste au système.

**Appel (présence).** L’appel est une page à part. Il s’ouvre par la barre du bas →
*Liens & QR* → ligne **Présence** → « Ouvrir l’appel », au bas de la barre du personnel,
depuis la liste de contrôle de l’événement et, sur le téléphone, en haut de la feuille
« Personnel ». La navigation ramène au tableau.

- Une ligne par personne, par ordre alphabétique et **stable** – la liste ne se
  réordonne pas quand on coche. Un clic sur la ligne fait avancer :
  *absent → présent → parti* → de nouveau *présent* (une nouvelle présence).
- **Chaque clic compte tout de suite.** La ligne change avant la réponse du serveur ;
  chaque changement part tout de suite, comme une seule demande. Jusqu’à la réponse, la
  ligne indique « enregistrement … », et cette personne n’accepte pas de deuxième
  changement. Sans réponse, le changement n’est **pas enregistré** : la ligne montre de
  nouveau l’état du serveur et « non enregistré ». Rien n’est renvoyé tout seul – refais
  le changement. Si le serveur refuse un changement, la ligne revient en arrière et un
  message le dit.
- **À deux sur le même appel.** Si quelqu’un d’autre a modifié la même personne
  entre-temps (un deuxième appareil, le lien de check-in), ton changement n’est pas
  enregistré : la ligne montre l’état de l’autre, et un message nomme la personne. Rien
  n’est écrasé en silence.
- **Dès le début de l’événement.** Qui est coché dans l’appel sans avoir encore été
  présent à cet événement compte comme présent dès le début de l’événement – l’appel se
  fait en général après coup. Qui a déjà été là et revient compte dès maintenant. Qui
  s’annonce lui-même (lien, QR, affiche, `/feld`), arrive par une affectation ou est
  saisi comme nouvelle personne garde l’heure réelle.
- **Annuler :** ↶ au-dessus de la liste annule la dernière étape, ↷ la rétablit juste
  après, aussi avec ⌘Z / Ctrl+Z. Seul ce que l’étape a changé est remis, aussi une heure
  prévue. Si quelqu’un d’autre a modifié l’une des personnes entre-temps, son état reste ;
  le message dit combien ont été remises et qui ne l’a pas été. Les étapes valent tant que
  tu restes dans l’appel.
- Après un clic sur un résultat de recherche, la recherche est de nouveau vide et prête
  pour le nom suivant. « Présents seulement » masque tous les autres.
- « Parti » veut dire : était là et s’est annoncé partant. Celui qui est rentré à
  20h40 n’est pas la même chose que quelqu’un qui n’est jamais venu. Le rapport
  d’événement ne liste que ceux qui étaient là – avec début et fin.
- **Corriger les heures :** l’horloge au bout de la ligne ouvre toutes les présences de
  la personne, chacune avec « De » et « À ». Un appui sur une heure ouvre la roue des
  heures : tourner ou taper l’heure (« 2339 » devient 23:39), puis « OK » – il n’y a pas
  de bouton d’enregistrement. « Maintenant » met l’heure actuelle, « dès le début » le
  début de l’événement. Les heures du rapport d’événement suivent.
- **Une heure pour plusieurs :** « Plusieurs », à côté de « Présents seulement », donne
  une case à chaque ligne ; un clic sur la ligne sélectionne la personne et n’annonce
  personne présent ou parti. Au-dessus de la liste, « Tous les présents » ou « Dès le
  début 18:04 » (tous ceux qui sont présents depuis le début de l’événement)
  sélectionnent d’un coup, « Aucun » vide la sélection. La sélection reste pendant la
  recherche et avec « Présents seulement ». En bas, « Définir « De » » ou « Définir
  « À » » met une heure pour toutes les personnes sélectionnées, chaque fois dans la
  dernière présence ; « À » annonce les présents partis à cette heure, une attribution
  est conservée. Avant « OK », on lit combien de personnes reçoivent l’heure et qui est
  laissé de côté – qui n’est pas annoncé présent ou chez qui l’heure chevauche une
  présence antérieure. Le tout est une seule étape : ↶ l’annule pour tous.
- **« À » se règle aussi tant que la personne est là :** dès cette heure, elle est
  « partie ». Un « À » ouvert se lit « encore là » ; une fois l’événement terminé, on y
  lit la fin de l’événement. « encore là » dans la roue rouvre la dernière présence.
- **Après la fin de l’événement, aucune heure ne compte.** La roue n’accepte pas une
  heure plus tardive, et qui était encore là à la fin de l’événement figure dans le
  rapport d’événement jusqu’à la fin de l’événement – dans la liste et dans les heures.
- La corbeille supprime une présence, « De retour » en commence une nouvelle.
- En-tête : `{présents} présents · {partis} partis · {total} effectif`.
- **« Annoncer tous partants »** (à l’ordinateur) met, à la fin de l’événement, tous les
  présents sur « parti ». Les affectations subsistent, les autres événements ne sont pas
  touchés. Un ↶ ramène tout le monde – sauf ceux qui ont été modifiés entre-temps ; un
  message les nomme.
- Celui qui est encore affecté à une intervention reçoit une question à l’annonce de
  départ – ensuite il est annoncé partant, l’affectation reste. Le tableau est
  l’endroit qui peut la dissoudre ; une interdiction stricte obligerait à changer de
  vue pour annoncer un départ.
- Celui qui est enregistré comme *indisponible* apparaît grisé avec « indisponible » et ne se clique pas.
- **« Ajouter une nouvelle personne »** dans l’appel crée la personne **et l’annonce directement**.
  Elle appartient **à cet événement seulement** (invitée) : elle n’apparaît ni dans
  *Réglages → Personnel* ni dans d’autres événements. De même pour « Ajouter une
  nouvelle personne » sur le lien d’arrivée et « Ajouter une personne » dans la fenêtre du conducteur. Qui fait partie de
  l’effectif se saisit dans les réglages.

> **L’entraide et la protection civile ne peuvent pas s’annoncer elles-mêmes.** L’arrivée
> ne montre que l’effectif propre, et la visibilité vient des affectations. La marche à
> suivre prévue est : les saisir dans l’appel (ou dans la barre latérale) via **« Ajouter
> une nouvelle personne »**, puis les affecter à l’intervention. Ce n’est ni un défaut ni une
> fonction manquante – c’est le chemin de travail.

**Rapport de reconnaissance par radio.** Dans le détail de l’intervention, onglet
*Reconnaissance*, le rapport de l’intervention est un formulaire toujours ouvert – même
pour une intervention où personne n’est jamais allé dehors. C’est le même formulaire que
sur le lien de reconnaissance : le groupe et le PC éditent le même rapport. Un rapport
déjà remis par le groupe se complète directement ; il n’y a jamais de second rapport.
Le chemin de saisie et l’expéditeur restent traçables : dans la chronologie de
l’intervention et sur les impressions, avec « (Feld) » ou « (Funkmeldung) ». Les photos arrivées par WhatsApp ou autre se joignent sous « Photos », même après coup.
Il n’y a pas de bouton d’enregistrement : chaque réponse est enregistrée aussitôt, et
« Synchronisé – hh:mm » s’affiche brièvement en haut à droite du bloc. Un
nouveau rapport reste un brouillon jusqu’à ce que **« Intervention pertinente ? »** ait
une réponse (oui ou non) – il est alors transmis comme un rapport de l’équipe : cloche,
reconnaissance faite, et si l’intervention est dans « Reconnaissance », elle passe à
« Reconnaissance terminée ». Un changement
de statut ne transmet rien.

**« Reconnaissance sur place » par radio.** Si la reconnaissance annonce par radio qu’elle
est sur place, tu règles « Reconnaissance sur place » dans le détail de l’intervention : en haut de
l’onglet *Reconnaissance*, ou dans la vue d’ensemble sous *Annonces radio*, où figure aussi
« Récupération nécessaire ». « Arrivé » et « Intervention terminée » ne sont pas des
commutateurs : ils arrivent comme annonces du terrain, et le statut se règle par les
colonnes. Dans l’onglet *Reconnaissance*, l’heure est librement modifiable (une annonce notée cinq
minutes plus tard appartient cinq minutes plus tôt). Désactiver « Reconnaissance sur
place » l’efface (un message radio mal compris se corrige, il ne se complète pas).

**« Par téléphone ».** Dans la fenêtre *Nouvelle intervention*, dans la ligne
**Caractéristiques** tout en bas (après contact/annonceur et téléphone) – et corrigeable après coup
dans le détail, dans la même ligne, parce que l’ordre réaliste
est « d’abord taper, puis se rendre compte que c’était un appel ». L’intervention reçoit
le même [badge téléphone](#badge-téléphone-guichet) qu’une annonce arrivée par le
lien d’alarme. « Par téléphone » est une affirmation, pas une preuve : cela signifie
seulement qu’une personne aux commandes l’a saisi ainsi. Pour la statistique, ce n’est
pas un justificatif de provenance.

**Comment on voit par quel chemin c’est passé.** Les documents imprimés et exportés
(feuille de situation, PDF du rapport d’événement, export des interventions, instantané
thermique du tableau ; tous imprimés en allemand) écrivent **« (Feld) »** à côté d’une
saisie faite depuis le terrain et **« (Funkmeldung) »** à côté d’une saisie faite au PC. Un rapport remis par
le groupe puis complété par le PC affiche les deux lignes. Dans le cas normal – quelqu’un
s’annonce lui-même – rien n’est écrit, délibérément.

**Limites qu’il faut connaître :**

- Le lien d’arrivée est **anonyme** : quiconque a le code QR peut annoncer n’importe
  quelle personne, et cette saisie ne porte aucun nom. Seule une saisie au tableau est
  attribuée à une personne.
- Un lien est arrivé chez les mauvaises personnes : barre du bas → *Liens & QR* → la
  **flèche circulaire** de la ligne (Arrivée, Saisir une alarme, Écran mural) → « Recréer ».
  Le nouveau lien et son code QR sont tout de suite dans la ligne ; l’ancien n’est plus valable.
  L’accès Terrain se remplace par « Nouveau » à côté du code terrain.
- Le tableau connaît **trois** états, l’arrivée sur le téléphone **deux** : « Présent »
  et « Absent ». Un toucher sur une personne présente l’y annonce partante ; elle apparaît
  ensuite comme « Absent », pas comme « parti », et revient d’un seul geste. Seul le tableau distingue « parti » de
  « jamais venu ».
- « Reconnaissance sur place » est une annonce radio : en haut de l’onglet
  *Reconnaissance*, sous *Annonces radio* et dans le menu contextuel de la carte, on
  règle toujours la même information.

### Demandes du terrain

Ce qu’une équipe envoie sur `/feld` – une puce, une phrase tapée, une récupération – est une
tâche, pas seulement une notification : **ouvert → en cours** (facultatif) **→ réglé**,
avec qui et quand. « Matériel nécessaire » et « Renfort nécessaire » arrivent structurés
(engin tiré de l’inventaire, nombre, note), donc « Matériel : Tauchpumpe Gr. ×2 » au lieu
d’une phrase.

- **Où :** comme ligne courte sur la carte d’intervention, dans le détail de
  l’intervention sous l’onglet **Terrain** et tout en haut sous « Annonces » (`B`, la
  cloche), dans **« Du terrain – ouvert »**.
- **En cours · Réglé · Rouvrir.** L’équipe voit l’état sur son téléphone (« PC : en
  cours », « réglé · 14:32 · nom »). **Réglé** note l’heure et le nom de la personne qui
  traite, retire la demande de la carte et de la barre latérale et ferme son annonce
  dans la cloche. Dans l’onglet **Terrain**, elle reste en retrait, avec « Rouvrir ».
- **Fermer une annonce dans la cloche ne règle rien :** la demande est alors « vue » (l’équipe lit
  « Vu par le PC ») et reste ouverte. **Vu**, directement sur la demande, fait la même
  chose. « Tout fermer » laisse les demandes en place ; la cloche compte celles qui sont
  ouvertes.
- **Attribuer du matériel / Attribuer de l’effectif** ouvre la fenêtre d’attribution
  habituelle pour cette intervention et passe la demande à « en cours ». Pour le
  matériel, la recherche est déjà limitée à l’engin demandé ; rien n’est encore
  sélectionné.
- **Récupération :** *Réglé* ici et « Récupération organisée » sur le bandeau de récupération
  sont la même action.
- Si deux opérateurs touchent la même demande en même temps, le second reçoit « modifiée
  entre-temps » au lieu d’écraser le premier. Quand l’intervention est clôturée, ses
  messages ouverts se ferment ; matériel, renfort et récupération restent ouverts jusqu’à ce
  que quelqu’un les règle.

### Plusieurs interventions à la fois

- Chercher la bonne carte avec `S` ou `/` plutôt que de la chercher des yeux
- Les priorités aident à garder la vue d’ensemble (rouge = urgent)
- Les badges d’ancienneté montrent quelles interventions sont ouvertes depuis longtemps
- Quand plusieurs dépassent le délai en même temps, il n’y a qu’une seule annonce (« 8 interventions attendent depuis longtemps ») ; « Afficher » ouvre la liste
- Utiliser le panneau latéral pour les détails (sur les écrans larges), la carte est sur `G M`
- Dans la fenêtre de détail ouverte, `←`/`→` passent d’un onglet à l’autre

### Restaurer une intervention supprimée

Supprimer ne demande pas de confirmation : `Delete` sur la carte sélectionnée ou la corbeille
dans le détail de l’intervention retire l’intervention du tableau tout de suite et libère ce
qui lui était attribué. Le message en bas à droite (« Intervention supprimée ») dit combien de
personnes et quels véhicules ont été libérés, et rétablit l’intervention avec **« Annuler »**.

Une fois le message parti, on passe par le **journal** (`J`) : sous la ligne « Intervention
supprimée » se trouve le bouton **« Restaurer l’intervention »** – aussi après un rechargement
et sur un autre appareil. Le filtre « Statut » raccourcit la recherche. Le bouton est visible
pour les éditeurs et les admins.

- L’intervention revient avec ses attributions, dans la colonne où elle se trouvait. Si elle
  était une étape d’une mission, elle se place ensuite à la fin de la mission. Le journal note
  les deux : « Intervention supprimée » et « Intervention restaurée ».
- Si l’une de ses ressources fait obstacle, rien ne revient. Le message « Non restauré » la
  nomme : « … est indisponible. L’attribution actuelle est conservée. » Lever l’obstacle,
  puis appuyer encore une fois sur le bouton :
  - La ressource a depuis été attribuée ailleurs à nouveau (le matériel consommable ne compte
    pas) : retirer cette nouvelle attribution là-bas.
  - La personne est annoncée partante : l’annoncer de nouveau présente dans l’appel.
  - La personne est marquée « Indisponible » : Réglages → Personnel → Modifier, mettre
    « Disponibilité » sur « Disponible ».
  - Le véhicule ou l’appareil est « Pas prêt à l’engagement » : Réglages → Véhicules ou
    Matériel, décocher la case « Pas prêt à l’engagement ».
  - Le véhicule ou l’appareil est archivé : au même endroit, « Afficher les archivés », puis
    « Restaurer ».
- Une intervention **fusionnée** n’a pas ce bouton. Elle revient avec **Séparer** dans la
  chronologie de l’intervention qui reste – quand c’est possible, voir
  [Une nouvelle intervention arrive](#une-nouvelle-intervention-arrive).

---

## Déroulement d’une intervention

Une intervention traverse 7 colonnes : **Reçu** → **Reconnaissance** → **Reconnaissance terminée** → **Engagé / en route** → **En intervention** → **Retour** → **Clôturé**

| Colonne | Description |
|-------|-------------|
| Reçu | Nouvellement annoncée, détails à saisir |
| Reconnaissance | Reconnaissance sur place en cours (facultative) |
| Reconnaissance terminée | Le rapport de reconnaissance est là, la décision reste à prendre |
| Engagé / en route | Ressources attribuées, le groupe est en route |
| En intervention | Phase de travail active |
| Retour | Travail achevé, le groupe rentre |
| Clôturé | Réglé, personnel et véhicules libérés automatiquement. La colonne peut être repliée. |

**Retour ou Clôturé ?**

- **Retour** – Les travaux sur le lieu du sinistre sont achevés. L’effectif et les véhicules sont sur le chemin du retour ou pas encore tous rentrés. Du matériel peut encore rester sur place.
- **Clôturé** – L’intervention est entièrement réglée. L’effectif et les véhicules sont de nouveau disponibles. Pour le matériel, il est établi ce qui est revenu au magasin, a été consommé ou est resté sur place. Le rapport est arrivé, ou son absence a été vérifiée sciemment.

Il n’existe pas d’« archive » pour une intervention isolée – c’est l’**événement** entier qui s’archive (`G E`).

**Déplacer :** faire glisser la carte dans une nouvelle colonne, ou utiliser les touches `>` / `<`.

**Ordre à l’intérieur d’une colonne :** les cartes se trient par glisser-déposer à l’intérieur d’une même colonne – ou sans glisser, par **Monter** / **Descendre** dans le menu contextuel de la carte. L’ordre manuel est conservé et s’affiche à l’identique après un rechargement ou sur d’autres appareils (il ne revient plus à l’ordre initial).

**Sauter des colonnes :** autorisé. Toutes les interventions n’ont pas besoin d’une reconnaissance.

**« Le statut vient d’être modifié » – deux tableaux en même temps :** si quelqu’un d’autre a déplacé la carte juste avant que ton déplacement n’arrive, rien ne change. La carte revient là où le serveur l’a, et un petit dialogue dit qui l’a mise où et quand (« Maintenant » face à « Tu voulais »). Le bouton mis en avant (ou `Esc`) la laisse ainsi. « … quand même » exécute malgré tout ton déplacement et dit d’abord ce qu’il fait – par exemple qu’une intervention clôturée est rouverte et l’effectif libéré réattribué. La chronologie de l’intervention garde les deux étapes ; la tienne porte la marque « était déjà clôturé (à l’instant) ».

**Annonce du terrain « intervention terminée » :** l’indication sur la carte ou dans le détail déplace l’intervention d’un clic vers **Retour** – et s’arrête là. Elle ne lance **pas** la clôture (relevé du matériel, questions en retour) : le groupe est justement en train de rentrer, et c’est exactement cette colonne. La clôture vient après, comme d’habitude. Si le groupe a besoin d’être ramené, il annonce une **récupération** – qui apparaît comme bandeau propre dans le détail de l’intervention, juste à côté de l’annonce du terrain.

---

## Missions (plusieurs étapes)

Lors d’une **situation étendue** (p. ex. dégâts de tempête ou d’inondation avec beaucoup de petites interventions), **un seul groupe** parcourt souvent plusieurs places sinistrées l’une après l’autre. Une **mission** regroupe pour cela plusieurs interventions en **étapes ordonnées** destinées précisément à ce groupe – au lieu d’engager chaque intervention séparément, tu planifies toute la tournée comme un tout.

Ouvrir avec la touche `A` ou via la barre **Missions** en bas de l’écran.

### Créer une mission et ajouter des étapes

1. **Nouvelle mission** dans la barre des missions (choisir un nom et une couleur – la couleur identifie la mission sur le tableau et sur la carte).
2. **Ajouter des étapes (interventions)** – trois chemins :
   - **Sélection d’interventions** (« Ajouter une étape ») : choisir des interventions existantes. La fenêtre s’ouvre sur la **Carte** – un clic sur un marqueur sélectionne l’intervention ; **Liste** les montre à cocher, avec en plus les interventions sans coordonnées, absentes de la carte. Si la mission a déjà une étape avec des coordonnées, la liste porte « Les plus proches d’abord · à vol d’oiseau depuis … » : d’abord les interventions les plus proches de la dernière de ces étapes, chacune avec sa distance (« ≈ 400 m ») ; puis les interventions sans coordonnées ; enfin, cochées, les étapes que la mission a déjà – ces deux groupes sans distance.
   - **Carte** (`/map` → éditeur de mission) : cliquer sur un marqueur d’intervention ou sur un endroit libre.
   - **Glisser-déposer** : faire glisser une carte d’intervention directement sur la mission.

Une intervention qui appartient déjà à une autre mission est **déplacée** lors de l’ajout (une intervention appartient au plus à une mission).

### Missions standard

Les missions qui reviennent à chaque situation n’ont pas à être ressaisies à chaque fois. Sous **Réglages → Missions standard**, tu crées des modèles – nom, couleur, une note fixe et les véhicules/matériels que la mission emporte habituellement. Exemples typiques : « Bois de tempête », « Barrage », « Réserve TLF ».

L’interrupteur de chaque modèle décide de la suite :

- **À chaque situation** – la mission est créée automatiquement à chaque nouvel événement, vide et prête à recevoir des étapes.
- **Sur demande** – le modèle apparaît en haut de la barre des missions sous forme de bouton ; un clic crée la mission.

Deux choix délibérés : un véhicule enregistré est attribué **même s’il est déjà engagé ailleurs** – l’avertissement de conflit sur le tableau existe précisément pour rendre cela visible. Et un modèle ne contient **aucun personnel** : qui fait partie du groupe se décide par situation, selon qui est présent.

Une mission issue d’un modèle est ensuite une mission ordinaire – modifier ou supprimer le modèle plus tard n’a **aucun** effet rétroactif sur les situations en cours.

### Ressources propres à la mission

Le modèle de base : **une mission comprend plusieurs étapes que le même groupe traite l’une après l’autre** – nous ne faisons que guider ce groupe d’étape en étape.

Il en découle :

- Une mission **possède ses ressources elle-même** : véhicule, personnel et matériel sont attribués **à la mission** et valent **pour toutes les étapes en commun** – le groupe les parcourt bien l’une après l’autre. Les étapes individuelles ne portent **aucune ressource propre** ; seule la reconnaissance appartient à l’étape. Le matériel d’une mission compte partout comme **engagé** – dans la barre du matériel, son compteur et sur l’écran de statut –, comme le personnel.
- Une intervention est **entièrement dans la mission ou pas du tout** – il n’y a pas de « à moitié dedans ». Des ressources supplémentaires pour une seule étape (à moitié dans la mission) ne sont **pas** prises en charge. Si une place sinistrée a besoin de son propre groupe avec ses propres ressources, elle reste une intervention autonome ou entre dans sa propre mission.
- Quand la **dernière étape ouverte est clôturée**, les **véhicules et le personnel** de la mission sont libérés automatiquement. Le **matériel reste attribué** jusqu’à ce qu’on le reprenne. Rouvrir l’étape les réattribue.

### Planifier et optimiser la mission

- **Éditeur de mission** (dans la barre des missions) : grande carte avec les étapes numérotées et la ligne de mission, à côté de la liste ordonnée des étapes. Réordonner les étapes par glisser-déposer ou par le **⋮** de l’étape (**Monter**, **Descendre**, **Placer au début** – de même dans la barre des missions). Le **statut d’une étape** est écrit en toutes lettres sur un bouton ; un clic ouvre le choix de tous les statuts et ne change rien de lui-même. Enfin, ajouter de nouvelles étapes par un clic sur la carte.
- **Éditeur de mission** sur `/map` : la même planification sur la grande carte plein écran. Le panneau de droite présente l’ordre sous forme de **frise** : en haut le départ avec sa provenance (« Départ · Caserne » – l’emplacement défini dans les réglages ou, s’il n’y en a pas, « position de secours » ; après une optimisation, le départ réellement utilisé, p. ex. le GPS du véhicule avec l’heure du dernier signal), en dessous les étapes avec **les mêmes numéros que leurs repères sur la carte**, et pour finir « Ajouter une étape ». Les adresses longues passent à la ligne au lieu d’être coupées.
- **Largeur du panneau :** les barres latérales s’élargissent ou se rétrécissent en tirant sur leur bord – celle de l’éditeur de mission aussi. Un double-clic sur le bord rétablit la largeur par défaut ; la largeur est mémorisée par appareil.
- **Optimiser l’ordre** : propose, par heuristique du plus proche voisin et **à vol d’oiseau**, un ordre court à partir d’un point de départ (**caserne**, **GPS du véhicule** ou **première étape**) – le menu indique d’abord, pour chaque point de départ, d’où il vient et de quand il date. La proposition s’applique aussitôt ; **Annuler** dans le message rétablit l’ancien ordre tant que personne n’a modifié la mission entre-temps. Il faut au moins deux étapes avec coordonnées. Une aide à la planification, pas un itinéraire routier.

### Message radio pour une mission

Une mission est **attribuée une fois, pas à nouveau à chaque étape**. L’application reconnaît elle-même le cas de figure – il n’y a pas de bouton supplémentaire, la fenêtre d’engagement reste le déclencheur, seul le texte diffère :

- **La première étape qui passe sur « Engagé » constitue l’attribution de la mission.** Le message nomme la mission entière : effectif, véhicules et matériel d’abord, puis la liste numérotée de toutes les étapes.
- **Chaque étape suivante est une continuation** et n’est annoncée que brièvement : « Mission ‹ Bois de tempête Oberwil ›, suite à l’étape 3 : Mühlemattstrasse 12. » L’effectif n’est pas relu une seconde fois.
- **Si la mission reçoit entre-temps de l’effectif, un véhicule ou du matériel**, le message complet est repris – celui qui vient d’arriver n’a jamais entendu la mission.

**Les étapes faites disparaissent de la liste mais conservent leur numéro.** Une fois l’étape 1 traitée, on dit « 2 étapes : 2. …, 3. … ». Ainsi « étape 3 » désigne la même adresse pendant toute la durée de vie de la mission.

**Les particularités** (dangers issus de la reconnaissance, entraide) figurent regroupées à la fin, chacune avec son adresse – et non éparpillées entre les étapes.

**Répéter le message :** le trafic radio se perd. Dans la barre des missions, chaque mission dispose du bouton **Répéter le message** (dans la mission dépliée, à côté de « Éditeur de mission », ainsi que dans le menu ⋮ et par clic droit). Il affiche à nouveau le dernier message diffusé, mot pour mot – sans devoir rouvrir une fenêtre d’étape et sans le recompter.

### Afficher sur la carte

Le commutateur **« Missions »** dans « Couches » sur `/map` dessine toutes les missions en lignes colorées avec des étapes numérotées. La coloration des marqueurs bascule automatiquement sur **Colorer par : mission**, de sorte que chaque intervention porte la couleur de sa mission (les interventions sans mission = « Aucune mission »).

---

## Attribuer des ressources

**Glisser-déposer :** faire glisser une personne ou du matériel depuis la barre latérale sur une carte d’intervention.

**Véhicules :** sélectionner l’intervention, puis la touche du véhicule (`1-9`). Le chiffre est son « Ordre (raccourci clavier) » sous Réglages → Véhicules ; un véhicule d’ordre 10 ou plus n’a pas de touche.

**Par fenêtre :** cliquer sur le bouton [+] à côté d’une catégorie de ressources, puis choisir la ressource.

Les points montrent si une ressource est libre :

- **Point vert :** disponible et attribuable
- **Anneau vide :** engagé – sur une intervention, une mission, en reconnaissance ou dans une fonction
- **Point gris pâle :** indisponible

L’**orange** signifie priorité moyenne. Le **jaune** n’est pas un état : il veut dire « regarde » – en attente, ouverte trop longtemps, attribuée deux fois.

**Annuler après une libération.** Quand une personne, un véhicule, du matériel, une étape de mission ou une ressource de mission est libéré, « … libéré · Annuler » apparaît. Annuler la réattribue par le chemin normal (avec les mêmes questions) ; si quelqu’un l’a placée ailleurs entre-temps, elle y reste, et le message dit où.

**Sur un écran tactile**, un toucher sur une puce de personne ouvre un petit menu : « Ouvrir les détails », là où cela s’applique « Marquer comme chef d’intervention », et, à l’écart, le « Libérer de l’intervention » rouge. À la souris, rien ne change pour les personnes. Un toucher sur une puce de véhicule ouvre un menu avec « Ouvrir les détails », « Changer de conducteur … », « Le véhicule reste sur place » et « Libérer le véhicule » ; à la souris, par clic droit sur la puce.

### Rôles spéciaux (clic ou clic droit sur une personne)

| Rôle | Signification |
|-------|-----------|
| **Conducteur** | Conduit un véhicule déterminé. Permet un service de navette sans changement constant de conducteur. |
| **Reconnaissance** | Sapeur-pompier qui reconnaît le lieu d’intervention et juge si d’autres forces sont nécessaires – avant que toute l’équipe ne parte. |
| **Caserne** | Feldweibel (responsable du matériel) à la caserne. Coordonne la reprise, le nettoyage et la remise en état du matériel. |

Un nouveau clic droit retire l’attribution.

**Un clic sur une personne dans la liste du personnel** ouvre une liste à cocher : en haut, coché, ce que la personne occupe (interventions, missions, fonctions), en dessous le reste. Cocher = attribuer, décocher = terminer (avec confirmation) ou libérer de l’intervention. Le retrait d’une attribution à une intervention se reprend par « Annuler ». Un clic sur une intervention l’ouvre, « Conducteur › » choisit le véhicule. Cela vaut aussi quand la personne n’est que sur une intervention. En bas, tu vois depuis quand la personne est présente, à côté **« Annoncer partant »**, et en dessous les heures prévues « dès » et « jusqu’à ». Si elle a encore des attributions (fonctions comprises), « Annoncer partant » demande confirmation ; l’attribution reste. Le clic droit sur une personne ouvre les fonctions (conducteur, reconnaissance, caserne …).

**Conducteur : rentre-t-il ou reste-t-il sur place ?** Pour chaque véhicule attribué, un clic sur le badge du conducteur permet de basculer entre **rentre à la caserne** et **reste sur place** après la livraison. Le réglage par défaut est « rentre à la caserne » – dans ces interventions, nos véhicules ne doivent que faire la navette plutôt que de rester immobilisés sur le lieu d’intervention. Le badge est une indication, pas un automatisme : il figure ainsi dans le message radio, sur la fiche d’intervention et dans le message WhatsApp et Divera, et à la fin KP Rück demande confirmation si aucun véhicule ne reste sur place (« Aucun véhicule sur place »). Le véhicule se libère à la main.

### Questions de sécurité – le filet

Pour qu’aucune étape ne soit oubliée dans les moments agités, le système affiche automatiquement une question dans les situations suivantes. Elles sont pensées comme un **filet** : le déroulement normal fonctionne aussi sans elles – mais si tu oublies quelque chose, la question te le signale souvent encore. Le bouton recommandé (le plus sûr) est chaque fois mis en évidence.

| Situation | Question |
|-----------|---------|
| **Attribuer un véhicule sans conducteur** | Le choix du conducteur apparaît directement à l’attribution – aussi pour une mission. Toucher une personne la coche, « Valider » en fait le conducteur ; le conducteur actuel porte « actuel », et le décocher propose « Sans conducteur ». « Annuler » laisse sciemment le véhicule sans conducteur ; la mission affiche alors « Pas de conducteur · Choisir un conducteur », et le texte d’engagement, le texte WhatsApp et l’impression A4 indiquent « sans conducteur ». |
| **Déjà engagé** (double affectation) | Une personne, un véhicule ou un appareil n’existe qu’une fois – lors d’une nouvelle attribution, choisir une carte à la main : **Déplacer maintenant** (`D`, le retirer de l’autre carte ; un véhicule pris d’une seule intervention emmène son conducteur, le reste de l’équipe reste) ou **Planifier ensuite** (`P`, il reste où il est ; la nouvelle carte le montre en pointillés sous « Ensuite », et dès qu’il est libre, « Attribuer » y apparaît). Entrée et Échap ne changent rien. |
| **Vers la colonne Reconnaissance sans personne de reconnaissance** | Si une intervention est déplacée vers « Reconnaissance » sans qu’une personne de reconnaissance soit attribuée, le choix « Attribuer la reconnaissance » s’ouvre aussitôt : choisir une personne et **Attribuer** – la carte reste en « Reconnaissance », la personne reçoit le formulaire. La ligne en pointillés « Déplacer sans personne de reconnaissance » laisse la carte sans attribution ; « Annuler » ou `Échap` la remet en place. |
| **Vers « Reconnaissance terminée » sans rapport** | La carte attend et le formulaire « Rapport de reconnaissance · … » s’ouvre ; chaque champ est enregistré aussitôt. Le rapport est transmis avec la réponse à « Intervention pertinente ? » – c’est seulement ensuite que **Terminer la reconnaissance** déplace la carte en « Reconnaissance terminée ». Tant que la question est ouverte, « Terminer sans rapport » la déplace sans rapport ; ce qui a été saisi reste un brouillon. « Annuler » ou `Échap` laisse la carte où elle était. |
| **Engager sans ressources** | S’il manque du **personnel, des véhicules ou des moyens** lors du passage à « Engagé » (les véhicules ne comptent pas en mode « à pied »), la question « Il manque des ressources » apparaît – s’il n’en manque qu’une sorte, elle s’appelle « Il manque l’effectif », « Il manque un véhicule » ou « Il manque du matériel ». Chaque ligne nomme ce qui est déjà là : l’équipe avec le CI en premier, chaque véhicule avec son conducteur et « reste sur place » ou « rentre à la caserne » à basculer, le matériel par son nom ; « Ajouter » ouvre l’attribution. Après l’attribution, la question revient ; s’il ne manque plus rien, elle s’appelle « Tout est prêt », et **Engager** mène à la fenêtre radio/alarme. Sans véhicule, la ligne propose **Attribuer** et **À pied** : « À pied » marque l’intervention « à pied », ce qui compte comme réponse. S’il ne manque plus que du matériel, **Engager** continue sans question. S’il manque de l’effectif ou un véhicule, le premier clic sur **Engager** demande confirmation : la ligne passe au jaune (« Aucun effectif – vraiment partir ainsi ? » ou « Aucun véhicule – vraiment partir ainsi ? »), et le bouton dit ce qu’il va faire – « Engager sans effectif », « Engager sans véhicule » ou « Engager sans effectif ni véhicule ». Seul le deuxième clic (ou `Entrée`) engage sous-doté. **Retour** ou `Échap` annule la question. |
| **Ajouter une intervention clôturée comme étape** | Si une intervention déjà clôturée est rattachée à une mission – par la sélection d’étapes, « Répartir sur une mission » ou glisser-déposer –, le système demande confirmation. C’est **autorisé** (reprise, deuxième visite à la même adresse), mais cela ne doit pas passer inaperçu. |
| **Clôturer avec du matériel attribué** | Si une intervention est clôturée alors que du matériel est encore attribué, le système demande « Matériel sur place ou à la caserne ? » : pour chaque pièce, **Caserne** (libérer) ou **Sur place** (la laisser attribuée, parce qu’elle y reste). « Confirmer » n’est possible que quand chaque pièce a une réponse. |

Le personnel et les véhicules sont libérés automatiquement à la clôture ; seul le matériel fait l’objet d’une question, parce qu’il peut sciemment rester sur place.

---

## Raccourcis clavier

Appuie sur `Cmd/Ctrl+K` pour la palette de commandes – elle liste toutes les commandes
avec leur raccourci et est également accessible depuis le menu utilisateur
(« Commandes et raccourcis »). Les raccourcis sont inactifs tant qu’un champ de
saisie a le focus.

Ce qu’une carte propose au clic droit s’y trouve aussi, sous **Intervention sélectionnée** :
attribuer la reconnaissance, de l’effectif, un véhicule et du matériel, transférer les ressources,
répartir sur une mission, basculer « entraide » et « en attente », clôturer l’intervention, imprimer
la fiche d’intervention. S’y ajoutent les vues **Alarmes entrantes**, **Appel** et **Checklist** –
rien de tout cela ne demande la souris.

### Attribuer en tapant
Sur le tableau, la palette comprend aussi les interventions, les personnes, les véhicules et le
matériel – avec des espaces seulement, sans caractère spécial. En tête vient l’intervention :
son numéro (en petit devant l’adresse sur la carte) ou son adresse (`bachweg 3`, ou seulement le
début `bachw`) ou son type ; le reste suit dans n’importe quel ordre :

| Saisie | Ce que fait ↵ |
|--------|---------------|
| `14 tlf meier` | attribuer le TLF et Meier à l’intervention 14 |
| `bachweg 3 tlf meier` | idem, l’intervention nommée par son adresse |
| `14 intervention`, `14 engagé` | passer l’intervention 14 à « En intervention » ou « Engagé / en route » |
| `14 haute` | priorité haute |
| `14` | ouvrir l’intervention 14 |
| `meier`, `tlf` | montrer où se trouve Meier ou le TLF |

Les noms se tapent par prénom, nom ou les deux, un début suffit (`must` pour Muster), les
accents et trémas ne comptent pas (`muller`, `mueller`), une faute de frappe est reconnue – mais
un nom trouvé ainsi n’est attribué qu’après un clic sur « tu voulais dire ? ». Les mots de statut
sont compris en allemand et en français. La ligne sous la saisie montre exactement ce que fera
↵ ; les mots inconnus sont grisés et ignorés. Si un mot correspond à plusieurs (deux Meier, ou
« Hoch » comme nom et comme priorité, deux interventions au Bachweg), ils sont proposés en
dessous – rien n’est deviné. L’adresse s’arrête là où commence un véhicule, une personne ou un
mot de statut ; un numéro de maison seul n’est jamais une adresse (`14` reste l’intervention 14). Sans
numéro en tête, ↵ reste aux commandes habituelles (« nouvelle » reste « Nouvelle intervention »). Les mêmes questions
qu’en glissant s’appliquent (double attribution, conducteur), et le message qui suit propose
**Annuler**.

**`⇥` complète** le mot commencé : `14 kell` devient `14 Keller Marco`, `grenz` devient `Grenzweg 1`. S’il y a plusieurs candidats, `⇥` à nouveau prend le suivant (indiqué à droite de la ligne), `⇧⇥` le précédent.

Les raccourcis globaux (`G …` et `?`) valent sur chaque page de l’interface – tableau,
carte, événements, réglages, aide, exercice. Ils se
taisent tant qu’un dialogue ou un menu est ouvert ; sur les affichages muraux (`/display`)
et les formulaires mobiles (terrain, reko, check-in), ils n’existent volontairement pas.

### Global
| Raccourci | Action |
|----------|--------|
| `Cmd/Ctrl+K` ou `?` | Ouvrir/fermer la palette de commandes |
| `G B` ou `G K` | Tableau (Board) |
| `G M` | Vue carte |
| `G E` | Événements |
| `G S` | Réglages |
| `G H` | Aide |
| `Esc` | Annuler / quitter le champ de saisie / fermer la fenêtre |

### Tableau kanban – actions
| Raccourci | Action |
|----------|--------|
| `N` | Nouvelle intervention |
| `Ctrl ↵` | Dans la fenêtre « Nouvelle intervention » : créer et saisir tout de suite la suivante |
| `A` | Ouvrir/fermer les missions |
| `S` / `/` | Mettre le focus sur la recherche |
| `D` | Ouvrir/fermer Impression et export |
| `T` | Ouvrir/fermer Liens & QR |
| `O` | Ouvrir/fermer les rapports |
| `R` / `F5` | Actualiser |
| `F` | État des véhicules |
| `J` | Ouvrir/fermer le journal |
| `E` | Écrire une note sur la carte sélectionnée ; sans sélection : nouvelle entrée du journal |
| `1`–`8`, puis `Entrée` / `Tab` | Dans la liste des notes : proposer le texte fixe, puis l’enregistrer / le mettre dans la ligne et le compléter |
| `⌘Z` / `Ctrl Z` | « Annuler » de la notification la plus récente encore affichée (partout, sauf en tapant dans un champ) |
| `Z` | Ouvrir/fermer les indicateurs (situation, temps de réaction) |

### Tableau kanban – intervention (carte sélectionnée)
La carte sélectionnée est la dernière cliquée – ou celle que tu as atteinte avec les flèches. Ce
qui modifie quelque chose agit uniquement sur la carte sélectionnée, jamais sur celle sous la souris.

| Raccourci | Action |
|----------|--------|
| `←` `↑` `↓` `→` | Déplacer la sélection vers la carte voisine (les colonnes repliées et vides sont sautées) |
| `Entrée` / `Espace` | Ouvrir les détails (la carte sous la souris, sinon la sélectionnée) |
| `1-9` | Attribuer/retirer un véhicule (touche = ordre du véhicule) |
| `Shift+1-3` | Priorité : basse / moyenne / haute |
| `0` | Basculer « à pied » |
| `>` / `.` | Statut suivant |
| `<` / `,` | Statut précédent |
| `Delete` / `Backspace` | Supprimer – tout de suite, « Annuler » dans le toast rétablit l’intervention, plus tard « Restaurer l’intervention » dans le journal |

### Tableau kanban – vue
| Raccourci | Action |
|----------|--------|
| `Q` / `[` | Barre latérale du personnel afficher/masquer |
| `W` / `]` | Barre latérale du matériel afficher/masquer |
| `I` / `\` | Panneau latéral afficher/masquer |
| `K` | Ouvrir l’intervention sélectionnée sur la page carte |
| `B` | Annonces |
| `P` | Rechercher du personnel |
| `M` | Rechercher du matériel |

### Choisir (attribuer effectif, véhicules, matériel, conducteur, reconnaissance)
| Raccourci | Action |
|----------|--------|
| `↓` | De la recherche à la liste |
| `↑` `↓` `←` `→` | Vers la tuile suivante (`↑` sur la première : retour à la recherche) |
| `Espace` | Cocher ou décocher la tuile (dans la recherche : une espace) |
| `Entrée` | Terminer le choix – le bouton principal en bas à droite (« Valider », « Appliquer … modifications », « Terminé », « Fermer », « Sans conducteur » …), aussi depuis la recherche |
| `1-9` | Dans la fenêtre d’attribution : cocher ou décocher la n-ième tuile de la liste, comme un clic (« À pied », les en-têtes de module et les tuiles bloquées comptent) – un véhicule s’applique tout de suite (s’il est engagé ailleurs, la fenêtre demande d’abord), l’équipage et le matériel seulement avec « Appliquer … modifications » |

### Vue carte (carte de situation)
| Raccourci | Action |
|----------|--------|
| `L` | Étiquettes (légendes des marqueurs) afficher/masquer |
| `I` | Lignes d’attribution afficher/masquer |
| `1-9` | Zoomer sur le véhicule correspondant |
| `Entrée` / `Espace` | Ouvrir les détails de l’intervention sélectionnée |
| `Z` | Réinitialiser le zoom / annuler la sélection |
| `R` / `F5` | Actualiser |
| `S` / `/` | Mettre le focus sur la recherche |
| Double clic | Sur une carte de la liste → ouvrir les détails |

---

## Mode exercice et démo

Les événements peuvent être marqués **exercice** (badge « Exercice »). Interventions, annonces et rapports d’un exercice restent dans l’exercice, et « Un véhicule tombe en panne » ne change pas la disponibilité du véhicule réel. **La position des véhicules est partagée :** tant qu’une course simulée roule (30 minutes au plus), la carte et l’automatisation GPS montrent pour ce véhicule la position simulée au lieu de son vrai traceur – aussi dans un événement réel. Une alarme réelle qui arrive au tableau arrête toutes les courses simulées.

### Commande d’exercice

Si l’événement sélectionné est un exercice, le bouton **« Commande d’exercice »** apparaît **dans la barre du bas du tableau** (à côté de « Imprimer ») ; sur le téléphone, elle se trouve sous « Plus ». Il ouvre la page `/training`. Qui dirige l’exercice y joue **le terrain** – le téléphone en main ou au pupitre –, et le PC travaille au tableau comme en cas réel.

**Pilote automatique du terrain.** Le commutateur du haut. Activé, il annonce de lui-même ce que les groupes annoncent d’ordinaire : « Reconnaissance sur place », le rapport de reconnaissance, la course vers l’intervention, « Intervention terminée », le retour à la caserne et, après la clôture, le rapport. Chaque véhicule fait sa propre course vers l’intervention, y compris le remplacement et le renfort ajoutés plus tard. Là où aucune course n’est simulée (intervention sans coordonnées, démo), le terrain annonce seulement « Arrivé » ; c’est le PC qui passe l’intervention « En intervention », comme après l’arrivée par GPS. Pour environ une intervention clôturée sur cinq, le rapport ne vient pas – la ligne porte « Le rapport ne viendra pas » : le réclamer fait partie de l’exercice. Le retour n’existe qu’avec les coordonnées de la caserne saisies ; si elles manquent, on lit sous « Préparer » : « Les coordonnées de la caserne manquent – à saisir dans Réglages → GPS. » Convoquer la reconnaissance, engager et clôturer restent l’affaire du PC : quand la prochaine étape lui revient, le pilote automatique attend. Il tourne sur le serveur et continue donc quand le téléphone de la direction d’exercice est verrouillé.

**Automatisme.** Le deuxième commutateur : « Génère continuellement de nouvelles interventions. » L’intervalle et le nombre maximal se règlent sous « Préparer » ; le maximum atteint, l’automatisme s’arrête et le dit. Les 30 premières minutes après l’activation sont la **phase chaude**, à cadence double (valeurs par défaut) ; avec « Tempête », cela fait une cadence quadruple – avec un intervalle de 5 minutes, une alarme toutes les 75 secondes. Si personne n’est encore arrivé ou si les arrivées échelonnées sont encore en cours, une remarque s’affiche près du commutateur : d’abord « Enregistrer l’arrivée du personnel ». Sur un ordinateur installé comme miroir de KP Rück en ligne, et dans la démo, le pilote automatique du terrain et l’automatisme ne tournent pas d’eux-mêmes.

**Rythme de l’exercice.** Les trois boutons en dessous : **Calme** divise le rythme par deux, **Tempête** le double, **Normal** est entre les deux. Il vaut pour l’attente avant chaque étape du terrain, la cadence de l’automatisme et la vitesse des courses simulées.

**Pause.** Dès la première activation du pilote automatique ou de l’automatisme, le temps d’exercice compte tout en haut (« Exercice en cours · 12:40 »), avec **« Pause »** à côté. En pause, le pilote automatique, l’automatisme, les courses et les arrivées échelonnées attendent, et aucune attente ne s’écoule ; **« Reprendre »** relance.

**« Ensuite ».** La carte nomme la prochaine étape : où, quoi et quand (« Ensuite · dans 0:40 », puis « à échéance »). « Puis » liste les étapes suivantes, « Avant » ce qui s’est déjà passé – avec « Toi : » devant tout ce qui a été déclenché à la main.

| Bouton | Effet |
|-------|---------|
| **Maintenant** | Déclenche l’étape tout de suite, sans l’attente – aussi quand le pilote automatique est éteint. On joue ainsi un exercice étape par étape, à la main. Si la carte affiche « Automatisme : nouvelle alarme », « Maintenant » déclenche tout de suite une alarme, comme « Normale » sous « Injecter une perturbation » |
| **Retenir** | « Le pilote automatique laisse cette intervention tranquille jusqu’à ce que tu la relâches. » L’intervention porte « retenue » et ne figure plus sous « Ensuite » ni sous « Puis ». Ses étapes se déclenchent toujours avec « Maintenant », et c’est là aussi qu’on la relâche : sous « Toutes les interventions », toucher sa ligne. Si la suite est une alarme de l’automatisme, le bouton s’appelle « Automatisme arrêté » et l’éteint |
| **⋯** | Ouvre toutes les actions pour cette intervention – les mêmes que sous « Toutes les interventions » |

**Joueur.** Si une personne de l’équipe d’une intervention est connectée avec son téléphone sur `/feld` dans cet exercice, l’intervention porte « Joueur » : ce groupe annonce lui-même, et le pilote automatique laisse l’intervention tranquille. Elle ne figure donc pas sous « Ensuite » ; « Maintenant » dans ses actions reste possible.

**« Toutes les interventions ».** Chaque intervention ouverte et chaque intervention clôturée dont le rapport manque encore, avec son statut et – s’il y en a une – la prochaine étape du terrain. Un toucher sur la ligne ouvre ses actions : le commutateur « Retenir », sous « Le terrain annonce » les étapes avec « Maintenant » (quand c’est au PC d’agir, on y lit – ainsi que dans la ligne – ce qu’il doit faire et depuis quand, p. ex. « PC : engager · attend depuis 6:20 », « PC : clôturer » après une reconnaissance sans suite ou « PC : engager un remplacement »), sous « Sur le terrain » les perturbations pour cette intervention précise, et les véhicules avec leur course. « Intervention terminée » demande d’abord « Le groupe rentre-t-il par ses propres moyens ? » – « Rentre seul », « Récupération nécessaire » ou « La situation décide ».

**« Injecter une perturbation ».** Le grand bouton du bas (au pupitre, dans la colonne de gauche) ouvre ce que la direction d’exercice présente au PC – d’abord les alarmes, puis les perturbations sur le terrain :

| Alarmes | Effet |
|--------|---------|
| **Normale** | Une alarme au hasard |
| **Critique** | Une alarme au hasard, de priorité haute |
| **Téléphone** | Une annonce comme par le lien d’alarme : l’intervention reçoit le **badge téléphone**, un annonceur inventé (nom + numéro) et une courte note de contexte. Volontairement des situations **non critiques** uniquement (eau, arbre, ascenseur, etc.) – pour un vrai incendie, on appelle la centrale d’alarme officielle, pas le PC |
| **Vague** | 5 alarmes à la fois, presque toujours normales |
| **Ciblée …** | Un scénario déterminé à un lieu déterminé : choisir le scénario, chercher l’adresse ou placer un repère sur la carte, puis « Déclencher » |

| Sur le terrain | Effet |
|----------|---------|
| **La situation s’aggrave** | Annonce de situation du terrain ; la priorité passe à haute |
| **Un véhicule tombe en panne** | Un véhicule attribué tombe en panne dans l’exercice et reste sur la carte là où il était – le PC doit engager un remplacement. Sur la carte d’intervention et dans ses actions, il figure comme « en panne (exercice) », et il ne peut plus être attribué dans cet exercice. La disponibilité du véhicule réel ne change pas |
| **Demander du renfort** | Le groupe demande du personnel ou du matériel ; ce qui part, c’est le PC qui le décide |
| **Récupération nécessaire** | Le groupe est sans véhicule et doit être récupéré. Quand une récupération attend, la tuile dans les actions de l’intervention s’appelle « Récupération organisée » et lève l’avertissement |
| **Annonce du terrain** | Une brève annonce du groupe au PC |
| **Nouvelle place sinistrée …** | Un groupe annonce en texte libre une nouvelle place sinistrée – elle arrive comme une vraie annonce du terrain |
| **Faire arriver les rapports** | Pour tout l’exercice, sans cible : parmi les interventions clôturées sans rapport, 80 % reçoivent le leur, arrondi vers le bas – s’il n’en manque qu’un, aucun n’arrive. Le reste manque toujours ; relancer fait partie de l’exercice |

Une perturbation touche l’intervention choisie comme cible au-dessus de la liste – ou, avec « Cible : au hasard », une intervention ouverte à laquelle elle convient. Si elle ne convient pas à la cible choisie, ou à aucune intervention ouverte, sa ligne est grisée. « Faire arriver les rapports » n’a pas de cible. Chaque alarme et chaque perturbation confirme par un court message (toast) ce qui a été déclenché.

**« Préparer ».** Pour le départ : « Enregistrer l’arrivée du personnel » (un nombre de personnes au hasard, tout de suite ou échelonné sur 5, 10 ou 15 minutes) et, pour l’automatisme, l’intervalle et le nombre maximal. Dès que le pilote automatique ou l’automatisme tourne, le bloc se replie – sauf si tu l’as ouvert ou replié à la main : il reste alors ainsi.

**Un exercice à la fois.** Il y a une commande d’exercice par installation. Qui, dans un deuxième exercice, actionne le pilote automatique du terrain ou le rythme, active l’automatisme, déclenche une étape du terrain avec « Maintenant » ou retient une intervention l’y amène – dans le premier, le pilote automatique ne tourne alors plus. Les alarmes et les perturbations ne l’amènent pas. L’automatisme alimente l’exercice où il a été activé en dernier ; tant qu’il tourne, son commutateur porte dans tout autre exercice « Tourne actuellement pour un autre exercice. L’activer le ramène dans cet exercice. »

**Sur le téléphone**, le bouton « Nouvelle intervention » sous la liste des interventions porte dans un exercice une flèche ▴ à côté (pour les éditeurs et les admins) : « Normale », « Critique » et « Téléphone » y déclenchent tout de suite une alarme, et « Ouvrir la commande d’exercice » mène à cette page.

### Bac à sable de la démo

En mode démo public, chaque connexion éditeur (`demo-editor`) reçoit une **situation d’exercice personnelle** (sa propre « Demo-Lage »), afin que des visiteurs simultanés ne partagent pas le même tableau. La bannière de démo signale un tel bac à sable et affiche le temps restant avant la réinitialisation.

La commande d’exercice y est propre à chaque visiteur, et l’on y joue à la main : les étapes se déclenchent avec « Maintenant », les alarmes par « Injecter une perturbation ». Le pilote automatique du terrain et l’automatisme ne tournent pas d’eux-mêmes dans la démo, et les courses simulées y sont bloquées.

---

## En ligne vs hors ligne

### KP Rück en ligne (par Internet)
- L’arrivée par code QR et la reconnaissance fonctionnent
- Synchronisation automatique de tous les appareils
- Accès mobile depuis partout

### Lien observateur (lecture seule)

Pour les personnes sans compte : barre du bas → « Liens & QR » → **Écran mural** – un lien valable 24 h. Il ouvre la vue d’ensemble `/display`, de là le tableau, la carte, l’état et le piquet, sans possibilité d’édition – la même carte d’intervention qu’au poste de commandement. Actualisation automatique toutes les 5 secondes.

**Le lien montre désormais aussi le résultat de la reconnaissance** : pertinent oui/non, dangers, estimation de l’engagement, rapport bref **et les photos de la place sinistrée**. Auparavant il n’y figurait que le fait *qu’*une reconnaissance avait eu lieu – ce qui rendait le lien peu utile pour la commune ou un corps voisin.

> **Qui détient le lien voit cela.** Délibérément **non** inclus : le champ « Autres remarques » (texte libre dans lequel des riverains sont régulièrement nommés), **qui** a saisi le rapport, et les photos d’un brouillon non encore envoyé. Les photos du rapport de place sinistrée restent elles aussi derrière l’authentification. Le lien vaut pour **un** événement : un lien transmis n’ouvre rien d’un autre. À transmettre en connaissance de cause.

### Lien d’alarme (téléphone / guichet)

Pour les personnes qui doivent **saisir** une alarme, sans connexion et sans connaître le reste du système – p. ex. quelqu’un au téléphone ou au guichet.

**Créer :** barre du bas → « Liens & QR » → **Saisir une alarme** – un lien ou un code QR valable **30 jours** par événement. À générer une fois, puis à afficher au poste téléphonique ou à enregistrer en favori.

**Utiliser :** qui ouvre le lien voit un formulaire épuré, optimisé pour le mobile, et peut saisir autant d’alarmes qu’il veut – aucune connexion nécessaire. Ordre des champs : d’abord le **lieu** (avec recherche d’adresse), puis l’**annonce** (ce qui a été annoncé – l’adresse figure déjà en haut, donc pas de double saisie), la **priorité** sous forme de trois touches de sélection rapide (basse / moyenne / haute), le genre d’intervention, d’autres indications et l’annonceur/appelant.

**Sur le tableau :** les alarmes ainsi saisies atterrissent dans la colonne « Reçu » et portent un **badge « téléphone »** – afin que la conduite de l’intervention voie que l’annonce provient d’une source non vérifiée et puisse la contrôler. L’adresse et le lieu sont transmis directement.

> Le lien ne permet que la **création** d’alarmes (pas de lecture ni de modification) et est protégé par une limite de requêtes stricte. Comme il est valable 30 jours : ne le transmettre qu’à des endroits de confiance.

### KP Rück hors ligne (à la caserne, sans Internet)
- Tableau kanban complet disponible
- Les codes QR ne fonctionnent que sur le réseau local
- Repli en cas de panne d’Internet. Si l’ordinateur est installé comme miroir de KP Rück en ligne, il tient chaque événement prêt ; vous le reprenez là-bas d’un bouton – voir [KP Rück hors ligne : le bandeau au-dessus de la page](#kp-rück-hors-ligne-le-bandeau-au-dessus-de-la-page)
- Si possible via un point d’accès mobile
- Sinon communication uniquement par radio et tout saisir à la main dans un autre onglet (arrivée, reconnaissance)

### État des liaisons (menu utilisateur)

Dans le menu utilisateur (en haut à droite), la section « Liaison » montre l’état de tous les systèmes :

| Système | Signification |
|--------|-----------|
| **Serveur** | Liaison avec KP Rück |
| **Mise à jour en direct** | Les changements des autres apparaissent aussitôt (sinon toutes les quelques secondes) |
| **Imprimante** | État de l’imprimante thermique : désactivée / prête / erreur |

**Hors ligne.** Si KP Rück n’est pas joignable, « Hors ligne · État 01:27 » s’affiche en haut à droite du tableau à la place de l’heure – c’est l’âge de ce que tu vois. Un clic donne les détails.

**Nouvelle version disponible.** Si le serveur fait tourner une version plus récente que la page ouverte, « Nouvelle version disponible · Recharger » apparaît discrètement – recharger quand cela convient. Les écrans muraux se rechargent d’eux-mêmes, une fois par nouvelle version. L’indication de version (« v‹version› · ‹commit› · ‹date› ») figure dans le menu utilisateur sous « Se déconnecter ».

---

## Résilience (KP Rück hors ligne et papier)

Deux replis tiennent l’état du tableau prêt avant qu’on en ait besoin :

- **KP Rück hors ligne** – un ordinateur à la caserne qui reflète KP Rück en ligne en
  continu (l’ordinateur de secours). Si Internet tombe, vous y reprenez l’événement en cours
  et continuez à l’écran. Il n’existe que là où il a été installé (`docs/STANDBY.md`). Ce
  que dit son bandeau et quand appuyer sur quoi :
  [KP Rück hors ligne : le bandeau au-dessus de la page](#kp-rück-hors-ligne-le-bandeau-au-dessus-de-la-page).
- **Papier** – les deux commutateurs ci-dessous. L’impression thermique demande une
  [imprimante thermique](#imprimante-thermique) configurée, le téléchargement de la feuille de
  situation aucune imprimante. Leur papier reste quand plus aucun écran ne tourne.

Les deux commutateurs tiennent l’état actuel du tableau prêt en dehors du système – à deux
endroits, parce que l’un vaut pour toute la station et l’autre seulement pour l’ordinateur
devant lequel tu es : l’impression thermique sous Réglages → Exploitation → **Résilience**,
le téléchargement de la feuille de situation sous Réglages → **Cet appareil**.

| Commutateur | Ce qu’il fait | Portée |
|----------|------------|------------|
| **Imprimer le tableau automatiquement (thermique)** | Envoie à intervalle fixe un instantané du tableau sur l’imprimante thermique – seulement si quelque chose a changé depuis la dernière impression | Toute la station |
| **Téléchargement automatique de la feuille de situation** | Dépose à intervalle fixe une feuille de situation A4 (PDF) dans le dossier de téléchargement ; reste lisible et imprimable sans réseau | Cet appareil uniquement |

**Les deux fonctionnent aussi pendant un exercice.** Un repli papier que personne ne
peut exercer n’en est pas un – c’est pourquoi l’instantané automatique s’imprime tout
autant pour les événements d’exercice. Une fiche d’exercice porte l’en-tête **ÜBUNG** (l’imprimante thermique imprime en
allemand) et ne peut donc pas être confondue avec une vraie.

### KP Rück hors ligne : le bandeau au-dessus de la page

Là où KP Rück hors ligne est installé, un bandeau qui ne se ferme pas se tient au-dessus de
chaque page – toujours sur l’ordinateur de secours, et sur KP Rück en ligne tant que
l’ordinateur de secours conduit l’événement ouvert ou qu’il en reste des conflits ouverts.
Il dit **lequel des deux systèmes conduit cet événement** : c’est là qu’on travaille. Sur
l’autre, on peut le consulter, et sur KP Rück en ligne aussi ajouter du nouveau (voir
ci-dessous). La conduite n’est jamais remise, elle est **reprise** : qui continue le
travail appuie sur le bouton du bandeau (éditeurs et admins ; pas sur le téléphone).

| Bandeau | Où | Ce qu’il veut dire |
|---------|----|--------------------|
| **Miroir de KP Rück en ligne** – « État 19:30:12 · consultation seulement » (gris) | Ordinateur de secours | Il montre l’état de KP Rück en ligne, vieux de quelques secondes. Rien ne se modifie. Avec « pas de liaison avec KP Rück en ligne », c’est le dernier état avant la panne |
| **Conduit hors ligne** – « depuis 19:42 · tout est transmis à KP Rück en ligne · état 19:58:10 » (jaune) | Ordinateur de secours | Il conduit cet événement, tu travailles comme d’habitude. Sans liaison, le bandeau dit combien de modifications attendent – elles partent d’elles-mêmes dès que KP Rück en ligne est de nouveau joignable |
| **Conduit sur KP Rück hors ligne** – « ajouter est possible, modifier ne l’est pas » (gris) | KP Rück en ligne | L’ordinateur de secours conduit cet événement. Les nouvelles interventions, les entrées du journal et tout ce qui vient du terrain continuent d’arriver ici ; l’existant ne se modifie que là-bas |
| **Conflits** – « veuillez décider » (gris) | KP Rück en ligne | KP Rück en ligne conduit de nouveau, et des conflits restent ouverts depuis le temps passé sur l’ordinateur de secours |

**Quand appuyer sur quoi :**

- **Internet tombe à la caserne.** Les appareils ouvrent l’adresse de l’ordinateur de secours
  sur le réseau local. Ouvrir l’événement en cours, **« Reprendre cet événement hors ligne … »**,
  confirmer. Dès lors, il conduit cet événement ; tous les autres restent en miroir. Si
  l’événement n’existait pas encore avant la panne : Événements → **« Créer un événement hors
  ligne … »**.
- **Lire la question avant de reprendre.** Elle démarre sur « Annuler » et dit, quand KP Rück
  en ligne est encore joignable : « Qui continue d’y travailler ne pourra plus que consulter. »
- **Après la reprise, tout le PC passe tout de suite sur le système qui conduit.** L’autre
  n’apprend la reprise qu’à la prochaine transmission – lors d’une panne, donc seulement quand
  Internet est revenu –, et son bandeau montre jusque-là encore l’ancienne conduite. Ce qui y
  est encore modifié pendant ce temps passe par la réunion décrite sous « Conflits » plus bas.
- **Les groupes continuent comme avant.** Leurs téléphones restent sur KP Rück en ligne. Ce
  qu’ils annoncent, ainsi que les alarmes du système d’alarme, arrive sur l’ordinateur de
  secours dès qu’Internet est revenu – d’ici là, c’est la radio qui fait foi.
- **Internet est revenu.** Rien à reporter à la main : l’ordinateur de secours transmet son
  travail de lui-même, jusqu’à ce que le bandeau dise « tout est transmis à KP Rück en ligne ».
  Qui continue reprend la conduite – rester sur l’ordinateur de secours, ou sur KP Rück en ligne
  **« Reprendre ici … »** ; l’ordinateur de secours redevient un miroir pour cet événement. La
  question indique quand il a donné ses dernières nouvelles et combien il n’avait pas encore
  transmis à ce moment-là.

**Conflits.** Ce qu’un seul des deux systèmes a modifié se réunit sans question, et presque
toujours aussi ce qui est nouveau des deux côtés. Si les deux ont modifié le même champ, la
version du système qui conduit s’applique, et l’autre attend dans la liste des conflits :
**« n conflits › »** dans le bandeau. On décide sur le système qui conduit, par un choix par
conflit – cette version ou l’autre, et quand seul du texte est concerné, aussi **« Les deux
ensemble – modifiable librement »** – puis « Appliquer ». Si quelque chose a été supprimé d’un
côté et modifié de l’autre, le choix s’appelle « Laisser supprimé » ou « Restaurer »,
respectivement « Conserver (modifié depuis) » ou « Supprimer ». Si les deux ont saisi la même
chose – la même personne annoncée présente, la même ressource attribuée à la même
intervention, le même rapport rédigé –, la version du système qui conduit reste, et l’autre
n’est pas reprise : le conflit s’appelle « saisi deux fois » et n’a que ce seul choix,
« Appliquer » le confirme. Ce qui ne peut pas se réunir – par exemple, les deux ont donné un
conducteur différent au même véhicule – reste tel quel de chaque côté : pas de conflit dans la liste,
mais, tant que l’ordinateur de secours conduit, des modifications en attente dans son bandeau
(« … modifications attendent KP Rück en ligne »), jusqu’à ce que quelqu’un modifie l’un des
deux. Les observateurs ne voient que le nombre de conflits ouverts.

### Quand le système tombe

Avec KP Rück hors ligne, vous continuez à l’écran : reprendre l’événement en cours sur
l’ordinateur de secours, comme décrit ci-dessus. Sans lui – ou s’il tombe aussi –, c’est le
papier qui conduit :

1. **Ne pas recommencer à zéro.** Le dernier instantané imprimé du tableau est l’état –
   à partir de là, on continue sur papier : reporter à la main les nouvelles
   interventions, attributions et changements de statut.
2. **Prendre la dernière feuille de situation.** Elle se trouve dans le dossier de
   téléchargement de cet appareil et n’a besoin d’aucun réseau.
3. **Une seule personne tient le papier**, comme une seule personne tient d’ordinaire
   le tableau. Deux états papier parallèles sont pires qu’aucun.
4. **Quand le système revient**, l’état papier est reporté – ce n’est qu’ensuite que
   l’écran fait de nouveau foi.

C’est pourquoi les deux commutateurs font partie du démarrage du PC (la liste de
contrôle les demande) et non du moment où l’écran est noir.

---

## Installation locale

Pour un engagement sans connexion Internet, KP Rück peut tourner localement sur un ordinateur du poste de commandement.

### Prérequis
- Docker installé
- L’installation configurée (`.env` présent)

### Première mise en place
```bash
just init       # Crée le .env et guide la configuration
```

### Démarrer et arrêter
```bash
just up         # Démarre l’installation
just down       # Arrête l’installation (les données restent)
just doctor     # Vérifie que tout tourne – base de données, imprimante, tuiles, sauvegarde
```

L’instance locale tourne sur la machine qui héberge le serveur : `http://<cette-machine>:8080` – ou à votre propre adresse, si elle est configurée.

> **Les recettes `dev-` ne sont pas faites pour l’exploitation.** `just dev`, `just dev-stop`
> et `just dev-clean` servent au développement et n’agissent que sur la pile de développement ;
> `just dev-clean` **efface sa base de données et ses tuiles de carte**. Au poste de
> commandement, ce sont les quatre verbes ci-dessus qui s’appliquent.

---

## Imprimante thermique

Imprime les fiches d’intervention et les instantanés du tableau sur une imprimante thermique ESC/POS **80 mm** (p. ex. Epson TM-T20III ou compatible). La mise en page est conçue pour 80 mm : 48 caractères par ligne en police A. Sur une imprimante de 58 mm, chaque ligne déborde et continue sur la ligne suivante.

### Montage

Un **agent d’impression** tourne sur un Raspberry Pi dans le réseau du poste de commandement. Il interroge régulièrement le backend pour de nouveaux travaux d’impression et les envoie à l’imprimante par le réseau local. Aucune ouverture de port nécessaire – uniquement des connexions sortantes.

### Mise en place
1. Raccorder l’imprimante au réseau local par Ethernet
2. Mettre en place le Raspberry Pi (voir `docs/PRINT_AGENT.md` dans le dépôt)
3. Réglages → Imprimante → configurer l’adresse IP et le port, activer l’imprimante

> **Remarque (exploitation) :** les points d’accès de l’agent d’impression peuvent être protégés par un jeton partagé (`PRINT_AGENT_TOKEN`). S’il est défini sur le serveur, la même valeur doit être enregistrée dans l’unité systemd du Pi – sinon l’agent reçoit des erreurs 401. Sans jeton, les points d’accès sont ouverts (prévus uniquement pour des installations purement LAN) ; en production, un avertissement est alors journalisé.

### Travaux d’impression

| Travail | Déclencheur | Contenu |
|---------|----------|--------|
| **Fiche d’intervention** | Automatiquement au passage à **« Engagé / en route »** – une fois par intervention –, ou à tout moment à la main par clic droit → « Imprimer la fiche d’intervention » | Adresse, genre, priorité, description, véhicules, personnel, matériel |
| **Instantané du tableau** | Barre du bas → « Imprimer » (ou touche `D`) → colonne **Impression thermique** → choisir les options → « Imprimer » | Vue d’ensemble de l’événement, interventions avec détails, état des véhicules, liste du personnel |
| **Fiche code QR** | Barre du bas → « Liens & QR » (arrivée, terrain, alarme, écran mural) → symbole d’imprimante | Titre, brève description et code QR scannable du lien – à distribuer sur papier |

### Fiche code QR

Chaque ligne du panneau « Liens & QR » (arrivée, terrain, saisir une alarme, écran mural) comporte, à côté de « Copier » et « Ouvrir », un symbole d’imprimante (visible uniquement si l’imprimante est activée). La fiche terrain porte en plus le code terrain et la date d’expiration du lien. Un clic dessus imprime une fiche compacte avec le code QR et une brève description – pratique pour mettre le bon lien dans la main de quelqu’un sans devoir partager un appareil.

### Options de l’instantané du tableau

La colonne **Impression thermique** du panneau d’impression comporte pour cela trois commutateurs :

- **Interventions clôturées** – inclure aussi les interventions archivées (par défaut : désactivé)
- **État des véhicules** – afficher la disponibilité de tous les véhicules (par défaut : activé)
- **Vue d’ensemble du personnel** – liste de toutes les personnes présentes avec leur statut d’affectation (par défaut : activé)

### Comportement d’interrogation

Pour éviter les requêtes inutiles, l’agent utilise une **interrogation adaptative** :

- **Au repos** : interrogation toutes les **60 secondes**
- **Après un travail d’impression** : passage à **5 secondes** pendant **15 minutes**, puis retour à 60 s

Ainsi, en exploitation normale, seules environ 60 requêtes par heure sont envoyées, tandis que lors d’interventions actives les travaux suivants sont traités presque immédiatement.

---

## Indications techniques

### Puces de la barre du haut
Avec les deux barres latérales, cinq colonnes tiennent entièrement sur 1920 px. Une puce n’apparaît que pour une colonne entièrement cachée ou dont seule une bande étroite (moins d’environ 96 px) est visible. Dès qu’on en voit davantage, la puce disparaît. Aucune colonne ne rétrécit pour les puces ; quand tout tient (barres latérales fermées, écran plus large), il n’y en a pas.

Si la barre manque de place, cela se passe dans cet ordre :

1. La puce porte un nom de colonne court (« Engagé » au lieu de « Engagé / en route ») et le champ de recherche rétrécit. Un clic dans le champ le rouvre en grand, par-dessus les puces tant qu’on y écrit.
2. Le nom disparaît, le nombre et le signe de priorité haute restent. Le nom complet figure dans l’infobulle.
3. Une puce par côté résume tout – « 4 colonnes · 11 · 2 haute › » ; un clic fait défiler le tableau d’une largeur d’écran. Le champ de recherche lui cède la place, au besoin aussi le nom de l’événement. On ne peut pas y glisser de carte, puisqu’elle représente plusieurs colonnes.

### Largeurs d’écran
Le panneau latéral avec les détails existe à partir d’une largeur de 1536 px. En dessous, les détails s’ouvrent dans une fenêtre.
