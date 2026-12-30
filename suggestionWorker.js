/**
 * Web Worker that scores the moves of a position with Minimax, for the move suggestions. A search of
 * the engine itself (engine/engine_worker.js) only tells the one move it would play.
 *
 *     const worker = new Worker('suggestionWorker.js');
 *     worker.postMessage({ size: 11, rules: 'copenhagen', moves: [], nodes: 16000 });
 *     worker.onmessage = ({ data }) => ...;   // {result: [{move, score}, ...], progress} or {error}
 *
 * `moves` are all moves since the start of the game. The worker searches the position after each
 * possible move: first shortly after all of them, then longer after the better half, and so on, until
 * the best three have got `nodes` positions each. After every round it sends all moves, the best one
 * first, with their scores for the player to move (as in engine/tafl_engine.js); `progress` is false
 * in the last round. To stop it, terminate the worker. A worker is for one rule set.
 */
'use strict';

importScripts('engine/tafl_engine.js');

const BEST = 3;    // this many moves are searched with all positions
const WIN = 29999;  // the engine's score for a win with the next move
let engine = null;
let start = null;   // the start of the game, as from engine.state()

/** Put the engine in the position after these moves; returns its state. */
function goTo(moves) {
    // Not with newGame, which would forget what the last searches found out
    engine.setPosition(Array.from(start.board, piece => '.ADK'.indexOf(piece)), start.side);
    for (const move of moves) engine.play(move);
    return engine.state();
}

self.onmessage = async ({ data: { size, rules, moves, nodes } }) => {
    try {
        if (!engine) {
            engine = await TaflEngine.load(size, 'engine/', 16);
            engine.newGame(rules);
            start = engine.state();
        }
        const { side, moves: legal } = goTo(moves);
        let ranked = legal.map(move => ({ move, score: 0 }));  // the best move first
        let count = ranked.length;                             // the first ones, which are searched on
        while (true) {
            const searched = ranked.slice(0, count);
            for (const candidate of searched) {
                const after = goTo([...moves, candidate.move]);
                if (after.ending !== 'ongoing') {
                    candidate.score = after.winner === -1 ? 0 : after.winner === side ? WIN : -WIN;
                    continue;
                }
                let search = engine.search({ nodes: Math.ceil(nodes * Math.min(1, BEST / count)) });
                // Too few positions for a score: look one move ahead
                if (search.depth === 0) search = engine.search({ depth: 1 });
                candidate.score = -search.score;  // the search was for the opponent
            }
            searched.sort((a, b) => b.score - a.score);
            ranked = [...searched, ...ranked.slice(count)];
            // A move that is not searched on does not count for more than those that are
            let limit = Infinity;
            const result = ranked.map(({ move, score }) => ({ move, score: limit = Math.min(limit, score) }));
            self.postMessage({ result, progress: count > BEST });
            if (count <= BEST) break;
            count = Math.max(BEST, Math.ceil(count / 2));
        }
    } catch (error) {
        self.postMessage({ error: String(error && error.message || error) });
    }
};
