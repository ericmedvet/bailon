# Piano di Lavoro e Protocollo di Collaborazione

Per evitare regressioni (come il ricalcolo involontario di pose già validate) e mantenere il controllo totale man mano che introduciamo palla, comandi e IA, adottiamo queste 4 regole pratiche:

---

## 1. Versioning Git, Modifiche Minime e Confine Operativo
La directory corrente è già sotto controllo di versione Git e lavoriamo direttamente in locale:
* **Confine del filesystem:** nessuna modifica viene mai effettuata in directory superiori a quella corrente del progetto.
* **Modifiche minime e trasparenti:** quando esploriamo cambiamenti al progetto, procediamo con interventi minimi e incrementali, rendendo sempre evidente cosa viene modificato.
* **Flusso Commit & Push con conferma:** quando siamo soddisfatti di un avanzamento e chiedi di fare un commit:
  1. Prima ti mostro una **preview del messaggio di commit** (insieme ai file coinvolti).
  2. Solo dopo tua conferma esplicita procedo con il `git commit` e il successivo `git push`.
* **Tracciamento versioni e snapshot:** le versioni storiche sono conservate in `snapshots/` (es. `snapshots/v0.5.4.html`) e ogni versione stabile mantiene il commento identificativo nella prima riga del file HTML (es. `<!-- VERSION: v0.5.4 -->`).

---

## 2. Architettura Modulare (a "Compartimenti Stagni")
Pur restando in una single-page application, manteniamo il codice diviso in blocchi indipendenti con interfacce chiare:
1. **`Config`**: tutti i parametri numerici, pose, transizioni e fisica in un unico punto.
2. **`PhysicsWorld`**: gestione del mondo `cannon-es`, materiali di contatto (rimbalzo/attrito palla-erba) e collisioni.
3. **`DynamicPoseController` & `Mannequin`**: **bloccati/congelati** salvo modifiche esplicite alle animazioni; espongono solo posizioni/velocità dei corpi rigidi e ricevono comandi di movimento.
4. **`Ball`**: entità pallone (mesh + `CANNON.Body` sferico con attrito volvente e rimbalzo).
5. **`BallControlSystem` (prossimo passo)**: logica di possesso, conduzione (*dribbling*), tiro e passaggi.
6. **`InputController` & `CPUAgent`**: traducono i tasti umani o le decisioni dell'IA in intenzioni (direzione, velocità, tiro).

---

## 3. Regola "Design Prima del Codice"
Per le meccaniche complesse (come il controllo di palla e l'intelligenza della CPU):
1. **Condivisione delle specifiche:** Tu mi descrivi le regole e i comandi che hai in mente.
2. **Allineamento rapido:** Io ti riassumo in pochi punti l'architettura/macchina a stati proposta (senza scrivere ancora codice).
3. **Implementazione:** Solo dopo il tuo ok generiamo il codice completo e aggiornato, senza mai usare segnaposto o tagli.

---

## 4. Roadmap Incrementale (Prossimi Passi)
* **Step 1 — Fisica della Palla e Collisioni (`v0.6`):** Aggiunta del pallone sul campo `10m × 6m`, rimbalzi con il terreno/bordi e urti reali con i 13 corpi rigidi del manichino (usando il playground per lanciare la palla contro il giocatore nelle varie pose).
* **Step 2 — Controllo Umano del Giocatore (`v0.7`):** Movimento direzionale fluido (tastiera) che seleziona automaticamente `S`, `W`, `R` in base alla velocità e orienta il manichino.
* **Step 3 — Controllo di Palla (`v0.8`):** Aggancio/conduzione della palla sui piedi, passaggio/tiro direzionale e contrasti/cadute (`FB`).
* **Step 4 — Regole di Partita 1v1 (`v0.9`):** Porte, rimessa/gol, secondo giocatore (Umano 2 o CPU).
* **Step 5 — Intelligenza CPU (`v1.0`):** Implementazione della tua logica decisionale per l'avversario.