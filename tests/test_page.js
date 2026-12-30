#!/usr/bin/env node
/**
 * End-to-end test of the page in headless Chrome: serves the repository, opens index.html and
 * plays through the main features on all three boards (the main menu, human moves, the NN + MCTS
 * AI, Minimax, undo, new games with other rules, eval bar and suggestions with both AIs), failing on
 * any error in the page or the workers. Screenshots go to tests/screenshots/.
 *
 * Needs Node 22 or newer (built-in WebSocket) and Chrome or Chromium; the page loads
 * onnxruntime-web from the jsdelivr CDN, so it needs internet access too.
 *
 * Usage: node tests/test_page.js   (CHROME=/path/to/chrome to pick the browser)
 */
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
const CHROME = process.env.CHROME || ['google-chrome', 'chromium', 'chromium-browser']
    .map(name => process.env.PATH.split(':').map(dir => path.join(dir, name)).find(p => fs.existsSync(p)))
    .find(Boolean);

const TYPES = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.onnx': 'application/octet-stream', '.wasm': 'application/wasm', '.png': 'image/png', '.ico': 'image/x-icon',
};

// The Minimax networks: how long the server waits before it sends one, and how many were asked for
const networks = { delay: 0, requests: 0 };

function serve() {
    const server = http.createServer(async (req, res) => {
        if (req.url.endsWith('.bin')) {
            networks.requests++;
            await sleep(networks.delay);
        }
        const file = path.join(REPO, decodeURIComponent(new URL(req.url, 'http://x').pathname));
        if (!file.startsWith(REPO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404);
            res.end('not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

class Browser {
    async launch() {
        this.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tafl-chrome-'));
        this.proc = spawn(CHROME, [
            '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu',
            `--user-data-dir=${this.profile}`, '--remote-debugging-port=0', '--window-size=1400,1000',
            'about:blank',
        ], { stdio: 'ignore' });
        const portFile = path.join(this.profile, 'DevToolsActivePort');
        for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
        const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
        this.ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
        await new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject; });
        this.nextId = 1;
        this.pending = new Map();
        this.listeners = [];
        this.ws.onmessage = (event) => {
            const msg = JSON.parse(event.data);
            if (msg.id && this.pending.has(msg.id)) {
                const { resolve, reject } = this.pending.get(msg.id);
                this.pending.delete(msg.id);
                if (msg.error) reject(new Error(msg.error.message));
                else resolve(msg.result);
            } else if (msg.method) {
                for (const listener of this.listeners) listener(msg);
            }
        };
    }

    send(method, params = {}, sessionId) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
    }

    close() {
        try { this.ws.close(); } catch (e) { /* closed */ }
        this.proc.kill();
        try { fs.rmSync(this.profile, { recursive: true, force: true }); } catch (e) { /* in use */ }
    }
}

async function main() {
    if (!CHROME) throw new Error('No Chrome found; set CHROME=/path/to/chrome');
    fs.mkdirSync(SHOTS, { recursive: true });
    const server = await serve();
    const url = `http://127.0.0.1:${server.address().port}/index.html`;
    const browser = new Browser();
    await browser.launch();
    const errors = [];
    const logs = [];
    let page;
    try {
        const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
        page = (await browser.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
        browser.listeners.push((msg) => {
            if (msg.method === 'Target.attachedToTarget') {
                // The search worker: collect its console and errors too
                browser.send('Runtime.enable', {}, msg.params.sessionId).catch(() => {});
                browser.send('Runtime.runIfWaitingForDebugger', {}, msg.params.sessionId).catch(() => {});
            } else if (msg.method === 'Runtime.consoleAPICalled') {
                const text = msg.params.args.map(a => a.value !== undefined ? a.value : a.description).join(' ');
                logs.push(`[${msg.params.type}] ${text}`);
                if (msg.params.type === 'error') errors.push(text);
            } else if (msg.method === 'Runtime.exceptionThrown') {
                const d = msg.params.exceptionDetails;
                errors.push(`${d.text} ${d.exception ? d.exception.description : ''}`);
            } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
                errors.push(`${msg.params.entry.text} ${msg.params.entry.url || ''}`);
            }
        });
        await browser.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, page);
        await browser.send('Runtime.enable', {}, page);
        await browser.send('Log.enable', {}, page);
        await browser.send('Page.enable', {}, page);
        await browser.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false }, page);
        await browser.send('Page.navigate', { url }, page);

        const evaluate = async (expression) => {
            const r = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, page);
            if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text}`);
            return r.result.value;
        };
        const waitFor = async (expression, what, timeout = 30000) => {
            const t0 = Date.now();
            while (Date.now() - t0 < timeout) {
                try { if (await evaluate(expression)) return; } catch (e) { /* not there yet */ }
                await sleep(100);
            }
            throw new Error(`Timed out waiting for ${what} (${expression})`);
        };
        const screenshot = async (name) => {
            const { data } = await browser.send('Page.captureScreenshot', { format: 'png' }, page);
            fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, 'base64'));
        };
        const check = (condition, message) => {
            if (!condition) throw new Error(`Check failed: ${message}`);
            console.log(`ok   ${message}`);
        };
        const setSelect = (id, value) => evaluate(`(() => { const s = document.getElementById('${id}'); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`);
        const setRange = (id, value) => evaluate(`(() => { const s = document.getElementById('${id}'); s.value = '${value}'; for (const type of ['input', 'change']) s.dispatchEvent(new Event(type, { bubbles: true })); })()`);
        const setTemperature = (type, value) => evaluate(`TEMPERATURES.indexOf(${value})`).then(step => setRange(`${type}-temperature-slider`, step));
        const click = (selector) => evaluate(`document.querySelector('${selector}').click()`);
        const idle = () => waitFor('!app.animating', 'the animation to end');
        // Real input events (pointer events in the page), at the centre of a square
        const center = (sq) => evaluate(`(() => { const r = document.querySelector('#board td[data-sq="${sq}"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        const mouse = (type, x, y, buttons) => browser.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 }, page);
        const mouseClick = async (sq) => {
            const [x, y] = await center(sq);
            await mouse('mousePressed', x, y, 1);
            await mouse('mouseReleased', x, y, 0);
        };
        const mouseDrag = async (from, to, beforeRelease) => {
            const [x0, y0] = await center(from), [x1, y1] = await center(to);
            await mouse('mousePressed', x0, y0, 1);
            for (let i = 1; i <= 8; i++) await mouse('mouseMoved', x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8, 1);
            if (beforeRelease) await beforeRelease();
            await mouse('mouseReleased', x1, y1, 0);
        };
        const touch = (type, touchPoints) => browser.send('Input.dispatchTouchEvent', { type, touchPoints }, page);
        const touchTap = async (sq) => {
            const [x, y] = await center(sq);
            await touch('touchStart', [{ x, y }]);
            await touch('touchEnd', []);
        };
        const touchDrag = async (from, to) => {
            const [x0, y0] = await center(from), [x1, y1] = await center(to);
            await touch('touchStart', [{ x: x0, y: y0 }]);
            for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: x0 + (x1 - x0) * i / 8, y: y0 + (y1 - y0) * i / 8 }]);
            await touch('touchEnd', []);
        };

        const hidden = (id) => evaluate(`document.getElementById('${id}').classList.contains('hidden')`);
        const count = (selector) => evaluate(`document.querySelectorAll('${selector}').length`);
        const highlight = (sq) => evaluate(`getComputedStyle(document.querySelector('#board td[data-sq="${sq}"]'), '::before').opacity`);

        // The board sizes in the menu are radio buttons with a picture each
        const chosenSize = () => evaluate('[...document.querySelectorAll("#ng-size input:checked")].map(i => i.value).join()');
        const chooseSize = (size) => click(`#ng-size input[value="${size}"]`);

        // The rule sets are cards on a screen of their own, which "Change rules" opens
        const rulesOffered = () => evaluate('[...document.querySelectorAll("#ruleset-list .ruleset-card")].map(c => c.dataset.ruleset).join()');
        const chooseRules = async (name) => {
            await click('#change-rules');
            await click(`#ruleset-list [data-ruleset="${name}"]`);
        };

        // The players: human or machine, and for a machine Minimax or MCTS; in the menu (ng) or next to the board (game)
        const choosePlayer = async (side, type, where = 'ng') => {
            if (type !== 'human') await click(`input[name="${where}-${side}-ai"][value="${type}"]`);
            await click(`input[name="${where}-${side}-player"][value="${type === 'human' ? 'human' : 'machine'}"]`);
        };
        const menuStrength = (side) => evaluate(`document.querySelector('#ng-${side}-strength label').innerText.replace(/\\s+/g, ' ').trim()`);
        // An analysis (eval or suggestions), in the menu (ng) or in the game: its AI, its Elo, and what the screen says
        const chooseAnalysis = async (where, key, type, elo) => {
            await click(`input[name="${where}-${key}-ai"][value="${type}"]`);
            await setRange(`${where}-${key}-elo`, elo);
        };
        const analysisShown = (where, key) => evaluate(`chosenPlayer('${where}-${key}') + ' ' + document.querySelector('#${where}-${key}-strength label').innerText.replace(/\\s+/g, ' ').trim()`);
        const searchCountOf = (key) => evaluate(`(() => { const type = analysisType(app.analysis['${key}'], app.rules); return searchCount(type, app.size, app.analysis['${key}'].elo[type][app.size]); })()`);
        const popupShown = (id) => evaluate(`getComputedStyle(document.querySelector('#${id} .popup')).display !== 'none'`);
        const visits = 'parseInt(document.getElementById("eval-detail").textContent)';  // of the eval bar's search
        const aiOffered = (type) => evaluate(`!playerRadio('ng-defender', 'ai', '${type}').disabled`);

        const startButton = () => evaluate('document.getElementById("ng-start").textContent');

        // --- Load: the main menu, set to Copenhagen (11x11) ---
        const menuOpen = () => evaluate('!document.getElementById("menuText").classList.contains("hidden")');
        const escape = () => evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
        await evaluate('localStorage.clear()');
        await browser.send('Page.reload', {}, page);
        await waitFor('typeof app !== "undefined" && app.models.length > 0 && !document.querySelector("#menuText .panel-content.pending")',
            'the page, the model list and the menu', 60000);
        check(await menuOpen() && !(await evaluate('app.started')) && await hidden('menu-back') && await hidden('menu-close'),
            'the page opens at the main menu, with no game to go back to');
        check(await startButton() === 'Start game', 'its button says "Start game"');
        await evaluate('applyPrefs({ analysis: { eval: { on: true, type: "mcts", eloBySize: { 11: 2600 }, continuous: false } } })');
        check(await evaluate('app.analysis.eval.type === "minimax" && app.analysis.eval.elo.minimax[11] === 3500 && app.analysis.eval.elo.mcts[11] === 2800'),
            'the eval bar starts with Minimax, also with preferences from before there was an Elo for each AI');
        await screenshot('start_menu.png');
        await escape();
        check(await menuOpen(), 'Escape does not close it before the first game');
        check(await chosenSize() === '11' && await evaluate('newGameForm.rules.name') === 'copenhagen',
            'it offers Copenhagen on an 11x11 board first');
        check(await evaluate('[...document.querySelectorAll("#ng-size tbody")].map(t => t.querySelectorAll("td").length).join()') === '49,81,121' &&
            await evaluate('[...document.querySelectorAll("#ng-size tbody")].map(t => t.textContent.trim().length).join()') === '13,25,37',
            'it shows the three boards with their pieces at the start');
        const look = (size, what) => evaluate(`(() => { const label = document.querySelector('#ng-size input[value="${size}"]').parentElement; return ${what}; })()`);
        const [px, py] = await look(7, '(() => { const r = label.querySelector("table").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()');
        for (let i = 0; i < 2; i++) {
            await mouse('mousePressed', px, py, 1);
            await mouse('mouseReleased', px, py, 0);
            check(await chosenSize() === '7' && await evaluate('newGameForm.rules.name') === 'brandubh_2_5w',
                i === 0 ? 'a click on the 7x7 picture chooses it, with Brandubh 2.5W' : 'a second click does not undo the choice');
        }
        check(await look(7, 'getComputedStyle(label).borderColor') !== await look(11, 'getComputedStyle(label).borderColor') &&
            await look(7, 'getComputedStyle(label.querySelector("table")).opacity') === '1' && await look(11, 'getComputedStyle(label.querySelector("table")).opacity') === '0.5',
            'the chosen picture is highlighted, the others are dimmed');
        await screenshot('start_menu_7.png');
        // The players: two humans at first; "Machine" shows the kinds of machine and the strength
        check(await evaluate('chosenPlayer("ng-attacker") + chosenPlayer("ng-defender")') === 'humanhuman' && await hidden('ng-attacker-ai') && await hidden('ng-defender-ai'),
            'both sides are human at first, without a choice of machine');
        const middle = (selector) => evaluate(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        const clickOn = async (selector) => {
            const [x, y] = await middle(selector);
            await mouse('mousePressed', x, y, 1);
            await mouse('mouseReleased', x, y, 0);
        };
        await clickOn('#ng-defender label:nth-child(2) svg');
        check(await evaluate('chosenPlayer("ng-defender")') === 'mcts' && !(await hidden('ng-defender-ai')) && !(await hidden('ng-defender-strength')) && await menuStrength('defender') === 'Elo: 1500 Search: 1 position, T 0.20' &&
            await evaluate('chosenPlayer("ng-attacker")') === 'human' && await hidden('ng-attacker-ai'), 'a click on the machine icon of the defenders chooses MCTS for them only');
        await clickOn('#ng-defender-ai label:nth-child(1)');
        check(await evaluate('chosenPlayer("ng-defender")') === 'minimax' && (await menuStrength('defender')).endsWith('positions') &&
            await evaluate('chosenPlayer("ng-attacker")') === 'human', 'the toggle below chooses Minimax, with its own strength');
        check(await evaluate(`(() => { const box = (s) => document.querySelector(s).getBoundingClientRect(), machine = box('#ng-defender label:nth-child(2)');
            return [...document.querySelectorAll('#ng-defender-ai label')].map(l => l.getBoundingClientRect()).every(r => r.top >= machine.bottom && Math.abs(r.left - machine.left) < 1 && Math.abs(r.right - machine.right) < 1); })()`),
            'Minimax and MCTS are right below "Machine"');
        // The "i" of each: on hover, or after a click until the next click elsewhere; it does not choose
        const infoShown = (type) => evaluate(`getComputedStyle(document.getElementById('ng-defender-${type}-info')).display !== 'none'`);
        const mctsInfo = '#ng-defender-ai label:nth-of-type(2) .info-icon';
        check(!(await infoShown('mcts')) && !(await infoShown('minimax')), 'the explanations are hidden at first');
        await mouse('mouseMoved', ...await middle(mctsInfo), 0);
        check(await infoShown('mcts') && !(await infoShown('minimax')) && (await evaluate('document.getElementById("ng-defender-mcts-info").innerText')).includes('AlphaZero'),
            'pointing at the "i" of MCTS explains it');
        check(await evaluate('Math.abs(document.getElementById("ng-defender-mcts-info").getBoundingClientRect().width - document.getElementById("ng-size").getBoundingClientRect().width) < 1'),
            'the explanation is as wide as the menu');
        await screenshot('start_menu_info.png');
        await clickOn(mctsInfo);
        await mouse('mouseMoved', 5, 5, 0);
        check(await infoShown('mcts') && await evaluate('chosenPlayer("ng-defender")') === 'minimax', 'after a click it stays, and MCTS is not chosen by it');
        await mouse('mousePressed', 5, 5, 1);
        await mouse('mouseReleased', 5, 5, 0);
        check(!(await infoShown('mcts')), 'a click elsewhere hides it');
        await screenshot('start_menu_machine.png');
        await clickOn('#ng-defender label:nth-child(1) svg');
        check(await evaluate('chosenPlayer("ng-defender")') === 'human' && await hidden('ng-defender-ai') && await hidden('ng-defender-strength'), 'a click on the human icon hides them again');
        // Nothing moves when a human or a machine is chosen: the places of everything that is always there
        const places = () => evaluate('[...document.querySelectorAll("#menuText .menu-heading, #ng-size, #ng-rules, #menuText .player-buttons, #ng-eval, #ng-suggestions, #ng-start")].map(el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round).join(); }).join(" ")');
        const nothingMoves = async () => {
            const seen = new Set();
            for (const attacker of ['human', 'minimax', 'mcts']) {
                for (const defender of ['mcts', 'human']) {
                    await choosePlayer('attacker', attacker);
                    await choosePlayer('defender', defender);
                    seen.add(await places());
                }
                // The shortest and the longest count next to the Elo
                for (const elo of attacker === 'human' ? [] : [1000, 1200, 1900, 4000]) { await setRange('ng-attacker-elo', elo); seen.add(await places()); }
            }
            await setRange('ng-attacker-elo', 1500);
            await choosePlayer('attacker', 'human');
            return seen.size === 1;
        };
        check(await nothingMoves(), 'nothing in the menu moves when a human or a machine is chosen');
        check(await evaluate('getComputedStyle(document.getElementById("ng-attacker-ai")).visibility') === 'hidden', 'the choices of a machine do not show for a human');
        // The eval bar and the suggestions are switches
        const switches = () => evaluate('document.getElementById("ng-eval-on").checked + "," + document.getElementById("ng-suggestions-on").checked');
        check(await switches() === 'true,false', 'the eval bar is on at first, the move suggestions are off');
        // The cogwheel of each opens its text and its settings, which stay until a click elsewhere
        for (const [key, word] of [['eval', 'ahead'], ['suggestions', 'arrows']]) {
            check(!(await popupShown(`ng-${key}`)), `the settings of ${key} are closed at first`);
            await clickOn(`#ng-${key} .cog`);
            check(await popupShown(`ng-${key}`) && (await evaluate(`document.querySelector('#ng-${key} .popup p').textContent`)).includes(word) && await switches() === 'true,false',
                'the cogwheel opens them, with an explanation, and does not turn the switch');
        }
        check(!(await popupShown('ng-eval')) && await analysisShown('ng', 'suggestions') === 'minimax Elo: 2050 Search: 390K positions', 'only one is open; on 7x7 it starts with Minimax at 2050 Elo, with the positions for a list of moves');
        await clickOn('#ng-suggestions-ai label:nth-of-type(2)');
        check(await popupShown('ng-suggestions') && await analysisShown('ng', 'suggestions') === 'mcts Elo: 1950 Search: 3.1K positions', 'a click inside chooses MCTS, which has an Elo of its own, and they stay open');
        await clickOn('#ng-suggestions-ai label:nth-of-type(1)');
        check(await analysisShown('ng', 'suggestions') === 'minimax Elo: 2050 Search: 390K positions', 'and Minimax comes back with the Elo it had');
        await screenshot('start_menu_settings.png');
        await clickOn('#ng-suggestions-ai label:nth-of-type(2) .info-icon');
        check(await evaluate('document.getElementById("ng-suggestions-mcts-info").getBoundingClientRect().top >= document.getElementById("ng-suggestions-ai").getBoundingClientRect().bottom') && (await analysisShown('ng', 'suggestions')).startsWith('minimax'), 'the "i" of MCTS explains it there too, below the buttons');
        await clickOn('#ng-suggestions-ai label:nth-of-type(2)');
        await escape();
        check(!(await popupShown('ng-suggestions')) && (await analysisShown('ng', 'suggestions')).startsWith('mcts'), 'Escape closes them');
        // Each AI has its own Elo on each board size, kept while the menu is open. Where Minimax cannot play, MCTS does it
        const evalShown = [];
        for (const [size, rules] of [[7, 'brandubh_2_5w'], [9, 'sami_tablut'], [11, 'copenhagen'], [11, 'fetlar'], [11, 'copenhagen'], [7, 'brandubh_2_5w']]) {
            await chooseSize(size);
            await chooseRules(rules);
            evalShown.push(await analysisShown('ng', 'eval'));
        }
        check(evalShown.join() === 'minimax Elo: 2050 Search: 140K positions,minimax Elo: 3300 Search: 930K positions,minimax Elo: 3500 Search: 490K positions,mcts Elo: 2800 Search: 310 positions,' +
            'minimax Elo: 3500 Search: 490K positions,minimax Elo: 2050 Search: 140K positions', `the eval bar starts with Minimax on every board, and with MCTS for Fetlar only: ${evalShown.join(', ')}`);
        await click('input[name="ng-eval-ai"][value="mcts"]');
        await setRange('ng-eval-elo', 1650);
        await chooseSize(11);
        check(await analysisShown('ng', 'eval') === 'mcts Elo: 2800 Search: 310 positions', 'on 11x11 the eval bar starts with 2800 Elo');
        await chooseSize(7);
        check(await analysisShown('ng', 'eval') === 'mcts Elo: 1650 Search: 36 positions', 'and 7x7 keeps the Elo chosen for it');
        await setRange('ng-eval-elo', 1000);
        check(await analysisShown('ng', 'eval') === 'mcts Elo: 1550 Search: 5 positions', 'the eval bar starts with the first Elo that MCTS searches for, without the weaker levels of the players');
        await setRange('ng-eval-elo', 1950);
        // The text of a switch belongs to the switch: it turns it, and does not open the settings
        const onText = async (id) => { const [x, y] = await evaluate(`(() => { const r = document.querySelector('label[for=${id}] span').getBoundingClientRect(); return [r.left + 10, r.top + r.height / 2]; })()`); return [x, y]; };
        for (const state of ['false,false', 'true,false']) {
            const [x, y] = await onText('ng-eval-on');
            await mouse('mousePressed', x, y, 1);
            await mouse('mouseReleased', x, y, 0);
            check(await switches() === state && !(await popupShown('ng-eval')), 'a click on the text turns the switch');
        }
        await clickOn('#ng-eval-on');
        await clickOn('#ng-suggestions-on');
        check(await switches() === 'false,true', 'a click turns each on or off');
        await screenshot('start_menu_switches.png');
        await clickOn('#ng-eval-on');
        await clickOn('#ng-suggestions-on');
        // The colors of the pieces: a switch that counts at once, and is remembered
        const colors = () => evaluate(`(() => { const pieces = (s) => [...new Set([...document.querySelectorAll(s)].map(p => p.textContent).filter(Boolean))].sort().join('');
            return [pieces('#board .piece'), pieces('#ng-size .piece'), app.cells.findIndex(c => c.piece.textContent) >= 0 && app.cells[app.game.board.indexOf(ATTACKER)].piece.textContent, $('ng-attacker').previousElementSibling.textContent, $('ng-defender').previousElementSibling.textContent,
                getComputedStyle($('eval-bar-container')).backgroundColor, getComputedStyle($('eval-bar')).backgroundColor, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}').invertColors || false].join('|'); })()`);
        check(await colors() === '⚪⚫⬜|⚪⚫⬜|⚫|Attackers (black)|Defenders (white)|rgb(38, 38, 38)|rgb(230, 230, 230)|false', 'the attackers are black and the defenders white at first');
        await clickOn('#ng-invert');
        check(await colors() === '⚪⚫⬛|⚪⚫⬛|⚪|Attackers (white)|Defenders (black)|rgb(230, 230, 230)|rgb(38, 38, 38)|true', '"Invert piece colors" switches them on the board, in the menu and on the eval bar');
        await screenshot('start_menu_inverted.png');
        await clickOn('#ng-invert');
        check((await colors()).endsWith('|false'), 'and back');
        // The rules screen of each board size: the main rule set first, the others often as "Like ..., except"
        const chosenCard = () => evaluate('document.querySelector("#ruleset-list .chosen").dataset.ruleset');
        for (const [size, names] of [[11, 'copenhagen,fetlar,historical_lewis,historical_bell,simple_tafl'],
            [9, 'sami_tablut,sami_tablut_2026,market_hnefatafl,sea_battle_9x9'], [7, 'brandubh_2_5w,brandubh_2,brandubh_1,walker_brandubh']]) {
            await chooseSize(size);
            check(await hidden('rulesScreen'), 'the rules screen is closed at first');
            await click('#change-rules');
            check(!(await hidden('rulesScreen')) && await rulesOffered() === names && await chosenCard() === names.split(',')[0],
                `"Change rules" shows the rule sets of the ${size}x${size} board, the main one chosen`);
            await screenshot(`rules_${size}.png`);
            await escape();
            check(await hidden('rulesScreen') && await menuOpen(), 'Escape goes back to the menu, not to the game');
        }
        check(await evaluate('Object.keys(RULESETS).sort().join() === Object.keys(RULESET_INFO).sort().join()'), 'every rule set is described');
        check(await evaluate('Object.entries(RULESET_INFO).every(([name, info]) => !info.like || RULESETS[info.like].board_size === RULESETS[name].board_size)'),
            'a rule set is only compared with one of the same board size');
        await chooseSize(11);
        await click('#change-rules');
        check((await evaluate('document.querySelector("#ruleset-list [data-ruleset=fetlar]").innerText')).includes('Like Copenhagen Hnefatafl, except:'),
            'Fetlar is described by its differences from Copenhagen');
        const [fx, fy] = await evaluate('(() => { const r = document.querySelector("#ruleset-list [data-ruleset=fetlar] li").getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()');
        await mouse('mousePressed', fx, fy, 1);
        await mouse('mouseReleased', fx, fy, 0);
        check(await hidden('rulesScreen') && await evaluate('newGameForm.rules.name') === 'fetlar' &&
            await evaluate('document.getElementById("ng-ruleset-name").textContent') === 'Fetlar Hnefatafl', 'a click anywhere on a card chooses its rules and goes back to the menu');
        await click('#change-rules');
        check(await chosenCard() === 'fetlar', 'the screen marks the chosen rules');
        await escape();
        await chooseSize(7);
        // Minimax plays one rule set per board size; choosing other rules replaces it
        check(await aiOffered('mcts') && await aiOffered('minimax') &&
            await evaluate('newGameForm.model().id') === 'brandubh_2_5w_weakproof_1000' && await hidden('ng-warning'),
            'it offers both AIs, with the Brandubh 2.5W network');
        check(await evaluate('parseFloat(getComputedStyle(document.querySelector("#ng-defender-strength .elo")).fontSize) > parseFloat(getComputedStyle(document.querySelector("#ng-defender-strength .count")).fontSize)'), 'the Elo is larger than the count below it');
        // The Elo sliders: the numbers of the formula in RATINGS.md, and the ends that an AI cannot reach
        const counts = (type, size, from, to, step) => evaluate(`Array.from({ length: (${to} - ${from}) / ${step} + 1 }, (_, i) => searchCount('${type}', ${size}, ${from} + ${step} * i)).join()`);
        check(await counts('minimax', 7, 1050, 2050, 50) === '10,13,16,20,26,32,41,53,69,91,120,160,230,330,490,770,1300,2400,5500,17000,140000' &&
            await counts('minimax', 9, 1000, 3500, 250) === '17,41,99,240,620,1700,5200,18000,82000,580000,11000000' &&
            await counts('minimax', 11, 1000, 3250, 250) === '11,29,68,150,330,720,1600,4100,12000,49000' && await counts('minimax', 11, 3600, 3600, 1) === '2800000', 'the positions of Minimax are those of RATINGS.md');
        check(await counts('mcts', 7, 1000, 2000, 250) === '1,1,1,150,9800' && await counts('mcts', 9, 1500, 2750, 250) === '1,1,20,170,1100,6700' &&
            await counts('mcts', 11, 2000, 3000, 250) === '1,7,42,220,1200', 'and so are the simulations of MCTS');
        // MCTS below 3 simulations: 1 simulation and the temperature with this rating
        const weakLevels = (size, elos) => evaluate(`[${elos}].map(elo => [searchCount('mcts', ${size}, elo), weakTemperature(${size}, elo)?.toFixed(2)].join(':')).join()`);
        check(await weakLevels(7, [900, 993, 1239, 1275, 1495, 1500, 1536]) === '1:2.50,1:2.50,1:1.00,1:0.90,1:0.20,1:0.20,3:' &&
            await weakLevels(9, [1000, 1108, 1800, 1814]) === '1:1.34,1:1.20,1:0.20,3:' &&
            await weakLevels(11, [1000, 1147, 1500, 2100, 2135, 2162]) === '1:1.57,1:1.40,1:1.05,1:0.26,1:0.20,3:', 'below the rating of 3 simulations, the temperature sets the Elo of MCTS');
        // Then the network's probabilities p take the place of the visits, as p ^ (1 / T): 60 % and 30 % become 76 % and 24 % at 0.6
        check(await evaluate('[0.75, 0.77].map(random => chooseMove([{ move: 1, visits: 0, prior: 0.6 }, { move: 2, visits: 0, prior: 0.3 }], 0.6, () => random)).join()') === '1,2',
            'with 1 simulation, the move is drawn from the probabilities of the network');
        for (const [rules, type, lowest, highest, first, last] of [['brandubh_2_5w', 'mcts', 1000, 2050, '1 position, T 2.37', '72K positions'], ['brandubh_2_5w', 'minimax', 1050, 2050, '10 positions', '140K positions'],
            ['sami_tablut', 'mcts', 1000, 2900, '1 position, T 1.34', '21K positions'], ['sami_tablut', 'minimax', 1000, 3500, '17 positions', '11M positions'],
            ['fetlar', 'mcts', 1000, 3200, '1 position, T 1.57', '5.6K positions'], ['copenhagen', 'mcts', 1000, 3200, '1 position, T 1.57', '5.6K positions'], ['copenhagen', 'minimax', 1000, 3600, '11 positions', '2.8M positions']]) {
            await evaluate(`document.querySelector('#ng-size input[value="' + RULESETS['${rules}'].board_size + '"]').click()`);
            await chooseRules(rules);
            await choosePlayer('defender', type);
            const at = () => evaluate('document.getElementById("ng-defender-elo").value');
            await setRange('ng-defender-elo', 1000);
            check(await at() === String(lowest) && await menuStrength('defender') === `Elo: ${lowest} Search: ${first}`, `${type} under ${rules} starts at ${lowest} Elo, ${first}`);
            await setRange('ng-defender-elo', 4000);
            check(await at() === String(highest) && await menuStrength('defender') === `Elo: ${highest} Search: ${last}`, `and goes up to ${highest} Elo, ${last}`);
        }
        check(await evaluate('document.querySelector("#ng-defender-strength .range-ends").innerText.replace(/\\s+/g, " ")') === '1000 3600', 'the slider goes up to the strongest AI of the board');
        await screenshot('start_menu_elo.png');
        await setRange('ng-defender-elo', 1500);
        await choosePlayer('defender', 'human');
        await chooseSize(7);
        await chooseRules('brandubh_2');
        check(await evaluate('newGameForm.model().id') === 'brandubh_2_baseline_400', 'choosing Brandubh 2 chooses its network');
        check(!(await aiOffered('minimax')), 'it does not offer Minimax for Brandubh 2');
        for (const [size, own, other] of [[7, 'brandubh_2_5w', 'brandubh_1'], [9, 'sami_tablut', 'sami_tablut_2026'], [11, 'copenhagen', 'fetlar']]) {
            await chooseSize(size);
            await chooseRules(own);
            check(await aiOffered('minimax'), `it offers Minimax for ${own}`);
            await choosePlayer('defender', 'minimax');
            await chooseRules(other);
            check(!(await aiOffered('minimax')) && await evaluate('chosenPlayer("ng-defender")') === 'mcts', `for ${other}, MCTS replaces it`);
        }
        await choosePlayer('defender', 'human');
        await chooseSize(7);
        check(await evaluate('newGameForm.rules.name') === 'brandubh_2_5w', 'going back to the 7x7 board chooses Brandubh 2.5W again');
        // The moves below are played under Brandubh 2, where the attackers start
        await chooseRules('brandubh_2');
        await click('#ng-start');
        await waitFor('app.started && app.rules.name === "brandubh_2"', 'the Brandubh 2 game');
        check(!(await menuOpen()) && await evaluate('app.cells.length') === 49,
            '"Start game" starts Brandubh 2 on a 7x7 board');
        check(await evaluate('document.getElementById("game-info").innerText.trim()') === 'Brandubh 2 (7×7)', 'above the board is only the name of the rules');
        check(await evaluate('[...document.querySelectorAll("#help-container button")].map(b => b.textContent).join()') === 'Undo,Restart,New game,Help,Engine settings' &&
            await evaluate('document.getElementById("menu-btn").getBoundingClientRect().top - document.getElementById("undo-btn").getBoundingClientRect().bottom > 1.5 * (document.getElementById("restart-btn").getBoundingClientRect().left - document.getElementById("undo-btn").getBoundingClientRect().right)'),
            'Undo and Restart are a little apart from the other buttons');
        await click('#menu-btn');
        check(await startButton() === 'Restart game', 'during a game, the button of the menu says "Restart game"');
        await click('#menu-back');
        check(await evaluate('[...document.querySelectorAll("#board-ranks span")].map(s => s.textContent).join()') === '7,6,5,4,3,2,1' &&
            await evaluate('[...document.querySelectorAll("#board-files span")].map(s => s.textContent).join()') === 'a,b,c,d,e,f,g' &&
            await evaluate('(() => { const r = document.getElementById("board-table").getBoundingClientRect(); return Math.abs(r.width - 700) < 2 && Math.abs(r.height - 700) < 2; })()'),
            'chess-style coordinates sit outside the 7x7 board without shrinking it');
        check(await count('#board td.corner') === 4 && await count('#board td.throne') === 1, 'its corners and throne are marked');
        await waitFor(`app.modelState === "ready" && ${visits} >= 2500`, 'the Brandubh 2 model and its analysis', 60000);
        const score = await evaluate('document.getElementById("eval-value").textContent');
        check(/^[+-]\d+\.\d+$/.test(score), `the Brandubh 2 network evaluates the position (${score})`);

        // --- The eval bar: between the two players, with the part of each side at its end ---
        const evalBar = () => evaluate(`(() => { const box = (s) => document.querySelector(s).getBoundingClientRect().toJSON(), bar = box('#eval-bar-container'), part = box('#eval-bar'), text = (id) => document.getElementById(id).textContent;
            return { bar, part, defenders: box('#defender-side'), attackers: box('#attacker-side'), icon: box('#game-defender .player-buttons'), value: Number(text('outlook-value').replace(/^.*\\)/, '')), number: text('eval-value'), leader: text('eval-leader'), detail: text('eval-detail'), places: ['#eval-value', '#eval-detail', '#eval-leader', '#player-names'].map(box) }; })()`);
        await sleep(400);  // the bar moves to its place
        const e = await evalBar();
        check(e.bar.height > 10 * e.bar.width && e.bar.top > e.defenders.bottom && e.bar.bottom < e.attackers.top && Math.abs((e.bar.top - e.defenders.bottom) - (e.attackers.top - e.bar.bottom)) < 2 && e.bar.top - e.defenders.bottom < 75 &&
            Math.abs(e.bar.left + e.bar.width / 2 - e.icon.left - e.icon.width / 2) < 2, 'the eval bar is vertical, from the defenders to the attackers, below their icons');
        check(Math.abs(e.part.height / (e.bar.height - 2) - (1 - e.value) / 2) < 0.01 && Math.abs(e.part.top - e.bar.top) < 2, `the part of the defenders is as long as their chances (${(100 * e.part.height / e.bar.height).toFixed(0)} % at ${e.value})`);
        check(!(await evaluate('document.getElementById("player-names").textContent')).includes('Eval') && e.leader === (e.number.startsWith('+') ? 'attackers leading' : 'defenders leading'), `next to it are only the number and who leads: ${e.number}, ${e.leader}`);
        check(/^\d+ positions analyzed$/.test(e.detail) && e.places[1].top >= e.places[0].bottom - 1 && e.places[2].top >= e.places[1].bottom - 1 && e.places[1].right <= e.places[3].right + 1,
            `between them is how many positions were analyzed (${e.detail})`);
        const shownFor = async (...args) => { await evaluate(`setEval(${args.map(a => JSON.stringify(a)).join()})`); await sleep(400); const { part, bar, number, leader } = await evalBar(); return [number, leader, (part.height / (bar.height - 2)).toFixed(2)].join('|'); };
        check(await shownFor(0.5, '9 positions') === '+0.89|attackers leading|0.25' && await shownFor(-0.5, '9 positions') === '-0.89|defenders leading|0.75' && await shownFor(0.0001, '9 positions') === '+0.00|even|0.50' &&
            await shownFor(null, 'searching…') === '–|searching…|0.50' && await shownFor(-1, '–', 'Game over', 'defenders won') === 'Game over|defenders won|1.00', 'it shows who leads, by how much, and why there is no number');
        await evaluate('refreshAnalysis()');
        await waitFor(`${visits} >= 2500`, 'the analysis again');

        // --- The network's outlook: hidden until the pointer is on the number next to the eval bar ---
        const outlookShown = () => evaluate('getComputedStyle(document.getElementById("eval-outlook")).display !== "none"');
        await waitFor('app.outlook && app.outlook.ending', 'the network\'s outlook');
        check(!(await outlookShown()), 'the outlook is hidden at first');
        const [bx, ex, ey] = await evaluate('(() => { const bar = document.getElementById("eval-bar-container").getBoundingClientRect(), r = document.getElementById("eval-value").getBoundingClientRect(); return [bar.left + bar.width / 2, r.left + 10, r.top + r.height / 2]; })()');
        await mouse('mouseMoved', bx, ey, 0);
        check(!(await outlookShown()), 'pointing at the bar itself does not show it');
        await mouse('mouseMoved', ex, ey + 150, 0);
        check(!(await outlookShown()), 'nor does pointing at the empty space below the number');
        await mouse('mouseMoved', ex, ey, 0);
        const outlook = await evaluate('document.getElementById("eval-outlook").innerText');
        check(await outlookShown() && /Value \(−1 to \+1\)\s+[+-][01]\.\d{3}/.test(outlook) && outlook.includes('The MCTS network expects') && /Moves left\s+about \d+/.test(outlook) &&
            await count('#outlook-endings li') >= 2 && outlook.includes('%'),
            `pointing at the number shows it: ${outlook.replace(/\s+/g, ' ')}`);
        check(!outlook.includes('Exit fort') && !outlook.includes('Encirclement'), 'it leaves out the endings Brandubh 2 does not have');
        const cardGap = await evaluate('document.getElementById("eval-outlook").getBoundingClientRect().left - document.getElementById("board").getBoundingClientRect().right');
        check(cardGap >= 0, `the card is next to the board, not over it (${cardGap.toFixed(0)} px between them)`);
        await screenshot('outlook.png');
        await mouse('mouseMoved', 5, 5, 0);
        check(!(await outlookShown()), 'it hides again when the pointer leaves');
        await click('#help-btn');
        check((await evaluate('document.getElementById("rules-text").textContent')).includes('on the throne only when attackers surround him on all four sides'),
            'the help lists the rules of Brandubh 2');
        await screenshot('help.png');
        await click('[data-close="helpText"]');

        // --- The players next to the board: boxes with the current choice, the rest slides out of them ---
        // What slides out is there all the time, but clipped away while it is in
        const isOut = (selector) => evaluate(`!getComputedStyle(document.querySelector('${selector}')).clipPath.includes('100%')`);
        const out = (selector) => waitFor(`getComputedStyle(document.querySelector('${selector}')).clipPath === 'inset(-5px)'`, `${selector} to slide out`, 3000);
        const shown = (side) => evaluate(`(() => {
            const panel = document.getElementById('${side}-side');
            const clipped = [...panel.querySelectorAll('label, .slider')].filter(el => getComputedStyle(el).clipPath.includes('100%'));
            clipped.forEach(el => { el.style.display = 'none'; });
            const text = panel.innerText.replace(/\\s+/g, ' ').trim();
            clipped.forEach(el => { el.style.display = ''; });
            return text;
        })()`);
        const head = (side) => `#game-${side} .player-buttons label:has(input:checked)`;
        const otherHead = (side) => `#game-${side} .player-buttons label:has(input:not(:checked))`;
        const aiBox = (side) => `#game-${side}-ai label:has(input:checked)`;
        const otherAi = (side) => `#game-${side}-ai label:has(input:not(:checked))`;
        const away = async () => { await mouse('mouseMoved', 5, 5, 0); await sleep(500); };
        const top = (selector) => evaluate(`document.querySelector('${selector}').getBoundingClientRect().top`);
        const attackersTop = await top('#game-attacker .player-buttons');
        const barPlace = () => evaluate('(() => { const r = document.getElementById("eval-bar-container").getBoundingClientRect(); return [r.top, r.bottom].join(); })()');
        const barOfHumans = await barPlace();
        check(await shown('attacker') === 'Attacker: Human' && await shown('defender') === 'Defender: Human', 'next to the board are the names of the sides and who plays them');
        // Hover: out while the mouse is on it, back in when it leaves
        await mouse('mouseMoved', ...await middle(head('defender')), 0);
        await out(otherHead('defender'));
        check((await shown('defender')).endsWith('Change to machine') && !(await isOut(otherHead('attacker'))), 'on hover, the machine head slides out, with "Change to machine"');
        await screenshot('players_hover.png');
        await away();
        check(!(await isOut(otherHead('defender'))) && await evaluate('app.players.defender.type') === 'human', 'it slides back in when the mouse leaves, and nothing has changed');
        // A click holds it out, until a click elsewhere
        await clickOn(head('defender'));
        await away();
        check(await isOut(otherHead('defender')) && await evaluate('app.players.defender.type') === 'human', 'a click on the head holds it out');
        await mouse('mousePressed', 5, 5, 1);
        await mouse('mouseReleased', 5, 5, 0);
        await sleep(500);
        check(!(await isOut(otherHead('defender'))), 'a click elsewhere lets it in again');
        // From the head over to what slid out, and a click there
        await setRange('game-defender-elo', 1400);  // 1 simulation
        await mouse('mouseMoved', ...await middle(head('defender')), 0);
        await out(otherHead('defender'));
        await clickOn(otherHead('defender'));
        await away();
        check(await evaluate('app.players.defender.type') === 'mcts' && await shown('defender') === 'Defender: Machine MCTS i Elo: 1400' && !(await isOut(otherHead('defender'))),
            'a click on the machine head changes the player, and it slides in');
        await setRange('game-attacker-elo', 2000);  // 9,800 simulations: time to see it think
        await clickOn(head('attacker'));
        await out(otherHead('attacker'));
        await clickOn(otherHead('attacker'));
        await waitFor('document.getElementById("attacker-label").innerText.includes("Thinking")', 'the message that a machine is thinking', 5000);
        check(Math.abs(await top('#game-attacker .player-buttons') - attackersTop) < 1, 'the attackers keep their place');
        check(await barPlace() === barOfHumans, 'and so does the eval bar, with two machines as with two humans');
        // The strength: a box with the number, and the slider slides out
        const slider = '#game-attacker-strength .slider';
        await away();
        check(!(await isOut(slider)), 'the slider is in at first');
        await mouse('mouseMoved', ...await middle('#game-attacker-strength label'), 0);
        await out(slider);
        check(await evaluate(`(() => { const box = (s) => document.querySelector(s).getBoundingClientRect(), board = box('#board-table');
                const head = box('#game-attacker .player-buttons'), strength = box('#game-attacker-strength label');
                return Math.abs(board.bottom - head.bottom - 32) < 2 && strength.bottom < head.top && Math.abs(box('${slider}').bottom - strength.top) < 2 &&
                    box('${slider}').left > board.right && document.documentElement.scrollHeight <= innerHeight; })()`),
            'on hover the slider slides out: the head of the attackers is half a square above the lower edge of the board, their boxes are above it, and the slider above those');
        // The attackers mirror the defenders, and leave the corner below them to the list of moves
        check(await evaluate(`(() => { const box = (s) => document.querySelector(s).getBoundingClientRect(), board = box('#board-table'), middle = (r) => (r.top + r.bottom) / 2 - (board.top + board.bottom) / 2;
                return ['.player-buttons', '-ai label:has(input:checked)', '-strength label'].every(part => { const at = (side) => middle(box('#game-' + side + (part[0] === '-' ? '' : ' ') + part)); return Math.abs(at('attacker') + at('defender')) < 3; }) &&
                    box('#moves').top > box('#attacker-side').bottom && box('#moves').left > box('#help-container').right && Math.abs(box('#moves').top - board.bottom) < 2 && Math.abs(box('#moves').bottom - box('#settings-btn').bottom) < 2 && box('#moves').right <= innerWidth; })()`),
            'the attackers mirror the defenders, and the list of moves is in the corner below them, from the edge of the board to that of the buttons');
        await screenshot('players.png');
        const [sx, sy] = await middle('#game-attacker-elo');
        await mouse('mouseMoved', sx, sy, 0);
        await mouse('mousePressed', sx, sy, 1);
        for (let i = 1; i <= 5; i++) await mouse('mouseMoved', sx - 60 * i, sy - 20 * i, 1);
        await sleep(500);
        check(await isOut(slider), 'it stays out while the slider is moved, also when the mouse leaves it');
        await mouse('mouseReleased', sx - 300, sy - 100, 0);
        await away();
        check(!(await isOut(slider)) && await evaluate('app.players.attacker.elo') === 1000 && (await shown('attacker')).endsWith('Elo: 1000'), 'then the box shows the new Elo');
        // Brandubh 2 has no Minimax, so there is nothing to change MCTS to
        await clickOn(aiBox('attacker'));
        await sleep(500);
        check(!(await isOut(otherAi('attacker'))), 'without Minimax for the rules, nothing slides out of MCTS');
        await mouse('mouseMoved', ...await middle(`${aiBox('attacker')} .info-icon`), 0);
        check(await evaluate('(() => { const r = document.getElementById("game-attacker-mcts-info").getBoundingClientRect(), side = document.getElementById("attacker-side").getBoundingClientRect(); return r.height > 50 && r.right <= side.left && r.bottom <= innerHeight; })()'),
            'the "i" explains MCTS there too, beside the player');
        await screenshot('players_info.png');
        // From the keyboard: the other head slides out of the one in focus, and the arrow keys change it
        await choosePlayer('attacker', 'human', 'game');
        await choosePlayer('defender', 'human', 'game');
        await idle();
        const key = async (name, code) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code }, page); };
        await evaluate('playerRadio("game-attacker", "player", "human").focus()');
        await key('ArrowRight', 39);
        check(await evaluate('app.players.attacker.type') === 'mcts', 'an arrow key changes the player');
        await out(otherHead('attacker'));
        await key('ArrowLeft', 37);
        check(await evaluate('app.players.attacker.type') === 'human' && await isOut(otherHead('attacker')), 'and back, with the other head out while the focus is there');
        await evaluate('document.activeElement.blur()');
        await setRange('game-attacker-elo', 1500);
        await setRange('game-defender-elo', 1500);
        await idle();
        await click('#restart-btn');

        // --- Clicks: attacker d7 (square 3) to c7 (square 2) ---
        await click('#board td[data-sq="3"]');
        check(await evaluate('app.selected') === 3, 'clicking an attacker selects it');
        check(await count('#board td.legal-move') > 0, 'its legal moves are marked');
        await click('#board td[data-sq="2"]');
        await idle();
        check(await evaluate('app.game.moveCount') === 1, 'clicking a target square makes the move');
        check(await count('#board td.last-move') === 2 && Number(await highlight(2)) > 0.5 && Number(await highlight(3)) > 0.5,
            'the move\'s two squares light up');
        await screenshot('last_move.png');
        await sleep(1200);
        check(Number(await highlight(2)) === 0 && Number(await highlight(3)) === 0, 'the highlight is gone after a second');

        // --- Drag and drop and clicks with real mouse events (defender c5, square 17) ---
        await mouseDrag(17, 10);
        check(await evaluate('app.game.moveCount') === 1 && await evaluate('app.selected') === 17 &&
            await count('.dragged-piece, #board td.drag-source') === 0, 'a piece dropped on an occupied square goes back and stays selected');
        await mouseDrag(17, 15, async () => {
            check(await count('.dragged-piece') === 1 &&
                await evaluate('document.querySelector("#board td.drag-over") === document.querySelector(\'#board td[data-sq="15"]\')'),
                'while dragging, the piece follows the pointer and the target square is marked');
            await screenshot('dragging.png');
        });
        await idle();
        check(await evaluate('app.game.moveCount') === 2 && await evaluate('app.lastMove') === ((17 << 8) | 15), 'dragging a piece with the mouse moves it');
        await mouseClick(21);
        await waitFor('app.selected === 21', 'the click to select the piece', 3000);
        check(true, 'a real mouse click selects a piece');
        await mouseClick(14);
        await idle();
        check(await evaluate('app.game.moveCount') === 3 && await evaluate('app.lastMove') === ((21 << 8) | 14), 'a second click moves it');

        await click('#undo-btn');
        await idle();
        check(await evaluate('app.game.moveCount') === 2, 'undo takes back a move');
        await screenshot('brandubh_2.png');

        // --- The list of moves: a click shows the position after a move, and only another move or Undo changes the list ---
        const moveList = () => evaluate('[...document.querySelectorAll("#move-list button")].map(b => b.textContent + (b.classList.contains("current") ? "*" : "")).join(" ")');
        const clickMove = (n) => clickOn(`#move-list button:nth-of-type(${n})`);
        const play = async (from, to) => { await evaluate(`playMove(encodeMove(${from}, ${to}), { slide: false })`); await idle(); };
        const boardNow = () => evaluate('app.game.board.join("")');
        await click('#restart-btn');
        check(await moveList() === '' && await evaluate('["undo-btn", "back-btn", "forward-btn"].every(id => document.getElementById(id).disabled)'), 'a new game has an empty list of moves');
        const boards = [await boardNow()];
        for (const [from, to] of [[3, 2], [17, 15], [10, 9], [31, 33]]) { await play(from, to); boards.push(await boardNow()); }
        check(await moveList() === 'd7-c7 d5-b5 d6-c6 d3-f3*' && await evaluate('document.getElementById("move-list").innerText.replace(/\\s+/g, " ").trim()') === '1. d7-c7 d5-b5 2. d6-c6 d3-f3', `every move gets into the list, two on a line (${await moveList()})`);
        await screenshot('moves.png');
        await clickMove(2);
        check(await boardNow() === boards[2] && await moveList() === 'd7-c7 d5-b5* d6-c6 d3-f3' && await evaluate('app.game.moveCount === 2 && app.game.currentPlayer === 0'), 'a click on a move shows the position after it');
        await waitFor(`${visits} >= 100`, 'the evaluation of the earlier position');
        await clickOn('#back-btn');
        await clickOn('#back-btn');
        check(await boardNow() === boards[0] && await moveList() === 'd7-c7 d5-b5 d6-c6 d3-f3' && await evaluate('document.getElementById("back-btn").disabled && document.getElementById("undo-btn").disabled'), 'the arrow back goes to the start of the game, and the list stays');
        for (let i = 0; i < 3; i++) await clickOn('#forward-btn');
        check(await boardNow() === boards[3] && await moveList() === 'd7-c7 d5-b5 d6-c6* d3-f3', 'the arrow forward goes on again');
        await clickMove(1);
        await play(17, 15);
        check(await moveList() === 'd7-c7 d5-b5* d6-c6 d3-f3', 'playing the move of the list again keeps the rest of it');
        await play(38, 37);
        check(await moveList() === 'd7-c7 d5-b5 d2-c2*' && await evaluate('document.getElementById("forward-btn").disabled'), 'another move replaces the rest');
        await clickMove(2);
        await click('#undo-btn');
        check(await moveList() === 'd7-c7*' && await boardNow() === boards[1], 'Undo at an earlier position erases its move and those after it');
        // Against a machine: the arrows also go through its turns, where it waits; Undo goes back to the last turn of the human
        await setRange('game-defender-elo', 1400);
        await choosePlayer('defender', 'mcts', 'game');
        await waitFor('app.game.moveCount === 2 && !app.animating', 'the first answer');
        await play(10, 9);
        await waitFor('app.game.moveCount === 4 && !app.animating', 'the second answer');
        const played = (await moveList()).replace('*', '');
        const visited = [];
        for (const arrow of ['back', 'back', 'back', 'forward', 'forward', 'back', 'back']) { await clickOn(`#${arrow}-btn`); visited.push(await evaluate('app.game.moveCount')); }
        check(visited.join() === '3,2,1,2,3,2,1', `the arrows go one move at a time, also through the turns of a machine (${visited})`);
        await sleep(700);
        check(await evaluate('app.game.moveCount') === 1 && (await moveList()).replace('*', '') === played && await evaluate('document.getElementById("defender-label").innerText.includes("Machine (waits)")'), 'at an earlier position the machine waits');
        await clickOn('#forward-btn');
        await play(38, 37);
        await waitFor('app.game.moveCount === 4 && !app.animating', 'the answer to the other move');
        check((await moveList()).split(' ')[2] === 'd2-c2' && (await moveList()).split(' ').length === 4, 'after another move from there, the machine answers again');
        await clickMove(4);
        await sleep(300);
        check(await evaluate('app.game.moveCount === 4 && !app.browsing'), 'a click on the last move goes back to the present');
        await click('#undo-btn');
        check(await evaluate('app.game.moveCount') === 2 && (await moveList()).split(' ').length === 2, 'against a machine, Undo erases its move and the one of the human before it');
        await choosePlayer('defender', 'human', 'game');
        await setRange('game-defender-elo', 1500);

        // --- Minimax on each board size, as both players and on the eval bar ---
        const minimaxWorkers = () => evaluate('Object.keys(minimax).sort().join()');
        // The arrows: for the best moves, up to 3, 4 or 5 of them, at most 0.1 (MCTS: 0.2) worse than the best one. Each goes
        // from the edge of the piece to the middle of its target square, and has its text there
        const arrowsAreRight = async (what) => {
            await waitFor('app.suggested && document.querySelectorAll("#arrows path").length > 0', what);
            const problem = await evaluate(`(() => {
                const gap = (s) => Math.max(0, 0.9 * Math.tan(1.5637541897 * app.suggested[0].q) - 0.9 * Math.tan(1.5637541897 * s.q));
                const steps = (s) => { const from = moveFrom(s.move), to = moveTo(s.move), N = app.size; return Math.abs(from % N - to % N) + Math.abs(Math.floor(from / N) - Math.floor(to / N)); };
                const expected = app.suggested.filter(s => gap(s) <= (chosenPlayer('game-suggestions') === 'mcts' ? 0.2 : 0.1)).slice(0, { 7: 3, 9: 4, 11: 5 }[app.size]).sort((a, b) => steps(b) - steps(a));
                const arrows = [...document.querySelectorAll('#arrows path')], isMcts = chosenPlayer('game-suggestions') === 'mcts';
                if (arrows.length !== expected.length || document.querySelectorAll('.arrow-label').length !== expected.length) return arrows.length + ' arrows, not ' + expected.length;
                for (let i = 0; i < arrows.length; i++) {
                    if (!app.game.isLegalMove(expected[i].move)) return 'not a legal move';
                    const a = arrows[i].getBoundingClientRect(), from = cellRect(moveFrom(expected[i].move)), to = cellRect(moveTo(expected[i].move));
                    const middle = (r) => [r.left + r.width / 2, r.top + r.height / 2];
                    const [x0, y0] = middle(from), [x1, y1] = middle(to), across = Math.abs(x1 - x0) > Math.abs(y1 - y0);
                    const side = Math.sign(across ? x1 - x0 : y1 - y0), cell = from.width;
                    const [tail, tip] = across ? (side > 0 ? [a.left, a.right] : [a.right, a.left]) : (side > 0 ? [a.top, a.bottom] : [a.bottom, a.top]);
                    const [start, end] = across ? [x0, x1] : [y0, y1];
                    if (Math.abs((tail - start) * side - 0.4 * cell) > 2 || Math.abs((tip - end) * side - 0.1 * cell) > 2) return 'arrow ' + i + ' does not go from its piece to its target';
                    if (Math.abs((across ? middle(a)[1] - y0 : middle(a)[0] - x0)) > 2) return 'arrow ' + i + ' is not on its line';
                    // The text: the evaluation with two decimals, and for MCTS the share of the search
                    const percent = Math.round(100 * expected[i].share) + '%';
                    const label = [...app.cells[moveTo(expected[i].move)].td.querySelectorAll('.arrow-label')].find(l => l.textContent.startsWith(scoreText(toAttackerView(expected[i].q))));
                    if (!label || !(isMcts ? /^[+-]\\d\\.\\d\\d \\d+%$/ : /^[+-]\\d\\.\\d\\d$/).test(label.textContent) || (isMcts && !label.textContent.endsWith(' ' + percent))) return 'arrow ' + i + ' has a wrong text: ' + (label && label.textContent);
                    const l = label.getBoundingClientRect();
                    if (Math.min(Math.abs(l.top - y1), Math.abs(l.bottom - y1)) < 0.2 * cell) return 'the text of arrow ' + i + ' covers its head';
                    if (Math.abs(middle(l)[0] - x1) > 2 && innerWidth > 768) return 'the text of arrow ' + i + ' is not at its tip';
                }
                return '';
            })()`);
            check(problem === '', `${what}, with arrows for the best ones${problem && `: ${problem}`}`);
            // With a piece selected, only its arrows stay
            await evaluate('window.bestFrom = moveFrom(app.suggested[0].move); app.selected = bestFrom; render(); renderSuggestions()');
            const own = await count('#arrows path');
            await evaluate('app.selected = app.cells.findIndex((_, sq) => app.game.isOwnPiece(sq) && !app.suggested.some(s => moveFrom(s.move) === sq)); render(); renderSuggestions()');
            const none = await evaluate('app.selected < 0') || await count('#arrows path') === 0;
            await evaluate('app.selected = -1; render(); renderSuggestions()');
            check(own >= 1 && none, 'a selected piece only shows its own arrows');
            return true;
        };
        for (const [size, rules] of [[7, 'brandubh_2_5w'], [9, 'sami_tablut'], [11, 'copenhagen']]) {
            await click('#menu-btn');
            await chooseSize(size);
            await chooseRules(rules);
            await choosePlayer('attacker', 'minimax');
            await choosePlayer('defender', 'minimax');
            await setRange('ng-attacker-elo', 2000);
            await setRange('ng-defender-elo', 1100);
            await screenshot(`minimax_menu_${size}.png`);
            await click('#ng-start');
            await waitFor(`app.rules.name === "${rules}" && app.modelState === "ready"`, `the ${rules} game`, 60000);
            check(await evaluate('document.getElementById("game-attacker-elo-value").textContent') === '2000' &&
                await evaluate('document.getElementById("game-defender-elo-value").textContent') === '1100', 'the boxes next to the board show its Elo');
            await waitFor('app.game.moveCount >= 8 && !app.animating || app.game.gameOver', '8 Minimax moves', 60000);
            check(await evaluate('app.history.every((entry, i) => entry.game.isLegalMove(i + 1 < app.history.length ? app.history[i + 1].lastMove : app.lastMove))'),
                `Minimax plays both sides of ${rules} with legal moves`);
            check((await minimaxWorkers()) === 'attacker,defender', 'each player has its own worker');
            await choosePlayer('attacker', 'human', 'game');
            await choosePlayer('defender', 'human', 'game');
            await idle();
            if (await evaluate('app.game.gameOver')) await click('#undo-btn');
            if (!(await evaluate('app.analysis.suggestions.on'))) await click('#game-suggestions-on');
            await waitFor('/^\\d+ positions? analyzed$/.test(document.getElementById("eval-detail").textContent)', 'the evaluation');
            console.log(`     evaluation: ${await evaluate('document.getElementById("eval-value").textContent')} (${await evaluate('document.getElementById("eval-detail").textContent')})`);
            // Minimax for the eval bar and the suggestions, chosen behind the cogwheels below the board
            const mctsArrows = await arrowsAreRight(`MCTS suggests moves of ${rules}`);
            await clickOn('#game-eval .cog');
            await clickOn('#game-eval-ai label:nth-of-type(1)');
            await clickOn('#game-suggestions .cog');
            await clickOn('#game-suggestions-ai label:nth-of-type(1)');
            check(await popupShown('game-suggestions') && !(await popupShown('game-eval')), 'the settings below the board work like those of the menu');
            await waitFor('/positions analyzed/.test(document.getElementById("eval-detail").textContent) && app.suggested && !Object.values(minimax).some(search => search.busy)', 'the evaluation and the suggestions of Minimax');
            // The network's outlook does not need a search of MCTS
            await waitFor('app.outlook', 'the outlook next to Minimax');
            check(await evaluate(`(async () => {
                const { ending, movesLeft } = (await client.evaluate(app.game).promise).result;
                return app.analysisJobs.length <= 1 && JSON.stringify([ending, movesLeft]) === JSON.stringify([app.outlook.ending, app.outlook.movesLeft]) &&
                    document.getElementById('outlook-moves').textContent.endsWith('about ' + Math.max(1, Math.round(movesLeft)));
            })()`), 'next to Minimax, the outlook is still what the network of MCTS says about this position');
            await screenshot(`minimax_settings_${size}.png`);
            await escape();
            console.log(`     with Minimax: ${await evaluate('document.getElementById("eval-value").textContent')} (${await evaluate('document.getElementById("eval-detail").textContent')})`);
            await arrowsAreRight(`Minimax suggests moves of ${rules}`);
            check((await minimaxWorkers()).endsWith('eval,suggestions'), 'both have a worker of their own');
            check(await evaluate(`new Set(app.suggested.map(s => s.move)).size === ${{ 7: 3, 9: 4, 11: 5 }[size]} && app.suggested.length === ${{ 7: 3, 9: 4, 11: 5 }[size]} && app.suggested.every(s => app.game.isLegalMove(s.move) && s.share === null)`),
                `Minimax suggests ${{ 7: 3, 9: 4, 11: 5 }[size]} different moves, the best one first`);
            await screenshot(`minimax_${size}.png`);
            // The worse the move, the lighter and thinner its arrow; one that is just good enough is hardly there
            const looks = await evaluate(`(() => {
                const usual = app.suggested, moves = app.game.legalMoves(), column = (sq) => sq % app.size;
                const across = moves.filter((m, i) => column(moveFrom(m)) !== column(moveTo(m)) && moves.findIndex(o => moveTo(o) === moveTo(m)) === i).slice(0, 5);
                app.suggested = [3, 2.97, 2.94, 2.901, 2.899].map((score, i) => ({ move: across[i], q: Math.atan(score / 0.9) / 1.5637541897, share: null }));
                MAX_ARROWS[app.size] += 5;
                renderSuggestions();
                const looks = [...document.querySelectorAll('#arrows path')].map(a => ({ grey: getComputedStyle(a).fill.match(/[\\d.]+/g).map(Number), head: a.getBoundingClientRect().height, shaft: 2 * Math.abs(parseFloat(a.getAttribute('d').slice(4))) }));
                MAX_ARROWS[app.size] -= 5;
                app.suggested = usual;
                renderSuggestions();
                return looks.sort((a, b) => a.grey[0] - b.grey[0]);
            })()`);
            check(looks.length === 4 && looks.every(({ grey: [r, g, b], head, shaft }, i) => r === g && g === b && (i === 0 || (r > looks[i - 1].grey[0] && head < looks[i - 1].head && shaft < looks[i - 1].shaft))) &&
                looks[0].grey[0] === 35 && looks[3].grey[0] > 145 && looks[3].shaft < looks[0].shaft / 5 && looks[3].head < looks[0].head / 2,
                `the worse the move, the lighter and thinner its arrow (grey ${looks.map(l => l.grey[0].toFixed(0)).join(', ')}), and none for a move that is more than 0.1 worse`);
            // A continuous analysis goes on after it has reached its Elo
            if (size === 9) {
                const reached = searchCountOf('eval');
                for (const key of ['eval', 'suggestions']) await click(`#game-${key}-continuous`);
                await evaluate('window.lists = 0; window.usualShow = showMinimax; showMinimax = (key, result) => { if (key === "suggestions") lists++; usualShow(key, result); }; null');
                await waitFor(`minimax.eval && document.getElementById('eval-detail').textContent.endsWith('positions analyzed') && parseFloat(document.getElementById('eval-detail').textContent) * (document.getElementById('eval-detail').textContent.includes('M') ? 1e6 : 1e3) > 3 * ${await reached}`, 'Minimax to search on', 30000);
                await waitFor('lists >= 4', 'the suggestions to search on', 30000);
                check(true, `with "Keep analysing", Minimax searches on (${await evaluate('document.getElementById("eval-detail").textContent')})`);
                await evaluate('showMinimax = usualShow; null');
                for (const key of ['eval', 'suggestions']) await click(`#game-${key}-continuous`);
                check(!(await evaluate('app.analysis.eval.continuous || app.analysis.suggestions.continuous')), 'and both can be turned back');
                await waitFor('!Object.values(minimax).some(search => search.busy) && app.suggested', 'the usual analysis');
                // The temperature of Minimax: for the players, not for the eval bar and the suggestions
                check(await evaluate('app.temperature.minimax === 0.6 && app.temperature.mcts === 0.6 && ["minimax", "mcts"].every(type => document.getElementById(type + "-temperature-value").textContent === "0.60")'),
                    'both AIs start with a temperature of 0.6');
                // How many different first moves it plays. Each time with a new worker, because the engine goes on
                // from what it remembers of a position
                const movesAt = (temperature) => evaluate(`(async () => {
                    const moves = new Set(), { history, lastMove } = app;
                    Object.assign(app, { history: [], lastMove: null });
                    for (let i = 0; i < 12; i++) {
                        stopMinimax(true, ['attacker']);
                        moves.add((await usualRun('attacker', { nodes: 1000, temperature: ${temperature} })).move);
                    }
                    Object.assign(app, { history, lastMove });
                    return moves.size;
                })()`);
                await evaluate('window.asked = []; window.usualRun = runMinimax; runMinimax = (user, settings) => { asked.push([user, settings.temperature, settings.bestMoves].join(":")); return usualRun(user, settings); }; null');
                const same = await movesAt(0), varied = await movesAt(1);
                check(same === 1 && varied > 1, `it always starts with the same move at temperature 0, and with ${varied} different ones in 12 tries at 1`);
                await setTemperature('minimax', 0.25);
                check(await evaluate('document.getElementById("minimax-temperature-value").textContent') === '0.25' && await evaluate('app.temperature.mcts') === 0.6 &&
                    await evaluate('JSON.parse(localStorage.getItem(PREFS_KEY)).temperature.minimax') === 0.25, 'its slider in the engine settings changes it, not that of MCTS, and it is remembered');
                const side = await evaluate('currentSide()'), movesBefore = await evaluate('app.game.moveCount');
                await choosePlayer(side, 'minimax', 'game');
                await waitFor(`app.game.moveCount > ${movesBefore} && !app.animating && app.suggested`, 'the move of Minimax');
                await choosePlayer(side, 'human', 'game');
                await click('#undo-btn');
                await waitFor(`app.game.moveCount === ${movesBefore} && app.suggested && !Object.values(minimax).some(search => search.busy)`, 'the position before');
                check(await evaluate('[...new Set(asked)].sort().join()') === `${side}:0.25:,eval::1,suggestions::4`, 'the player uses it, the eval bar and the suggestions search without');
                await evaluate('runMinimax = usualRun; null');
                await setTemperature('minimax', 0.6);
            }
            // Another network does not disturb Minimax: it searches once for the eval bar and once for the
            // suggestions, each time with a short search first
            if (size === 11) {
                await evaluate('window.asked = []; window.usualRun = runMinimax; runMinimax = (user, settings) => { asked.push(user + ":" + settings.nodes); return usualRun(user, settings); }; null');
                for (const id of ['copenhagen_baseline_400', 'copenhagen_line_gpool_3800']) {
                    await evaluate(`asked.length = 0; document.getElementById('model-select').value = '${id}'; document.getElementById('model-select').dispatchEvent(new Event('change')); null`);
                    await waitFor(`app.model.id === '${id}' && app.modelState === 'ready' && app.outlook && app.suggested && !Object.values(minimax).some(search => search.busy)`, 'the other network', 60000);
                    check(await evaluate('[...asked].sort().join()') === 'eval:490000,eval:61250,suggestions:2100000,suggestions:262500', `while ${id} loads, Minimax goes on`);
                }
                await evaluate('runMinimax = usualRun; null');
            }
            for (const key of ['eval', 'suggestions']) await click(`input[name="game-${key}-ai"][value="mcts"]`);
            await waitFor('/^\\d+ positions analyzed$/.test(document.getElementById("eval-detail").textContent)', 'the evaluation of MCTS');
            check(mctsArrows, 'and back to MCTS');
            // The visits of MCTS say which move is the best one, and the scores which others have an arrow, if they have 10 visits and 2 % of those of the best
            const shares = await evaluate(`(() => {
                const usual = app.suggested, moves = app.game.legalMoves();
                const children = [[30, 0], [950, 0.1], [15, 0.1], [200, -0.1], [40, 0.12], [0, null]].map(([visits, q], i) => ({ move: moves[i], visits, q, prior: 0.1 }));  // scores: 0, 0.14, 0.14, -0.14, 0.17
                const shown = () => [...document.querySelectorAll('.arrow-label')].map(label => label.textContent.split(' ')[1]).sort().join();
                showSearchStats({ value: 0, visits: 1236, children });
                const long = shown();
                // A short search: 9 visits are more than 2 %, but too few
                showSearchStats({ value: 0, visits: 60, children: children.slice(0, 3).map((c, i) => ({ ...c, visits: [9, 40, 10][i] })) });
                const shares = long + ' and ' + shown();
                app.suggested = usual;
                renderSuggestions();
                return shares;
            })()`);
            check(shares === '2%,3%,77% and 17%,68%', `an almost equal move has an arrow with few visits, but not with very few, and a worse one not even with many (${shares})`);
        }
        await click('#game-suggestions-on');
        // Where both AIs can play, a click changes from one to the other
        await click('#menu-btn');
        await click('#menu-back');
        await choosePlayer('defender', 'mcts', 'game');
        if (await evaluate('app.game.currentPlayer') === 1) await click('#restart-btn');
        await mouse('mouseMoved', ...await middle(aiBox('defender')), 0);
        await out(otherAi('defender'));
        const textBeforeIcon = (selector) => evaluate(`(() => { const label = document.querySelector('${selector}'); return label.querySelector('.text').getBoundingClientRect().right <= label.querySelector('.info-icon').getBoundingClientRect().left; })()`);
        check(await evaluate('getComputedStyle(document.getElementById("game-defender-mcts-info")).display') === 'none', 'the middle of the AI box is not on its "i"');
        check((await shown('defender')).includes('Change to Minimax') && await textBeforeIcon(otherAi('defender')), '"Change to Minimax" slides out of MCTS, and its "i" does not cover it');
        check(await evaluate(`(() => { const box = (s) => document.querySelector(s).getBoundingClientRect(), ai = box('${aiBox('defender')}'), strength = box('#game-defender-strength label');
                return Math.abs(ai.top - strength.top) < 1 && Math.abs(ai.width - strength.width) < 1 && box('${otherAi('defender')}').top >= strength.bottom - 1; })()`),
            'the AI and its strength are next to each other, equally wide, and what slides out covers neither');
        await screenshot('players_hover_ai.png');
        await clickOn(otherAi('defender'));
        await away();
        check(await evaluate('app.players.defender.type') === 'minimax' && (await shown('defender')).includes('Machine Minimax'), 'and a click on it changes the AI');
        await choosePlayer('defender', 'human', 'game');
        await idle();
        // A long search ends at once when the position changes, and its move is not played
        await evaluate('window.usualCount = searchCount; searchCount = () => 10000000');  // no Elo takes this long
        const longSearch = 'minimax[currentSide()] && minimax[currentSide()].busy';
        const before = await evaluate('app.game.moveCount');
        await choosePlayer(await evaluate('currentSide()'), 'minimax', 'game');
        await waitFor(longSearch, 'the long search to start');
        await choosePlayer(await evaluate('currentSide()'), 'human', 'game');
        check(!(await evaluate(`Boolean(${longSearch})`)), 'a long search stops when a human takes over');
        await sleep(1500);
        check(await evaluate('app.game.moveCount') === before && await evaluate('app.history.length') === before, 'and does not play its move');
        // Without a network, Minimax stands in for the NN + MCTS player
        await evaluate('app.modelState = "error"');
        await evaluate('searchCount = window.usualCount');
        await choosePlayer(await evaluate('currentSide()'), 'mcts', 'game');
        await waitFor(`app.game.moveCount === ${before + 1} && !app.animating`, 'Minimax to stand in');
        check((await evaluate('document.getElementById("status-line").textContent')).includes('Minimax instead'), 'Minimax stands in when the network is missing');
        await evaluate('app.modelState = "ready"');
        // The message at the end of a game covers the board, not the buttons of the players
        await evaluate('app.game.winner = 0; app.game.endReason = "king_captured"; showGameOver()');
        check(!(await hidden('overlay')) && await evaluate('document.getElementById("overlay").getBoundingClientRect().right <= document.getElementById("game-attacker").getBoundingClientRect().left'),
            'the message at the end of a game leaves the buttons of the players free');
        await evaluate('app.game.winner = null; app.game.endReason = null; hideOverlay()');
        await choosePlayer('attacker', 'human', 'game');
        await choosePlayer('defender', 'human', 'game');
        await click('#menu-btn');
        await chooseSize(7);
        await click('#ng-start');
        check(await minimaxWorkers() === '', 'a game with other rules ends the Minimax workers of the last one');
        // A slow download: the page says so, and neither a restart nor a change of position starts it again
        networks.delay = 3000;
        networks.requests = 0;
        await click('#restart-btn');
        await choosePlayer('attacker', 'minimax', 'game');
        await evaluate('playMove(app.game.legalMoves()[0], { slide: false })');  // the defenders start
        await waitFor('document.getElementById("attacker-label").innerText.includes("Loading")', 'the loading message of the attackers', 2000);
        await screenshot('minimax_loading.png');
        await evaluate('onPositionChanged()');
        await waitFor('app.game.moveCount === 2 && !app.animating', 'the first Minimax move', 15000);
        check(networks.requests === 1, `the attackers load Minimax once (${networks.requests} downloads)`);
        networks.delay = 0;
        // Two fast machines: never two animations at a time, and the eval bar keeps up
        await click('input[name="game-eval-ai"][value="minimax"]');
        for (const side of ['attacker', 'defender']) { await setRange(`game-${side}-elo`, 1500); await choosePlayer(side, 'minimax', 'game'); }
        await click('#restart-btn');
        await evaluate(`window.overlaps = 0; window.evaluated = new Set(); window.watching = true;
            window.watch = () => {
                const slides = document.querySelectorAll('.moving-piece').length, fades = document.querySelectorAll('.piece.fading').length;
                if (slides > 1 || (slides && fades)) overlaps++;
                if (document.getElementById('eval-detail').textContent.endsWith('analyzed')) evaluated.add(app.game.moveCount);
                if (watching) requestAnimationFrame(watch);
            };
            watch(); null`);
        await waitFor('app.game.moveCount >= 14 && !app.animating || app.game.gameOver', '14 moves of fast machines');
        const [overlaps, evaluated, fastMoves] = await evaluate('watching = false; [overlaps, evaluated.size, app.game.moveCount]');
        check(overlaps === 0, 'between fast machines, a move starts when the animations of the last one are over');
        check(evaluated >= fastMoves / 2, `and the eval bar judges their positions (${evaluated} of ${fastMoves})`);
        await choosePlayer('defender', 'human', 'game');
        // The searches of the next position start while the move is still sliding; the screen shows their results after that
        await click('#restart-btn');
        await waitFor('!app.animating && document.getElementById("eval-detail").textContent.endsWith("analyzed") && !Object.values(minimax).some(search => search.busy)', 'the evaluation of the start');
        const during = await evaluate(`(async () => {
            const usualRun = runMinimax, started = new Set(), shown = new Set();
            runMinimax = (user, settings) => { started.add(user + (app.animating ? ' during' : ' after')); return usualRun(user, settings); };
            playMove(app.game.legalMoves()[0]);
            while (app.game.moveCount === 1 && document.querySelector('.moving-piece')) {
                shown.add(document.getElementById('eval-value').textContent + document.getElementById('eval-detail').textContent);
                await new Promise(requestAnimationFrame);
            }
            runMinimax = usualRun;
            return [[...started].sort().join(), shown.size];
        })()`);
        check(during[0].includes('attacker during') && during[0].includes('eval during') && !during[0].includes('after'), `the machine and the eval bar search while the human's move is sliding (${during[0]})`);
        check(during[1] === 1, 'and the eval bar does not change before the piece has arrived');
        await choosePlayer('attacker', 'human', 'game');
        await idle();
        await click('input[name="game-eval-ai"][value="mcts"]');

        // --- The switches of the menu: under rules that Minimax cannot play, MCTS does the work, also without a network for them ---
        await evaluate('for (const key of ANALYSES) app.analysis[key].type = "minimax"');
        for (const [size, rules] of [[7, 'walker_brandubh'], [9, 'sea_battle_9x9'], [11, 'simple_tafl']]) {
            await click('#menu-btn');
            await chooseSize(size);
            await chooseRules(rules);
            check(!(await hidden('ng-warning')), `the menu warns that MCTS was not trained with ${rules}`);
            if (await switches() === 'true,false') await click('#ng-suggestions-on');
            await click('#ng-start');
            await waitFor(`app.rules.name === "${rules}" && /^[+-]\\d/.test(document.getElementById("eval-value").textContent) && /^\\d+ positions analyzed$/.test(document.getElementById("eval-detail").textContent) &&
                document.querySelectorAll(".arrow-label").length > 0`, `the eval bar and the suggestions under ${rules}`, 60000);
            check(await evaluate('app.analysis.eval.on && app.analysis.suggestions.on'), `with both switches on, MCTS evaluates ${rules} and suggests moves`);
        }
        await click('#menu-btn');
        check(await switches() === 'true,true', 'the menu shows the switches as they are in the game');
        await click('#ng-eval-on');
        await click('#ng-suggestions-on');
        await click('#ng-start');
        await sleep(300);
        check(await hidden('AI-eval') && await count('.arrow-label, #arrows path') === 0 && await evaluate('app.analysisJobs.length') === 0,
            'with both switches off there is no eval bar, no suggestion and no search');
        await click('#menu-btn');
        await click('#ng-eval-on');
        // The settings of the menu are those of the game, and are remembered; one search serves both, with
        // the simulations of the stronger one
        await click('#ng-suggestions-on');
        await chooseRules('copenhagen');
        check(await analysisShown('ng', 'eval') === 'minimax Elo: 3500 Search: 490K positions', 'with rules that Minimax can play, it is back');
        await chooseAnalysis('ng', 'eval', 'mcts', 2500);
        await chooseAnalysis('ng', 'suggestions', 'mcts', 2600);
        await evaluate('client.search = function (game, params, onProgress) { window.asked = params.sims; return SearchClient.prototype.search.call(this, game, params, onProgress); }; null');
        await click('#ng-start');
        check(await analysisShown('game', 'eval') === 'mcts Elo: 2500 Search: 42 positions' && await analysisShown('game', 'suggestions') === 'mcts Elo: 2600 Search: 82 positions', 'the game gets the settings of the menu');
        // There can be more visits than asked for: the last search was of the same position
        await waitFor(`${visits} >= 82 && app.suggested`, 'the search for both');
        check(await evaluate('app.analysisJobs.length') === 2 && await evaluate('asked') === 82, 'one search with 82 simulations serves both, next to the call for the outlook');
        await evaluate('delete client.search');
        check(await evaluate('(() => { const { eval: e, suggestions: s } = JSON.parse(localStorage.getItem(PREFS_KEY)).analysis; return e.on && s.on && e.type === "mcts" && e.elo.mcts[11] === 2500 && s.elo.mcts[11] === 2600 && e.elo.mcts[7] === 1950 && e.elo.minimax[11] === 3500; })()'),
            'they are remembered for each AI and board size');
        await click('#menu-btn');
        for (const key of ['eval', 'suggestions']) await chooseAnalysis('ng', key, 'mcts', 2800);
        await click('#ng-suggestions-on');
        await click('#ng-start');

        // --- Sami Tablut (9x9): defenders first, the king escapes to the edge ---
        await click('#menu-btn');
        await chooseSize(9);
        await chooseRules('sami_tablut_2026');
        check(await evaluate('document.getElementById("ng-ruleset-name").textContent') === 'Sami Tablut 2026', 'the menu names the chosen rules');
        await chooseRules('sami_tablut');
        await click('#ng-start');
        await waitFor('app.rules.name === "sami_tablut"', 'the Sami Tablut game');
        check(await evaluate('app.game.currentPlayer') === 1 && await evaluate('app.cells.length') === 81, 'in Sami Tablut the defenders move first');
        check(await evaluate('[...document.querySelectorAll("#board-ranks span")].map(s => s.textContent).join()') === '9,8,7,6,5,4,3,2,1' &&
            await evaluate('[...document.querySelectorAll("#board-files span")].map(s => s.textContent).join()') === 'a,b,c,d,e,f,g,h,i',
            'the 9x9 board shows coordinates 9..1 and a..i');
        check(await count('#board td.corner') === 0 && await count('#board td.throne') === 1, 'an edge-escape game has no corner squares');
        await screenshot('sami_tablut.png');

        // --- Copenhagen (11x11) with its network ---
        await click('#menu-btn');
        await chooseSize(11);
        check(await evaluate('newGameForm.rules.name') === 'copenhagen' &&
            await evaluate('newGameForm.model().id') === await evaluate('app.defaults.copenhagen'),
            'an 11x11 game defaults to Copenhagen and its model');
        // The players are chosen in the menu too: a human attacker against the network
        await choosePlayer('defender', 'mcts');
        check(!(await hidden('ng-defender-strength')) && await hidden('ng-attacker-strength'), 'the menu shows the strength of an AI player');
        await setRange('ng-defender-elo', 2300);  // 10 simulations
        await click('#ng-start');
        await waitFor('app.rules.name === "copenhagen" && app.modelState === "ready"', 'the Copenhagen model', 60000);
        check(await evaluate('[...document.querySelectorAll("#board-ranks span")].map(s => s.textContent).join()') === '11,10,9,8,7,6,5,4,3,2,1' &&
            await evaluate('[...document.querySelectorAll("#board-files span")].map(s => s.textContent).join()') === 'a,b,c,d,e,f,g,h,i,j,k',
            'the 11x11 board shows coordinates 11..1 and a..k');
        check(await evaluate('app.players.defender.type') === 'mcts' && await evaluate('app.players.defender.elo') === 2300 &&
            await evaluate('chosenPlayer("game-defender")') === 'mcts' &&
            await evaluate('document.getElementById("game-defender-elo").value') === '2300' &&
            await evaluate('document.querySelector("#game-defender-strength .slider .count").textContent') === 'Search: 10 positions',
            'the game gets the players of the menu, and the buttons next to the board show them');
        check(await hidden('model-warning') && (await evaluate('app.model.name')).startsWith('v2_9') && await evaluate('app.model.desc.iteration') === 3800, 'Copenhagen has the v2_9 network, and no warning about its rules');
        check(await count('#board td.corner') === 4 && await count('#board td.throne') === 1, 'Copenhagen has corners and a throne');
        await waitFor(`${visits} >= 200`, 'the eval bar analysis', 60000);
        console.log(`     analysis: ${await evaluate('document.getElementById("eval-value").textContent')} (${await evaluate('document.getElementById("eval-detail").textContent')})`);
        await click('#board td[data-sq="3"]');
        await click('#board td[data-sq="14"]');
        await waitFor('app.game.moveCount === 2 && !app.animating', 'the AI defender to answer', 60000);
        check(true, 'the MCTS defender answers');
        // The eval bar and the suggestions below the board: the same switches as in the menu
        const gameSwitches = () => evaluate('document.getElementById("game-eval-on").checked + "," + document.getElementById("game-suggestions-on").checked');
        check(await gameSwitches() === 'true,false', 'the switches below the board show what is on');
        await clickOn('#game-suggestions-on');
        await waitFor('document.querySelectorAll(".arrow-label").length > 0', 'the move suggestions');
        check(await evaluate('app.analysis.suggestions.on'), 'a click turns the move suggestions on');
        await screenshot('copenhagen.png');
        await clickOn('#game-eval-on');
        check(await hidden('AI-eval') && await gameSwitches() === 'false,true', 'the eval bar can be turned off alone');
        await waitFor('document.querySelectorAll(".arrow-label").length > 0', 'the move suggestions without the eval bar');
        await clickOn('#game-eval .cog');
        check(await popupShown('game-eval') && await evaluate('document.querySelector("#game-eval .popup p").textContent === document.querySelector("#ng-eval .popup p").textContent') &&
            await evaluate('(() => { const r = document.querySelector("#game-eval .popup").getBoundingClientRect(); return r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()'),
            'the cogwheel shows the same text as in the menu, inside the screen');
        await screenshot('switch_settings.png');
        await clickOn('#game-eval .cog');
        check(!(await popupShown('game-eval')), 'a second click on it closes the settings');
        await clickOn('#game-eval-on');
        await clickOn('#game-suggestions-on');
        check(!(await hidden('AI-eval')) && await count('.arrow-label, #arrows path') === 0, 'both can be turned back');
        await click('#undo-btn');
        await idle();
        check(await evaluate('app.game.moveCount') === 0, 'undo returns to the human attacker\'s turn');
        await setRange('game-attacker-elo', 1900);  // 1 simulation
        await setRange('game-defender-elo', 2500);  // 42 simulations
        await choosePlayer('attacker', 'mcts', 'game');
        await choosePlayer('defender', 'mcts', 'game');
        await waitFor('app.game.moveCount >= 6 || app.game.gameOver', '6 AI moves', 120000);
        check(true, `AI against AI plays with 1 and 42 simulations (${(await evaluate('app.msPerCall')).toFixed(2)} ms per network call)`);
        // An AI makes exactly its own simulations: none are left to it by its opponent or by the eval bar
        const used = async (moves) => {
            await evaluate(`window.used = []; client.usualSearch = client.usualSearch || client.search;
                client.search = function (game, params, onProgress) {
                    const job = this.usualSearch(game, params, onProgress), ofAI = isAITurn();
                    job.promise.then(({ stats, stopped }) => {
                        if (ofAI && stats && !stopped) used.push(params.sims + ':' + stats.visits);
                        if (!ofAI && stats) window.analysed = stats;
                    });
                    return job;
                }; null`);
            await waitFor(`used.length >= ${moves}`, 'the searches of the AI', 60000);
            return evaluate('[...new Set(used)].sort().join()');
        };
        await click('#restart-btn');
        check(await used(6) === '1:1,42:42', 'in a game between them, MCTS with 1 simulation really makes 1, and with 42 makes 42');
        await choosePlayer('attacker', 'human', 'game');
        await setRange('game-defender-elo', 2200);  // 4 simulations
        await click('#restart-btn');
        await evaluate('window.analysed = null');
        await waitFor('!isAITurn() && !app.animating && window.analysed && analysed.visits >= 250', 'the analysis of the eval bar', 60000);
        const answer = used(1);  // MCTS searches while the move is still sliding
        await evaluate('playMove(analysed.children.reduce((x, y) => (y.visits > x.visits ? y : x)).move)');
        check(await answer === '4:4', 'and after a move the eval bar has searched deeply, MCTS with 4 simulations makes 4');
        // The weak levels have 1 simulation and a temperature of their own, whatever the setting is
        await choosePlayer('defender', 'human', 'game');
        await setTemperature('mcts', 0);
        const firstMoves = async (elo) => {
            const moves = new Set();
            await setRange('game-attacker-elo', elo);
            await choosePlayer('attacker', 'mcts', 'game');
            for (let i = 0; i < 6; i++) {
                await click('#restart-btn');
                await waitFor('app.game.moveCount === 1 && !app.animating', 'the first move of MCTS');
                moves.add(await evaluate('app.lastMove'));
            }
            await choosePlayer('attacker', 'human', 'game');
            return moves.size;
        };
        const usual = await firstMoves(2200), weak = await firstMoves(1000);
        check(usual === 1 && weak >= 2, `at temperature 0, MCTS with 2200 Elo always starts with the same move, with 1000 Elo it plays ${weak} different ones in 6 tries`);
        await setTemperature('mcts', 0.6);
        await setRange('game-attacker-elo', 1900);
        await choosePlayer('defender', 'mcts', 'game');
        await choosePlayer('attacker', 'mcts', 'game');
        await click('#menu-btn');
        await idle();
        const pausedAt = await evaluate('app.game.moveCount');
        await sleep(2000);
        check(await evaluate('app.game.moveCount') === pausedAt && await evaluate('app.analysisJobs.length') === 0 &&
            !(await hidden('menu-back')), 'the game waits while the menu is open');
        await click('#menu-back');
        await waitFor(`app.game.moveCount > ${pausedAt} || app.game.gameOver`, 'the game to go on', 60000);
        check(!(await menuOpen()), '"Back to game" goes on with it');
        await choosePlayer('attacker', 'human', 'game');
        await choosePlayer('defender', 'human', 'game');
        await idle();
        await click('#settings-btn');
        check(await evaluate('app.searchParams.discount') === 0.995, 'the search settings come from the model description');
        // The temperature: small steps up to 1, a line there, and larger steps above it
        const temperatures = [];
        for (const step of [0, 1, 19, 20, 21, 22, 27, 28]) { await setRange('mcts-temperature-slider', step); temperatures.push(await evaluate('app.temperature.mcts + ":" + document.getElementById("mcts-temperature-value").textContent')); }
        check(temperatures.join() === '0:0.00,0.05:0.05,0.95:0.95,1:1.00,1.25:1.25,1.5:1.50,2.75:2.75,3:3.00', 'the temperature goes in small steps up to 1, and in larger ones up to 3');
        await evaluate('applyPrefs({ temperature: { minimax: 0.6, mcts: 10 } })');
        check(await evaluate('app.temperature.mcts') === 3 && await evaluate('app.temperature.minimax') === 0.6, 'a higher one from old preferences becomes 3');
        await setTemperature('mcts', 1);
        check(await evaluate(`(() => { const slider = document.getElementById('mcts-temperature-slider'), box = slider.parentElement, r = box.getBoundingClientRect(), thumb = slider.getBoundingClientRect().height;
            const line = parseFloat(getComputedStyle(box, '::before').left), label = box.querySelector('.range-ends span:nth-child(2)').getBoundingClientRect();
            const thumbMiddle = thumb / 2 + slider.value / slider.max * (r.width - thumb);
            return Math.abs(line - thumbMiddle) < 1 && Math.abs(label.left + label.width / 2 - r.left - line) < 1; })()`), 'the line and the label of 1 are where the thumb is at 1');
        await setTemperature('mcts', 0.6);
        // The Elo of a weak MCTS fixes its temperature: the slider shows it, grey, and cannot be moved
        const fixedState = () => evaluate('[document.getElementById("mcts-temperature-slider").disabled, document.getElementById("mcts-temperature-value").textContent, document.getElementById("temperature-fixed").classList.contains("hidden") ? "" : document.getElementById("temperature-fixed").textContent.split(":")[0]].join("|")');
        check(await fixedState() === 'false|0.60|', 'without a machine, the slider can be moved');
        await setRange('game-defender-elo', 1300);
        await choosePlayer('defender', 'mcts', 'game');
        check(await fixedState() === 'true|1.25|The Elo of the defenders fixes the temperature' && await evaluate('document.getElementById("minimax-temperature-slider").disabled') === false && await evaluate('app.temperature.mcts') === 0.6,
            'with MCTS at 1300 Elo it is fixed at 1.25, but not that of Minimax');
        await screenshot('temperature_fixed.png');
        const [fixedX, fixedY] = await evaluate('(() => { const r = document.getElementById("mcts-temperature-slider").getBoundingClientRect(); return [r.left + r.width * 0.3, r.top + r.height / 2]; })()');
        await mouse('mousePressed', fixedX, fixedY, 1);
        await mouse('mouseReleased', fixedX, fixedY, 0);
        check(await fixedState() === 'true|1.25|The Elo of the defenders fixes the temperature' && await evaluate('app.temperature.mcts') === 0.6, 'a click on it changes nothing');
        await choosePlayer('attacker', 'mcts', 'game');
        await setRange('game-attacker-elo', 2200);
        check(await fixedState() === 'false|0.60|The Elo of the defenders fixes the temperature', 'with a stronger MCTS on the other side it can be moved, for that side');
        await setRange('game-attacker-elo', 1200);
        check(await fixedState() === 'true|1.35 and 1.25|The Elo of the attackers and defenders fixes the temperature', 'two weak ones each have their own');
        await setRange('game-attacker-elo', 2200);
        await setRange('game-defender-elo', 2200);
        check(await fixedState() === 'false|0.60|', 'and with higher Elos it can be moved again');
        await choosePlayer('attacker', 'human', 'game');
        await choosePlayer('defender', 'human', 'game');
        await idle();
        const mctsSettings = () => evaluate('["mcts-temperature", "cpuct", "fpu-reduction", "discount"].map(id => document.getElementById(id + "-value").textContent).join() + " " + [app.temperature.mcts, app.searchParams.cPuct, app.searchParams.fpuReduction, app.searchParams.discount].join()');
        const defaults = await mctsSettings();
        for (const [id, value] of [['cpuct', 3], ['fpu-reduction', 0.5], ['discount', 0.95]]) await setRange(`${id}-slider`, value);
        await setTemperature('mcts', 0.2);
        await setTemperature('minimax', 0.3);
        check(await mctsSettings() === '0.20,3.00,0.50,0.950 0.2,3,0.5,0.95', 'the sliders change the settings of MCTS');
        await click('#reset-search');
        check(await evaluate('document.getElementById("reset-search").textContent') === 'Reset to defaults' && defaults === '0.60,1.50,-0.25,0.995 0.6,1.5,-0.25,0.995' && await mctsSettings() === defaults &&
            await evaluate('JSON.parse(localStorage.getItem(PREFS_KEY)).temperature.mcts') === 0.6 && await evaluate('app.temperature.minimax') === 0.3,
            '"Reset to defaults" brings back the temperature of 0.6 and the search settings of the network, for MCTS only');
        await setTemperature('minimax', 0.6);
        check(await evaluate('[...document.querySelectorAll("#settingsText .panel-subtitle")].map(t => t.textContent).join()') === 'Minimax,MCTS', 'the engine settings have a part for Minimax and one for MCTS');
        await screenshot('engine_settings.png');
        await click('[data-close="settingsText"]');
        await clickOn('#game-eval .cog');
        await clickOn('#game-eval-continuous');
        await screenshot('continuous.png');
        await escape();
        check(await evaluate('app.analysis.eval.continuous && !app.analysis.suggestions.continuous'), 'the settings of the eval bar keep it analysing');
        await waitFor(`${visits} > 1000`, 'continuous analysis past 1000 visits', 90000);
        check(true, `continuous analysis runs (${await evaluate('document.getElementById("eval-detail").textContent')})`);
        await click('#game-eval-continuous');

        // --- Fetlar with the Copenhagen model: the rules differ, so both places warn ---
        await click('#menu-btn');
        await chooseRules('fetlar');
        const warning = await evaluate('document.getElementById("ng-warning").textContent');
        check(!(await hidden('ng-warning')) && warning.includes('trained with Copenhagen Hnefatafl'),
            'the panel warns that the model was trained with other rules');
        await screenshot('menu.png');
        await click('#ng-start');
        await waitFor('app.rules.name === "fetlar" && app.modelState === "ready"', 'the Fetlar game', 60000);
        check(await evaluate('app.model.id') === 'copenhagen_line_gpool_3800' && !(await hidden('model-warning')), 'Fetlar gets the v2_9 network too, and the engine settings warn about the rules');
        for (const rules of ['historical_lewis', 'historical_bell', 'simple_tafl']) check(await evaluate(`defaultModelFor(RULESETS.${rules}).id`) === 'copenhagen_line_gpool_3800', `and so does ${rules}`);

        // --- Phone layout: everything fits on the screen, the menus are in the Settings panel ---
        const phone = async (width, height) => {
            await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true }, page);
            await sleep(400);
        };
        const fits = () => evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1 && document.documentElement.scrollHeight <= window.innerHeight + 1');
        check(await evaluate('document.getElementById("play-options").parentElement.id') === 'buttons-container', 'on desktop the analysis menus are below the board');
        await phone(390, 844);
        check(await evaluate('document.getElementById("play-options").parentElement.id') === 'settings-play-slot', 'on a phone they are in the Settings panel');
        await screenshot('phone.png');
        for (const [width, height] of [[360, 640], [390, 844]]) {
            await phone(width, height);
            await click('#settings-btn');
            for (const key of ['eval', 'suggestions']) {
                await clickOn(`#game-${key} .cog`);
                check(await evaluate(`(() => { const r = document.querySelector('#game-${key} .popup').getBoundingClientRect(); return r.height > 100 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`),
                    `there the cogwheel of ${key} opens its settings inside the ${width}x${height} screen`);
                await screenshot(`phone_settings_${key}.png`);
                await escape();
            }
            await screenshot('phone_settings.png');
            await click('[data-close="settingsText"]');
        }
        await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }, page);
        // The players below the board: a tap holds the other choice out, a tap on it changes the player
        const tap = async (selector) => {
            const [x, y] = await middle(selector);
            await touch('touchStart', [{ x, y }]);
            await touch('touchEnd', []);
        };
        const inScreen = (selector) => evaluate(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`);
        for (const [width, height] of [[390, 844], [360, 640], [320, 568]]) {
            await phone(width, height);
            await tap(head('attacker'));
            await out(otherHead('attacker'));
            check(await evaluate('app.players.attacker.type') === 'human' && await inScreen(otherHead('attacker')), `on a ${width}x${height} phone a tap on the head brings the machine head out`);
            await tap(otherHead('attacker'));
            await waitFor('app.players.attacker.type === "mcts"', 'the tap on the machine head', 3000);
            check(await fits() && await inScreen('#attacker-side') && await inScreen('#buttons-container'), 'a tap on that lets a machine play, and everything still fits');
            check(await evaluate('(() => { const box = (id) => document.getElementById(id).getBoundingClientRect(), list = box("move-list"), back = box("back-btn"), forward = box("forward-btn"); return list.height <= 30 && back.right <= list.left && list.right <= forward.left && list.width > 150 && list.top >= box("player-names").bottom && list.bottom <= box("undo-btn").top; })()'),
                'the moves are on one line above the buttons, between the arrows');
            await tap('#game-attacker-strength label');
            await out('#game-attacker-strength .slider');
            check(await inScreen('#game-attacker-strength .slider') && await inScreen('#game-attacker-strength .slider .count') && await fits(), 'a tap on the Elo brings the slider out, with the number of positions');
            const lines = [];
            for (const elo of [1200, 1900, 3200]) { await setRange('game-attacker-elo', elo); lines.push(await evaluate('Math.round(document.querySelector("#game-attacker-strength .slider .count").getBoundingClientRect().height)')); }
            check(new Set(lines).size === 1, 'the count stays on one line there');
            await setRange('game-attacker-elo', 1500);
            await tap(`${aiBox('attacker')} .info-icon`);
            check(await inScreen('#game-attacker-mcts-info') && !(await evaluate('document.querySelector("#game-attacker-strength").matches(".open")')), 'a tap on the "i" explains MCTS on the screen, and lets the slider in');
            await screenshot(`phone_player_${width}.png`);
            await tap('#variant-label');
            await choosePlayer('attacker', 'human', 'game');
            await idle();
            await click('#restart-btn');  // MCTS may have moved
        }
        await phone(390, 844);
        const scrollBefore = await evaluate('window.scrollY');
        await touchDrag(3, 14);
        await idle();
        check(await evaluate('app.game.moveCount') === 1 && await evaluate('app.lastMove') === ((3 << 8) | 14) &&
            await evaluate('window.scrollY') === scrollBefore, 'a finger drags a piece without scrolling the page');
        await touchTap(38);
        await waitFor('app.selected === 38', 'the tap to select the piece', 3000);
        check(true, 'a tap selects a piece');
        // A tap on the eval bar shows the outlook (no hover on a touch screen), inside the screen
        await waitFor('app.outlook && app.outlook.ending', 'the network\'s outlook');
        const [tx, ty] = await evaluate('(() => { const r = document.getElementById("AI-eval").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()');
        await touch('touchStart', [{ x: tx, y: ty }]);
        await touch('touchEnd', []);
        await waitFor('document.getElementById("AI-eval").classList.contains("show-outlook")', 'the tap on the eval bar', 3000);
        check(await outlookShown() && await evaluate('(() => { const r = document.getElementById("eval-outlook").getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0; })()'),
            'on a phone a tap on the eval bar shows the outlook, inside the screen');
        await screenshot('phone_outlook.png');
        await touch('touchStart', [{ x: 10, y: 10 }]);
        await touch('touchEnd', []);
        await waitFor('!document.getElementById("AI-eval").classList.contains("show-outlook")', 'the tap elsewhere', 3000);
        check(!(await outlookShown()), 'a tap elsewhere hides it');
        await evaluate('invalidate(); setEval(0.5, "9 positions")');  // no search moves it now
        await sleep(400);
        const across = await evalBar(), share = across.part.width / (across.bar.width - 2);
        check(across.bar.width > 10 * across.bar.height && Math.abs(share - 0.25) < 0.02 && Math.abs(across.part.left - across.bar.left) < 2 && across.defenders.left < across.attackers.left,
            `on a phone the eval bar is horizontal (${across.bar.width.toFixed(0)}x${across.bar.height.toFixed(0)}), from the defenders on the left (${(100 * share).toFixed(0)} %) to the attackers on the right`);
        await evaluate('onPositionChanged()');
        // A tablet: the phone layout when it is held upright, the desktop layout when it is not
        const inside = () => evaluate('["board-table", "player-names"].every(id => { const r = document.getElementById(id).getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })');
        for (const [width, height] of [[820, 1180], [1024, 1366], [1000, 1000]]) {
            await phone(width, height);
            check(await evaluate('document.getElementById("play-options").parentElement.id') === 'settings-play-slot' && await fits() && await inside(),
                `a ${width}x${height} screen has the phone layout, and everything fits`);
        }
        await screenshot('tablet.png');
        for (const [width, height] of [[1180, 820], [1000, 950]]) {
            await phone(width, height);
            check(await evaluate('document.getElementById("play-options").parentElement.id') === 'buttons-container' &&
                await fits() && await inside(),
                `a ${width}x${height} screen has the desktop layout, and everything fits`);
        }
        // The rules warning is showing: the longest top line there is
        for (const [width, height] of [[390, 844], [375, 667], [360, 640]]) {
            await phone(width, height);
            check(await fits(), `everything fits on a ${width}x${height} screen without scrolling`);
        }
        await screenshot('phone_small.png');
        // The texts of the arrows stay on the screen, also in the outer columns, and the arrows are where the moves are
        if (!(await evaluate('app.analysis.suggestions.on'))) await click('#game-suggestions-on');
        for (const column of [0, 'app.size - 1']) {
            const labels = await evaluate(`(() => {
                app.selected = -1;
                app.suggested = [2, 3, 4, 5, 6].map(row => ({ move: encodeMove(row * app.size + 5, row * app.size + ${column}), share: 0.2, q: -0.5 }));  // made-up moves
                renderSuggestions();
                return [...document.querySelectorAll('.arrow-label')].map(o => o.getBoundingClientRect()).map(r => r.left >= 0 && r.right <= innerWidth);
            })()`);
            check(labels.length === 5 && labels.every(Boolean), 'the texts of the arrows stay on the screen of a phone, also at its edges');
        }
        await screenshot('phone_arrows.png');
        await evaluate('invalidate(); app.suggested = app.game.legalMoves().slice(0, 1).map(move => ({ move, share: 1, q: -0.5 })); renderSuggestions(); null');
        await arrowsAreRight('on a phone the arrows fit the board too');
        await evaluate('onPositionChanged()');
        await click('#game-suggestions-on');
        // The menu: nothing moves, the settings are inside the screen, and it fits, with two machines, the
        // MCTS warning and the longest name of a rule set
        await click('#menu-btn');
        for (const [width, height] of [[390, 844], [360, 640]]) {
            await phone(width, height);
            await chooseRules('copenhagen');
            check(await nothingMoves(), `on a ${width}x${height} screen nothing in the menu moves either`);
            for (const key of ['eval', 'suggestions']) {
                await clickOn(`#ng-${key} .cog`);
                check(await evaluate(`(() => { const r = document.querySelector('#ng-${key} .popup').getBoundingClientRect(); return r.height > 100 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`),
                    `and the settings of ${key} open inside it`);
                await screenshot(`phone_menu_${key}.png`);
                await escape();
            }
        }
        for (const [rules, player] of [['copenhagen', 'minimax'], ['historical_lewis', 'mcts']]) {
            await chooseRules(rules);
            await choosePlayer('attacker', player);
            await choosePlayer('defender', player);
            for (const [width, height] of [[390, 844], [375, 667], [360, 640]]) {
                await phone(width, height);
                check(await evaluate('(() => { const m = document.getElementById("menuText"); return m.scrollHeight <= m.clientHeight + 1; })()'),
                    `with ${rules} and ${player} players, the menu fits on a ${width}x${height} screen without scrolling`);
                check(await evaluate(`(() => { const r = [...document.querySelectorAll('#ng-size label')].map(l => l.getBoundingClientRect());
                    return r[0].top === r[2].top && r[0].right <= r[1].left && r[1].right <= r[2].left && r[0].left >= 0 && r[2].right <= document.querySelector('#menuText .panel-content').getBoundingClientRect().right; })()`),
                    'the three boards are next to each other, inside the menu');
            }
        }
        await click('#change-rules');
        check(await evaluate('(() => { const s = document.getElementById("rulesScreen"); return s.scrollWidth <= s.clientWidth; })()'),
            'the rules screen fits the width of the phone');
        check(await evaluate('[...document.querySelectorAll(".ruleset-card")].every(c => c.querySelector("button").getBoundingClientRect().top < c.getBoundingClientRect().top + 20)'),
            'every title is beside its picture, not below it');
        await screenshot('phone_rules.png');
        await click('[data-close="rulesScreen"]');
        // "Back to game" leaves the game as it was
        await choosePlayer('attacker', 'minimax');
        check(await evaluate(`[...document.querySelectorAll('#ng-attacker-ai label')].every(label => {
            return label.querySelector('.name').getBoundingClientRect().right <= label.querySelector('.info-icon').getBoundingClientRect().left;
        })`), 'on a phone the "i" does not cover the name of the AI');
        await screenshot('phone_menu.png');
        await choosePlayer('attacker', 'mcts');  // "Back to game" must leave this change out
        await escape();
        check(!(await menuOpen()) && await evaluate('app.players.attacker.type') === 'human' && await evaluate('app.rules.name') === 'fetlar',
            'Escape goes back to the game, without the menu\'s changes');

        // --- Every model of models.json: a model that cannot be read is only skipped, with a console warning ---
        const manifest = await evaluate('fetch("models.json").then(r => r.json())');
        const ids = manifest.models.map(m => m.id);
        check((await evaluate('app.models.map(m => m.id).join()')) === ids.join(), `the page offers all ${ids.length} models of models.json`);
        check(Object.values(manifest.defaults).every(id => ids.includes(id)), 'every default model exists');
        await evaluate('invalidate()');
        for (const id of ids) {
            const moves = await evaluate(`(async () => {
                const m = findModel('${id}');
                await client.loadModel(m.id, m.onnx, m.desc);
                const game = new TaflGame(m.rules);
                const { result } = await client.evaluate(game).promise;
                return result.children.length === game.legalMoves().length && Number.isFinite(result.value) ? result.children.length : 0;
            })()`);
            check(moves > 0, `${id} loads and evaluates the start position (${moves} moves)`);
        }
    } finally {
        browser.close();
        server.close();
        fs.writeFileSync(path.join(SHOTS, 'console.log'), logs.join('\n'));
    }
    if (errors.length) {
        console.log(`FAIL ${errors.length} errors in the page or the worker:`);
        for (const e of errors.slice(0, 20)) console.log('  ' + e);
        process.exit(1);
    }
    console.log('Page test passed; screenshots in tests/screenshots/.');
}

main().catch((error) => {
    console.error(`FAIL ${error.message}`);
    process.exit(1);
});
