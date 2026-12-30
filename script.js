/**
 * The page: board display, input, game flow, AI players, evaluation bar and move suggestions.
 *
 * The game itself is a TaflGame (tafl.js); the DOM only shows it. The network and the tree search
 * run in a Web Worker (searchWorker.js, reached through searchClient.js). Which models exist, and
 * the rules and search settings each was trained with, comes from models.json and the models'
 * .json descriptions. The Minimax AI runs in Web Workers of its own (the folder engine/).
 */
'use strict';

const { TaflGame, RULESETS, ATTACKER, DEFENDER, KING, ATTACKER_PLAYER, encodeMove, moveFrom, moveTo } = Tafl;
const { chooseMove } = TaflMCTS;
const { modelSearchSettings, modelRules } = TaflNetwork;

const SIDES = ['attacker', 'defender'];
const SIDE_NAMES = ['Attacker', 'Defender'];
const PIECE_GLYPHS = { [ATTACKER]: '⚫', [DEFENDER]: '⚪', [KING]: '⬜' };
const PIECE_CLASSES = { [ATTACKER]: 'attacker', [DEFENDER]: 'defender', [KING]: 'king' };
// Previous positions a game keeps, for networks with history input planes
const KEEP_BOARDS = 32;
// The rule set a new game of each board size starts with: one that both AIs can play
const DEFAULT_RULESETS = { 7: 'brandubh_2_5w', 9: 'sami_tablut', 11: 'copenhagen' };
// The board size the menu has selected on the first visit
const DEFAULT_SIZE = 11;
// The rule sets in words, for the screen where they are chosen: the main one of each board size
// first. `points` says what is special about the rules, or how they differ from the rules `like`.
// `defenders` is the defenders' share of wins in human games on aagenielsen.dk (a draw counts half;
// RULESETS.md in the training code).
const RULESET_INFO = {
    brandubh_2_5w: {
        title: 'Brandubh 2.5W', source: 'Draft of February 2026.',
        defenders: '59 % of 354 human games',
        points: [
            'The defenders move first. They win when the king reaches a corner.',
            'The king is captured between two attackers, or an attacker and a corner, but on ' +
                'the throne only from all four sides.',
            'Only the king may cross the throne.',
            'The attackers also win when no defender can reach the board edge any more.',
            'They also win when a position occurs for the fifth time.',
        ],
    },
    brandubh_2: {
        title: 'Brandubh 2', source: 'World Tafl Federation, 2020. The most played 7×7 rules.',
        defenders: '62 % of 2,318 human games',
        like: 'brandubh_2_5w',
        points: [
            'The attackers move first.',
            'All pieces may cross the empty throne.',
            'The attackers win already when a position occurs for the third time.',
        ],
    },
    brandubh_1: {
        title: 'Brandubh 1', source: 'Played on aagenielsen.dk, 2015–2020.',
        defenders: '57 % of 926 human games',
        like: 'brandubh_2_5w',
        points: [
            'The attackers move first.',
            'Next to the throne, the king is captured only from the three other sides.',
            'All pieces may cross the empty throne.',
            'The attackers win already when a position occurs for the third time.',
        ],
    },
    walker_brandubh: {
        title: "Walker's Brandubh", source: '2011, as played on aagenielsen.dk.',
        defenders: '55 % of 468 human games',
        like: 'brandubh_2_5w',
        points: [
            'The attackers move first.',
            'The king is captured on the throne in the same way as everywhere else.',
            'The throne does not help to capture pieces, and all pieces may cross it when it ' +
                'is empty.',
            'The attackers win already when a position occurs for the third time.',
        ],
    },
    sami_tablut: {
        title: 'Sami Tablut', source: 'World Tafl Federation championship 2022–2025.',
        defenders: '49 % of 966 human games',
        points: [
            'The defenders move first. They win when the king reaches any square on the board ' +
                'edge.',
            'The king is captured between two attackers. On the throne it takes all four ' +
                'sides, and next to the throne the three other sides.',
            'The attackers also win when no defender can reach the board edge any more.',
        ],
    },
    sami_tablut_2026: {
        title: 'Sami Tablut 2026', source: 'World Tafl Federation championship 2026.',
        defenders: '54 % of 230 human games',
        like: 'sami_tablut',
        points: [
            'The attackers may not cross the throne.',
            'The empty throne does not help to capture defenders.',
        ],
    },
    market_hnefatafl: {
        title: 'Market Hnefatafl', source: "The beginners' version of Sami Tablut.",
        defenders: '46 % of 222 human games',
        like: 'sami_tablut',
        points: [
            'There is no throne: the centre is an ordinary square.',
            'The king is captured between two attackers everywhere.',
            'The attackers do not win by surrounding all defenders.',
        ],
    },
    sea_battle_9x9: {
        title: 'Sea Battle', source: 'Nielsen setup.', defenders: '51 % of 352 human games',
        points: [
            'It has its own starting position, and the attackers move first.',
            'The defenders win when the king reaches any square on the board edge.',
            'The king is captured only from all four sides, and he takes no part in captures ' +
                'himself.',
            'There is no throne: the centre is an ordinary square.',
            'The attackers also win when no defender can reach the board edge any more.',
        ],
    },
    copenhagen: {
        title: 'Copenhagen Hnefatafl',
        source: 'World Tafl Federation, 2012. The most played 11×11 rules.',
        defenders: '58 % of 13,640 human games (52 % among top players)',
        points: [
            'The attackers move first. The defenders win when the king reaches a corner.',
            'The king is captured only from all four sides (next to the throne from the three ' +
                'other sides), and never on the board edge.',
            'Shieldwall: a whole row of pieces along the board edge can be captured at once.',
            'Exit fort: the defenders also win when the king is on the board edge, can still ' +
                'move, and is walled in by defenders that can never be captured.',
            'The attackers also win when no defender can reach the board edge any more.',
        ],
    },
    fetlar: {
        title: 'Fetlar Hnefatafl', source: '2007.', defenders: '59 % of 1,564 human games',
        like: 'copenhagen',
        points: [
            'There is no shieldwall.',
            'There is no exit fort.',
            'The game is a draw when a position occurs for the third time (in Copenhagen the ' +
                'attackers win).',
        ],
    },
    historical_lewis: {
        title: 'Historical Hnefatafl, Lewis cross',
        source: 'Tawlbwrdd. World Tafl Federation championship since 2023.',
        defenders: '52 % of 664 human games',
        points: [
            'It has its own starting position, and the defenders move first.',
            'The defenders win when the king reaches any square on the board edge.',
            'The king is captured between two attackers. On the throne it takes all four ' +
                'sides, and next to the throne the three other sides.',
            'There is no shieldwall and no exit fort.',
            'The attackers also win when no defender can reach the board edge any more.',
        ],
    },
    historical_bell: {
        title: 'Historical Hnefatafl, Bell', source: 'Tawlbwrdd.',
        defenders: '51 % of 314 human games',
        like: 'historical_lewis',
        points: ['It has another starting position.'],
    },
    simple_tafl: {
        title: 'Simple Tafl', source: 'A simple version of the historical rules.',
        defenders: '50 % of 142 human games',
        like: 'historical_lewis',
        points: [
            'There is no throne: the centre is an ordinary square.',
            'The king is captured between two attackers everywhere.',
        ],
    },
};
// Logarithmic steps for the play and analysis simulation sliders (1 evaluates the root with the
// network once, choosing moves from its priors without looking ahead)
const SIM_STEPS = [1, 3, 10, 30, 100, 300, 1000, 3000];
// Default simulations per board size, for the AI players and the analysis: nearest step to those
// of the training runs' evaluation games (800, 400 and 400)
const DEFAULT_SIMS = { 7: 1000, 9: 300, 11: 300 };
// Endless analysis stops here: the search tree grows with every simulation
const MAX_ANALYSIS_SIMS = { 7: 100000, 9: 50000, 11: 25000 };
// The rule set of each board size that Minimax has a network for. It is offered for these only:
// without its network it plays much weaker.
const MINIMAX_RULESETS = { 7: 'brandubh_2_5w', 9: 'sami_tablut', 11: 'copenhagen' };
// Strength levels of Minimax: the positions it visits per move (the last takes some 3 to 7 s on a
// desktop computer). The eval bar's search visits MINIMAX_EVAL_POSITIONS.
const MINIMAX_POSITIONS = [100, 300, 1000, 3000, 10000, 30000, 100000, 300000, 1000000, 3000000, 10000000];
const MINIMAX_EVAL_POSITIONS = 500000;
const SLIDE_MS = 400;
const FADE_MS = 300;
const PREFS_KEY = 'tafl-prefs-v2';

const $ = (id) => document.getElementById(id);
const boardWrap = $('board-wrap');
const boardEl = $('board');

const app = {
    size: DEFAULT_SIZE,
    rules: RULESETS[DEFAULT_RULESETS[DEFAULT_SIZE]],
    game: null,
    history: [],          // [{game, lastMove}] before each move, for undo
    lastMove: null,
    selected: -1,         // selected square, or -1
    cells: [],            // per square {td, piece}
    models: [],           // manifest entries with their description (desc), board size and rules
    defaults: {},         // default model id per rule set name
    modelBySize: {},      // the model last chosen for each board size
    model: null,          // the model of the current game (manifest entry) or null
    modelState: 'none',   // none, loading, ready, error
    modelError: null,
    manifestError: null,  // why models.json could not be loaded, if it could not
    msPerCall: null,
    searchParams: modelSearchSettings(null),
    players: {
        // minimaxLevel is an index into MINIMAX_POSITIONS
        attacker: { type: 'human', simsBySize: { ...DEFAULT_SIMS }, minimaxLevel: 4 },
        defender: { type: 'human', simsBySize: { ...DEFAULT_SIMS }, minimaxLevel: 4 },
    },
    evalMode: 'nn-mcts',
    policyMode: 'off',
    temperature: 0.4,
    analysisSimsBySize: { ...DEFAULT_SIMS },
    continuous: false,
    started: false,       // a game has been started from the menu (before, the board is only a backdrop)
    paused: true,         // the menu is open: no AI moves and no analysis
    token: 0,             // changes with every position change; async work checks it
    epoch: 0,             // changes when the game is replaced (undo, restart): stops animations
    animating: false,
    analysis: { stats: null, nn: null },
    analysisJobs: [],
};

