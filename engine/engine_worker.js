/**
 * Web Worker that runs the engine, so that the page stays responsive while it thinks.
 *
 *     const worker = new Worker('engine/engine_worker.js');
 *     worker.onmessage = ({ data }) => ...;                      // {id, result} or {id, error}
 *     worker.postMessage({ id: 1, size: 11, rules: 'copenhagen', moves: [], milliseconds: 1000 });
 *
 * `moves` are all moves since the start of the game. For a game that started from another position,
 * add `board` and `player` (see setPosition in tafl_engine.js). Instead of milliseconds, the limit
 * can be `depth` or `nodes`. A `temperature` makes the moves varied, and `bestMoves` asks for more
 * than one move (see search in tafl_engine.js). To stop a search, terminate the worker.
 */
'use strict';

importScripts('tafl_engine.js');

const engines = {};  // per board size, loaded when first needed
const games = {};    // per board size, the game the engine is in: {start, moves}

self.onmessage = async ({ data }) => {
    const { id, size, rules, moves, board, player, ...settings } = data;
    try {
        engines[size] = engines[size] || TaflEngine.load(size, '');
        const engine = await engines[size];
        // If the last game goes on, play only the new moves: the engine then remembers what it
        // found out about the game so far
        const start = JSON.stringify([rules, board ? Array.from(board) : null, player]);
        const known = games[size] || { start: null, moves: [] };
        const goesOn = known.start === start && known.moves.every((move, i) => move === moves[i]);
        if (!goesOn) {
            engine.newGame(rules);
            if (board) engine.setPosition(board, player);
        }
        for (const move of moves.slice(goesOn ? known.moves.length : 0)) engine.play(move);
        games[size] = { start, moves };
        self.postMessage({ id, result: engine.search(settings) });
    } catch (error) {
        delete games[size];
        self.postMessage({ id, error: String(error && error.message || error) });
    }
};
