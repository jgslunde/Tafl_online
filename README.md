# Tafl_online

Tafl in the browser under the twelve named rule sets of the training code (Brandubh 2,
Copenhagen, Fetlar, Sami Tablut, Sea Battle, ... on 7×7, 9×9 and 11×11 boards) and the 2026 version
of Sami Tablut, against AIs trained with reinforcement learning in
[jgslunde/Tafl_RL](https://github.com/jgslunde/Tafl_RL). Play it at https://tafl.jonaslunde.com.
A static site: open `index.html` through any web server (`python3 serve.py`, then
http://localhost:8000). It does not work from `file://`, because it uses a Web Worker.

## How it fits together

| File | What it does |
|---|---|
| `tafl.js` | Rules engine: the named rule sets, board as an `Int8Array`, captures (shieldwall included), exit fort, encirclement, repetition, network input planes, policy index, the first move that wins at once. A port of `tafl.py` and `features.py`. |
| `mcts.js` | Tree search guided by the network, a port of `mcts.py` (FPU, discount, temperature and tree reuse as in Python). |
| `network.js` | Runs an ONNX model, building its input from the model's `.json` description. Of its four outputs the search uses the policy and the value; the ending probabilities and the moves left show in a card on the eval bar. |
| `searchWorker.js`, `searchClient.js` | The network and the search run in a Web Worker, which keeps the last search's tree for the next analysis (not for the AI players); the client wraps the worker in promises. |
| `script.js`, `index.html`, `styles.css` | The page: board, input, game set-up, AI players (a move that wins at once is played without a search), eval bar, move suggestions, list of moves. |
| `engine/` | The Minimax AI: an alpha-beta search with a small network, in C++ compiled to WebAssembly, and the Web Worker that runs it. It is a copy of a build made in another repository, see "Updating Minimax". |
| `models.json` | The models the page offers, and the default model for each rule set. |

A network only knows the game as the Python engine plays it, so the rules, input planes and
search settings must match the training code exactly. Where they differ, the Python code is right.
The one exception for now is `sami_tablut_2026`, which is not in `tafl.py` yet: no network has
trained on it, and `tests/reference/reference_sami_tablut_2026.json.gz` comes from a patched copy of
the Python engine, so regenerate it once the rule set is in the training code.

## Adding a model

1. In the training repository, export the checkpoint with
   `python convert_to_onnx.py <checkpoint.pth> --output <this repo>/checkpoints/<name>.onnx`.
   This writes `<name>.json` next to it: board size, input planes, the rule set it was trained with
   (`ruleset`, and all its fields in `rules`) and its search settings.
2. Add an entry to `models.json` with an `id`, a display `name`, the `onnx` and `info` paths and an
   optional `note`. To make it the default for its rule set, put its id under `defaults`, keyed by
   the rule set name (for example `"brandubh_2"`).
3. Regenerate the search reference (`tests/make_mcts_reference.py`, see below): it covers the models
   of `models.json`, and `test_mcts.js` fails when a model it names is deleted.

The board size, input planes, training rules and search settings all come from the `.json` file.
Deprecated models are skipped: those trained before the named rule sets (descriptions without a
`ruleset` key), whose rules the engine cannot play, and those without the ending and moves-left
outputs (descriptions without an `ending` key). A model can play any rule set of its board size; when the rules
differ from its training rules, the page warns.

## Updating Minimax

Do not edit the files in `engine/`. They are made in the `tafl_stockfish` repository; run `make wasm`
there and copy its folder `web/build/` over `engine/`. Always copy all files: a program and a network
of different versions do not fit together. GitHub Pages lets browsers keep files for 10 minutes, so
for that long after an update, Minimax can fail for a visitor whose browser has a mix of both.

Minimax has a network for one rule set of each board size: `brandubh_2_5w`, `sami_tablut` and
`copenhagen`. It could play the others too, but much weaker, so the page offers it for these three only.
When a network for another rule set replaces one of them, change `MINIMAX_RULESETS` in `script.js`.

Its strength is the number of positions it visits per move, so it plays equally well on slow and fast
devices. The page shows it as an Elo, and the simulations of MCTS too (it calls both "positions"). `RATINGS` in `script.js` has the
formula for both, from `RATINGS.md` in the `tafl_stockfish` repository, where section 7 says how to rate a new
network. It no longer holds after a change of the engine or of a default network (`brandubh_2_5w`,
`sami_tablut` and `copenhagen` in `models.json`). Players have old Elos in their browsers: when the scale
changes, change `PREFS_KEY` too.

The formula of MCTS holds from 3 simulations on (`weakestSearch`). Weaker players have 1 simulation, which
only asks the network about the position on the board. Then `chooseMove` in `mcts.js` uses the network's
probabilities for the moves in place of the visits, and the temperature sets the strength (`weak`). A new
default network needs new numbers for both.

The attackers, the defenders, the eval bar and the move suggestions each have their own worker, because a
weak player would otherwise find the results of a deeper search in the engine's memory.

For the move suggestions the engine lists its best moves (`bestMoves`): 3 on 7x7, 4 on 9x9 and 5 on 11x11
(`MAX_ARROWS`). A list of N moves takes N ** `LIST_POWER` times as many positions as finding only the best
one. For both AIs, a move has an arrow if its score on the page is at most `MAX_GAP` worse than that of the
best move. The visits of MCTS often go almost all to one of two equal moves, so its limits for them are low
(`MIN_VISITS`, `MIN_VISIT_SHARE`). All are in `script.js`.

## Tests

The tests compare the JavaScript with the Python training code, so they need it (and its Python
environment, with `torch`, `scipy` and `onnxruntime`) to write reference data:

```
python tests/make_reference_games.py /path/to/Tafl_RL   # games under every rule set, the
                                                          # positions of test_rules.py, fuzzed
                                                          # exit forts and shieldwalls
python tests/make_mcts_reference.py /path/to/Tafl_RL    # searches with the models of models.json,
                                                          # from a new and from a kept tree
cd tests && npm install && cd ..                          # onnxruntime-web for Node
node tests/test_engine.js   # boards, legal moves, winning moves, input planes and results, move by move
node tests/test_mcts.js     # visit counts of the JS search against the Python search
node tests/test_page.js     # the page in headless Chrome (needs Chrome and internet access)
```