let client = null;
try {
    client = new SearchClient('searchWorker.js');
} catch (error) {
    console.error('[Page] Cannot start the search worker:', error);
}

function nearestSimIndex(value) {
    const v = Math.max(SIM_STEPS[0], Number(value) || SIM_STEPS[0]);
    const logV = Math.log(v);
    let best = 0, bestDist = Infinity;
    for (let i = 0; i < SIM_STEPS.length; i++) {
        const dist = Math.abs(Math.log(SIM_STEPS[i]) - logV);
        if (dist < bestDist) { bestDist = dist; best = i; }
    }
    return best;
}

const snapSims = (value) => SIM_STEPS[nearestSimIndex(value)];

function setSimSlider(sliderId, valueId, sims) {
    const idx = nearestSimIndex(sims);
    const snapped = SIM_STEPS[idx];
    const slider = $(sliderId);
    slider.min = '0';
    slider.max = String(SIM_STEPS.length - 1);
    slider.step = '1';
    slider.value = String(idx);
    slider.setAttribute('aria-valuetext', String(snapped));
    $(valueId).textContent = snapped;
}

function readSimSlider(sliderId) {
    const idx = Math.max(0, Math.min(SIM_STEPS.length - 1, Math.round(Number($(sliderId).value))));
    return SIM_STEPS[idx];
}

/** Show a Minimax level on its slider, and the positions it stands for (as 300, 30K or 10M). */
function setMinimaxSlider(sliderId, valueId, level) {
    const text = MINIMAX_POSITIONS[level].toLocaleString('en', { notation: 'compact' });
    $(sliderId).value = level;
    $(sliderId).setAttribute('aria-valuetext', text);
    $(valueId).textContent = text;
}

// ----------------------------------------------------------------------------------------------
// Rules in words
// ----------------------------------------------------------------------------------------------

const rulesetTitle = (rules) => (RULESET_INFO[rules.name] || { title: rules.name }).title;

const KING_CAPTURE_SHORT = {
    weak: 'weak king',
    weak_throne: 'weak king, strong on the throne',
    weak_near_throne: 'weak king, strong at the throne',
    strong: 'strong king',
};

const ordinal = (n) => `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n] || 'th'}`;

/** The rules in a few words, for the line above the board. */
function rulesSummary(rules) {
    const parts = [];
    if (rules.first_player === 'defenders') parts.push('defenders start');
    parts.push(rules.king_goal === 'corner' ? 'corner escape' : 'edge escape');
    parts.push(KING_CAPTURE_SHORT[rules.king_capture]);
    if (!rules.king_armed) parts.push('unarmed king');
    if (!rules.throne) parts.push('no throne');
    else {
        parts.push(!rules.throne_hostile ? 'throne' : rules.throne_hostile_defenders ? 'hostile throne' : 'throne hostile to attackers only');
        if (!rules.throne_passable) parts.push('only the king crosses the throne');
        else if (!rules.throne_passable_attackers) parts.push('attackers cannot cross the throne');
    }
    for (const [field, text] of [['encirclement', 'encirclement'], ['shieldwall', 'shieldwall'], ['exit_fort', 'exit fort']]) {
        if (rules[field]) parts.push(text);
    }
    if (rules.repetition === 'draw') parts.push(`${ordinal(rules.repetition_count)} repetition draws`);
    else if (rules.repetition_count !== 3) parts.push(`${ordinal(rules.repetition_count)} repetition loses for the defenders`);
    return parts.join(' · ');
}

/** What differs between the game's rules and a model's training rules, in the model's terms. */
function rulesDifferences(rules, trained) {
    if (Tafl.rulesEqual(rules, trained)) return [];
    const out = [];
    if (rules.setup.join('') !== trained.setup.join('')) out.push('another starting position');
    if (rules.first_player !== trained.first_player) out.push(`${trained.first_player} start`);
    if (rules.king_goal !== trained.king_goal) out.push(`${trained.king_goal} escape`);
    if (rules.king_capture !== trained.king_capture) out.push(KING_CAPTURE_SHORT[trained.king_capture]);
    if (rules.king_armed !== trained.king_armed) out.push(trained.king_armed ? 'armed king' : 'unarmed king');
    if (rules.throne !== trained.throne) out.push(trained.throne ? 'a throne' : 'no throne');
    else if (trained.throne && rules.throne_hostile !== trained.throne_hostile) out.push(trained.throne_hostile ? 'hostile throne' : 'throne not hostile');
    else if (trained.throne_hostile && rules.throne_hostile_defenders !== trained.throne_hostile_defenders) {
        out.push(trained.throne_hostile_defenders ? 'throne hostile to defenders too' : 'throne hostile to attackers only');
    }
    if (trained.throne && rules.throne_passable !== trained.throne_passable) {
        out.push(trained.throne_passable ? 'every piece crosses the throne' : 'only the king crosses the throne');
    } else if (trained.throne && trained.throne_passable && rules.throne_passable_attackers !== trained.throne_passable_attackers) {
        out.push(trained.throne_passable_attackers ? 'attackers cross the throne' : 'attackers cannot cross the throne');
    }
    for (const [field, text] of [['encirclement', 'encirclement'], ['shieldwall', 'shieldwall'], ['exit_fort', 'exit fort']]) {
        if (rules[field] !== trained[field]) out.push(trained[field] ? text : `no ${text}`);
    }
    if (rules.repetition !== trained.repetition || rules.repetition_count !== trained.repetition_count) {
        out.push(`${ordinal(trained.repetition_count)} repetition ${trained.repetition === 'draw' ? 'draws' : 'loses for the defenders'}`);
    }
    return out;
}

/** The rules in full sentences, for the help panel. */
function rulesList(rules) {
    const corners = rules.king_goal === 'corner';
    const items = [
        'All pieces, the king included, move like rooks in chess: any number of empty squares in a straight line.',
        `The ${rules.first_player} move first.`,
    ];
    if (rules.throne) {
        items.push(`Only the king may stop on ${corners ? 'a corner or ' : ''}the throne (the centre square). ` +
            (!rules.throne_passable ? 'Only the king may pass over the empty throne.'
                : rules.throne_passable_attackers ? 'Other pieces may pass over the empty throne.'
                    : 'Defenders may pass over the empty throne, attackers may not.'));
    } else {
        items.push(corners ? 'Only the king may stop on a corner. There is no throne: the centre is an ordinary square.'
            : 'There are no special squares: the centre is an ordinary square once the king has left it.');
    }
    items.push('A piece is captured when the opponent moves so that it is trapped between two enemies in a line ' +
        '(not diagonally). Only the moving piece captures, so a piece may safely move in between two enemies.');
    const hostile = [];
    if (corners) hostile.push('The corners count as enemies of every piece.');
    if (rules.throne && rules.throne_hostile) {
        hostile.push(rules.throne_hostile_defenders ? 'The throne counts as an enemy of attackers always, and of defenders when it is empty.'
            : 'The throne counts as an enemy of attackers, never of defenders.');
    }
    if (hostile.length) items.push(hostile.join(' '));
    items.push(rules.king_armed ? 'The king takes part in captures, both as the moving piece and as the second piece.'
        : 'The king is unarmed: he takes no part in captures.');
    const pair = corners ? 'between two attackers, or an attacker and a corner' : 'between two attackers';
    items.push({
        weak: `The king is captured like any other piece: ${pair}.`,
        weak_throne: `The king is captured like any other piece (${pair}), but on the throne only when attackers surround him on all four sides. The throne never counts against him.`,
        weak_near_throne: `The king is captured like any other piece (${pair}), but on the throne only from all four sides, and next to the throne from the three other sides.`,
        strong: `The king is captured only when attackers surround him on all four sides${rules.throne ? ', or on the three other sides when he stands next to the throne' : ''}. He cannot be captured on the board edge.`,
    }[rules.king_capture]);
    if (rules.shieldwall) {
        items.push('Shieldwall: a row of two or more pieces along the board edge is captured at once when the opponent ' +
            'closes both ends (a corner can be one end) and has a piece in front of every piece of the row. A king in the row survives.');
    }
    items.push(corners ? 'The defenders win when the king reaches a corner.' : 'The defenders win when the king reaches any square on the board edge.');
    if (rules.exit_fort) {
        items.push('They also win with an exit fort: the king on the edge, able to move, walled in by defenders that the attackers can never capture.');
    }
    items.push('The attackers win when they capture the king.' +
        (rules.encirclement ? ' They also win by encirclement: when no defender can reach the board edge any more.' : ''));
    items.push(`When a position (with the same player to move) occurs for the ${ordinal(rules.repetition_count)} time, the game ends ` +
        `${rules.repetition === 'draw' ? 'in a draw' : 'with a win for the attackers'}, whoever made the move. A player who cannot move loses.`);
    return items;
}

// ----------------------------------------------------------------------------------------------
// Models
// ----------------------------------------------------------------------------------------------

