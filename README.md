# Renț · Rentz

The Romanian card game of eight mini-games (contracts), played against computer opponents in the browser. It has no dependencies and no build step.

## Play

Open `index.html` in a browser, or serve the folder to get offline/installable (PWA) mode:

```
python -m http.server 5178
```

Then visit http://localhost:5178. On a phone, use "Add to Home Screen" to install it like an app.

## What's in it

| Game | Romanian | Kind | Scoring |
|---|---|---|---|
| King of Hearts | Popa Roșu | minus | −100, round ends when taken; must dump K♥ when void |
| Queens | Dame | minus | −30 per Queen |
| Diamonds | Carouri | minus | −20 per Diamond |
| Tricks | Levate | minus | −20 per trick |
| Totals | Totale | minus | all four of the above at once |
| Whist | Whist | plus | +20 per trick |
| Ten of Clubs | 10 de Treflă | plus | +100 for capturing 10♣ |
| Rentz | Renț | plus | shedding game: 200 / 150 / 100 / 50 by finishing order |

- 3–6 players. The deck scales so everyone gets 8 cards: 9–A for 3 players, 7–A for 4, 5–A for 5 and 3–A for 6.
- **Full** mode: every player picks every game once (32 rounds with 4 players). **Quick** mode: each game is played once.
- **Blind** choice: pick before looking at your cards, and your score for that round is doubled.
- The Rentz anchor card (Jack by default) can be changed in the menu.
- The game saves automatically, so you can close the tab and continue later.

Point values live in `PTS` at the top of `js/engine.js`, so you can change them to match your table's house rules.

## Playing with friends

Menu → **Create a room** gives you a 5-letter code and a link. Friends either open the link or go to Menu → **Join** and type the code.

- The table has 3–6 seats, and up to 10 people can play. Several people at one seat play as a team: they all see the hand, tap cards (or games) to suggest them, and the ★ captain makes the final call. The captain rotates every round. Anyone else can watch.
- Empty seats are played by the computer, and people can sit down or switch seats from the **Room** button, even mid-game.
- If everyone at a seat drops out, a countdown starts (10 seconds by default, adjustable in the room). If nobody comes back, a bot plays for them right away until they return.
- The host's browser runs the game, and the others connect to it directly via [PeerJS](https://peerjs.com/), a free WebRTC service, so no server is needed. If the host reloads, the room reopens and friends reconnect automatically. Online play needs the game to be on a public https address such as GitHub Pages.

## Files

- `js/engine.js` holds the rules. It is pure logic and also runs in Node.
- `js/ai.js` holds the computer players.
- `js/view.js` draws the table from one seat's point of view: animations, choosing a game, round summaries.
- `js/app.js` is the game host (turns, bots, autoplay timers, save/resume), the menus, and online rooms.
- `test/simulate.js` runs hundreds of bot-only games to check the engine: `node test/simulate.js`
- `test/visual.html` auto-plays a solo game in a frame, which is handy for screenshots. Open it from the local server.
- `test/online.html` puts a host and two friends (as a team) side by side in one browser and plays online. `?drop=20000` makes the friends leave after 20 seconds to test autoplay.
