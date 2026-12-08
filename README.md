# Beast Rummy ("Brummy")

The rummy that fights back. A browser card game: straight rummy with a brutal deal, powerful wilds,
wild-swapping, floating, and scoring that can go negative. Play against computer opponents on desktop
or phone. Online multiplayer is planned.

**Play it:** https://viperluna.github.io/Brummy/

## House rules in one minute

- **The deal bites.** Each player's first card is dealt face-up and sets their hand size
  (3–9 → that many extra cards, 2 → 3, 10/J/Q/K/A → 10). The dealer is dealt last and their final
  card is turned face-up: that rank is **wild** for the round.
- **Discards.** Take a card from the fan and you take every card on top of it. Take more than one and
  your first play must use the bottom card you picked up.
- **Play on anyone's runs and sets.** Points go to whoever played the card.
- **Wilds** can be anything. Sets max out at 4 cards. Hold the real card a wild stands in for and you can
  swap it out at the start of your turn (before drawing).
- **Runs wrap** (Q-K-A-2-3) and need at least 2 real cards. Sets can be all wilds.
- **Rummy calls.** A discard (or any fan card) that could be played onto a meld on the table can be
  called with **Rummy!** by anyone but the discarder. It opens once the player who made it possible has
  finished their turn, then can be called any time, and scores for the caller.
- **Go out by discarding your last card.** Play your last card on the table instead and you're
  *floating*: the game continues.
- **Scoring:** 2–9 = 5, 10/J/Q/K = 10, Ace = 15, wild = 100. Cards in hand are subtracted.
  Goal score `0` means "Many Points" (play forever; totals are saved).

The full rules are in the app (Menu → How to play).

## Develop

```bash
npm install
npm run dev        # local dev server
npm test           # rules engine + bot soak tests
npm run build      # type-check + production build into dist/
```

- `src/engine/` – pure, JSON-serialisable game engine (no DOM). All moves are actions applied to a state,
  which is what will make online multiplayer straightforward.
- `src/ui/` – DOM renderer. Every card is a persistent element that animates between zones.
- Deploys to GitHub Pages from `main` via `.github/workflows/deploy.yml`.

## Saves

The game saves in the browser automatically. Menu → *Export save file* / *Import save file* moves a
game between devices.