async function loadManifest() {
    const response = await fetch('models.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`models.json: HTTP ${response.status}`);
    const manifest = await response.json();
    const entries = await Promise.all((manifest.models || []).map(async (entry) => {
        try {
            const r = await fetch(entry.info, { cache: 'no-cache' });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const desc = await r.json();
            Tafl.parsePlanes(desc.input.planes);  // throws on input planes this page cannot build
            const rules = modelRules(desc);       // throws for a model without a named rule set
            return { ...entry, desc, size: rules.board_size, rules };
        } catch (error) {
            console.warn(`[Models] Skipping ${entry.id} (${entry.info}): ${error.message}`);
            return null;
        }
    }));
    app.models = entries.filter(Boolean);
    app.defaults = manifest.defaults || {};
}

const modelsForSize = (size) => app.models.filter(m => m.size === size);
const findModel = (id) => app.models.find(m => m.id === id) || null;

/**
 * The model a new game under `rules` starts with: the default model of the rule set, else one
 * trained with these rules, else the model last chosen for this board size, else any of the size.
 */
function defaultModelFor(rules) {
    const size = rules.board_size;
    const preset = findModel(app.defaults[rules.name]);
    if (preset && preset.size === size) return preset;
    const trained = app.models.find(m => Tafl.rulesEqual(m.rules, rules));
    if (trained) return trained;
    const chosen = findModel(app.modelBySize[size]);
    if (chosen && chosen.size === size) return chosen;
    return modelsForSize(size)[0] || null;
}

function modelNote(model) {
    if (!model) return 'No network model exists for this board size yet; the "NN + MCTS" AI is not available.';
    const d = model.desc;
    const s = modelSearchSettings(d);
    const parts = [
        d.network_description || '',
        d.iteration !== undefined && d.iteration !== null ? `training iteration ${d.iteration}` : '',
        `trained with ${rulesetTitle(model.rules)}`,
        `search: c_puct ${s.cPuct}, FPU ${s.fpuReduction}, discount ${s.discount}`,
    ];
    let text = parts.filter(Boolean).join('; ') + '.';
    if (model.note) text += ' ' + model.note;
    return text;
}

/** Make a model the AI of the current game (null for none) and load it in the worker. */
function selectModel(model) {
    app.model = model;
    app.modelError = null;
    app.msPerCall = null;
    app.searchParams = modelSearchSettings(model && model.desc);
    updateSearchControls();
    if (model) app.modelBySize[model.size] = model.id;
    if (!model || !client) {
        app.modelState = model && !client ? 'error' : 'none';
        if (model && !client) app.modelError = 'the search worker could not start (open the page through a web server)';
        updateInfo();
        return;
    }
    app.modelState = 'loading';
    updateInfo();
    // Whatever the AI or the analysis was doing used the old model
    invalidate();
    client.loadModel(model.id, model.onnx, model.desc).then((result) => {
        if (app.model !== model) return;
        app.modelState = 'ready';
        app.msPerCall = result.msPerCall;
        console.log(`[Models] ${model.id}: inputs ${result.inputNames}, outputs ${result.outputNames}, ` +
            `${result.msPerCall.toFixed(2)} ms per network call`);
        updateInfo();
        onPositionChanged();
    }).catch((error) => {
        if (app.model !== model) return;
        app.modelState = 'error';
        app.modelError = error.message;
        console.error(`[Models] Loading ${model.id} failed:`, error);
        updateInfo();
        onPositionChanged();
    });
}

// ----------------------------------------------------------------------------------------------
// Game flow
// ----------------------------------------------------------------------------------------------

const currentSide = () => SIDES[app.game.currentPlayer];
const isAITurn = () => !app.game.gameOver && app.players[currentSide()].type !== 'human';
// Whether the player to move is the NN + MCTS AI, whose own search then feeds the eval bar and suggestions
const aiSearchesNow = () => isAITurn() && app.players[currentSide()].type === 'mcts' && app.modelState === 'ready';
// Whether the player to move is Minimax: chosen, or standing in for NN + MCTS when there is no network
const minimaxSearchesNow = () => isAITurn() && (app.players[currentSide()].type === 'minimax' ||
    (['none', 'error'].includes(app.modelState) && MINIMAX_RULESETS[app.size] === app.rules.name));
const toAttackerView = (value) => (app.game.currentPlayer === ATTACKER_PLAYER ? value : -value);

/** Put the starting position of `rules` on the board, without starting anything. */
function setUpBoard(rules) {
    app.epoch++;
    app.animating = false;
    removeFloatingPieces();
    stopMinimax(rules.name !== app.rules.name);  // no other rules of this board size have a Minimax
    app.rules = Tafl.normalizeRules(rules);
    app.size = app.rules.board_size;
    app.game = new TaflGame(app.rules);
    app.game.keepBoards = KEEP_BOARDS;
    app.history = [];
    app.lastMove = null;
    app.selected = -1;
    buildBoard();
    render();
    centerEval();
    showPlayOptions();  // the simulation sliders hold the values of this board size
}

function newGame(rules, model) {
    setUpBoard(rules);
    document.title = rulesetTitle(app.rules);
    updatePlayerOptions();
    updateHelp();
    // A model that failed to load gets another try with every new game
    if (model !== app.model || app.modelState === 'error') selectModel(model);
    updateInfo();
    savePrefs();
    onPositionChanged();
}

/** Stop everything that works on the current position (AI search, analysis). */
function invalidate() {
    app.token++;
    if (client) client.cancel();
    stopMinimax();
    app.analysisJobs = [];
    setThinking(false);
}

/** After every change of position (or of who plays): show it, then let the AI move or analyse. */
function onPositionChanged() {
    if (app.animating) return;  // playMove calls this when its animation is done
    invalidate();
    const token = app.token;
    app.selected = -1;
    app.analysis = { stats: null, nn: null };
    render();
    clearSuggestions();
    updateTurnLabels();
    updateButtons();
    if (app.game.gameOver) {
        showGameOver();
        return;
    }
    hideOverlay();
    resetEval();
    // While the menu is open the game waits; closing the menu calls this again
    if (app.paused) return;
    startAnalysis(token, aiSearchesNow());
    if (isAITurn()) {
        const bothAI = SIDES.every(s => app.players[s].type !== 'human');
        setTimeout(() => runAI(token), bothAI ? 300 : 30);
    }
}

async function runAI(token) {
    if (token !== app.token || app.animating || !isAITurn()) return;
    const config = app.players[currentSide()];
    // A move that wins at once is played without a search. Under its own rules the network gives
    // such a move a high prior (self-play trains it to), but under other rules it can miss it.
    let move = app.game.winningMove();
    if (move !== null) {
        // played below
    } else if (minimaxSearchesNow()) {
        if (config.type !== 'minimax') showStatus('No network available: the AI plays with Minimax instead.', true);
        setThinking(true);
        try {
            const result = await runMinimax(currentSide(), MINIMAX_POSITIONS[config.minimaxLevel]);
            if (token !== app.token) return;
            showMinimaxResult(result);
            move = result.move;
        } catch (error) {
            console.error('[AI] Minimax failed:', error);
        }
    } else if (config.type === 'mcts' && app.modelState === 'loading') {
        // The model's arrival calls onPositionChanged, which starts the AI again
        setThinking(true);
        return;
    } else if (config.type === 'mcts' && app.modelState === 'ready') {
        setThinking(true);
        const job = client.search(app.game, { ...app.searchParams, sims: config.simsBySize[app.size], progressMs: 200 }, (stats) => {
            if (token === app.token) showSearchStats(stats);
        });
        let result = null;
        try {
            result = await job.promise;
        } catch (error) {
            console.error('[AI] Search failed:', error);
            showStatus(`The AI's search failed: ${error.message}`, true);
        }
        if (token !== app.token) return;
        if (result && (result.cancelled || result.stopped)) return;
        if (result) {
            showSearchStats(result.stats);
            move = chooseMove(result.stats.children, app.temperature);
        }
    }
    if (token !== app.token) return;
    setThinking(false);
    if (move === null) move = fallbackMove();
    if (move !== null) await playMove(move);
}

/** A random move, for when neither the network nor Minimax can play. */
function fallbackMove() {
    const legal = app.game.legalMoves();
    if (legal.length === 0) return null;
    showStatus('The AI could not search: it plays random moves.', true);
    return legal[Math.floor(Math.random() * legal.length)];
}

/** Make a move on the board; `slide` animates the piece to its square (not after a drag and drop). */
async function playMove(move, { slide = true } = {}) {
    if (app.animating || app.game.gameOver) return;
    const epoch = app.epoch;
    app.animating = true;
    invalidate();
    app.selected = -1;
    clearSuggestions();
    render();
    const from = moveFrom(move), to = moveTo(move);
    if (slide) await slidePiece(from, to, PIECE_GLYPHS[app.game.board[from]]);
    if (epoch !== app.epoch) return;
    app.history.push({ game: app.game.clone(), lastMove: app.lastMove });
    const before = app.game.board.slice();
    const captured = app.game.makeMove(move);
    app.lastMove = move;
    render();
    flashLastMove();
    if (captured.length) {
        await fadeOutPieces(captured.map(sq => [sq, PIECE_GLYPHS[before[sq]]]));
        if (epoch !== app.epoch) return;
    }
    app.animating = false;
    onPositionChanged();
}

function undo() {
    if (app.history.length === 0) return;
    app.epoch++;
    app.animating = false;
    removeFloatingPieces();
    // Go back to the last position where a human was to move (unless nobody is human)
    const anyHuman = SIDES.some(s => app.players[s].type === 'human');
    do {
        const entry = app.history.pop();
        app.game = entry.game;
        app.lastMove = entry.lastMove;
    } while (app.history.length && anyHuman && app.players[currentSide()].type !== 'human');
    flashLastMove();
    onPositionChanged();
}

// ----------------------------------------------------------------------------------------------
// Board display and input
// ----------------------------------------------------------------------------------------------

/** Fill a table body with the squares and pieces of a game; returns {td, piece} for each square. */
function drawSquares(tbody, game) {
    const { N, isCorner, throneSq } = game;  // corners only where the king escapes to one
    const cells = [];
    tbody.innerHTML = '';
    for (let r = 0; r < N; r++) {
        const tr = document.createElement('tr');
        for (let c = 0; c < N; c++) {
            const sq = r * N + c;
            const td = document.createElement('td');
            td.classList.add((r + c) % 2 === 0 ? 'light' : 'dark');
            if (isCorner[sq]) td.classList.add('corner');
            if (sq === throneSq) td.classList.add('throne');
            const piece = document.createElement('span');
            piece.className = 'piece';
            piece.textContent = PIECE_GLYPHS[game.board[sq]] || '';
            td.appendChild(piece);
            tr.appendChild(td);
            cells.push({ td, piece });
        }
        tbody.appendChild(tr);
    }
    return cells;
}

/** The board of the current game, with its coordinates. */
function buildBoard() {
    const N = app.size;
    boardWrap.style.setProperty('--n', N);
    app.cells = drawSquares(boardEl, app.game);
    for (let sq = 0; sq < app.cells.length; sq++) {
        app.cells[sq].td.dataset.sq = sq;
        app.cells[sq].td.title = Tafl.squareName(N, sq);
    }
    const ranks = $('board-ranks');
    const files = $('board-files');
    ranks.innerHTML = '';
    files.innerHTML = '';
    for (let r = 0; r < N; r++) {
        const span = document.createElement('span');
        span.textContent = String(N - r);
        ranks.appendChild(span);
    }
    for (let c = 0; c < N; c++) {
        const span = document.createElement('span');
        span.textContent = String.fromCharCode(97 + c);
        files.appendChild(span);
    }
}

function render() {
    const g = app.game;
    const targets = new Set(app.selected >= 0 ? g.legalMovesFrom(app.selected).map(moveTo) : []);
    for (let sq = 0; sq < app.cells.length; sq++) {
        const { td, piece } = app.cells[sq];
        const p = g.board[sq];
        piece.textContent = PIECE_GLYPHS[p] || '';
        td.classList.toggle('attacker', p === ATTACKER);
        td.classList.toggle('defender', p === DEFENDER);
        td.classList.toggle('king', p === KING);
        td.classList.toggle('selected', sq === app.selected);
        td.classList.toggle('legal-move', targets.has(sq));
    }
    boardEl.className = currentSide() + (isAITurn() ? ' ai-turn' : '');
}

/** Light up the two squares of the last move; the highlight fades out by itself (styles.css). */
function flashLastMove() {
    for (const { td } of app.cells) td.classList.remove('last-move');
    if (app.lastMove === null) return;
    // Force a style recalculation, so a square that had the highlight already starts it again
    void boardEl.offsetWidth;
    app.cells[moveFrom(app.lastMove)].td.classList.add('last-move');
    app.cells[moveTo(app.lastMove)].td.classList.add('last-move');
}

function onCellClick(sq) {
    const g = app.game;
    if (app.animating || g.gameOver || isAITurn()) return;
    if (app.selected >= 0 && sq !== app.selected && !g.isOwnPiece(sq)) {
        const move = encodeMove(app.selected, sq);
        if (g.isLegalMove(move)) {
            playMove(move);
            return;
        }
    }
    app.selected = (sq !== app.selected && g.isOwnPiece(sq)) ? sq : -1;
    render();
    renderSuggestions();
}

// --- Board input through pointer events, the same for mouse, touch and pen. A press that moves
// less than a few pixels is a click (onCellClick); a press on an own piece that moves further drags
// it. The page does not rely on the browser's click events, which touch screens may delay or drop.

const DRAG_THRESHOLD_PX = 6;
let press = null;  // {pointerId, sq, x, y, token, canDrag, moved, dragging, ghost, size, over}

function squareAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const td = el && el.closest('#board td');
    return td ? Number(td.dataset.sq) : -1;
}

