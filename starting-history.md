# Storia del Progetto — 3D Physics Mannequin Soccer (Handoff per Antigravity)

Questo documento riassume l'evoluzione, l'architettura, le convenzioni e lo stato attuale del progetto fino alla baseline **`v0.5.4`** (`index.html`), pensato come contesto di avvio rapido per proseguire lo sviluppo in locale con Git e Antigravity.

---

## 1. Obiettivo e Filosofia del Progetto
* **Applicazione:** gioco/playground di calcio 3D minimalista in stile arcade-tattico.
* **Stack attuale:** `index.html` *single-file* (zero build step), **Three.js** (`0.160.0` via importmap), **cannon-es** (`0.20.0` via importmap), **Tailwind CSS** (CDN) per la HUD.
* **Principi architetturali:**
  * Codice minimale, modulare e diviso in blocchi logici indipendenti (`Config`, `DynamicPoseController`, `PhysicsWorld`, `Mannequin`, `Ball`, `SceneRenderer`, `SimulationApp`).
  * **Nessuna regressione sulle pose validate:** le modifiche alla palla o ad altri sistemi non devono alterare la cinematica consolidata delle pose esistenti.
  * **Design prima del codice** per le meccaniche complesse.
  * Approccio *zero asset esterni* dove possibile (texture palla procedurale via `CanvasTexture`; in futuro audio/musica procedurali via Web Audio API e divise via `CanvasTexture`).

---

## 2. Cronologia delle Versioni

### `v0.5` — Pose, Transizioni e Morfologia Parametrica
* **Manichino a 13 corpi rigidi cinematici** (pelvi, torace a piramide tronca invertita, testa, 2 braccia da 2 segmenti, 2 gambe da 3 segmenti).
* **4 parametri morfologici categorici (`S`, `M`, `L`):** `H` (altezza totale), `R` (rapporto altezza anca / altezza totale), `S` (larghezza spalle), `P` (larghezza pelvi).
* **5 pose base:**
  * `S` (`standing`): periodica, posizione atletica.
  * `W` (`walking`): periodica, velocità di traslazione `1.56` (scalata su `legScale`).
  * `R` (`running`): periodica, velocità `4.15`, busto inclinato in avanti (`pelvisLean: 0.21`, `chestLean: 0.21`).
  * `FB` (`fallingBackward`): one-shot, caduta all'indietro con transizione automatica `FB -> GB`.
  * `GB` (`groundBack`): periodica a terra, mani e piedi vincolati esattamente a quota `y = 0` tramite cinematica inversa semplificata.
* **Transizione `GB -> S` (`standUpFromBack`):** rialzata laboriosa in 3 fasi (inclinazione busto/testa e distacco anticipato braccio sinistro, raccolta gambe con piedi a `y = 0` e spinta con mano destra a terra, estensione finale fino a `S`).
* Campo iniziale `10m × 6m` con sterzata automatica ai bordi.

### `v0.5.1` — Palla `in-control` e Campo Raddoppiato
* **Modello concettuale della palla (approvato):** due sole modalità per garantire giocabilità:
  * **`in-control`:** palla agganciata al piede preferito del manichino (statica da fermo, elastica avanti-indietro in camminata/corsa). Vira solidalmente con `heading`.
  * **`free` (da implementare):** fisica realistica con rimbalzi smorzati sul campo e collisioni selettive col manichino basate sulla velocità relativa.
* Aggiunta della classe `Ball` con texture procedurale classica a pentagoni (`createSoccerBallTexture`).
* **Campo raddoppiato a `20m × 12m`** con camera di default a `(0, 16.2, 16.2)` per inquadrare tutto il rettangolo di gioco a ~45°.
* Ripristino completo della cinematica esatta di `v0.5` come baseline prima di procedere con i ritocchi del palleggio.

### `v0.5.2` — Rifinitura Dinamica Elastica della Palla
* Introdotta curva impulsiva asimmetrica dopo il contatto col piede (`pushSplit`, `pushSharpness`, `returnSharpness`).
* **`walking` (`W`):** spinta morbida (`pushSplit: 0.26`, `pushSharpness: 2.6`), quota sempre `y = 0` (`peakHeight: 0.0`).
* **`running` (`R`):** scatto iniziale deciso (`pushSplit: 0.20`, `pushSharpness: 4.0`), `maxGap` ridotto al 70% (`0.80m`), parabola verticale (`peakHeight: 0.22m`) **solo in fase di allontanamento**, ritorno rasoterra (`y = 0`).

