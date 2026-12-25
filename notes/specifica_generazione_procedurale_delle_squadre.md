# Specifica Formale — Generazione Procedurale delle Squadre

Documento sintetico che definisce il modello dati e le procedure per generare squadre di **club** e **nazionali** per le **top-25 nazioni FIFA**.

## 1. Prerequisiti e Assunzioni

1. **Pool dei giocatori (**$\mathcal{P}$**):** già generato e partizionabile per `(paese, ruolo, stelle)`, dove:

   * `paese` $\in C$, con $\vert{}C\vert{} = 25$ (top-25 ranking FIFA).

   * `ruolo` $\in \{\text{GK}, \text{B}, \text{M}, \text{F}\}$.

   * `stelle` $\in [6, 30] \cap \mathbb{Z}$.

   * *Nota:* non è richiesto come prerequisito che $\mathcal{P}$ rispetti esattamente le proporzioni dei roster (**2 : 5 : 5 : 4**), purché contenga giocatori sufficienti per coprire gli slot richiesti.

2. **Modelli di kit (divise per club):** esistono **5 modelli base** di divisa completa (`maglia + pantaloncini + calzettoni`), con **5 varianti grafiche** per la maglia e **1 solo modello** per i pantaloncini. I colori delle singole parti sono indipendenti ma vincolati (vedi Sez. 4.2). Per le nazionali si utilizzano invece i kit reali predefiniti.

3. **Affissi (per club):** disponibile `club_affixes.json` (con campi `name`, `acronym`, `countries`, `is_prefix`, `is_suffix`, `is_club_type`).

## 2. Struttura di una Squadra (Output)

Ogni squadra generata è una tupla:

$$
\text{Team} = (\text{id},\ \text{type},\ \text{full\_name},\ \text{short\_name},\ \text{country},\ \text{tier},\ \text{kit}_1,\ \text{kit}_2,\ \text{crest},\ \text{roster})
$$

* **`type`** $\in \{\text{club}, \text{national\_team}\}$: parametro categorico che distingue una squadra di club da una nazionale.

* **`full_name` / `short_name`:** nome esteso e forma abbreviata (vedi Sez. 4.1 per `club`, Sez. 6 per `national_team`).

* **`tier`** $\in \{1, 2, 3, 4, 5\}$: valutazione discreta di forza della squadra in **stelle**. Per ogni paese vengono generati circa $10$ club distribuiti sui $5$ livelli (e $1$ nazionale). Per i `club`, durante la generazione si utilizza il valore normalizzato:

  $$
  L = \frac{\text{tier} - 1}{4} \in [0, 1]
  $$

* **`roster`**: insieme di **16 coppie** $(\text{player\_id},\ \text{shirt\_number})$ tali che:

  * la composizione per ruolo è $2\ \text{GK},\ 5\ \text{B},\ 5\ \text{M},\ 4\ \text{F}$;

  * $\text{shirt\_number} \in \{1, 2, \dots, 99\}$;

  * sia `player_id` sia `shirt_number` sono **univoci** all'interno della squadra.

## 3. Raccolta Dati e Addestramento del Modello di Markov (`club`)

Per ciascun paese $c \in C$ si addestra offline un modello di Markov a caratteri (bigrammi o trigrammi con token di inizio `^` e fine `$`) dedicato alla generazione del nome base della località/club:

1. **Raccolta dati (es. tramite Wikidata SPARQL):**

   * circa $100$ **nomi di club calcistici** reali del paese $c$;

   * circa $1000$ **nomi di località minori** del paese $c$ (es. comuni o insediamenti con popolazione medio-bassa, filtrando etichette contenenti cifre).

2. **Pulizia e normalizzazione:** dai nomi dei club si rimuovono preventivamente affissi comuni (`FC`, `AC`, `Real`, `United`, ecc.) e numeri/anni di fondazione, così da evitare che la catena di Markov apprenda frammenti di acronimi o cifre dentro il nome base.

3. **Addestramento:** si calcolano le probabilità di transizione sui caratteri combinando le due liste (con eventuale leggero sovrappeso sui nomi di club ripuliti, es. $20\%\text{--}30\%$, per preservare la fonetica calcistica locale).

## 4. Generazione dell'Identità del Club (`type = club`)

### 4.1 Nome del club (`full_name` e `short_name`)

Schema: $[\text{prefisso}] + \langle\text{nome\_markov}\rangle + [\text{suffisso}]$.

* Il nome base $\langle\text{nome\_markov}\rangle$ è generato dal modello di Markov del `country` del club.

