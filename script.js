/**
 * The page: board display, input, game flow, AI players, evaluation bar and move suggestions.
 *
 * The game itself is a TaflGame (tafl.js); the DOM only shows it. The network and the tree search
 * run in a Web Worker (searchWorker.js, reached through searchClient.js). Which models exist, and
 * the rules and search settings each was trained with, comes from models.json and the models'
 * .json descriptions. Minimax runs in Web Workers of its own (the folder engine/).
 */
'use strict';

const { TaflGame, RULESETS, ATTACKER, DEFENDER, KING, ATTACKER_PLAYER, encodeMove, moveFrom, moveTo } = Tafl;
const { chooseMove } = TaflMCTS;
const { modelSearchSettings, modelRules } = TaflNetwork;

const SIDES = ['attacker', 'defender'];
const SIDE_NAMES = ['Attacker', 'Defender'];
const ANALYSES = ['eval', 'suggestions'];  // the eval bar and the move suggestions
const PIECE_GLYPHS = { [ATTACKER]: '⚫', [DEFENDER]: '⚪', [KING]: '⬜' };
const INVERTED_GLYPHS = { [ATTACKER]: '⚪', [DEFENDER]: '⚫', [KING]: '⬛' };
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
// The Elo that the players start with: an average member of aagenielsen.dk
const PLAYER_ELO = 1500;
// The Elo that the eval bar and the suggestions start with, for each AI and board size: about a second of
// work on a desktop computer. For Minimax on 7x7 it is the highest one, which takes 0.1 seconds
const ANALYSIS_ELO = {
    minimax: { 7: 2050, 9: 3300, 11: 3500 },
    mcts: { 7: 1950, 9: 2500, 11: 2800 },
};
// Endless analysis stops here: the search tree grows with every simulation
const MAX_ANALYSIS_SIMS = { 7: 100000, 9: 50000, 11: 25000 };
const MAX_ANALYSIS_POSITIONS = 2e7;  // for Minimax
// The rule set of each board size that Minimax has a network for. It is offered for these only:
// without its network it plays much weaker.
const MINIMAX_RULESETS = { 7: 'brandubh_2_5w', 9: 'sami_tablut', 11: 'copenhagen' };
// The strength of an AI that searches N positions (Minimax) or simulations (MCTS) per move, on each board size:
//     Elo = peak - gap / (1 + (N / middle) ^ power)
// The scale is that of the players of aagenielsen.dk, where about 1500 is average. The numbers are from
// RATINGS.md in the repository of Minimax. They hold for the default networks, and for a temperature of 0.6.
// The Elo sliders go in steps of `step` from `lowest` to `highest`: below, the ratings have not been tested;
// above, a move would take MCTS too long, and Minimax gets hardly any stronger.
// MCTS searches from `weakestSearch` on, its rating with 3 simulations. Below, it has 1 simulation, which only
// asks the network about the position on the board. Then the network's probabilities for the moves (the policy)
// take the place of the visits, and the temperature sets the strength: `weak` are the ratings with each of the
// WEAK_TEMPERATURES.
const RATINGS = {
    7: {
        step: 50, peak: 2086.7,
        minimax: { gap: 2161.7, middle: 8.489, power: 0.4167, lowest: 1050, highest: 2050 },
        mcts: {
            gap: 622.2, middle: 218.0, power: 0.4780, lowest: 1000, highest: 2050, weakestSearch: 1536,
            weak: [1495, 1450, 1388, 1311, 1239, 1155, 1100, 1062, 1019, 993],
        },
    },
    9: {
        step: 100, peak: 3818.6,
        minimax: { gap: 5404.7, middle: 26.11, power: 0.2140, lowest: 1000, highest: 3500 },
        mcts: {
            gap: 2477.3, middle: 1939, power: 0.2231, lowest: 1000, highest: 2900, weakestSearch: 1814,
            weak: [1799, 1762, 1665, 1528, 1331, 1108, 951],
        },
    },
    11: {
        step: 100, peak: 3721.8,
        minimax: { gap: 3567.0, middle: 271.6, power: 0.3624, lowest: 1000, highest: 3600 },
        mcts: {
            gap: 2014.3, middle: 174.6, power: 0.3037, lowest: 1000, highest: 3200, weakestSearch: 2162,
            weak: [2135, 2026, 1878, 1743, 1548, 1355, 1147, 969],
        },
    },
};
const WEAK_TEMPERATURES = [0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 2, 2.5];
// The arrows of the suggestions: at most this many on each board size, for moves whose score, as shown on the
// board, is at most MAX_GAP worse than that of the best move. MCTS judges moves by its visits more than by the
// score, which is not reliable for a move that it hardly visited. So there the score may differ more, but a move
// also needs MIN_VISITS, and this part of the visits of the best move
const MAX_ARROWS = { 7: 3, 9: 4, 11: 5 };
const MAX_GAP = { minimax: 0.1, mcts: 0.2 };
const MIN_VISITS = 10;
const MIN_VISIT_SHARE = 0.02;
// To find N moves instead of only the best one, Minimax needs N ** LIST_POWER times the positions for the same
// strength (from the numbers for 2 to 10 moves in IMPLEMENTATION.md in its repository)
const LIST_POWER = 0.9;
const DEFAULT_TEMPERATURE = 0.6;
// The steps of the temperature sliders: small ones up to 1, then larger ones, where the AIs get much weaker
const TEMPERATURES = [...Array.from({ length: 21 }, (_, i) => i / 20), 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3];
// How long a piece slides to its square, slowly enough to see where it goes, and how long captured pieces fade
// out after that. When both are over, a machine starts at once. Only between two machines there is a pause, to
// see where one move ends
const SLIDE_MS = 500;
const FADE_MS = 375;
const PAUSE_MS = 100;
const PREFS_KEY = 'tafl-prefs-v3';

const $ = (id) => document.getElementById(id);
const boardWrap = $('board-wrap');
const boardEl = $('board');

