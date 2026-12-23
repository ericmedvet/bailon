# Piano di Generazione Procedurale dei Nomi dei Giocatori

Pipeline offline + runtime per generare nomi e cognomi realistici e coerenti con la nazionalità assegnata a ciascun giocatore, mantenendo il gioco leggero e privo di asset pesanti.

---

## Fase 1 — Raccolta Dati (Offline, *una tantum*)

1. **Tabella master (`countries.csv`)**
   Contiene i *top-k* paesi del ranking FIFA con colonne:
   * `country_name` (nome del paese in inglese)
   * `country_code` (es. `IT`, `ES`, `FR`, `BR`)
   * `lang_code` (codice della lingua principale, es. `it`, `es`, `fr`, `pt`)
   * `wikidata_qid` *(opzionale, utile per automatizzare le query)*

2. **Nomi e cognomi per paese (`{country_code}-names.csv`)**
   Per ogni riga di `countries.csv` si interroga l'endpoint SPARQL di Wikidata (`https://query.wikidata.org/sparql`) estraendo circa `n_people = 1000` calciatori maschi distinti per nazionalità, filtrando cifre e duplicati.
   * Colonne: `first_name`, `family_name`

3. **Sostantivi per lingua (`{lang_code}-nouns.csv`)**
   Per ogni `lang_code` *distinto* (es. `es` raccolto una sola volta per Spagna, Argentina, Colombia, Messico, ecc.) si raccolgono circa `1000` sostantivi della lingua.
   * Sorgenti consigliate: **Kaikki.org** (estratto JSON di Wiktionary già filtrato per `"pos": "noun"`) oppure liste di frequenza per lingua (es. `hermitdave/FrequencyWords`).

---

## Fase 2 — Addestramento e Compilazione dei Modelli (Offline)

Per ogni `country_code`, si elaborano `{country_code}-names.csv` e il corrispondente `{lang_code}-nouns.csv` per generare **due file JSON leggeri**:

1. **`{country_code}-first-names.json`**
   * Distribuzione empirica del **numero di pezzi** del nome (ottenuti dividendo sugli spazi, es. `{ "1": 0.88, "2": 0.12 }`).
   * Elenco (o mappa con frequenze per campionamento pesato) dei singoli **pezzi di nome** osservati nel dataset.

2. **`{country_code}-ngrams-probs.json`**
   * Distribuzione empirica del **numero di pezzi** del cognome (es. `{ "1": 0.90, "2": 0.10 }`).
   * Vincoli di lunghezza per singolo pezzo: `min_len` e `max_len`, calcolati **solo sui cognomi** (non sui sostantivi).
   * **Tabella di transizione della catena di Markov** (bigrammi o trigrammi con token di inizio `^` e fine `$`), addestrata combinando i singoli pezzi dei cognomi di quel paese e i sostantivi della lingua.
   * *Accorgimento:* dare un peso maggiore ai cognomi (es. 70% cognomi / 30% sostantivi) aiuta a preservare le desinenze tipiche (`-ini`, `-ez`, `-ski`, `-son`).

---

## Fase 3 — Generazione Procedurale (Runtime nel gioco)

Dato un `country_code` target (scelto in modo uniforme da `countries.csv`):

1. **Generazione `firstName`**
   * Estrae il numero di pezzi $n$ secondo la distribuzione in `{country_code}-first-names.json`.
   * Per $n$ volte, pesca un pezzo dalla lista (evitando duplicati identici se $n > 1$) e li unisce con spazio.

2. **Generazione `lastName`**
   * Estrae il numero di pezzi $m$ secondo la distribuzione in `{country_code}-ngrams-probs.json`.
   * Per ciascun pezzo, genera una stringa con la catena di Markov partendo da `^` fino al token `$`, accettandola solo se la lunghezza rientra in $[\text{min\_len}, \text{max\_len}]$ (ripetendo il tentativo in caso contrario).
   * Unisce i pezzi con spazio e applica la capitalizzazione appropriata.

---

## Note e Miglioramenti Opzionali
* Per i cognomi composti (es. `De Rossi`, `Van Dijk`, `Al-Mansoor`), il primo pezzo di un cognome multi-pezzo tende spesso a essere una particella breve: volendo, la si può pescare direttamente dai dati anziché generarla via Markov.
* In fase di query su Wikidata è consigliabile ciclare un paese alla volta per evitare timeout e garantire un dataset bilanciato.