* Prefisso e suffisso sono campionati (con possibilità di omissione) tra le voci compatibili in `club_affixes.json`.

* **Vincolo di non ridondanza:** se il prefisso selezionato ha `is_club_type = true`, sono ammessi solo suffissi con `is_club_type = false` (o nessun suffisso), e viceversa.

* **Varianti in output:**

  * `full_name`: usa sempre il campo `name` (forma estesa) degli eventuali prefisso/suffisso scelti.

  * `short_name`: sostituisce eventuali prefisso/suffisso con il rispettivo `acronym` quando disponibile (`acronym` $\neq$ `null`).

### 4.2 Divise (`kit_1`, `kit_2`)

Ogni divisa espone **5 colori** (3 per la maglia, 1 per i pantaloncini, 1 per i calzettoni):

$$
\text{kit} = (\text{model},\ \text{shirt\_variant},\ \text{col\_shi1},\ \text{col\_shi2},\ \text{col\_num},\ \text{col\_sho},\ \text{col\_sock})
$$

* `model` $\in \{1..5\}$, `shirt_variant` $\in \{1..5\}$; pantaloncini fissi (unico modello).

* **Vincolo anti-"arlecchino":** l'insieme dei colori distinti usati sulle parti tessili ha cardinalità al più $3$:

  $$
  \vert{}\{\text{col\_shi1},\ \text{col\_shi2},\ \text{col\_sho},\ \text{col\_sock}\}\vert{} \le 3
  $$

* **Colore del numero (`col_num`):** non viene campionato liberamente, ma selezionato automaticamente per massimizzare il contrasto (es. tramite luminanza relativa) rispetto a `col_shi1`.

* **`kit_2` (seconda maglia):** deriva dai $3$ colori del club invertendo i ruoli principali o sostituendo `col_shi1` con un colore neutro ad alto contrasto (bianco/scuro), rispettando sempre lo stesso vincolo sui colori distinti e sul contrasto di `col_num`.

### 4.3 Stemma (`crest`)

Lo stemma eredita la palette di **3 colori del club** $(c_1, c_2, c_3)$ definita per `kit_1` (escludendo `col_num`), secondo un'architettura vettoriale a **4 layer** su `viewBox="0 0 100 100"`:

1. **`shape` (sagoma e maschera `clipPath`):** scelta tra sagome classiche (`shield`, `heater`, `circle`, `oval`, `diamond`, `hex`).

2. **`pattern` (riempimento):** motivo geometrico (`solid`, `vertical_stripes`, `horizontal_stripes`, `half_vertical`, `half_horizontal`, `quarters`, `diagonal_sash`, `chevron`, `cross`) composto con i $3$ colori del club (principalmente $c_1, c_2$, con $c_3$ come accento/dettaglio).

3. **`border` (cornice):** contorno esterno (singolo o doppio anello) tipicamente in $c_3$ o nel colore di maggior contrasto rispetto al bordo interno.

4. **`charge` (emblema centrale):** un solo elemento focale ad alto contrasto centrato in *safe area*: monogramma/acronimo derivato da `short_name`, icona geometrica minimale o combinazione di entrambi.

   * **Leggibilità:** su pattern ad alto contrasto, l'emblema viene appoggiato su un piccolo scudetto/cerchio solido; il colore del testo/icona è scelto per massimo contrasto tramite luminanza relativa.

   * **Rendering:** stringa SVG nativa per UI/HUD; rasterizzazione *una tantum* su `THREE.CanvasTexture` quando applicato a superfici 3D.

## 5. Algoritmo di Composizione dei Roster (`type = club`)

Per bilanciare la distribuzione dei ruoli rari (in particolare `GK`) tra i club di tier diversi, si può riempire in ordine **round-robin** oppure assegnando prima tutti i `GK`.

Ogni squadra mantiene un insieme di numeri ancora disponibili $\mathcal{N}_{\text{liberi}} = \{1, 2, \dots, 99\}$.

Per ciascuno slot vuoto di un club con paese $c^*$ e livello normalizzato $L = (\text{tier} - 1) / 4 \in [0, 1]$:

1. **Scelta del ruolo (**$r$**):** seleziona uniformemente un ruolo tra quelli con slot ancora da riempire nel `roster` corrente.

