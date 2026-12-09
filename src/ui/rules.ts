export const RULES_HTML = `
<h2>How Beast Rummy works</h2>
<p class="sub">Straight rummy with a mean streak. Every number below can be changed in <b>New game → Advanced</b>.</p>

<h3>The deal (this is where it bites)</h3>
<ul>
  <li>Players take turns dealing. The dealer is dealt to <b>last</b>.</li>
  <li>Each player's <b>first card is dealt face-up</b>, and its value decides how many <i>extra</i> cards they get: a 3–9 gives that many extra, a 2 gives 3, and a 10, J, Q, K or A gives 10. So a face-up 5 means a 6-card hand.</li>
  <li>The dealer's <b>last card is turned face-up</b>. Every card of that rank is <b>wild</b> for the round, and the dealer is guaranteed at least one.</li>
  <li>The next card from the draw pile starts the discard fan.</li>
</ul>

<h3>Your turn</h3>
<ul>
  <li><b>Optional swap first:</b> if you hold the real card a wild is standing in for, you can swap it for the wild before you draw. Swapping isn't a draw, and you can't play off it until you've drawn. You can swap as many times as you like.</li>
  <li><b>Draw one</b> from the pile (then play or just discard), <b>or take from the discards</b>: you pick a card in the fan and take it plus every card on top of it.</li>
  <li>Take only the top card and you can discard straight away (just not that same card — it stays in your hand). Take more than one and your <b>first play must use the bottom card you picked up</b>.</li>
  <li>Play as much as you can: lay down runs and sets, or add to anyone's runs and sets. Then <b>discard one card</b> to end your turn.</li>
</ul>

<h3>Runs and sets</h3>
<ul>
  <li>A <b>set</b> is 3–4 cards of the same rank, all different suits. An all-wild set is legal.</li>
  <li>A <b>run</b> is 3+ cards of the same suit in order. Runs <b>wrap</b>: Q-K-A-2-3 is fine, and you can add a K to A-2-3. A run needs at least 2 real (non-wild) cards.</li>
  <li>Melds can't be rearranged once they're down.</li>
</ul>

<h3>Wilds</h3>
<ul>
  <li>A wild can be anything, even a card that's already on the table. A set still tops out at 4 cards.</li>
  <li>A wild playing a run slot gets locked into that exact card (shown on the card, like <code>=4♠</code>). A wild in a set can be swapped by any real card of that rank in a suit the set is missing.</li>
  <li>A wild standing as its <i>own</i> rank (or three wilds as a set) can never be swapped, so it's locked for good (🔒).</li>
  <li>You can only swap at the <b>start of your turn</b>, before you draw.</li>
</ul>

<h3>Playing on other people's melds</h3>
<p>You can add to an opponent's run or set. The new cards still score for <b>you</b>. They sit in that meld with a coloured edge, and a faded copy of the meld appears in your own area so you can see everything you've got in play.</p>

<h3>Calling Rummy!</h3>
<ul>
  <li>Any card in the discard fan that <b>could be played onto a run or set already on the table</b> can be called with <b>Rummy!</b> by anyone except the player who just discarded: once you discard, you can't call Rummy on <i>anything</i> until another player has discarded. The button lights up when you can call.</li>
  <li>A Rummy only <b>opens once the player who made it possible has finished their turn</b> (by discarding, or floating). Anything laid down or added to during a turn stays closed to Rummy until that turn ends, and the player who made the play can't call Rummy onto it themselves until another player has discarded. After that you can call it <b>at any time</b>, even out of turn. Play pauses for a moment, the card jumps onto the meld you choose, it <b>scores for you</b>, and play carries on. It can only extend an existing run or set, never start a new one.</li>
  <li><b>Bitch Rummy rule:</b> if the exact card a <b>wild</b> is standing in for lands in the discard fan, that's a Rummy too. You take the card, it swaps into the run or set, and the wild goes into <i>your hand</i>. (Same swap rules as always: the wild's owner keeps the credit, and a floating player can't take a wild into hand.)</li>
  <li>First to tap wins. The player who discarded the card has to wait: once somebody else has discarded after them, they can call it too.</li>
  <li>There's no penalty for leaving one, other than the points you gave up. Sometimes it's smart to leave a Rummy so nobody has to scoop up the whole fan to reach a card.</li>
</ul>

<h3>Going out</h3>
<ul>
  <li>You win the round by <b>discarding your last card</b>.</li>
  <li>If you play your last card onto the table instead, you're <b>floating</b>: your turn ends and the game goes on. On your next turn you draw and discard to go out, unless somebody beats you to it.</li>
</ul>

<h3>Scoring</h3>
<ul>
  <li>Everything <b>you</b> played on the table counts for you: 2–9 = 5, 10/J/Q/K = 10, Ace = 15, <b>wild = 100</b>.</li>
  <li>Cards left in your hand are <b>subtracted</b> at the same values. Scores can go negative. Going out is its own reward: no cards in hand, nothing to deduct.</li>
  <li>First to the goal score wins. Set the goal to <b>0</b> for "Many Points" — play forever, and your totals are saved so you can pick up where you left off.</li>
</ul>

<h3>A wild is always callable</h3>
<p>Any discarded wild can be called as a Rummy — even with nothing on the table. If a play will take it, it has to go there; if none will (empty table, or only full sets of 4) it goes into the caller's hand. It even works on your <i>final</i> discard: the round pauses for a few seconds of <b>Last call</b>. If someone calls the wild, you're left floating and wait for your next turn to try again. If nobody does, you win the round.</p>

<h3>Playing online</h3>
<p>Menu → <b>Play online</b>. The host creates a room and shares the short code; friends choose <b>Join a game</b> and type it. Empty seats can be filled with bots. Everyone only ever receives their own hand — other players' cards stay hidden. If someone drops, the table pauses and the host can wait for them or let a bot take their seat; if they come back in the same browser tab they get their seat back. If you closed the tab or switched browsers, join again with the <b>same name</b> and you take your seat back (as long as it's empty). The host can set a turn timer (default 90 seconds). If a player runs out of time the table pauses and the host decides: give them more time, or let a bot take their seat. If the <b>host</b> refreshes or closes the page, the game is saved in that browser: reopen Brummy there and choose <b>Resume game</b> to reopen the same room code. Friends who still have the game open keep retrying and drop back into their seats by themselves (the host's phone or laptop still has to be awake and on). Hosts can also <b>export</b> an online save from the Menu and later load it (or the last saved game) on the room screen: friends take their old seats by name, and any open seats go to bots. Solo and online save files aren't interchangeable. Tap the 💬 button to chat: your message pops up as a speech bubble over your hand (tap a bubble to clear it), and the panel keeps a log.</p>

<h3>The deal</h3>
<p>Each player's first card goes down face-up and decides how many more they get. The dealer's last card is flipped at the end — its rank is wild. Tap <b>Skip deal</b> (or press Esc/Space) to jump straight to the game.</p>

<h3>Watch mode</h3>
<p>Tick <b>Just watch</b> in New game to sit back and let 2–6 bots play each other. Pause or resume whenever you like, flip on <b>Show hands</b> to see what everyone's holding, and tap any area to zoom in. When a round ends you decide when the next one is dealt.</p>

<h3>Controls</h3>
<ul>
  <li><b>Tap cards</b> in your hand to select them, then <b>Lay down</b> (for a new run or set), or tap a glowing meld to add to it.</li>
  <li>Tap the <b>draw pile</b> to draw, or a card in the <b>discard fan</b> to take it and everything above it (on touch screens, tap twice to confirm).</li>
  <li>Select one card and press <b>Discard</b> to end your turn.</li>
  <li><b>Drag a card sideways</b> in your hand to arrange it your way (the Sort button then says "mine"). Sorting and arranging only change <i>your</i> screen; nobody else sees them.</li>
  <li>Glowing green wilds on the table are ones you can swap right now. Tap one.</li>
</ul>
`;
