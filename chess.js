// ==UserScript==
// @name         Chess
// @namespace    http://tampermonkey.net/
// @version      17.0
// @description  Human-like ~1800 Elo arrow with Soft Safety Net
// @match        *://www.chess.com/*
// @match        *://chess.com/*
// @grant        none
// ==/UserScript==

(function () {
    'use strict';
    if (window.__bmLoaded) return;
    window.__bmLoaded = true;

    // ---------- 1800 ELO PROFILE ----------
    const HUMAN_PROFILE = {
        // 87% Good/Solid Moves
        pBest:       0.36,   
        pExcellent:  0.25,   
        pGood:       0.21,   
        pBook:       0.05,   
        
        // 13% Human Errors
        pInaccuracy: 0.08,   
        pMistake:    0.04,   
        pMiss:       0.01,   
        pBlunder:    0.00,   // 0% Blunders
        
        pBrilliant:  0.00,   
        pGreat:      0.00,

        excellentBand:  [0, 25],
        goodBand:       [25, 60],
        inaccuracyBand: [60, 100],
        mistakeBand:    [100, 200],
        missBand:       [100, 200],
        blunderBand:    [200, 450],
        hardBlunderBand:[700, 1000],

        evalJitter: 25, 
        onlyOnPlayerTurn: true
    };

    const OPENING_BOOK = ['e2e4','d2d4','g1f3','c2c4','e2e3','d2d3','e7e5','d7d5','g8f6','c7c5','e7e6','d7d6','g7g6','b7b6'];

    // ---------- Remote Engine Iframe Connection ----------
    let engineFrame = null;
    let engineReady = false;
    let nextId = 1;
    const pending = new Map();

    function initIframe() {
        engineFrame = document.createElement('iframe');
        engineFrame.src = 'https://armaz.github.io/Chess/engine.html';
        engineFrame.style.display = 'none';
        document.body.appendChild(engineFrame);

        window.addEventListener('message', (e) => {
            if (!e.data || !e.data.type) return;
            if (e.data.type === 'ready') {
                engineReady = true;
                console.log("🟢 REMOTE ENGINE CONNECTED SUCCESSFULLY");
            } else if (e.data.type === 'result') {
                const resolver = pending.get(e.data.id);
                if (resolver) { pending.delete(e.data.id); resolver(e.data.lines || []); }
            }
        });
    }

    function getCandidates(fen) {
        return new Promise((resolve) => {
            if (!engineReady || !engineFrame.contentWindow) { resolve([]); return; }
            const id = nextId++;
            pending.set(id, resolve);
            engineFrame.contentWindow.postMessage({ type: 'analyze', id, fen }, '*');
            setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve([]); } }, 3000);
        });
    }

    // ---------- Selection Logic ----------
    function cpLoss(c, bestCp) { return Math.max(0, bestCp - c.cp); }

    function pickByLossBand(candidates, bestCp, band) {
        const [lo, hi] = band;
        const inBand = candidates.filter(c => c.move && cpLoss(c, bestCp) >= lo && cpLoss(c, bestCp) <= hi);
        if (inBand.length > 0) return inBand[Math.floor(Math.random() * inBand.length)];
        
        let worst = candidates[0], worstLoss = -1;
        for (const c of candidates) {
            if (!c.move) continue;
            const loss = cpLoss(c, bestCp);
            if (loss > worstLoss) { worstLoss = loss; worst = c; }
        }
        return worst;
    }

    function pickTier() {
        const p = HUMAN_PROFILE, r = Math.random(); let acc = 0;
        const order = [
            ['brilliant',p.pBrilliant],['great',p.pGreat],['miss',p.pMiss],
            ['blunder',p.pBlunder],['mistake',p.pMistake],['book',p.pBook],
            ['inaccuracy',p.pInaccuracy],['good',p.pGood],
            ['excellent',p.pExcellent],['best',p.pBest]
        ];
        for (const [name, prob] of order) { acc += prob; if (r < acc) return name; }
        return 'best';
    }

    function pickHumanMove(candidates) {
        if (!candidates.length) return null;
        if (candidates.length === 1) return candidates[0].move;

        const jittered = candidates.map(c => ({ ...c, cp: c.cp + (Math.random() * 2 - 1) * HUMAN_PROFILE.evalJitter }));
        jittered.sort((a, b) => b.cp - a.cp);
        const bestCp = jittered[0].cp, tier = pickTier();
        let chosen;

        switch (tier) {
            case 'brilliant': chosen = pickByLossBand(jittered, bestCp, [0,20]); break;
            case 'great': chosen = pickByLossBand(jittered, bestCp, [0,15]); break;
            case 'miss': chosen = pickByLossBand(jittered, bestCp, HUMAN_PROFILE.missBand); break;
            case 'blunder': chosen = pickByLossBand(jittered, bestCp, HUMAN_PROFILE.blunderBand); break;
            case 'mistake': chosen = pickByLossBand(jittered, bestCp, HUMAN_PROFILE.mistakeBand); break;
            case 'book': {
                const bm = jittered.filter(c => OPENING_BOOK.includes(c.move));
                chosen = bm.length > 0 ? bm[Math.floor(Math.random()*bm.length)] : jittered[0]; break;
            }
            case 'inaccuracy': chosen = pickByLossBand(jittered, bestCp, HUMAN_PROFILE.inaccuracyBand); break;
            case 'good': chosen = pickByLossBand(jittered, bestCp, HUMAN_PROFILE.goodBand); break;
            case 'excellent': chosen = pickByLossBand(jittered, bestCp, HUMAN_PROFILE.excellentBand); break;
            default: chosen = jittered[0];
        }
        return chosen ? chosen.move : jittered[0].move;
    }

    // ---------- Board Helpers ----------
    function getGame() {
        try { const b = document.querySelector('wc-chess-board, chess-board'); if (b && b.game) return b.game; } catch (e) {}
        return null;
    }
    function getCurrentFen() {
        const game = getGame(); if (!game) return null;
        if (typeof game.getFEN === 'function') { try { const f = game.getFEN(); if (f && f.length > 10) return f; } catch (e) {} }
        const board = document.querySelector('wc-chess-board');
        if (board) {
            const k = Object.keys(board).find(k => k.startsWith('__reactFiber') || k.startsWith('__reactInternal'));
            if (k) { let c = board[k]; while (c) { if (c.memoizedProps?.game?.fen) return c.memoizedProps.game.fen; c = c.return; } }
        }
        return null;
    }
    function isPlayerTurn(game) {
        if (!game) return false;
        try { if (typeof game.getTurn === 'function' && typeof game.getPlayingAs === 'function') return game.getTurn() === game.getPlayingAs(); } catch (e) {}
        return true;
    }

    // ---------- Arrow Logic with Anti-Delete Observer ----------
    let currentMoveStr = null;

    function renderArrow(moveStr) {
        const board = document.querySelector('wc-chess-board'); if (!board) return;
        
        const old = board.querySelector('.bm-arrow');
        if (old && old.getAttribute('data-move') === moveStr) return;
        if (old) old.remove();

        const from = moveStr.slice(0, 2), to = moveStr.slice(2, 4);
        if (from.length < 2 || to.length < 2) return;

        const rect = board.getBoundingClientRect(), sqSize = rect.width / 8;
        let isFlipped = false;
        const game = getGame();
        if (game && typeof game.getPlayingAs === 'function') isFlipped = game.getPlayingAs() === 2;

        const getCenter = (sq) => {
            const file = 'abcdefgh'.indexOf(sq[0]), rank = parseInt(sq[1], 10) - 1;
            const cx = isFlipped ? (7 - file) : file, cy = isFlipped ? rank : (7 - rank);
            return { x: cx * sqSize + sqSize / 2, y: cy * sqSize + sqSize / 2 };
        };

        const s = getCenter(from), e = getCenter(to);
        const dx = e.x - s.x, dy = e.y - s.y, len = Math.hypot(dx, dy);
        if (len === 0) return;

        const headLen = sqSize * 0.42, headHalf = sqSize * 0.24;
        const lineEndX = e.x - (dx / len) * headLen, lineEndY = e.y - (dy / len) * headLen;

        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.classList.add('bm-arrow');
        svg.setAttribute('data-move', moveStr);
        
        Object.assign(svg.style, {
            position: 'absolute', top: '0', left: '0',
            width: '100%', height: '100%',
            pointerEvents: 'none', zIndex: '99999'
        });

        const perpX = -dy / len, perpY = dx / len;
        const baseX = e.x - (dx / len) * headLen, baseY = e.y - (dy / len) * headLen;
        const p1x = baseX + perpX * headHalf, p1y = baseY + perpY * headHalf;
        const p2x = baseX - perpX * headHalf, p2y = baseY - perpY * headHalf;

        const head = document.createElementNS(NS, 'polygon');
        head.setAttribute('points', `${e.x},${e.y} ${p1x},${p1y} ${p2x},${p2y}`);
        head.setAttribute('fill', '#FFD700'); head.setAttribute('opacity', '0.9');

        const line = document.createElementNS(NS, 'line');
        line.setAttribute('x1', s.x);
        line.setAttribute('y1', s.y);
        line.setAttribute('x2', lineEndX);
        line.setAttribute('y2', lineEndY);
        line.setAttribute('stroke', '#FFD700'); line.setAttribute('stroke-width', sqSize * 0.13);
        line.setAttribute('stroke-linecap', 'round'); line.setAttribute('opacity', '0.85');

        svg.appendChild(line); svg.appendChild(head);
        
        if (window.getComputedStyle(board).position === 'static') board.style.position = 'relative';
        board.appendChild(svg);
    }

    function drawArrow(moveStr) {
        currentMoveStr = moveStr;
        renderArrow(moveStr);
        
        const board = document.querySelector('wc-chess-board');
        if (board && !board._bmObserver) {
            const observer = new MutationObserver(() => {
                if (currentMoveStr) renderArrow(currentMoveStr);
            });
            observer.observe(board, { childList: true, subtree: true });
            board._bmObserver = observer;
        }
    }

    let pendingFen = null, isAnalyzing = false, hasDrawn = false;
    function clearArrow() { 
        currentMoveStr = null;
        const old = document.querySelector('.bm-arrow'); 
        if (old) old.remove(); 
    }

    async function analyzeLoop() {
        const game = getGame();
        if (!game) return;
        const fen = getCurrentFen();
        if (!fen) return;

        if (fen === pendingFen && hasDrawn) return;
        if (isAnalyzing) return;

        if (HUMAN_PROFILE.onlyOnPlayerTurn && !isPlayerTurn(game)) {
            clearArrow(); hasDrawn = false; pendingFen = fen; return;
        }

        isAnalyzing = true; pendingFen = fen;
        try {
            const candidates = await getCandidates(fen);
            let move = pickHumanMove(candidates);

            // --- SOFT SAFETY NET ---
            if (candidates.length > 0 && move) {
                const bestMove = candidates[0];
                const chosenMove = candidates.find(c => c.move === move);
                
                // If the move is a disaster (loses a piece), pick the 2nd or 3rd best move instead.
                if (chosenMove && (bestMove.cp - chosenMove.cp) > 200) {
                    // Pick from the top 3 moves (excluding the best move) to keep it human
                    const safeAlternatives = candidates.slice(1, 4);
                    if (safeAlternatives.length > 0) {
                        move = safeAlternatives[Math.floor(Math.random() * safeAlternatives.length)].move;
                    } else {
                        move = bestMove.move;
                    }
                }
            }

            const stillFen = getCurrentFen();
            if (!move || stillFen !== fen) { isAnalyzing = false; hasDrawn = false; return; }

            drawArrow(move);
            hasDrawn = true; isAnalyzing = false;
        } catch (err) { isAnalyzing = false; }
    }

    initIframe();
    // Sped up to 200ms to ensure the arrow appears instantly on your turn
    setInterval(() => { if (document.querySelector('wc-chess-board')) analyzeLoop(); }, 200);
})();