2. **Scelta del livello target (**$s^*$**):** campiona da una distribuzione normale centrata proporzionalmente a $L$:

   $$
   s^* = \operatorname{clamp}\Big(\operatorname{round}\big(\mathcal{N}(\mu(L), \sigma^2)\big),\ 6,\ 30\Big)
   $$

   dove $\mu(L)$ cresce linearmente da un valore basso (es. $10$–$12$) a uno alto (es. $24$–$26$), e $\sigma$ regola la varianza interna alla rosa (es. $\sigma \in [2.5, 4.0]$).

3. **Scelta della nazionalità (**$c$**):** probabilità lineare di giocatore locale rispetto a $L$:

   $$
   p_{\text{local}}(L) = 0.75 - 0.25 \cdot L
   $$

   * $\text{tier} = 1\ (L = 0) \implies 75\%$ probabilità che $c = c^*$.

   * $\text{tier} = 5\ (L = 1) \implies 50\%$ probabilità che $c = c^*$.

   * Con probabilità residua $1 - p_{\text{local}}(L)$, il paese $c$ è campionato uniformemente in $C \setminus \{c^*\}$.

4. **Estrazione con rilassamento progressivo (senza *re-sampling* infinito):**

   * Imposta la semi-ampiezza della finestra $\delta = 0$.

   * Finché il pool residuo per `(c, r)` non è vuoto:

     * Considera il sottoinsieme $S_\delta = \{p \in \mathcal{P}_{\text{disponibili}} \mid p.\text{country} = c,\ p.\text{role} = r,\ p.\text{stars} \in [s^* - \delta,\ s^* + \delta]\}$.

     * Se $S_\delta \neq \emptyset$: estrai casualmente un giocatore $p \in S_\delta$ e rimuovilo dal pool globale.

     * Altrimenti: incrementa $\delta \leftarrow \delta + 1$ (allargamento simmetrico di $1$ stella per lato).

   * **Fallback (rilassamento del paese):** se nessun giocatore con `(c, r)` esiste nell'intero intervallo $[6, 30]$, rilassa il vincolo sul paese e ripeti la ricerca per `r` con la stessa finestra simmetrica crescente $\delta = 0, 1, 2, \dots$ su tutto il pool residuo.

5. **Assegnazione del numero di maglia (**$n$**):** estrai un numero $n$ con probabilità uniforme da $\mathcal{N}_{\text{liberi}}$, rimuovilo da $\mathcal{N}_{\text{liberi}}$ e inserisci la coppia `(p.id, n)` nel `roster` della squadra.

## 6. Generazione delle Nazionali (`type = national_team`)

Le squadre nazionali non utilizzano la pipeline procedurale di nomi, stemmi, divise e campionamento dei roster prevista per i club:

* **`full_name` e `short_name`:** non vengono generati via Markov né tramite affissi; coincidono entrambi con il **nome della nazione nella propria lingua** (in forma **romanizzata**).

* **`crest`:** non viene generato proceduralmente; corrisponde alla **bandiera nazionale** del paese `country`.

* **`kit_1`, `kit_2`:** non vengono generati proceduralmente; si adottano i **kit reali** associati alla nazionale.

* **`roster` (selezione dei migliori):** si considerano tutti i giocatori del pool $\mathcal{P}$ con `p.country = country` e, per ciascun ruolo secondo le quote fissate ($2\ \text{GK},\ 5\ \text{B},\ 5\ \text{M},\ 4\ \text{F}$), si selezionano semplicemente i giocatori con il punteggio `stars` più alto (in caso di parità si sceglie arbitrariamente).

* **Numeri di maglia (`shirt_number`):** assegnati con la stessa regola dei club, estraendo un numero univoco in modo uniforme da $\{1, 2, \dots, 99\}$ per ciascun giocatore del `roster`.

## 7. Proprietà Garantite

* **Terminazione garantita:** per i `club`, il rilassamento progressivo con fallback sul paese assicura il riempimento di ogni slot in tempo finito finché nel pool esistono giocatori sufficienti per ciascun ruolo.

* **Univocità di giocatore e numero:** ogni giocatore selezionato compare una sola volta all'interno della squadra (e tra club diversi non è condiviso), e ogni `shirt_number` in $\{1, \dots, 99\}$ è unico nel `roster`.

* **Coerenza geografica e di livello:** per i `club` emerge naturalmente la correlazione tra `tier`, media stelle della rosa e quota di giocatori stranieri; per i `national_team` il `roster` raccoglie i migliori talenti disponibili del paese.

* **Coerenza visiva:** nei `club`, nome (`full_name`/`short_name`), stemma e kit condividono identificativo e palette a $3$ colori; nelle nazionali si riflettono bandiera, nome nativo romanizzato e divise reali.