const app = {
    size: DEFAULT_SIZE,
    rules: RULESETS[DEFAULT_RULESETS[DEFAULT_SIZE]],
    game: null,
    history: [],          // [{game, lastMove}] before each move: the positions before the one on the board
    future: [],           // the same for the positions after it, when an earlier one was chosen in the list of moves
    browsing: false,      // such an earlier position is on the board: the machines wait until somebody plays on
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
        attacker: { type: 'human', elo: PLAYER_ELO },
        defender: { type: 'human', elo: PLAYER_ELO },
    },
    // The eval bar and the move suggestions, and the AI that works for them (see analysisType), with an Elo for
    // each AI and board size. A continuous analysis goes on after it has reached its Elo, until the
    // position changes
    analysis: {
        eval: { on: true, type: 'minimax', elo: structuredClone(ANALYSIS_ELO), continuous: false },
        suggestions: { on: false, type: 'minimax', elo: structuredClone(ANALYSIS_ELO), continuous: false },
    },
    // How varied the players are, from 0 (always the best move) on (one of the TEMPERATURES)
    invertColors: false,  // black defenders and white attackers
    temperature: { minimax: DEFAULT_TEMPERATURE, mcts: DEFAULT_TEMPERATURE },
    started: false,       // a game has been started from the menu (before, the board is only a backdrop)
    paused: true,         // the menu is open: no AI moves and no analysis
    token: 0,             // changes with every position change; async work checks it
    epoch: 0,             // changes when the game is replaced (undo, restart): stops animations
    animating: false,     // the last move is being animated: the screen does not show the current position yet
    arrival: null,        // the promise of that animation (animateMove)
    analysisJobs: [],     // jobs of the search worker for the current position
    evaluation: null,     // what the eval bar shows: {value, detail, text, leader} (setEval)
    // The moves for the suggestions, from the best one on, or null: [{move, q (value for the player to move, or
    // null), share (part of the search of MCTS, or null for Minimax)}]
    suggested: null,
    outlook: null,        // what the network expects (evaluate in searchWorker.js), or null
};

let client = null;
try {
    client = new SearchClient('searchWorker.js');
} catch (error) {
    console.error('[Page] Cannot start the search worker:', error);
}

/**
 * The simulations (MCTS) or positions (Minimax) per move that give this Elo, to 2 significant digits;
 * for the suggestions, which need a list of moves, Minimax needs more.
 */
function searchCount(type, size, elo, forSuggestions = false) {
    if (type === 'mcts' && elo < RATINGS[size].mcts.weakestSearch) return 1;
    const { gap, middle, power } = RATINGS[size][type];
    const moves = forSuggestions && type === 'minimax' ? MAX_ARROWS[size] : 1;
    const n = middle * (gap / (RATINGS[size].peak - elo) - 1) ** (1 / power) * moves ** LIST_POWER;
    return n < 10 ? Math.max(1, Math.round(n)) : Number(n.toPrecision(2));
}

/** The temperature that gives MCTS this Elo with 1 simulation, or null if it takes more simulations. */
function weakTemperature(size, elo) {
    const { weak: ratings, weakestSearch } = RATINGS[size].mcts;
    if (elo >= weakestSearch) return null;
    elo = Math.min(ratings[0], Math.max(ratings[ratings.length - 1], elo));
    // Between the two ratings around this Elo, in proportion
    const i = Math.max(1, ratings.findIndex(rating => rating <= elo));
    const share = (ratings[i - 1] - elo) / (ratings[i - 1] - ratings[i]);
    return WEAK_TEMPERATURES[i - 1] + share * (WEAK_TEMPERATURES[i] - WEAK_TEMPERATURES[i - 1]);
}

/** The AI that works for an analysis (one of app.analysis) under these rules: MCTS where Minimax cannot play them. */
const analysisType = (settings, rules) => (rules.name === MINIMAX_RULESETS[rules.board_size] ? settings.type : 'mcts');

/** A number of positions or moves in words, such as "16K positions". The page also calls the simulations of MCTS positions. */
const countText = (n, unit) => `${n.toLocaleString('en', { notation: 'compact' })} ${unit}${n === 1 ? '' : 's'}`;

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
    if (!model) return 'No network model exists for this board size yet; the MCTS AI is not available.';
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
        // If only Minimax is at work, it goes on, and the network only adds its outlook
        const { eval: evalBar, suggestions } = app.analysis;
        const mctsHasWork = aiSearchesNow() || [evalBar, suggestions].some(a => a.on && analysisType(a, app.rules) === 'mcts');
        if (mctsHasWork) onPositionChanged();
        else if (evalBar.on && !app.paused && !app.game.gameOver) startOutlook();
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
const aiSearchesNow = () => isAITurn() && !app.browsing && app.players[currentSide()].type === 'mcts' && app.modelState === 'ready';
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
    app.future = [];
    app.browsing = false;
    app.lastMove = null;
    app.selected = -1;
    buildBoard();
    render();
    centerEval();
    showPlayOptions();  // the sliders of the analysis have an Elo for each board size
}

