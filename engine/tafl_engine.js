/**
 * The C++ Tafl engine for JavaScript, in a browser, a Web Worker or Node.
 *
 *     const engine = await TaflEngine.load(11, 'engine/');  // board size, folder of the files
 *     engine.newGame('copenhagen');                         // a rule set of that board size
 *     for (const move of moves) engine.play(move);          // the moves of the game so far
 *     const { move, score, line } = engine.search({ milliseconds: 1000 });
 *
 * The folder must hold taflN.js and taflN.wasm for the board size N, and the networks
 * (<rules>.bin). Rule sets without a network are played with a simple hand-written score.
 *
 * Moves are numbers, (from << 8) | to, with squares numbered row by row from the top left corner.
 * Boards are arrays of N * N piece codes: 0 empty, 1 attacker, 2 defender, 3 king. Players are 0
 * (attackers) and 1 (defenders). All of this is the same as in the website's tafl.js.
 *
 * A search does not return before it is done, so run it in a Web Worker (see engine_worker.js).
 */
(function (root) {
    'use strict';

    const isNode = typeof module !== 'undefined' && module.exports;
    // The rule sets that have a network. The first rule set of each board size.
    const NETWORKS = { 7: 'brandubh_2_5w', 9: 'sami_tablut', 11: 'copenhagen' };
    const SCORE_SCALE = 400;  // as in network.h

    /** The contents of a file in the engine's folder. */
    async function readFile(path) {
        if (isNode) return new Uint8Array(require('fs').readFileSync(path));
        const response = await fetch(path);
        if (!response.ok) throw new Error(`Could not load ${path}`);
        return new Uint8Array(await response.arrayBuffer());
    }

    class TaflEngine {
        /**
         * Load the engine of a board size (7, 9 or 11) with its network. It uses `megabytes` of
         * memory to remember positions it has searched.
         */
        static async load(size, folder, megabytes = 64) {
            // taflN.js defines the function createTaflModule
            let create;
            if (isNode) create = require(require('path').resolve(folder, `tafl${size}.js`));
            else {
                importScripts(`${folder}tafl${size}.js`);
                create = root.createTaflModule;
            }
            const engine = new TaflEngine();
            const module = await create({ locateFile: (name) => folder + name });
            engine.size = size;
            engine._newGame = module.cwrap('tafl_new_game', 'number', ['string']);
            engine._setPosition = module.cwrap('tafl_set_position', null, ['string', 'number']);
            engine._play = module.cwrap('tafl_play', 'number', ['number']);
            engine._state = module.cwrap('tafl_state', 'string', []);
            engine._search = module.cwrap('tafl_search', 'string', ['number', 'number', 'number']);

            module._tafl_set_memory(megabytes);
            const network = await readFile(`${folder}${NETWORKS[size]}.bin`);
            const pointer = module._malloc(network.length);
            module.HEAPU8.set(network, pointer);
            const fits = module._tafl_load_network(pointer, network.length);
            module._free(pointer);
            if (!fits) throw new Error(`${NETWORKS[size]}.bin does not fit this engine`);
            return engine;
        }

        /** Start a new game under a rule set. */
        newGame(rules) {
            if (!this._newGame(rules)) throw new Error(`No rule set ${rules} on this board size`);
        }

        /**
         * Continue from another position. Earlier positions, which count for the repetition rule,
         * are forgotten.
         */
        setPosition(board, player) {
            this._setPosition(Array.from(board, (code) => '.ADK'[code]).join(''), player);
        }

        /** Play a move of either side. */
        play(move) {
            if (this._play(move) < 0) throw new Error(`Move ${move} is not legal here`);
        }

        /** The game: {board (as text), side, ending, winner (-1: none), moves (the legal ones)}. */
        state() {
            return JSON.parse(this._state());
        }

        /**
         * Search until a limit is reached: milliseconds, depth or nodes (positions visited).
         * Returns {move, score, depth, nodes, seconds, line, winChance}. The score and winChance
         * (0 to 1) are for the player to move. A score of 30000 - n is a win in n moves of either
         * side; 20000 means that repeating positions wins.
         */
        search({ milliseconds = 0, depth = 0, nodes = 0 }) {
            const result = JSON.parse(this._search(depth, milliseconds, nodes));
            result.winChance = 1 / (1 + Math.exp(-result.score / SCORE_SCALE));
            return result;
        }
    }

    if (isNode) module.exports = TaflEngine;
    else root.TaflEngine = TaflEngine;
})(typeof self !== 'undefined' ? self : this);
