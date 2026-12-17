# TODO List — Sviluppo Gioco di Calcio 3D

Stato attuale: **`v0.5.4`** (Manichino parametrico a 13 corpi rigidi, campo `20m × 12m`, pose `S`, `W`, `R`, `Sb`, `Wb`, `Rb`, `FB`, `GB`, transizioni `FB->GB`, `GB->S`, `Wb<->Rb`, `Sb<->[Wb,Rb]`, selettore piede forte `L/R` e palla *in-control* statica/elastica con interpolazione fluida nelle transizioni).

---

## Completato di recente (v0.5.x)
- [x] **Convenzione nomi pose con palla:** suffisso `b` minuscolo finale (`Sb`, `Wb`, `Rb`).
- [x] **Posa `Sb` (Standing with Ball):** palla ferma davanti alla punta del piede preferito.
- [x] **Selettore piede forte (`L`/`R`) in UI:** `Sb`, `Wb`, `Rb` parametriche rispetto al piede preferito.
- [x] **Transizioni con palla base:** `Wb<->Rb` e `Sb<->[Wb,Rb]` con interpolazione fluida della palla in spazio locale.
- [x] **Dinamica elastica rifinita:** impulso iniziale rapido in `Wb` (più morbido) e `Rb` (distanza max ridotta al 70%, parabola solo in allontanamento).
- [x] **Campo raddoppiato (`20m × 12m`)** con inquadratura completa a ~45°.

---

## Priorità Alta (Core Gameplay & Fisica)
- [ ] **Transizioni cross-gruppo (palla / senza palla):** definire e implementare transizioni dedicate tra pose senza palla (`S`, `W`, `R`) e con palla (`Sb`, `Wb`, `Rb`), oltre alle eventuali pose one-shot di calcio/tiro/stop (`b`).
- [ ] **Palla in modalità `free` (fisica libera):** implementare la transizione `in-control -> free`, rimbalzi smorzati sul campo e attrito volvente.
- [ ] **Collisioni palla-manichino (`free`):** gestire gli impatti selettivi tra palla libera e segmenti del manichino in base alla velocità relativa.
- [ ] **Azioni di base con la palla:** calcio/tiro, passaggio e aggancio (*pickup*) per rientrare da `free` a `in-control`.
- [ ] **Controllo umano del giocatore (Tastiera):** strato `InputProvider` per muovere liberamente il manichino (direzione + transizione automatica tra `S`, `W`, `R` / `Sb`, `Wb`, `Rb`).
- [ ] **Contrasti e cadute (`FB`):** trigger delle cadute da collisione tra due manichini o contrasti sul pallone.

## Priorità Media (Struttura Partita & IA)
- [ ] **Porte e regole di campo:** aggiunta delle porte, rilevazione gol, limiti laterali/fondo e rimessa.
- [ ] **Multiplayer locale 1v1 (2 giocatori):** secondo manichino controllabile con mappatura tasti dedicata o pad.
- [ ] **Intelligenza CPU (`CPUAgent`):** logica decisionale per l'avversario controllato dal computer.
- [ ] **HUD di partita minimalista:** punteggio, timer ed eventuali indicatori di stato/possesso.
- [ ] **Divise procedurali per i manichini:** generazione dinamica di texture per maglie e pantaloncini (pattern a righe, bande, colori di squadra e numeri dorsali via `CanvasTexture`) senza asset esterni.

## Priorità Bassa (Polish, Audio & Periferiche)
- [ ] **Gestione Controller di gioco (Pad):** integrazione **W3C Gamepad API** (`gamepadconnected`, polling in loop, gestione *deadzone* e rimappatura fluida degli stick analogici verso `PlayerIntent`).
- [ ] **Effetti sonori procedurali (`SoundEngine`):** sintesi via **Web Audio API** senza file esterni (calci, rimbalzi, tonfo caduta `FB`, fischietto) scalati sull'energia reale dell'urto.
- [ ] **Musica procedurale e adattiva:** sequencer retro-synth / chiptune via **Web Audio API** con BPM o livelli dinamici reattivi allo stato della partita.
- [ ] **Telecronaca dinamica (`CommentaryEngine`):** sintesi vocale via **Web Speech API** basata su template con segnaposto, modulazione di `pitch`/`rate` per frasi accodate, sistema di priorità/interruzione, memoria anti-ripetizione e cooldown.