function newGame(rules, model) {
    setUpBoard(rules);
    document.title = rulesetTitle(app.rules);
    // An AI or an Elo that is not possible under these rules has been replaced (updatePlayerChoice)
    for (const side of SIDES) readPlayer(`game-${side}`, app.players[side]);
    for (const key of ANALYSES) readAnalysis(`game-${key}`, app.analysis[key], app.rules);
    updateSearchControls();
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

/**
 * After every change of position (or of who plays): show it, and let the analysis and a machine start on it.
 * While a move is still being animated they start too, and the screen follows at the end (animateMove).
 */
function onPositionChanged() {
    invalidate();
    app.suggested = app.outlook = null;
    resetEval();
    updateMoves();
    if (!app.animating) showPosition();
    // While the menu is open the game waits; closing the menu calls this again
    if (app.paused || app.game.gameOver) return;
    startAnalysis();
    if (isAITurn() && !app.browsing) runAI(app.token);
}

/** Show the position, whose turn it is, and what the analysis has found out about it so far. */
function showPosition() {
    app.selected = -1;
    render();
    renderSuggestions();
    updateTurnLabels();
    if (app.game.gameOver) {
        showGameOver();
        return;
    }
    hideOverlay();
    showEval();
    showOutlook();
}

/** Let the machine to move play: it searches while the last move is still being animated, and moves after that. */
async function runAI(token) {
    const search = findMove(token);
    if (app.animating) await app.arrival;
    if (SIDES.every(side => app.players[side].type !== 'human')) await new Promise(resolve => setTimeout(resolve, PAUSE_MS));
    if (token !== app.token) return;
    setThinking(true);
    const move = await search;
    if (token !== app.token || move === undefined) return;
    setThinking(false);
    if (move !== null) await playMove(move);
}

/** The move of the machine to move, null if it has none, or undefined if its search was stopped or cannot start yet. */
async function findMove(token) {
    const config = app.players[currentSide()];
    // A move that wins at once is played without a search. Under its own rules the network gives
    // such a move a high prior (self-play trains it to), but under other rules it can miss it.
    const winningMove = app.game.winningMove();
    if (winningMove !== null) return winningMove;
    if (minimaxSearchesNow()) {
        if (config.type !== 'minimax') showStatus('No network available: the AI plays with Minimax instead.', true);
        try {
            const nodes = searchCount('minimax', app.size, config.elo);
            return (await runMinimax(currentSide(), { nodes, temperature: app.temperature.minimax })).move;
        } catch (error) {
            console.error('[AI] Minimax failed:', error);
        }
    } else if (config.type === 'mcts' && app.modelState === 'loading') {
        return undefined;  // the model's arrival calls onPositionChanged, which starts the AI again
    } else if (config.type === 'mcts' && app.modelState === 'ready') {
        const sims = searchCount('mcts', app.size, config.elo);
        const job = client.search(app.game, { ...app.searchParams, sims, progressMs: 200, newTree: true }, (stats) => {
            if (token === app.token) showSearchStats(stats);
        });
        let result = null;
        try {
            result = await job.promise;
        } catch (error) {
            console.error('[AI] Search failed:', error);
            showStatus(`The AI's search failed: ${error.message}`, true);
        }
        if (token !== app.token || (result && (result.cancelled || result.stopped))) return undefined;
        if (result) {
            showSearchStats(result.stats);
            const move = chooseMove(result.stats.children, weakTemperature(app.size, config.elo) ?? app.temperature.mcts);
            if (move !== null) return move;
        }
    }
    return token === app.token ? fallbackMove() : undefined;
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
    app.selected = -1;
    clearSuggestions();
    render();
    // The position changes at once, so that the analysis and the next machine can start on it
    const before = app.game.clone();
    app.history.push({ game: before, lastMove: app.lastMove });
    // At an earlier position, the move played there before keeps the rest of the list; another one replaces it
    app.future = app.future.length && app.future[0].lastMove === move ? app.future.slice(1) : [];
    app.browsing = false;
    const captured = app.game.makeMove(move);
    app.lastMove = move;
    app.animating = true;
    app.arrival = animateMove(move, before.board, captured, slide);
    onPositionChanged();
    await app.arrival;
}

/** Animate a move from the board before it, and then show the new position; resolves after that. */
async function animateMove(move, boardBefore, captured, slide) {
    const epoch = app.epoch;
    if (slide) await slidePiece(moveFrom(move), moveTo(move), pieceGlyph(boardBefore[moveFrom(move)]));
    if (epoch !== app.epoch) return;
    render();
    flashLastMove();
    if (captured.length) await fadeOutPieces(captured.map(sq => [sq, pieceGlyph(boardBefore[sq])]));
    if (epoch !== app.epoch) return;
    app.animating = false;
    showPosition();
}

/** All positions of the game, [{game, lastMove}], from the start to the last move of the list. */
const gamePositions = () => [...app.history, { game: app.game, lastMove: app.lastMove }, ...app.future];

/** Show the position after this many moves. The moves after it stay in the list, or are erased from it (undo). */
function goTo(moveCount, { erase = false } = {}) {
    const positions = gamePositions();
    app.epoch++;
    app.animating = false;
    removeFloatingPieces();
    app.history = positions.slice(0, moveCount);
    app.game = positions[moveCount].game;
    app.lastMove = positions[moveCount].lastMove;
    app.future = erase ? [] : positions.slice(moveCount + 1);
    app.browsing = app.future.length > 0;
    flashLastMove();
    onPositionChanged();
}

/** Go back to the last position where a human was to move (or by one move, if nobody is human), and erase the moves after it. */
function undo() {
    if (app.history.length === 0) return;
    const anyHuman = SIDES.some(s => app.players[s].type === 'human');
    let moveCount = app.history.length - 1;
    while (moveCount > 0 && anyHuman && app.players[SIDES[app.history[moveCount].game.currentPlayer]].type !== 'human') moveCount--;
    goTo(moveCount, { erase: true });
}

// ----------------------------------------------------------------------------------------------
// Board display and input
// ----------------------------------------------------------------------------------------------

/** The sign of a piece, in the colors chosen in the menu; '' for an empty square. */
const pieceGlyph = (piece) => (app.invertColors ? INVERTED_GLYPHS : PIECE_GLYPHS)[piece] || '';

/** Show the board, the menu and the eval bar in the colors of app.invertColors. */
function showColors() {
    document.body.classList.toggle('inverted', app.invertColors);
    $('ng-invert').checked = app.invertColors;
    $('ng-attacker-color').textContent = app.invertColors ? 'white' : 'black';
    $('ng-defender-color').textContent = app.invertColors ? 'black' : 'white';
    drawBoardChoices();
    if (app.game && !app.animating) render();
}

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
            piece.textContent = pieceGlyph(game.board[sq]);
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
    $('arrows').setAttribute('viewBox', `0 0 ${N} ${N}`);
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
        piece.textContent = pieceGlyph(p);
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
    ghost.textContent = pieceGlyph(app.game.board[press.sq]);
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
        if (!app.animating) render();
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

/** Slide a copy of a piece from one square to another; resolves when it has arrived. */
function slidePiece(from, to, glyph) {
    return new Promise((resolve) => {
        const a = cellRect(from), b = cellRect(to);
        const floating = document.createElement('div');
        floating.className = 'moving-piece';
        floating.textContent = glyph;
        Object.assign(floating.style, {
            left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px`,
            fontSize: getComputedStyle(app.cells[from].td).fontSize, transitionDuration: `${SLIDE_MS}ms`,
        });
        document.body.appendChild(floating);
        app.cells[from].piece.textContent = '';
        // Reading its size puts it on the first square, so that the change below is a transition from there
        void floating.offsetWidth;
        floating.style.left = `${b.left}px`;
        floating.style.top = `${b.top}px`;
        setTimeout(() => {
            floating.remove();
            resolve();
        }, SLIDE_MS);
    });
}

/** Fade out captured pieces, a list of [square, sign]; resolves when they are gone. */
function fadeOutPieces(list) {
    const spans = list.map(([sq, glyph]) => {
        const span = document.createElement('span');
        span.className = 'piece fading';
        span.textContent = glyph;
        span.style.animationDuration = `${FADE_MS}ms`;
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
 * Start what the eval bar and the suggestions need for the current position: a search by the AI that each of
 * them uses, and a network call for the outlook. Minimax searches separately for each of them, at the same
 * time. MCTS judges all moves in any search: when both use it, one search is enough, with the simulations
 * of the stronger one; when the player to move is MCTS, its own search is enough.
 */
function startAnalysis() {
    const token = app.token;
    const evalType = app.analysis.eval.on && analysisType(app.analysis.eval, app.rules);
    const usersOf = (type) => ANALYSES.filter(key => app.analysis[key].on && analysisType(app.analysis[key], app.rules) === type);
    const countOf = (key) => {
        const type = analysisType(app.analysis[key], app.rules);
        return searchCount(type, app.size, app.analysis[key].elo[type][app.size], key === 'suggestions');
    };
    if (evalType && app.modelState === 'ready' && !app.outlook) startOutlook();

    if (evalType === 'minimax') setEval(null, minimax.eval && minimax.eval.ready ? 'searching…' : 'loading Minimax…');
    for (const key of usersOf('minimax')) analyseWithMinimax(key, countOf(key));

    const mctsUsers = usersOf('mcts');
    if (mctsUsers.length === 0) return;
    if (app.modelState !== 'ready') {
        if (evalType === 'mcts') setEval(null, app.modelState === 'loading' ? 'loading the model…' : 'no network for this board');
        return;
    }
    if (evalType === 'mcts') setEval(null, 'searching…');
    if (aiSearchesNow()) return;
    const params = {
        ...app.searchParams,
        sims: mctsUsers.some(key => app.analysis[key].continuous) ? 0 : Math.max(...mctsUsers.map(countOf)),
        maxSims: MAX_ANALYSIS_SIMS[app.size],
        progressMs: 250,
    };
    const job = client.search(app.game, params, (stats) => {
        if (token === app.token && app.analysisJobs.includes(job.id)) showSearchStats(stats);
    });
    app.analysisJobs.push(job.id);
    job.promise.then((res) => {
        if (token !== app.token || res.cancelled || !app.analysisJobs.includes(job.id)) return;
        showSearchStats(res.stats, res.limitReached ? ' (limit)' : '');
    }).catch(error => console.error('[Analysis] Search failed:', error));
}

/**
 * Let Minimax search the current position for the eval bar or the suggestions, visiting this many
 * positions. A continuous analysis then searches again, each time with twice as many: the engine
 * remembers what it has found out, so it goes on from there.
 */
async function analyseWithMinimax(key, positions) {
    const bestMoves = key === 'suggestions' ? MAX_ARROWS[app.size] : 1;
    try {
        // First a short search, so that there is something to see on a slow computer or between fast machines
        showMinimax(key, await runMinimax(key, { nodes: Math.ceil(positions / 8), bestMoves }));
        while (true) {
            showMinimax(key, await runMinimax(key, { nodes: positions, bestMoves }));
            if (!app.analysis[key].continuous || positions >= MAX_ANALYSIS_POSITIONS) return;
            positions *= 2;
        }
    } catch (error) {
        console.error('[Analysis] Minimax failed:', error);
        if (key === 'eval') setEval(null, 'Minimax failed to load');
    }
}

/** Ask the network for its outlook on the current position. */
function startOutlook() {
    const token = app.token;
    const job = client.evaluate(app.game);
    app.analysisJobs.push(job.id);
    job.promise.then((res) => {
        if (token !== app.token || res.cancelled) return;
        app.outlook = res.result;
        showOutlook();
    }).catch(error => console.error('[Analysis] Network evaluation failed:', error));
}

/** Restart the analysis after one of its settings changed, without disturbing a thinking AI. */
function refreshAnalysis() {
    updateEvalVisibility();
    if (app.paused || app.game.gameOver) return;
    if (client && app.analysisJobs.length) client.cancel(app.analysisJobs);
    app.analysisJobs = [];
    stopMinimax(false, ANALYSES);
    app.suggested = null;
    clearSuggestions();
    resetEval();
    startAnalysis();
}

/** Show what an MCTS search found, on the eval bar and in the suggestions if they use MCTS. */
function showSearchStats(stats, suffix = '') {
    const { eval: evalBar, suggestions } = app.analysis;
    if (evalBar.on && analysisType(evalBar, app.rules) === 'mcts') {
        setEval(toAttackerView(stats.value), `${stats.visits} position${stats.visits === 1 ? '' : 's'} analyzed${suffix}`);
    }
    if (suggestions.on && analysisType(suggestions, app.rules) === 'mcts') {
        // With 1 simulation no child has been visited yet; the network priors take their place, as in chooseMove
        const hasVisits = stats.children.some(c => c.visits > 0);
        const weight = (c) => (hasVisits ? c.visits : c.prior);
        const total = stats.children.reduce((sum, c) => sum + weight(c), 0);
        const ranked = [...stats.children].sort((a, b) => weight(b) - weight(a));
        app.suggested = ranked
            .filter((c, i) => i === 0 || (c.visits >= MIN_VISITS && c.visits >= MIN_VISIT_SHARE * ranked[0].visits))
            .map(c => ({ move: c.move, q: c.q, share: weight(c) / total }));
        renderSuggestions();
    }
}

/** Show what Minimax found, if this one of ANALYSES still uses it. */
function showMinimax(key, result) {
    if (!app.analysis[key].on || analysisType(app.analysis[key], app.rules) !== 'minimax') return;
    // From the engine's chance to win, 1 / (1 + exp(-score / 400)), to a value from -1 to 1
    const valueOf = (score) => 2 / (1 + Math.exp(-score / 400)) - 1;
    if (key === 'eval') {
        // A score of 30000 - n is a win in n moves
        const movesToWin = 30000 - Math.abs(result.score);
        const value = toAttackerView(valueOf(result.score));
        const winner = value > 0 ? 'attackers' : 'defenders';
        setEval(value, `${countText(result.nodes, 'position')} analyzed`, null, movesToWin < 1000 ? `${winner} win in ${countText(movesToWin, 'move')}` : null);
        return;
    }
    app.suggested = result.bestMoves.map(({ move, score }) => ({ move, q: valueOf(score), share: null }));
    renderSuggestions();
}

function updateEvalVisibility() {
    $('AI-eval').classList.toggle('hidden', !app.analysis.eval.on);
}

function resetEval() {
    setEval(null, '');
    showOutlook();
}

// The network's outlook, shown when the pointer is on the evaluation's number (or after a tap on it): the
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

/** Show app.outlook, also not while a move is being animated. */
function showOutlook() {
    if (app.animating) return;
    const nn = app.outlook;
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
 * A value in [-1, 1] as a chess-like score in pawns, such as 0.31, by the "centipawn" conversion of
 * Leela Chess Zero: 90 · tan(1.5637541897 · q) centipawns. Its constants make the scores look like a chess
 * engine's pawn scale: +1 at q = 0.54, +5 at q = 0.89, and at most ±128 (at q = ±1).
 */
const pawns = (value) => 0.9 * Math.tan(1.5637541897 * value);

/** The score for a value as a text. */
function scoreText(value) {
    const score = pawns(value);
    return `${score >= 0 ? '+' : ''}${score.toFixed(Math.abs(score) < 10 ? 2 : 1)}`;
}

/**
 * Show an evaluation from the attackers' side (+1 attackers win), or null for none. Without a value
 * the bar stays where the last one put it, dimmed, so a new search moves it on from there.
 * The number shown is a chess-like score made from the value. Below it are `detail` (how many positions
 * were analyzed) and who leads, or without a value only `detail` (why there is none yet). `text` and
 * `leader` replace the number and who leads (for a proven win and a finished game).
 */
function setEval(value, detail, text = null, leader = null) {
    app.evaluation = { value, detail, text, leader };
    showEval();
}

/** Show app.evaluation, unless a move is being animated: then the last one stays until the piece has arrived. */
function showEval() {
    if (app.animating) return;
    const { value, detail, text, leader } = app.evaluation;
    updateEvalVisibility();
    const bar = $('eval-bar-container');
    const missing = value === null || value === undefined || Number.isNaN(value);
    bar.classList.toggle('stale', missing);
    if (missing) {
        $('eval-value').textContent = '–';
        $('eval-leader').textContent = detail;
    } else {
        const score = scoreText(value);
        $('eval-value').textContent = text || score;
        $('eval-leader').textContent = leader || (Number(score) === 0 ? 'even' : `${value > 0 ? 'attackers' : 'defenders'} leading`);
        // The part of the bar that belongs to the attackers (styles.css)
        bar.style.setProperty('--attackers', (Math.max(-1, Math.min(1, value)) + 1) / 2);
    }
    // The value itself (-1 to +1) is in the outlook card
    $('outlook-value').children[1].textContent = missing ? '–' : `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
    $('eval-detail').textContent = missing ? '' : detail;
}

/** Put the eval bar back in the middle: for a new game, or another kind of evaluation. */
function centerEval() {
    $('eval-bar-container').style.setProperty('--attackers', 0.5);
}

function clearSuggestions() {
    boardEl.querySelectorAll('.arrow-labels').forEach(el => el.remove());
    $('arrows').innerHTML = '';
}

/**
 * Draw an arrow for a move on the board, with a text at its tip. `strength`, from 0 to 1, makes it thicker
 * and darker. The unit is the width of a square (viewBox in buildBoard).
 */
function drawArrow(move, strength, text) {
    const N = app.size, from = moveFrom(move), to = moveTo(move);
    const x = from % N, y = Math.floor(from / N), dx = to % N - x, dy = Math.floor(to / N) - y;
    // Drawn to the right and then turned: from the edge of the piece to just past the middle of the target
    const tip = Math.hypot(dx, dy) + 0.1, thick = 0.015 + 0.075 * strength, head = 0.08 + 0.16 * strength;
    const neck = tip - 1.5 * head;
    const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    arrow.setAttribute('d', `M0.4 ${-thick} H${neck} V${-head} L${tip} 0 L${neck} ${head} V${thick} H0.4 Z`);
    arrow.setAttribute('transform', `translate(${x + 0.5} ${y + 0.5}) rotate(${Math.atan2(dy, dx) * 180 / Math.PI})`);
    const grey = 150 - 115 * strength;
    arrow.setAttribute('fill', `rgb(${grey}, ${grey}, ${grey})`);
    $('arrows').appendChild(arrow);

    // The text is in the target square, which is empty: below the tip, but above it for a move up the
    // board. When several moves end in one square, their texts share these two places
    const { td } = app.cells[to];
    const labelsAt = (place) => td.querySelector(`.arrow-labels.${place}`);
    const places = dy < 0 ? ['top', 'bottom'] : ['bottom', 'top'];
    const place = places.find(p => !labelsAt(p)) || places[0];
    if (!labelsAt(place)) {
        const labels = document.createElement('div');
        labels.className = `arrow-labels ${place}`;
        td.appendChild(labels);
    }
    const label = document.createElement('div');
    label.className = 'arrow-label';
    label.textContent = text;
    label.style.setProperty('--strength', strength);
    labelsAt(place).appendChild(label);
}

/**
 * Move suggestions: arrows for the best moves, or for those of them that the selected piece can make. At
 * the tip of each is the evaluation after the move, as on the eval bar, and for MCTS the share of its
 * search that went into the move.
 */
function renderSuggestions() {
    clearSuggestions();
    if (!app.analysis.suggestions.on || !app.suggested || app.animating || app.game.gameOver) return;
    const maxGap = MAX_GAP[analysisType(app.analysis.suggestions, app.rules)];
    // How much worse each move is than the best one, the first of the list. The score of another move can still
    // be higher, from a less thorough search
    const best = app.suggested
        .map(s => ({ ...s, gap: Math.max(0, pawns(app.suggested[0].q) - pawns(s.q)) }))
        .filter(s => s.gap <= maxGap)
        .slice(0, MAX_ARROWS[app.size]);
    // The longest arrow is drawn first, so that it does not hide a shorter one. One square along a rank changes
    // the number of the square by 1, one along a file by the size of the board
    const length = ({ move }) => {
        const steps = Math.abs(moveTo(move) - moveFrom(move));
        return steps < app.size ? steps : steps / app.size;
    };
    for (const { move, q, share, gap } of best.sort((a, b) => length(b) - length(a))) {
        if (app.selected >= 0 && moveFrom(move) !== app.selected) continue;
        // MCTS has no value for a move that it did not visit
        const texts = [q === null ? '' : scoreText(toAttackerView(q)), share === null ? '' : `${Math.round(100 * share)}%`];
        drawArrow(move, 1 - gap / maxGap, texts.join(' ').trim());  // from 1 for the best move to 0 at the limit
    }
}

// ----------------------------------------------------------------------------------------------
// Minimax (C++/WebAssembly, the folder engine/)
// ----------------------------------------------------------------------------------------------

// The workers that run Minimax: {worker, ready, busy} for 'attacker', 'defender', 'eval' and 'suggestions'.
// A worker is ready when it has loaded the engine and its network (up to 13 MB), and busy while it
// searches. It remembers what it found out earlier in the game. Each user has its own, because a weak
// player would otherwise find the good moves of a deeper search in that memory (70 to 90 MB each).
const minimax = {};

/**
 * Search the current position with Minimax for one of its users. The settings are those of `search` in
 * engine/tafl_engine.js: {nodes (positions to visit), temperature, bestMoves}. Resolves with its result
 * {move, score, bestMoves, ...}, or never, if the position changes before the search is done.
 */
function runMinimax(user, settings) {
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
            search.worker.postMessage({ ...game, moves, ...settings });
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
                start();
            }
        };
        if (search.ready) start();
    });
}

/** End the running searches of these Minimax users, which only works by ending their workers; or end all their workers. */
function stopMinimax(all = false, users = Object.keys(minimax)) {
    for (const user of users) {
        if (!minimax[user] || (!all && !minimax[user].busy)) continue;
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

/** Show who plays and whose turn it is, which changes when a move has arrived. */
function updateTurnLabels() {
    if (app.animating) return;
    SIDES.forEach((side, i) => {
        const hasTurn = !app.game.gameOver && app.game.currentPlayer === i;
        setSideLabel(i, app.players[side].type === 'human' ? 'Human' : hasTurn && app.browsing ? 'Machine (waits)' : 'Machine');
        $(`${side}-label`).classList.toggle('active-player', hasTurn);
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
        const loading = search ? !search.ready : app.modelState === 'loading';
        setSideLabel(i, `${loading ? 'Loading' : 'Thinking'}${'.'.repeat(1 + (dots++ % 3))}`);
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
    setEval(result, '', 'Game over', ['defenders won', 'draw', 'attackers won'][result + 1]);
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

/** The rule set above the board, and the network in the engine settings, with a warning if its rules differ. */
function updateInfo() {
    $('variant-label').textContent = `${rulesetTitle(app.rules)} (${app.size}×${app.size})`;
    const warning = $('model-warning');
    const diffs = app.model ? rulesDifferences(app.rules, app.model.rules) : [];
    warning.classList.toggle('hidden', diffs.length === 0);
    warning.textContent = diffs.length
        ? `This network was trained with ${rulesetTitle(app.model.rules)}: ${diffs.join(', ')}.` : '';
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

/** Show the list of moves, with the one that led to the position on the board marked, and what can be undone. */
function updateMoves() {
    $('undo-btn').disabled = $('back-btn').disabled = app.history.length === 0;
    $('forward-btn').disabled = app.future.length === 0;
    const list = $('move-list');
    list.innerHTML = '';
    gamePositions().slice(1).forEach(({ lastMove }, i) => {
        // Two moves on each line, one of each side
        if (i % 2 === 0) {
            const number = document.createElement('span');
            number.textContent = `${i / 2 + 1}.`;
            list.appendChild(number);
        }
        const button = document.createElement('button');
        button.textContent = `${Tafl.squareName(app.size, moveFrom(lastMove))}-${Tafl.squareName(app.size, moveTo(lastMove))}`;
        button.addEventListener('click', () => goTo(i + 1));
        list.appendChild(button);
    });
    // Keep the marked move in the middle of the list, which scrolls down, or to the right on phones
    const current = list.querySelectorAll('button')[app.history.length - 1];
    if (current) {
        current.classList.add('current');
        current.setAttribute('aria-current', 'step');
    }
    list.scrollTop = current ? current.offsetTop - (list.clientHeight - current.offsetHeight) / 2 : 0;
    list.scrollLeft = current ? current.offsetLeft - (list.clientWidth - current.offsetWidth) / 2 : 0;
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

// The buttons and the slider of a player or of an analysis: copies of the templates in index.html, in the main
// menu (prefix ng-attacker, ng-defender, ng-eval, ng-suggestions) and in the game (game-attacker, ...).
// An analysis is always done by a machine, so it has no buttons for the player.

/** A radio button: group 'player' (human, machine) or 'ai' (minimax, mcts). */
const playerRadio = (prefix, group, value) => document.querySelector(`input[name="${prefix}-${group}"][value="${value}"]`);

/** The player chosen with the buttons: 'human', 'minimax' or 'mcts'. */
function chosenPlayer(prefix) {
    const human = playerRadio(prefix, 'player', 'human');
    if (human && human.checked) return 'human';
    return playerRadio(prefix, 'ai', 'minimax').checked ? 'minimax' : 'mcts';
}

/** Set the buttons and the slider to a player {type, elo}, under these rules. */
function showPlayer(prefix, player, rules) {
    const button = playerRadio(prefix, 'player', player.type === 'human' ? 'human' : 'machine');
    if (button) button.checked = true;
    if (player.type !== 'human') playerRadio(prefix, 'ai', player.type).checked = true;
    updatePlayerChoice(prefix, rules, player.elo);
}

/** Offer the AIs that can play these rules, and show what belongs to the chosen player and its Elo (that of the slider, if not given). */
function updatePlayerChoice(prefix, rules, elo = Number($(`${prefix}-elo`).value)) {
    const hasMinimax = rules.name === MINIMAX_RULESETS[rules.board_size];
    const hasModel = modelsForSize(rules.board_size).length > 0 && client !== null;
    playerRadio(prefix, 'ai', 'minimax').disabled = !hasMinimax;
    playerRadio(prefix, 'ai', 'mcts').disabled = !hasModel;
    // The other AI replaces one that cannot play these rules; without any, a human plays
    if (!hasMinimax && hasModel) playerRadio(prefix, 'ai', 'mcts').checked = true;
    if (!hasModel && hasMinimax) playerRadio(prefix, 'ai', 'minimax').checked = true;
    const machine = playerRadio(prefix, 'player', 'machine');
    if (machine) {
        machine.disabled = !hasMinimax && !hasModel;
        if (machine.disabled) playerRadio(prefix, 'player', 'human').checked = true;
    }
    // The slider goes up to the strongest AI of this board size
    const size = rules.board_size, { step, minimax: minimaxRatings, mcts: mctsRatings } = RATINGS[size];
    const slider = $(`${prefix}-elo`), min = Number(slider.min), max = Math.max(minimaxRatings.highest, mctsRatings.highest);
    slider.max = max;
    slider.step = step;
    slider.value = elo;
    document.querySelector(`#${prefix}-strength .range-ends span:last-child`).textContent = max;
    const type = chosenPlayer(prefix);
    $(`${prefix}-ai`).classList.toggle('hidden', type === 'human');
    $(`${prefix}-strength`).classList.toggle('hidden', type === 'human');
    if (type === 'human') return;
    // An AI may not reach the ends of the slider. The eval bar and the suggestions do not choose moves at
    // random, so MCTS starts there with the first Elo that it searches for
    let { lowest, highest } = RATINGS[size][type];
    if (type === 'mcts' && !machine) lowest = Math.ceil(mctsRatings.weakestSearch / step) * step;
    elo = Math.min(highest, Math.max(lowest, Number(slider.value)));
    slider.value = elo;
    const count = searchCount(type, size, elo, prefix.endsWith('-suggestions'));
    let text = countText(count, 'position');
    const weak = type === 'mcts' ? weakTemperature(size, elo) : null;
    if (weak !== null) text += `, T ${weak.toFixed(2)}`;
    // For the colours of its track (styles.css)
    for (const [name, value] of [['--lowest', lowest], ['--highest', highest], ['--at', elo]]) {
        slider.style.setProperty(name, (value - min) / (max - min));
    }
    slider.setAttribute('aria-valuetext', `Elo ${elo}, ${text} per move`);
    $(`${prefix}-elo-value`).textContent = elo;
    for (const el of document.querySelectorAll(`#${prefix}-strength .count`)) el.textContent = `Search: ${text}`;
}

/** Copy the buttons and the slider to a player of app.players. */
function readPlayer(prefix, player) {
    player.type = chosenPlayer(prefix);
    player.elo = Number($(`${prefix}-elo`).value);
}

/** Set the switches, the buttons and the slider of an analysis to its settings (as in app.analysis), under these rules. */
function showAnalysis(prefix, settings, rules) {
    $(`${prefix}-on`).checked = settings.on;
    $(`${prefix}-continuous`).checked = settings.continuous;
    const type = analysisType(settings, rules);
    showPlayer(prefix, { type, elo: settings.elo[type][rules.board_size] }, rules);
}

/** Copy the switches, the buttons and the slider of an analysis to its settings. */
function readAnalysis(prefix, settings, rules) {
    settings.on = $(`${prefix}-on`).checked;
    settings.continuous = $(`${prefix}-continuous`).checked;
    const type = chosenPlayer(prefix);
    settings.elo[type][rules.board_size] = Number($(`${prefix}-elo`).value);
    // Where Minimax cannot play, there is no choice: the one made for other rules stays
    if (rules.name === MINIMAX_RULESETS[rules.board_size]) settings.type = type;
}

/** Show the temperatures and the search settings of MCTS in the engine settings. */
function updateSearchControls() {
    // Below `weakestSearch`, the Elo of an MCTS player fixes its temperature. If that goes for all of them,
    // the slider shows this temperature and cannot be moved
    const mctsSides = SIDES.filter(side => app.players[side].type === 'mcts');
    const fixedSides = mctsSides.filter(side => weakTemperature(app.size, app.players[side].elo) !== null);
    const fixed = fixedSides.map(side => weakTemperature(app.size, app.players[side].elo));
    const allFixed = fixed.length > 0 && fixed.length === mctsSides.length;
    for (const type of Object.keys(app.temperature)) {
        const slider = $(`${type}-temperature-slider`), last = TEMPERATURES.length - 1;
        slider.disabled = type === 'mcts' && allFixed;
        const temperature = slider.disabled ? fixed[0] : app.temperature[type];
        const distances = TEMPERATURES.map(t => Math.abs(t - temperature));
        const nearest = distances.indexOf(Math.min(...distances));
        slider.max = last;
        slider.value = nearest;
        // For the colours of its track and the line at 1 (styles.css)
        slider.parentElement.style.setProperty('--at', nearest / last);
        slider.parentElement.style.setProperty('--divider', TEMPERATURES.indexOf(1) / last);
        const text = slider.disabled ? [...new Set(fixed.map(t => t.toFixed(2)))].join(' and ') : temperature.toFixed(2);
        slider.setAttribute('aria-valuetext', text);
        $(`${type}-temperature-value`).textContent = text;
    }
    const { step, mcts: { weakestSearch } } = RATINGS[app.size];
    $('temperature-fixed').classList.toggle('hidden', fixed.length === 0);
    $('temperature-fixed').textContent = `The Elo of the ${fixedSides.map(side => `${side}s`).join(' and ')} fixes the temperature: ` +
        `below ${Math.ceil(weakestSearch / step) * step}, MCTS searches only 1 position, and a higher temperature makes it weaker. ` +
        (allFixed ? 'With a higher Elo you can set it here.' : 'The slider is for the other side.');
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
    analysis: app.analysis,
};

/** The pictures of the board sizes: each shows the start of the rule set its size starts with. */
function drawBoardChoices() {
    for (const label of document.querySelectorAll('#ng-size label')) {
        const size = label.querySelector('input').value;
        drawSquares(label.querySelector('tbody'), new TaflGame(RULESETS[DEFAULT_RULESETS[size]]));
    }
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
    newGameForm.analysis = structuredClone(app.analysis);
    for (const side of SIDES) showPlayer(`ng-${side}`, app.players[side], app.rules);
    for (const key of ANALYSES) showAnalysis(`ng-${key}`, app.analysis[key], app.rules);
    updateMenuNotes();
    $('ng-start').textContent = app.started ? 'Restart game' : 'Start game';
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

function startGameFromMenu() {
    for (const side of SIDES) readPlayer(`ng-${side}`, app.players[side]);
    app.analysis = newGameForm.analysis;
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
    for (const side of SIDES) updatePlayerChoice(`ng-${side}`, rules);
    for (const key of ANALYSES) showAnalysis(`ng-${key}`, newGameForm.analysis[key], rules);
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

// On phones the analysis menus move into the Settings panel, so the board, the players and one row of
// buttons fit on the screen. The same elements move, so their handlers stay.
const phoneLayout = window.matchMedia('(max-width: 768px), (max-aspect-ratio: 21/20)');  // as in styles.css

function placePlayOptions() {
    if (phoneLayout.matches) $('settings-play-slot').appendChild($('play-options'));
    else $('buttons-container').insertBefore($('play-options'), $('help-container'));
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
            analysis: app.analysis,
            temperature: app.temperature,
            invertColors: app.invertColors,
        }));
    } catch (e) {
        // Private windows and blocked storage: nothing is remembered, which is fine
    }
}

function applyPrefs(prefs) {
    for (const side of SIDES) {
        const p = prefs.players && prefs.players[side];
        if (!p) continue;
        if (['human', 'mcts', 'minimax'].includes(p.type)) app.players[side].type = p.type;
        if (Number.isFinite(p.elo)) app.players[side].elo = p.elo;
    }
    for (const key of ANALYSES) {
        const saved = prefs.analysis && prefs.analysis[key];
        if (!saved) continue;
        app.analysis[key].on = Boolean(saved.on);
        app.analysis[key].continuous = Boolean(saved.continuous);
        // Preferences without an Elo for each AI come from a time when MCTS was the default
        if (!saved.elo) continue;
        if (['mcts', 'minimax'].includes(saved.type)) app.analysis[key].type = saved.type;
        for (const [type, elos] of Object.entries(app.analysis[key].elo)) {
            for (const size of Object.keys(elos)) {
                if (saved.elo[type] && Number.isFinite(saved.elo[type][size])) elos[size] = saved.elo[type][size];
            }
        }
    }
    app.invertColors = Boolean(prefs.invertColors);
    for (const type of Object.keys(app.temperature)) {
        if (prefs.temperature && Number.isFinite(prefs.temperature[type])) app.temperature[type] = Math.min(prefs.temperature[type], TEMPERATURES.at(-1));
    }
    updateSearchControls();
    if (prefs.modelBySize && typeof prefs.modelBySize === 'object') app.modelBySize = { ...prefs.modelBySize };
    showPlayOptions();
}

/** Show the players, the eval bar and the suggestions, with their settings, next to and below the board. */
function showPlayOptions() {
    for (const side of SIDES) showPlayer(`game-${side}`, app.players[side], app.rules);
    for (const key of ANALYSES) showAnalysis(`game-${key}`, app.analysis[key], app.rules);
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
        $(`ng-${side}`).addEventListener('input', () => updatePlayerChoice(`ng-${side}`, newGameForm.rules));
        $(`game-${side}`).addEventListener('input', () => updatePlayerChoice(`game-${side}`, app.rules));
        // In the menu the choice counts when the game starts, next to the board at once
        $(`game-${side}`).addEventListener('change', (event) => {
            readPlayer(`game-${side}`, app.players[side]);
            updateSearchControls();
            savePrefs();
            // A new player plays on from the position on the board, also from an earlier one. A new strength
            // counts from the next move
            if (event.target.type === 'radio') {
                app.browsing = false;
                onPositionChanged();
            }
        });
    }
    // Next to the board, boxes show the current player, AI and strength. The other choice or the slider
    // slides out of its box (styles.css) while the mouse is on it, or after a click until one elsewhere
    for (const box of document.querySelectorAll('#player-names :is(.choices, .difficulty)')) {
        box.addEventListener('pointerenter', (event) => box.classList.toggle('hovered', event.pointerType === 'mouse'));
        box.addEventListener('pointerleave', () => box.classList.remove('hovered'));
        box.addEventListener('click', (event) => {
            const onBox = event.target.closest('label:has(input:checked), .difficulty label');
            if (onBox && !event.target.matches('input, .info-icon')) box.classList.toggle('open');
        });
        box.addEventListener('change', (event) => {
            if (event.target.type === 'radio') box.classList.remove('hovered', 'open');
        });
    }

    for (const key of ANALYSES) {
        // Choosing the other AI brings back the Elo last set for that one
        const updateAnalysis = (event, prefix, settings, rules) => updatePlayerChoice(prefix, rules,
            event.target.type === 'radio' ? settings.elo[chosenPlayer(prefix)][rules.board_size] : undefined);
        $(`ng-${key}`).addEventListener('input', (event) => {
            updateAnalysis(event, `ng-${key}`, newGameForm.analysis[key], newGameForm.rules);
            readAnalysis(`ng-${key}`, newGameForm.analysis[key], newGameForm.rules);
        });
        $(`game-${key}`).addEventListener('input', (event) => updateAnalysis(event, `game-${key}`, app.analysis[key], app.rules));
        $(`game-${key}`).addEventListener('change', () => {
            readAnalysis(`game-${key}`, app.analysis[key], app.rules);
            savePrefs();
            if (key === 'eval') centerEval();
            refreshAnalysis();
        });
        // The cogwheel opens and closes the settings; a click elsewhere closes them too (below)
        for (const row of [$(`ng-${key}`), $(`game-${key}`)]) {
            row.querySelector('.cog').addEventListener('click', () => row.classList.toggle('open'));
        }
    }

    $('undo-btn').addEventListener('click', undo);
    $('back-btn').addEventListener('click', () => goTo(app.history.length - 1));
    $('forward-btn').addEventListener('click', () => goTo(app.history.length + 1));
    $('restart-btn').addEventListener('click', () => newGame(app.rules, app.model));
    $('menu-btn').addEventListener('click', openMenu);
    $('help-btn').addEventListener('click', () => openPanel('helpText'));
    $('settings-btn').addEventListener('click', () => openPanel('settingsText'));
    document.querySelectorAll('[data-close]').forEach(el => {
        el.addEventListener('click', () => $(el.dataset.close).classList.add('hidden'));
    });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        const openSettings = document.querySelector('.analysis.open');
        if (openSettings) openSettings.classList.remove('open');
        else if (!$('rulesScreen').classList.contains('hidden')) $('rulesScreen').classList.add('hidden');
        else if (menuIsOpen()) closeMenu();
        else closePanels();
    });
    $('overlay').addEventListener('click', hideOverlay);
    // The outlook shows on hover; a tap (on touch screens) shows it until the next tap elsewhere
    $('AI-eval').addEventListener('click', () => $('AI-eval').classList.toggle('show-outlook'));
    document.addEventListener('pointerdown', (event) => {
        if (!event.target.closest('#AI-eval')) $('AI-eval').classList.remove('show-outlook');
        for (const open of document.querySelectorAll('.open')) {
            if (!open.contains(event.target)) open.classList.remove('open');
        }
    });
    // The same for the "i" of Minimax and MCTS
    for (const icon of document.querySelectorAll('.info-icon')) {
        icon.addEventListener('click', () => icon.classList.toggle('open'));
    }

    // Main menu
    $('ng-size').addEventListener('change', (event) => {
        chooseMenuRules(RULESETS[DEFAULT_RULESETS[event.target.value]]);
    });
    $('change-rules').addEventListener('click', openRulesScreen);
    // The colors count at once, also for the game being played
    $('ng-invert').addEventListener('change', (event) => {
        app.invertColors = event.target.checked;
        savePrefs();
        showColors();
    });
    $('ng-start').addEventListener('click', startGameFromMenu);
    $('menu-back').addEventListener('click', closeMenu);
    $('menu-close').addEventListener('click', closeMenu);

    // Settings panel
    $('model-select').addEventListener('change', (event) => {
        const model = findModel(event.target.value);
        if (model && model !== app.model) {
            selectModel(model);
            savePrefs();
            onPositionChanged();
        }
    });
    for (const type of Object.keys(app.temperature)) {
        $(`${type}-temperature-slider`).addEventListener('input', (event) => {
            app.temperature[type] = TEMPERATURES[Number(event.target.value)];
            updateSearchControls();
            savePrefs();
        });
    }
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
    // MCTS back to its defaults: the search settings its network was trained with, and the temperature
    $('reset-search').addEventListener('click', () => {
        app.searchParams = modelSearchSettings(app.model && app.model.desc);
        app.temperature.mcts = DEFAULT_TEMPERATURE;
        updateSearchControls();
        savePrefs();
        refreshAnalysis();
    });
}

// ----------------------------------------------------------------------------------------------
// Start
// ----------------------------------------------------------------------------------------------

async function init() {
    const machineChoice = $('machine-choice').innerHTML;
    for (const side of SIDES) {
        for (const prefix of [`ng-${side}`, `game-${side}`]) {
            $(prefix).innerHTML = ($('player-choice').innerHTML + machineChoice).replaceAll('PREFIX', prefix);
        }
    }
    for (const key of ANALYSES) {
        $(`ng-${key}`).querySelector('.machine').innerHTML = machineChoice.replaceAll('PREFIX', `ng-${key}`);
        $(`game-${key}`).innerHTML = $(`ng-${key}`).innerHTML.replaceAll(`ng-${key}`, `game-${key}`);
    }
    placePlayOptions();
    phoneLayout.addEventListener('change', placePlayOptions);
    const prefs = loadPrefs();
    applyPrefs(prefs);
    bindEvents();
    showColors();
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