function onPointerDown(event) {
    if (press || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const td = event.target.closest('td');
    if (!td) return;
    const sq = Number(td.dataset.sq);
    press = {
        pointerId: event.pointerId, sq, x: event.clientX, y: event.clientY, token: app.token,
        canDrag: !app.animating && !app.game.gameOver && !isAITurn() && app.game.isOwnPiece(sq),
        moved: false, dragging: false, ghost: null, size: 0, over: -1,
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
}

function onPointerMove(event) {
    if (!press || event.pointerId !== press.pointerId) return;
    if (!press.dragging) {
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD_PX) return;
        press.moved = true;
        if (!press.canDrag || press.token !== app.token || app.animating) return;
        startDrag(event);
    }
    press.ghost.style.left = `${event.clientX - press.size / 2}px`;
    press.ghost.style.top = `${event.clientY - press.size / 2}px`;
    // Mark the square under the pointer when the piece may go there
    const sq = squareAt(event.clientX, event.clientY);
    const over = sq >= 0 && app.game.isLegalMove(encodeMove(press.sq, sq)) ? sq : -1;
    if (over !== press.over) {
        if (press.over >= 0) app.cells[press.over].td.classList.remove('drag-over');
        if (over >= 0) app.cells[over].td.classList.add('drag-over');
        press.over = over;
    }
}

function startDrag(event) {
    press.dragging = true;
    const { td } = app.cells[press.sq];
    // Keep receiving this pointer's events wherever it goes
    try { td.setPointerCapture(event.pointerId); } catch (e) { /* the window listeners still work */ }
    app.selected = press.sq;
    render();
    renderSuggestions();
    td.classList.add('drag-source');
    document.body.classList.add('dragging');
    const rect = td.getBoundingClientRect();
    press.size = rect.width;
    const ghost = document.createElement('div');
    ghost.className = 'moving-piece dragged-piece';
    ghost.textContent = PIECE_GLYPHS[app.game.board[press.sq]];
    Object.assign(ghost.style, {
        width: `${rect.width}px`, height: `${rect.height}px`, fontSize: getComputedStyle(td).fontSize,
    });
    document.body.appendChild(ghost);
    press.ghost = ghost;
}

function onPointerUp(event) {
    if (!press || event.pointerId !== press.pointerId) return;
    const { sq: from, moved, dragging, token } = press;
    const to = dragging ? squareAt(event.clientX, event.clientY) : -1;
    endPress();
    if (!dragging) {
        if (!moved) onCellClick(from);
        return;
    }
    const move = encodeMove(from, to);
    if (to >= 0 && token === app.token && !app.animating && app.game.isLegalMove(move)) {
        playMove(move, { slide: false });
        return;
    }
    // Dropped elsewhere: the piece goes back and stays selected, so a click can still move it
    render();
    renderSuggestions();
}

function onPointerCancel(event) {
    if (press && event.pointerId === press.pointerId) {
        endPress();
        render();
    }
}

function endPress() {
    if (!press) return;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    if (press.ghost) press.ghost.remove();
    boardEl.querySelectorAll('.drag-source, .drag-over').forEach(td => td.classList.remove('drag-source', 'drag-over'));
    document.body.classList.remove('dragging');
    press = null;
}

function cellRect(sq) {
    return app.cells[sq].td.getBoundingClientRect();
}

function slidePiece(from, to, glyph) {
    return new Promise((resolve) => {
        const a = cellRect(from), b = cellRect(to);
        const floating = document.createElement('div');
        floating.className = 'moving-piece';
        floating.textContent = glyph;
        Object.assign(floating.style, {
            left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px`,
            fontSize: getComputedStyle(app.cells[from].td).fontSize,
        });
        document.body.appendChild(floating);
        app.cells[from].piece.textContent = '';
        requestAnimationFrame(() => requestAnimationFrame(() => {
            floating.style.left = `${b.left}px`;
            floating.style.top = `${b.top}px`;
        }));
        setTimeout(() => {
            floating.remove();
            resolve();
        }, SLIDE_MS);
    });
}

function fadeOutPieces(list) {
    const spans = list.map(([sq, glyph]) => {
        const span = document.createElement('span');
        span.className = 'piece fading';
        span.textContent = glyph;
        app.cells[sq].td.appendChild(span);
        return span;
    });
    return new Promise((resolve) => setTimeout(() => {
        spans.forEach(s => s.remove());
        resolve();
    }, FADE_MS));
}

function removeFloatingPieces() {
    endPress();
    document.querySelectorAll('.moving-piece, #board .piece.fading').forEach(el => el.remove());
}

// ----------------------------------------------------------------------------------------------
// Evaluation and move suggestions
// ----------------------------------------------------------------------------------------------

/**
 * Start what the eval bar and the suggestions need for the current position. When the NN + MCTS
 * AI is to move (aiSearches), its own search feeds them, so no separate search is started.
 */
function startAnalysis(token, aiSearches) {
    const g = app.game;
    // One network call for the network's evaluation or suggestions, and for the outlook on the eval bar
    const wantNN = app.evalMode !== 'off' || app.policyMode === 'nn';
    const wantMCTS = !aiSearches && (app.evalMode === 'nn-mcts' || app.policyMode === 'nn-mcts');
    if (app.evalMode === 'minimax') minimaxEval();
    const needsModel = wantNN || wantMCTS || (aiSearches && app.evalMode === 'nn-mcts');
    if (app.modelState !== 'ready') {
        if (needsModel && (app.evalMode === 'nn' || app.evalMode === 'nn-mcts')) {
            setEval(null, app.modelState === 'loading' ? 'loading the model…' : 'no network for this board');
        }
        return;
    }
    if (wantNN) {
        const job = client.evaluate(g);
        app.analysisJobs.push(job.id);
        job.promise.then((res) => {
            if (token !== app.token || res.cancelled) return;
            app.analysis.nn = res.result;
            if (app.evalMode === 'nn') setEval(toAttackerView(res.result.value), 'network');
            if (app.policyMode === 'nn') renderSuggestions();
            showOutlook();
        }).catch(error => console.error('[Analysis] Network evaluation failed:', error));
    }
    if (wantMCTS) {
        if (app.evalMode === 'nn-mcts') setEval(null, 'searching…');
        const params = {
            ...app.searchParams,
            sims: app.continuous ? 0 : app.analysisSimsBySize[app.size],
            maxSims: MAX_ANALYSIS_SIMS[app.size],
            progressMs: 250,
        };
        const job = client.search(g, params, (stats) => {
            if (token === app.token && app.analysisJobs.includes(job.id)) showSearchStats(stats);
        });
        app.analysisJobs.push(job.id);
        job.promise.then((res) => {
            if (token !== app.token || res.cancelled || !app.analysisJobs.includes(job.id)) return;
            showSearchStats(res.stats, res.limitReached ? ' (limit)' : '');
        }).catch(error => console.error('[Analysis] Search failed:', error));
    }
}

/** Restart the analysis after a display setting changed, without disturbing a thinking AI. */
function refreshAnalysis() {
    updateEvalVisibility();
    if (app.paused || app.animating || app.game.gameOver) return;
    if (aiSearchesNow()) {
        if (app.evalMode === 'nn-mcts') {
            if (app.analysis.stats) showSearchStats(app.analysis.stats);
            else setEval(null, 'searching…');
        }
        startAnalysisExtras();
        renderSuggestions();
        return;
    }
    if (client && app.analysisJobs.length) client.cancel(app.analysisJobs);
    app.analysisJobs = [];
    app.analysis = { stats: null, nn: null };
    clearSuggestions();
    resetEval();
    startAnalysis(app.token, false);
}

/** On an AI's turn: the evaluation of the network or Minimax, if the eval bar or suggestions show one. */
function startAnalysisExtras() {
    const token = app.token;
    if (app.evalMode === 'minimax') minimaxEval();
    if (app.evalMode === 'off' && app.policyMode !== 'nn') return;
    const show = (result) => {
        if (app.evalMode === 'nn') setEval(toAttackerView(result.value), 'network');
        if (app.policyMode === 'nn') renderSuggestions();
        showOutlook();
    };
    if (app.analysis.nn) {
        show(app.analysis.nn);
    } else if (app.modelState === 'ready') {
        const job = client.evaluate(app.game);
        app.analysisJobs.push(job.id);
        job.promise.then((res) => {
            if (token !== app.token || res.cancelled) return;
            app.analysis.nn = res.result;
            show(res.result);
        }).catch(error => console.error('[Analysis] Network evaluation failed:', error));
    }
}

function showSearchStats(stats, suffix = '') {
    app.analysis.stats = stats;
    if (app.evalMode === 'nn-mcts') {
        setEval(toAttackerView(stats.value), `${stats.visits} ${stats.visits === 1 ? 'visit' : 'visits'}${suffix}`);
    }
    if (app.policyMode === 'nn-mcts') renderSuggestions();
}

/** Evaluate the current position with a Minimax search, for the eval bar. */
async function minimaxEval() {
    const user = minimaxSearchesNow() ? currentSide() : 'evalBar';
    setEval(null, minimax[user] && minimax[user].ready ? 'searching…' : 'loading Minimax…');
    // A search of this position that is already running shows its result when it is done: that of
    // the AI to move, or an earlier one for the eval bar
    if (user !== 'evalBar' || (minimax.evalBar && minimax.evalBar.busy)) return;
    const token = app.token;
    try {
        const result = await runMinimax('evalBar', MINIMAX_EVAL_POSITIONS);
        if (token === app.token) showMinimaxResult(result);
    } catch (error) {
        console.error('[Analysis] Minimax failed:', error);
        if (token === app.token && app.evalMode === 'minimax') setEval(null, 'Minimax failed');
    }
}

function showMinimaxResult({ score, winChance, depth }) {
    if (app.evalMode !== 'minimax') return;
    const value = toAttackerView(2 * winChance - 1);
    // A score of ±(30000 - n) is a proven win in n moves (the moves of both sides counted)
    const movesToWin = 30000 - Math.abs(score);
    const text = movesToWin < 1000 ? `${value > 0 ? 'attackers' : 'defenders'} win in ${movesToWin}` : null;
    setEval(value, `Minimax, depth ${depth}`, text);
}

function updateEvalVisibility() {
    $('AI-eval').classList.toggle('hidden', app.evalMode === 'off');
}

function resetEval() {
    setEval(null, '');
    showOutlook();
}

// The network's outlook, shown when the pointer is on the eval bar (or after a tap on it): the
// endings the network expects, most likely first, and the moves (plies) it expects the game to last
const ENDING_TEXT = {
    king_escaped: 'King escapes',
    exit_fort: 'Exit fort',
    attackers_blocked: "Attackers can't move",
    king_captured: 'King captured',
    encircled: 'Encirclement',
    defenders_blocked: "Defenders can't move",
    repetition: 'Repetition',
};

function endingText(ending) {
    if (ending === 'move_limit') {
        // Training stops games at max_game_length plies (a draw); the page does not
        const limit = app.model && app.model.desc.max_game_length;
        return limit ? `Over ${limit} moves` : 'A very long game';
    }
    return ENDING_TEXT[ending];
}

function showOutlook() {
    const nn = app.analysis.nn;
    const list = $('outlook-endings');
    list.innerHTML = '';
    let text;
    if (app.game.gameOver) text = 'The game is over.';
    else if (app.modelState !== 'ready') text = app.modelState === 'loading' ? 'Loading the model…' : 'No network for this board.';
    else if (!nn || !nn.ending) text = 'Thinking…';
    if (text) {
        $('outlook-moves').textContent = text;
        return;
    }
    const left = Math.max(1, Math.round(nn.movesLeft));
    $('outlook-moves').innerHTML = '<span>Moves left</span><span></span>';
    $('outlook-moves').children[1].textContent = `about ${left}`;
    const endings = nn.ending.filter(e => e.p >= 0.005).sort((a, b) => b.p - a.p);
    for (const { ending, p } of endings) {
        const li = document.createElement('li');
        li.innerHTML = '<span class="outlook-what"></span><span class="outlook-p"></span>';
        li.children[0].textContent = endingText(ending);
        li.children[1].textContent = `${Math.round(p * 100)} %`;
        list.appendChild(li);
    }
}

/**
 * A chess-like score in pawns from a value in [-1, 1], by the "centipawn" conversion of Leela Chess
 * Zero: 90 · tan(1.5637541897 · q) centipawns. Its constants make the scores look like a chess
 * engine's pawn scale: +1 at q = 0.54, +5 at q = 0.89, and at most ±128 (at q = ±1).
 */
function chessScore(value) {
    return 0.9 * Math.tan(1.5637541897 * value);
}

/**
 * Show an evaluation from the attackers' side (+1 attackers win), or null for none. Without a value
 * the bar stays where the last one put it, dimmed, so a new search moves it on from there.
 * The number shown is a chess-like score made from the value; `text` replaces it (for a proven win
 * and a finished game).
 */
function setEval(value, detail, text = null) {
    updateEvalVisibility();
    const valueEl = $('eval-value');
    const bar = $('eval-bar');
    const missing = value === null || value === undefined || Number.isNaN(value);
    bar.classList.toggle('stale', missing);
    if (missing) {
        valueEl.textContent = '–';
    } else {
        const score = chessScore(value);
        valueEl.textContent = text || `${score >= 0 ? '+' : ''}${score.toFixed(Math.abs(score) < 10 ? 2 : 1)}`;
        bar.style.left = `${((Math.max(-1, Math.min(1, value)) + 1) / 2) * 100}%`;
    }
    // The value itself (-1 to +1) is in the outlook card
    $('outlook-value').children[1].textContent = missing ? '–' : `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
    $('eval-detail').textContent = detail || '';
}

/** Put the eval bar back in the middle: for a new game, or another kind of evaluation. */
function centerEval() {
    $('eval-bar').style.left = '50%';
}

function clearSuggestions() {
    boardEl.querySelectorAll('.policy-overlay').forEach(el => el.remove());
}

/**
 * Move suggestions: with a piece selected, the share of each of its moves; otherwise each piece's
 * share of all moves. With a search, also the best value for the side to move.
 */
function renderSuggestions() {
    clearSuggestions();
    if (app.policyMode === 'off' || app.game.gameOver) return;
    let entries;
    if (app.policyMode === 'nn-mcts') {
        if (!app.analysis.stats) return;
        const ch = app.analysis.stats.children;
        // With 1 simulation no child has been visited yet; show the network priors, as chooseMove does
        const hasVisits = ch.some(c => c.visits > 0);
        entries = ch.map(c => ({ move: c.move, weight: hasVisits ? c.visits : c.prior, q: c.q }));
    } else {
        if (!app.analysis.nn) return;
        entries = app.analysis.nn.children.map(c => ({ move: c.move, weight: c.prior, q: null }));
    }
    const total = entries.reduce((sum, e) => sum + e.weight, 0);
    if (total <= 0) return;
    const shown = new Map();  // square -> {weight, q}
    for (const e of entries) {
        const from = moveFrom(e.move);
        let sq;
        if (app.selected >= 0) {
            if (from !== app.selected) continue;
            sq = moveTo(e.move);
        } else {
            sq = from;
        }
        const s = shown.get(sq) || { weight: 0, q: null };
        s.weight += e.weight;
        if (e.q !== null && e.weight > 0 && (s.q === null || e.q > s.q)) s.q = e.q;
        shown.set(sq, s);
    }
    for (const [sq, s] of shown) {
        const share = (s.weight / total) * 100;
        if (share < 0.5) continue;
        const overlay = document.createElement('div');
        overlay.className = 'policy-overlay';
        // The move's score from the attackers' side, as on the eval bar
        const score = s.q === null ? null : chessScore(toAttackerView(s.q));
        const q = score === null ? '' : `${score >= 0 ? '+' : ''}${score.toFixed(1)} `;
        overlay.textContent = q ? `${q}(${Math.round(share)}%)` : `${Math.round(share)}%`;
        app.cells[sq].td.appendChild(overlay);
    }
}

// ----------------------------------------------------------------------------------------------
// Minimax AI (C++/WebAssembly, the folder engine/)
// ----------------------------------------------------------------------------------------------

// The workers that run Minimax: {worker, ready, busy} for 'attacker', 'defender' and 'evalBar'. A
// worker is ready when it has loaded the engine and its network (up to 13 MB), and busy while it
// searches. It remembers what it found out earlier in the game. Each user has its own, because a weak
// player would otherwise find the good moves of a deeper search in that memory (70 to 90 MB each).
const minimax = {};

/**
 * Search the current position with Minimax for one of its users, visiting this many positions.
 * Resolves with {move, score, winChance, depth, ...} (see `search` in engine/tafl_engine.js), or
 * never, if the position changes before the search is done.
 */
function runMinimax(user, positions) {
    return new Promise((resolve, reject) => {
        const token = app.token;
        const moves = [...app.history.map(entry => entry.lastMove), app.lastMove].filter(move => move !== null);
        const game = { size: app.size, rules: app.rules.name };
        if (!minimax[user]) {
            minimax[user] = { worker: new Worker('engine/engine_worker.js'), ready: false, busy: false };
            // Searching a single position makes the worker load. The real search is sent after that,
            // so a change of position before it needs no new worker, which would download it all again
            minimax[user].worker.postMessage({ ...game, moves: [], nodes: 1 });
        }
        const search = minimax[user];
        const start = () => {
            search.worker.postMessage({ ...game, moves, nodes: positions });
            search.busy = true;
        };
        const fail = (message) => {
            search.worker.terminate();
            delete minimax[user];  // the next search tries again with a new worker
            reject(new Error(message));
        };
        search.worker.onerror = (event) => fail(event.message || 'The Minimax worker failed to start');
        search.worker.onmessage = ({ data }) => {
            if (data.error) {
                fail(data.error);
            } else if (search.busy) {
                search.busy = false;
                resolve(data.result);
            } else {
                search.ready = true;
                if (token !== app.token) return;
                if (app.evalMode === 'minimax') setEval(null, 'searching…');
                start();
            }
        };
        if (search.ready) start();
    });
}

/** End the running Minimax searches, which only works by ending their workers; or end all workers. */
function stopMinimax(all = false) {
    for (const user of Object.keys(minimax)) {
        if (!all && !minimax[user].busy) continue;
        minimax[user].worker.terminate();
        delete minimax[user];
    }
}

// ----------------------------------------------------------------------------------------------
// Labels, panels and controls
// ----------------------------------------------------------------------------------------------

let thinkingTimer = null;

function setSideLabel(i, type) {
    const label = $(`${SIDES[i]}-label`);
    label.querySelector('.side-name').textContent = `${SIDE_NAMES[i]}:`;
    label.querySelector('.side-type').textContent = type;
}

function updateTurnLabels() {
    SIDES.forEach((side, i) => {
        setSideLabel(i, app.players[side].type === 'human' ? 'Human' : 'AI');
        $(`${side}-label`).classList.toggle('active-player', !app.game.gameOver && app.game.currentPlayer === i);
    });
}

function setThinking(on) {
    clearInterval(thinkingTimer);
    thinkingTimer = null;
    if (!app.game) return;
    updateTurnLabels();
    if (!on) return;
    const i = app.game.currentPlayer;
    let dots = 0;
    const draw = () => {
        const search = minimax[SIDES[i]];
        setSideLabel(i, `${search && !search.ready ? 'Loading' : 'AI'}${'.'.repeat(1 + (dots++ % 3))}`);
    };
    draw();
    thinkingTimer = setInterval(draw, 400);
}

function showGameOver() {
    const g = app.game;
    const winner = g.winner === null ? null : g.winner === ATTACKER_PLAYER ? 'Attackers' : 'Defenders';
    const count = app.rules.repetition_count;
    const reason = {
        king_escaped: `The king escaped to ${app.rules.king_goal === 'corner' ? 'a corner' : 'the edge'}.`,
        king_captured: 'The king was captured.',
        exit_fort: 'The king is in an exit fort that cannot be broken.',
        encircled: 'The attackers have encircled every defender.',
        repetition: `The same position occurred for the ${ordinal(count)} time.`,
        attackers_blocked: 'The attackers cannot move.',
        defenders_blocked: 'The defenders cannot move.',
    }[g.endReason] || '';
    $('winMessage').innerHTML = `${winner ? `${winner} win!` : 'Draw!'}<small>${reason} Click to see the board.</small>`;
    $('overlay').classList.remove('hidden');
    const result = g.winner === null ? 0 : g.winner === ATTACKER_PLAYER ? 1 : -1;
    setEval(result, 'game over', ['defenders won', 'draw', 'attackers won'][result + 1]);
    showOutlook();
}

function hideOverlay() {
    $('overlay').classList.add('hidden');
}

let statusTimer = null;

function showStatus(text, isError = false, ms = 8000) {
    const el = $('status-line');
    el.textContent = text;
    el.classList.toggle('error', isError);
    el.classList.remove('hidden');
    clearTimeout(statusTimer);
    if (ms) statusTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

/** The line above the board: variant, rules, model, and a warning if the model's rules differ. */
function updateInfo() {
    $('variant-label').textContent = `${rulesetTitle(app.rules)} ${app.size}×${app.size}`;
    $('rules-label').textContent = rulesSummary(app.rules);
    let modelText;
    if (!app.model) modelText = 'no network model for this board size';
    else {
        modelText = `AI: ${app.model.name}`;
        if (app.modelState === 'loading') modelText += ' (loading…)';
        if (app.modelState === 'error') modelText += ' (failed to load)';
    }
    $('model-label').textContent = `· ${modelText}`;
    const warning = $('model-warning');
    const diffs = app.model ? rulesDifferences(app.rules, app.model.rules) : [];
    warning.classList.toggle('hidden', diffs.length === 0);
    warning.textContent = diffs.length
        ? `⚠ The model was trained with ${rulesetTitle(app.model.rules)}: ${diffs.join(', ')}.` : '';
    if (app.modelState === 'error') showStatus(`The model failed to load: ${app.modelError}`, true, 0);
    else if (app.modelState === 'ready' && $('status-line').classList.contains('error')) $('status-line').classList.add('hidden');
    fillModelSelect($('model-select'), app.size, app.model);
    const note = modelNote(app.model) + (app.msPerCall ? ` One network call takes ${app.msPerCall.toFixed(1)} ms here.` : '');
    $('model-note').textContent = note;
}

function updateHelp() {
    const list = $('rules-text');
    list.innerHTML = '';
    for (const text of rulesList(app.rules)) {
        const li = document.createElement('li');
        li.textContent = text;
        list.appendChild(li);
    }
}

function updateButtons() {
    $('undo-btn').disabled = app.history.length === 0;
}

function fillModelSelect(select, size, selected) {
    const models = modelsForSize(size);
    select.innerHTML = '';
    if (models.length === 0) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'No model for this board size';
        select.appendChild(option);
        select.disabled = true;
        return;
    }
    select.disabled = false;
    for (const m of models) {
        const option = document.createElement('option');
        option.value = m.id;
        option.textContent = `${m.name} (${rulesetTitle(m.rules)})`;
        select.appendChild(option);
    }
    select.value = selected && selected.size === size ? selected.id : models[0].id;
}

/**
 * Offer in a player menu the AIs that can play these rules (Minimax only with its network, NN + MCTS
 * only with a model for the board size) and select `type` there, or the player that replaces it when
 * it cannot. Returns the selected type.
 */
function offerPlayerTypes(select, rules, type) {
    const hasModel = modelsForSize(rules.board_size).length > 0 && client !== null;
    const mctsOption = select.querySelector('option[value="mcts"]');
    mctsOption.disabled = !hasModel;
    mctsOption.textContent = hasModel ? 'AI: NN + MCTS' : 'AI: NN + MCTS (no model)';
    const hasMinimax = offerMinimax(select, rules, 'AI: Minimax');
    if (type === 'minimax' && !hasMinimax) type = hasModel ? 'mcts' : 'human';
    if (type === 'mcts' && !hasModel) type = 'human';
    select.value = type;
    return type;
}

/** Enable a menu's Minimax option if Minimax plays these rules, else say in it which ones it plays. */
function offerMinimax(select, rules, label) {
    const name = MINIMAX_RULESETS[rules.board_size];
    const option = select.querySelector('option[value="minimax"]');
    option.disabled = rules.name !== name;
    option.textContent = option.disabled ? `${label} (${RULESET_INFO[name].title} only)` : label;
    return !option.disabled;
}

function updatePlayerOptions() {
    for (const side of SIDES) {
        app.players[side].type = offerPlayerTypes($(`${side}-type`), app.rules, app.players[side].type);
        updateDifficultyVisibility(side);
    }
    offerMinimax($('eval-mode-select'), app.rules, 'Minimax');
    $('eval-mode-select').value = app.evalMode;
}

function updateDifficultyVisibility(side) {
    const type = app.players[side].type;
    $(`${side}-mcts-difficulty-container`).classList.toggle('hidden', type !== 'mcts');
    $(`${side}-minimax-difficulty-container`).classList.toggle('hidden', type !== 'minimax');
}

function updateSearchControls() {
    const p = app.searchParams;
    $('cpuct-slider').value = p.cPuct;
    $('cpuct-value').textContent = p.cPuct.toFixed(2);
    $('fpu-reduction-slider').value = p.fpuReduction;
    $('fpu-reduction-value').textContent = p.fpuReduction.toFixed(2);
    $('discount-slider').value = p.discount;
    $('discount-value').textContent = p.discount.toFixed(3);
}

// The help and settings panels; the main menu opens and closes on its own (openMenu, closeMenu)
const PANELS = '.panel:not(#menuText)';

function openPanel(id) {
    for (const panel of document.querySelectorAll(PANELS)) {
        panel.classList.toggle('hidden', panel.id !== id || !panel.classList.contains('hidden'));
    }
}

function closePanels() {
    document.querySelectorAll(PANELS).forEach(p => p.classList.add('hidden'));
}

// --- Main menu: the set-up of the next game. The page opens here; while it is open, the game waits.
// Nothing in it changes the game being played; "Start game" starts a new one with its choices.

const newGameForm = {
    rules: app.rules,
    // A network chosen in the Settings panel stays until the rules change
    model: () => (app.model && newGameForm.rules.name === app.rules.name ? app.model : defaultModelFor(newGameForm.rules)),
};

/** The pictures of the board sizes: each shows the start of the rule set its size starts with. */
function drawBoardChoices() {
    for (const label of document.querySelectorAll('#ng-size label')) {
        const size = label.querySelector('input').value;
        drawSquares(label.querySelector('tbody'), new TaflGame(RULESETS[DEFAULT_RULESETS[size]]));
    }
}

/** A radio button of the menu's players: group 'player' (human, machine) or 'ai' (minimax, mcts). */
const playerRadio = (side, group, value) => document.querySelector(`input[name="ng-${side}-${group}"][value="${value}"]`);

/** The player the menu has chosen for a side: 'human', 'minimax' or 'mcts'. */
function menuPlayerType(side) {
    if (playerRadio(side, 'player', 'human').checked) return 'human';
    return playerRadio(side, 'ai', 'minimax').checked ? 'minimax' : 'mcts';
}

const menuIsOpen = () => !$('menuText').classList.contains('hidden');

function openMenu() {
    closePanels();
    if (!app.paused) {
        app.paused = true;
        invalidate();  // stop the AI and the analysis
    }
    document.querySelector(`#ng-size input[value="${app.size}"]`).checked = true;
    newGameForm.rules = app.rules;
    for (const side of SIDES) {
        const p = app.players[side];
        playerRadio(side, 'player', p.type === 'human' ? 'human' : 'machine').checked = true;
        if (p.type !== 'human') playerRadio(side, 'ai', p.type).checked = true;
        setSimSlider(`ng-${side}-sims`, `ng-${side}-sims-value`, p.simsBySize[app.size]);
        setMinimaxSlider(`ng-${side}-positions`, `ng-${side}-positions-value`, p.minimaxLevel);
    }
    $('ng-eval').checked = app.evalMode !== 'off';
    $('ng-suggestions').checked = app.policyMode !== 'off';
    updateMenuOptions();
    updateMenuNotes();
    // Before the first game there is nothing to go back to
    $('menu-close').classList.toggle('hidden', !app.started);
    $('menu-back').classList.toggle('hidden', !app.started);
    $('menuText').classList.toggle('over-game', app.started);
    $('menuText').querySelector('.panel-content').classList.remove('pending');
    $('menuText').classList.remove('hidden');
}

/** Back to the game, which goes on where it stopped. */
function closeMenu() {
    if (!app.started) return;
    $('menuText').classList.add('hidden');
    app.paused = false;
    onPositionChanged();
}

/** The players the menu offers for its rule set; keeps what is chosen where it can. */
function updateMenuOptions() {
    const rules = newGameForm.rules;
    const hasMinimax = rules.name === MINIMAX_RULESETS[rules.board_size];
    const hasModel = modelsForSize(rules.board_size).length > 0 && client !== null;
    for (const side of SIDES) {
        const minimax = playerRadio(side, 'ai', 'minimax');
        const mcts = playerRadio(side, 'ai', 'mcts');
        minimax.disabled = !hasMinimax;
        mcts.disabled = !hasModel;
        $(`ng-${side}-minimax-info`).textContent = 'A Minimax alpha-beta pruning engine, inspired by the chess engine Stockfish. ' +
            'It judges positions with a small and fast neural network, allowing it to look many moves ahead. ' +
            "Minimax is a more rigid algorithm, that tries to find a move that cannot be refuted by the opponent, " +
            "assuming 'perfect' play. Its pruning algorithm discards refuted lines as early as possible.";
        $(`ng-${side}-mcts-info`).textContent = 'A Monte Carlo Tree Search (MCTS) engine, inspired by AlphaZero, ' +
            'and trained on millions of games played against itself. ' +
            'A large neural network both decides what moves look promising to explore next, and judges the outcomes. ' +
            "It employs a far more expensive neural network than the Minimax engine. " +
            "It can therefore only evaluate some thousands of new positions per second, " +
            "relying instead on the positions it chooses to explore being the more critical ones. " +
            "Unlike Minimax, which disregards a move from a single refutation far into the future, " +
            "MCTS tries out moves in a more dynamic fashion, and picks the one that looked best 'on average'. " +
            "This is closer to how a human would play a game than Minimax.";
        // The other AI replaces one that cannot play these rules; without any, a human plays
        if (!hasMinimax && hasModel) mcts.checked = true;
        if (!hasModel && hasMinimax) minimax.checked = true;
        playerRadio(side, 'player', 'machine').disabled = !hasMinimax && !hasModel;
        if (!hasMinimax && !hasModel) playerRadio(side, 'player', 'human').checked = true;
        const type = menuPlayerType(side);
        $(`ng-${side}-ai`).classList.toggle('hidden', type === 'human');
        $(`ng-${side}-mcts`).classList.toggle('hidden', type !== 'mcts');
        $(`ng-${side}-minimax`).classList.toggle('hidden', type !== 'minimax');
    }
}

function startGameFromMenu() {
    for (const side of SIDES) {
        const p = app.players[side];
        p.type = menuPlayerType(side);
        p.simsBySize[newGameForm.rules.board_size] = readSimSlider(`ng-${side}-sims`);
        p.minimaxLevel = Number($(`ng-${side}-positions`).value);
    }
    // The menu only turns them on and off. MCTS scores every move and knows all rule sets; one search feeds both
    app.evalMode = $('ng-eval').checked ? 'nn-mcts' : 'off';
    app.policyMode = $('ng-suggestions').checked ? 'nn-mcts' : 'off';
    $('menuText').classList.add('hidden');
    app.started = true;
    app.paused = false;
    newGame(newGameForm.rules, newGameForm.model());
}

/** The screen with the rule sets of the menu's board size, each as a card; a click chooses one. */
function openRulesScreen() {
    const size = newGameForm.rules.board_size;
    $('rules-screen-title').textContent = `Rules for the ${size}×${size} board`;
    const list = $('ruleset-list');
    list.innerHTML = '';
    for (const [name, info] of Object.entries(RULESET_INFO)) {
        if (RULESETS[name].board_size !== size) continue;
        const card = document.createElement('div');
        card.className = 'ruleset-card';
        card.dataset.ruleset = name;
        card.classList.toggle('chosen', name === newGameForm.rules.name);
        card.innerHTML = `
            <table class="squares small" aria-hidden="true"><tbody></tbody></table>
            <div>
                <button class="ruleset-title">${info.title}</button>
                ${info.like ? `<div>Like ${RULESET_INFO[info.like].title}, except:</div>` : ''}
                <ul>${info.points.map(point => `<li>${point}</li>`).join('')}</ul>
                <div class="hint">${info.source} Defenders win ${info.defenders}.</div>
            </div>`;
        drawSquares(card.querySelector('tbody'), new TaflGame(RULESETS[name]));
        card.addEventListener('click', () => {
            chooseMenuRules(RULESETS[name]);
            $('rulesScreen').classList.add('hidden');
        });
        list.appendChild(card);
    }
    $('rulesScreen').classList.remove('hidden');
    $('rulesScreen').scrollTop = 0;
}

/** Set the menu to these rules. */
function chooseMenuRules(rules) {
    newGameForm.rules = rules;
    updateMenuOptions();
    updateMenuNotes();
}

/** The name of the menu's rules, and a warning if MCTS cannot play them or was not trained with them. */
function updateMenuNotes() {
    const rules = newGameForm.rules;
    const model = newGameForm.model();
    $('ng-ruleset-name').textContent = rulesetTitle(rules);
    const warning = $('ng-warning');
    warning.textContent = !client ? 'MCTS cannot run here: the search worker could not start (open the page through a web server).'
        : app.manifestError ? `The list of MCTS networks could not be loaded (${app.manifestError}).`
        : !model ? 'MCTS has no network for this board size.'
        : !Tafl.rulesEqual(model.rules, rules) ? `MCTS was trained with ${rulesetTitle(model.rules)}. It plays these rules too, but not as well.`
        : '';
    warning.classList.toggle('hidden', warning.textContent === '');
}

// On phones the player and analysis menus move into the Settings panel, so the board, the players
// and one row of buttons fit on the screen. The same elements move, so their handlers stay.
const phoneLayout = window.matchMedia('(max-width: 768px)');

function placePlayOptions() {
    const options = $('play-options');
    if (phoneLayout.matches) $('settings-play-slot').appendChild(options);
    else $('buttons-container').insertBefore(options, $('help-container'));
}

// ----------------------------------------------------------------------------------------------
// Preferences (kept in this browser only)
// ----------------------------------------------------------------------------------------------

function loadPrefs() {
    try {
        return JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
    } catch (e) {
        return {};
    }
}

function savePrefs() {
    try {
        localStorage.setItem(PREFS_KEY, JSON.stringify({
            ruleset: app.rules.name,
            modelBySize: app.modelBySize,
            players: app.players,
            evalMode: app.evalMode,
            policyMode: app.policyMode,
            temperature: app.temperature,
            analysisSimsBySize: app.analysisSimsBySize,
            continuous: app.continuous,
        }));
    } catch (e) {
        // Private windows and blocked storage: nothing is remembered, which is fine
    }
}

function applyPrefs(prefs) {
    // Simulations are kept per board size (older preferences had one count for all sizes; those
    // are ignored, so the defaults apply)
    const readSims = (target, saved) => {
        for (const size of Object.keys(DEFAULT_SIMS)) {
            if (saved && Number.isFinite(saved[size]) && saved[size] > 0) target[size] = snapSims(saved[size]);
        }
    };
    for (const side of SIDES) {
        const p = prefs.players && prefs.players[side];
        if (!p) continue;
        if (['human', 'mcts', 'minimax'].includes(p.type)) app.players[side].type = p.type;
        readSims(app.players[side].simsBySize, p.simsBySize);
        if (MINIMAX_POSITIONS[p.minimaxLevel]) app.players[side].minimaxLevel = p.minimaxLevel;
    }
    if (['off', 'minimax', 'nn', 'nn-mcts'].includes(prefs.evalMode)) app.evalMode = prefs.evalMode;
    if (['off', 'nn', 'nn-mcts'].includes(prefs.policyMode)) app.policyMode = prefs.policyMode;
    if (Number.isFinite(prefs.temperature)) app.temperature = prefs.temperature;
    readSims(app.analysisSimsBySize, prefs.analysisSimsBySize);
    app.continuous = Boolean(prefs.continuous);
    if (prefs.modelBySize && typeof prefs.modelBySize === 'object') app.modelBySize = { ...prefs.modelBySize };
    showPlayOptions();
    $('temperature-slider').value = app.temperature;
    $('temperature-value').textContent = app.temperature.toFixed(2);
    $('continuous-eval-toggle').checked = app.continuous;
}

/**
 * Show the players, their strength, the eval bar, the suggestions and the analysis simulations
 * (those of the current board size) in the menus below the board and in the settings.
 */
function showPlayOptions() {
    for (const side of SIDES) {
        const p = app.players[side];
        $(`${side}-type`).value = p.type;
        setSimSlider(`${side}-mcts-difficulty`, `${side}-mcts-value`, p.simsBySize[app.size]);
        setMinimaxSlider(`${side}-minimax-difficulty`, `${side}-minimax-value`, p.minimaxLevel);
        updateDifficultyVisibility(side);
    }
    $('eval-mode-select').value = app.evalMode;
    $('policy-mode-select').value = app.policyMode;
    setSimSlider('mcts-simulations-slider', 'mcts-simulations-value', app.analysisSimsBySize[app.size]);
}

// ----------------------------------------------------------------------------------------------
// Event handlers
// ----------------------------------------------------------------------------------------------

function bindEvents() {
    // Presses are handled as pointer events (onPointerDown). Clicks without a pointer behind them
    // (detail 0: from scripts or assistive technology) still work.
    boardEl.addEventListener('click', (event) => {
        const td = event.target.closest('td');
        if (td && event.detail === 0) onCellClick(Number(td.dataset.sq));
    });
    boardEl.addEventListener('pointerdown', onPointerDown);
    boardEl.addEventListener('mousedown', (event) => event.preventDefault());

    for (const side of SIDES) {
        $(`${side}-type`).addEventListener('change', (event) => {
            app.players[side].type = event.target.value;
            updateDifficultyVisibility(side);
            savePrefs();
            onPositionChanged();
        });
        $(`${side}-mcts-difficulty`).addEventListener('input', () => {
            const sims = readSimSlider(`${side}-mcts-difficulty`);
            app.players[side].simsBySize[app.size] = sims;
            $(`${side}-mcts-difficulty`).setAttribute('aria-valuetext', String(sims));
            $(`${side}-mcts-value`).textContent = sims;
            savePrefs();
        });
        $(`${side}-minimax-difficulty`).addEventListener('input', (event) => {
            app.players[side].minimaxLevel = Number(event.target.value);
            setMinimaxSlider(`${side}-minimax-difficulty`, `${side}-minimax-value`, app.players[side].minimaxLevel);
            savePrefs();
        });
    }

    $('eval-mode-select').addEventListener('change', (event) => {
        app.evalMode = event.target.value;
        savePrefs();
        resetEval();
        centerEval();
        refreshAnalysis();
    });
    $('policy-mode-select').addEventListener('change', (event) => {
        app.policyMode = event.target.value;
        savePrefs();
        if (app.policyMode === 'off') clearSuggestions();
        refreshAnalysis();
    });

    $('undo-btn').addEventListener('click', undo);
    $('restart-btn').addEventListener('click', () => newGame(app.rules, app.model));
    $('menu-btn').addEventListener('click', openMenu);
    $('help-btn').addEventListener('click', () => openPanel('helpText'));
    $('settings-btn').addEventListener('click', () => openPanel('settingsText'));
    document.querySelectorAll('[data-close]').forEach(el => {
        el.addEventListener('click', () => $(el.dataset.close).classList.add('hidden'));
    });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        if (!$('rulesScreen').classList.contains('hidden')) $('rulesScreen').classList.add('hidden');
        else if (menuIsOpen()) closeMenu();
        else closePanels();
    });
    $('overlay').addEventListener('click', hideOverlay);
    // The outlook shows on hover; a tap (on touch screens) shows it until the next tap elsewhere
    $('AI-eval').addEventListener('click', () => $('AI-eval').classList.toggle('show-outlook'));
    document.addEventListener('pointerdown', (event) => {
        if (!event.target.closest('#AI-eval')) $('AI-eval').classList.remove('show-outlook');
        for (const icon of document.querySelectorAll('.info-icon.open')) {
            if (icon !== event.target) icon.classList.remove('open');
        }
    });
    // The same for the "i" of Minimax and MCTS in the main menu
    for (const icon of document.querySelectorAll('.info-icon')) {
        icon.addEventListener('click', () => icon.classList.toggle('open'));
    }

    // Main menu
    $('ng-size').addEventListener('change', (event) => {
        const size = Number(event.target.value);
        for (const side of SIDES) {
            setSimSlider(`ng-${side}-sims`, `ng-${side}-sims-value`, app.players[side].simsBySize[size]);
        }
        chooseMenuRules(RULESETS[DEFAULT_RULESETS[size]]);
    });
    $('change-rules').addEventListener('click', openRulesScreen);
    for (const side of SIDES) {
        $(`ng-${side}`).addEventListener('change', updateMenuOptions);
        $(`ng-${side}-sims`).addEventListener('input', () => {
            const sims = readSimSlider(`ng-${side}-sims`);
            $(`ng-${side}-sims`).setAttribute('aria-valuetext', String(sims));
            $(`ng-${side}-sims-value`).textContent = sims;
        });
        $(`ng-${side}-positions`).addEventListener('input', (event) => {
            setMinimaxSlider(`ng-${side}-positions`, `ng-${side}-positions-value`, Number(event.target.value));
        });
    }
    $('ng-start').addEventListener('click', startGameFromMenu);
    $('menu-back').addEventListener('click', closeMenu);
    $('menu-close').addEventListener('click', closeMenu);

    // Settings panel
    $('model-select').addEventListener('change', (event) => {
        const model = findModel(event.target.value);
        if (model && model !== app.model) {
            selectModel(model);
            savePrefs();
        }
    });
    $('temperature-slider').addEventListener('input', (event) => {
        app.temperature = Number(event.target.value);
        $('temperature-value').textContent = app.temperature.toFixed(2);
        savePrefs();
    });
    $('mcts-simulations-slider').addEventListener('input', () => {
        const sims = readSimSlider('mcts-simulations-slider');
        $('mcts-simulations-slider').setAttribute('aria-valuetext', String(sims));
        $('mcts-simulations-value').textContent = sims;
    });
    $('mcts-simulations-slider').addEventListener('change', () => {
        const sims = readSimSlider('mcts-simulations-slider');
        app.analysisSimsBySize[app.size] = sims;
        $('mcts-simulations-slider').setAttribute('aria-valuetext', String(sims));
        $('mcts-simulations-value').textContent = sims;
        savePrefs();
        refreshAnalysis();
    });
    $('continuous-eval-toggle').addEventListener('change', (event) => {
        app.continuous = event.target.checked;
        savePrefs();
        refreshAnalysis();
    });
    const searchSlider = (id, key, digits) => {
        $(`${id}-slider`).addEventListener('input', (event) => {
            app.searchParams[key] = Number(event.target.value);
            $(`${id}-value`).textContent = app.searchParams[key].toFixed(digits);
        });
        $(`${id}-slider`).addEventListener('change', refreshAnalysis);
    };
    searchSlider('cpuct', 'cPuct', 2);
    searchSlider('fpu-reduction', 'fpuReduction', 2);
    searchSlider('discount', 'discount', 3);
    $('reset-search').addEventListener('click', () => {
        app.searchParams = modelSearchSettings(app.model && app.model.desc);
        updateSearchControls();
        refreshAnalysis();
    });
}

// ----------------------------------------------------------------------------------------------
// Start
// ----------------------------------------------------------------------------------------------

async function init() {
    placePlayOptions();
    phoneLayout.addEventListener('change', placePlayOptions);
    const prefs = loadPrefs();
    applyPrefs(prefs);
    bindEvents();
    drawBoardChoices();
    if (!client) showStatus('The search worker could not start; open the page through a web server (python3 serve.py).', true, 0);
    try {
        await loadManifest();
    } catch (error) {
        console.error('[Models]', error);
        app.manifestError = error.message;
        showStatus(`Could not load the model list: ${error.message}`, true, 0);
    }
    // The page opens at the menu, set to the rules of the last game; the board behind shows them
    setUpBoard(RULESETS[prefs.ruleset] || app.rules);
    openMenu();
}

init();