### `v0.5.3` — Convenzione Nomi Pose con Palla
* **Convenzione stabilita:** tutte le pose con la palla terminano con una **`b` minuscola** finale.
* Separazione tra pose senza palla (`S`, `W`, `R`) e pose con palla (`Wb`, `Rb`).
* Aggiunte transizioni `Wb <-> Rb` (`walkingBall <-> runningBall`).

### `v0.5.4` — Posa `Sb`, Piede Forte e Transizioni Fluide (Baseline Attuale)
* Aggiunta la posa **`Sb` (`standingBall`)** con palla ferma davanti al piede preferito (`gap: 0.04`).
* Aggiunto selettore UI **`Foot` (`L` / `R`)** per scegliere il piede forte del manichino (parametrico per `Sb`, `Wb`, `Rb`; nessuna transizione necessaria tra piede sinistro e destro).
* Aggiunte le transizioni **`Sb <-> Wb`** e **`Sb <-> Rb`**.
* **Interpolazione fluida della palla:** durante qualsiasi transizione tra due pose con palla, `Ball.#getCurrentBallLocalPos()` interpola linearmente (via `smoothstep`) la posizione locale della palla tra la posa sorgente e la posa destinazione.
* Nota playground: i pulsanti cross-gruppo (es. da senza palla a `Sb`/`Wb`/`Rb` o rientro a `S`) permettono al momento un salto diretto evidenziato in azzurro, in attesa delle transizioni cross-gruppo definitive.

---

## 3. Riepilogo Struttura `index.html` (`v0.5.4`)
* **`Config`**: parametri fisici, campo (`20m × 12m`), `ball.dribble` (`standingBall`, `walkingBall`, `runningBall`), `physiquePresets`, `poses` (8 pose), `transitions`, `mannequins`.
* **`DynamicPoseController`**: valutazione pose periodiche/one-shot e blending transizioni (inclusa `standUpFromBack`).
* **`PhysicsWorld`**: wrapper `cannon-es` con piano campo statico.
* **`Mannequin`**: costruzione/rigenerazione dei 13 segmenti, locomozione sul campo, forward kinematics, `getPreferredFootLocalAnchor()`.
* **`Ball`**: modalità `in-control`, rotolamento visivo proporzionale allo spostamento, velocità cinematica del body, blending tra pose con palla.
* **`SceneRenderer`**: scena Three.js, luci, ombre soft, campo con linee minimali, `OrbitControls`, camera toggle `45° Field View` / `Follow P1`.
* **`SimulationApp`**: loop `requestAnimationFrame`, pausa, time scale (`0.5x`, `1.0x`, `1.5x`), UI card per giocatore.

---

## 4. Esplorazioni Future Concordate (in `todo.md`)
* **Priorità alta:** transizioni cross-gruppo, modalità `free` della palla, collisioni palla-manichino, tiri/passaggi/stop, input da tastiera (`InputProvider`), contrasti/cadute (`FB`).
* **Priorità media:** porte/regole, 1v1 locale, `CPUAgent`, HUD partita, **divise procedurali** (`CanvasTexture`).
* **Priorità bassa:** **Gamepad API** (polling + deadzone analogica), **effetti sonori procedurali** e **musica adattiva** (Web Audio API), **telecronaca dinamica** (Web Speech API + template con priorità e anti-ripetizione).

---

## 5. Suggerimento per Ripartire con Antigravity
1. Inizializza la repository Git locale con `index.html` (`v0.5.4`), `todo.md`, `workflow_plan.md` e `project_history.md`, facendo il commit iniziale: `chore: baseline v0.5.4 from web prototype`.
2. Nella prima prompt ad Antigravity chiedi di leggere `project_history.md` e `todo.md` prima di proporre il passo successivo (es. nuove pose/transizioni con la palla o l'architettura della modalità `free`).