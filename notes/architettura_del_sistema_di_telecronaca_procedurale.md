# Architettura del Sistema di Telecronaca Procedurale

Specifiche formali e processo di progettazione per un motore di telecronaca *asset-free* basato su **Web Speech API** (`SpeechSynthesis`), utilizzabile sia in modalità **online** (durante la partita) sia **offline** (analisi di replay e registri di partita).

---

## 1. Concetti Fondamentali

### 1.1 Registro della Partita (*Match History*)
Sequenza temporale discreta di tuple che descrivono lo stato della simulazione a ogni *timestep*:
* Stato dei giocatori (posizione, orientamento, posa/transizione e relativo istante, possesso, ruolo, attributi anagrafici e fisici).
* Stato della palla (posizione, velocità, modalità `in-control` / `free`).
* Stato del match (punteggio, minuto, eventi regolamentari).

### 1.2 Profilo del Cronista
Ogni voce attiva nella simulazione è definita da una tupla di configurazione statica e da una variabile di stato persistente:
* **Identità e stile:** `(lingua, epoca, tipo_cronista)`
  * `lingua`: codice linguistico (es. `it`, `en`, `es`).
  * `epoca`: valore categorico (4–5 fasce dagli anni '80 a oggi) che determina registro, lessico e modi di dire.
  * `tipo_cronista`: valore binario in $\{\text{cronaca}, \text{commento\_tecnico}\}$, che abilita nativamente la telecronaca a due voci.
* **Parametri vocali di base:** `(base_pitch, base_rate, base_volume)` più eventuale riferimento a una `SpeechSynthesisVoice` dedicata.
* **Stato persistente:** `concitazione`, variabile **numerica continua** in $[0, 1]$ (soggetta a *clamp* dopo ogni aggiornamento). La sua evoluzione dipende da:
  * la **frequenza temporale** degli eventi rilevanti/cronacabili;
  * una **tendenza crescente** verso la fine della partita;
  * un **decadimento naturale** verso la calma nei periodi privi di eventi;
  * gli incrementi/decrementi puntuali $\Delta\text{concitazione}$ associati alle *phrase* emesse.

### 1.3 *Utterance* e *Phrase*
Poiché `SpeechSynthesisUtterance` accetta solo valori scalari costanti e non supporta curve nel tempo né SSML nei browser, l'espressività è simulata scomponendo l'intervento in micro-battute:
* **`utterance`:** tupla `(text, delta_pitch, delta_rate, delta_volume)`.
  * `text` è un template con segnaposto risolvibili a runtime (es. `{scorer}`, `{minute}`, caratteristiche fisiche).
  * `delta_pitch`, `delta_rate`, `delta_volume` sono **shift temporanei** sommati ai valori base del cronista solo per la durata di quella *utterance* (con *clamp* finale ai limiti dell'API: `pitch` $\in [0, 2]$, `rate` $\in [0.1, 10]$, `volume` $\in [0, 1]$).
* **`phrase`:** sequenza ordinata di $1\text{--}3$ *utterance* brevi separate da punteggiatura naturale (es. *preparazione* $\rightarrow$ *culmine* $\rightarrow$ *chiusura*), evitando lo spezzettamento parola per parola.

---

## 2. Pipeline a 3 Fasi

### Fase 0 — Tassonomia dei Tag (*Manuale*)
Si definisce una collezione di **categorie** di eventi, ciascuna rappresentata da un insieme finito di tag:
$$T = \{T_1, T_2, \dots, T_k\}$$
Ogni categoria $T_i$ rappresenta una dimensione ortogonale di classificazione dell'evento (es. tipo di evento base, contesto tattico/emotivo, urgenza temporale). Nella versione iniziale è sufficiente una sola categoria (tipo di evento base).

### Fase 1 — Riconoscimento degli Eventi (*Match History $\rightarrow$ Tags*)
Si costruisce un sistema di regole deterministiche, concettualmente strutturato come un insieme di **Macchine a Stati Finiti (FSM)** definite sull'alfabeto delle tuple della *match history*.
* Ogni regola mappa una sottostringa recente della storia della partita in uno o più tag provenienti da $T$.
* Le regole identificano sia eventi **imminenti** (*sta per accadere*, utili in tempo reale) sia esiti **immediati** (*è appena successo*), consentendo di riutilizzare identicamente la stessa logica sia offline sui replay sia online durante il match.
* Lo stato interno della FSM sintetizza la memoria del match in tag compatti (es. `LATE_EQUALIZER`, `REPEAT_FOULER`, `BRACE`), evitando l'esplosione combinatoria di condizioni grezze.

### Fase 2 — Generazione della Libreria di Frasi (*Tags $\rightarrow$ Phrases, Offline via LLM*)
Un LLM viene utilizzato *una tantum* in fase di sviluppo (in modalità *stateless* rispetto al singolo match) per popolare la mappa dei template:

$$(\text{condizione\_tag},\ \text{fascia\_concitazione}) \longmapsto \text{Map}\Big\langle (\text{lingua}, \text{epoca}, \text{tipo\_cronista}),\ \text{Set}\big\langle (\text{phrase}, \Delta\text{concitazione}) \big\rangle \Big\rangle$$

* **Condizioni sui tag:** espressioni booleane su categorie di tag (es. `tag_1 = a|b && tag_2 = c`).
* **Discretizzazione della concitazione:** per evitare l'esplosione combinatoria delle chiavi, nella tabella la variabile continua `concitazione` $\in [0, 1]$ è indicizzata tramite **intervalli grossolani** (es. fascia media `m` $= [0.3, 0.6]$), eventualmente combinabili in disgiunzione (es. `concitazione = l|m`).
* **Copertura:** idealmente ogni regola popola tutte le combinazioni `(lingua, epoca, tipo_cronista)` previste, salvo intraducibilità esplicite.
* **Effetto persistente:** a differenza dei `delta_*` vocali temporanei, $\Delta\text{concitazione}$ è un **valore numerico** che aggiorna stabilmente la variabile continua `concitazione` del cronista (con *clamp* in $[0, 1]$) dopo l'emissione della *phrase*.

---

## 3. Esecuzione a Runtime (Motore Online)

Ad ogni evento emesso dalla Fase 1, il motore di commento esegue:
1. **Selezione:** individua le regole che soddisfano i tag correnti e la cui `fascia_concitazione` contiene il valore numerico attuale di `concitazione`. La politica di risoluzione dei conflitti tra più regole coincidenti (priorità alla regola più specifica vs. unione dei set di *phrase*, con fallback sul solo evento base) è demandata all'implementazione del motore.
2. **Campionamento e Istanziazione:** estrae una *phrase* applicando memoria anti-ripetizione e sostituisce i segnaposto con i dati reali dell'evento.
3. **Aggiornamento dello Stato:** somma il valore numerico $\Delta\text{concitazione}$ alla `concitazione` del cronista (con *clamp* in $[0, 1]$), in aggiunta all'aggiornamento continuo dovuto a frequenza degli eventi, avanzamento del tempo di gioco e decadimento naturale.
4. **Sintesi e Accodamento:** per ogni *utterance* della *phrase*, calcola i parametri vocali finali con *clamp* e la invia a `window.speechSynthesis.speak()`.

### Regia a Due Voci (`cronaca` + `commento_tecnico`)
Per ottenere una telecronaca credibile con due profili attivi:
* **Distinzione vocale:** si assegnano due `SpeechSynthesisVoice` diverse (o, in alternativa, valori di `base_pitch` e `base_rate` differenziati).
* **Turn-taking e priorità:** la voce `cronaca` ha precedenza sugli eventi rapidi e prioritari (con eventuale uso di `cancel()` per gol o falli improvvisi); la voce `commento_tecnico` interviene a coda libera o nelle pause di gioco per analisi e commenti contestuali.