(function () {
  'use strict';

  const { HelixState, POPUP_MENUS, ensureTrailingNewline, selRange } = window.HelixEngine;
  const { TOPICS, MODULES, LESSONS, ROSETTA, PLAYGROUND_SNIPPETS } = window.HelixLessons;

  const STORAGE_KEY = 'helix_trainer_progress_v1';

  const appState = {
    tab: 'lessons', // 'lessons' | 'playground' | 'rosetta'
    topicFilter: 'all',
    lessonIndex: 0,
    playgroundLang: 'typescript',
    hx: null,
    keystrokes: 0,
    keyLog: [],
    solved: false,
    demoTimer: null,
    progress: loadProgress(), // { [lessonId]: { stars, bestKeys } }
  };

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(appState.progress));
    } catch (_) {
      // ignore storage errors
    }
  }

  // Convert inline `code` markdown to <code> tags safely
  function renderInlineCode(str) {
    const escaped = String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return escaped
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // Mac Option/Alt key normalization using KeyboardEvent.code
  function eventToKeySpec(e) {
    if (e.metaKey) return null; // preserve Cmd+Enter, Cmd+R, browser shortcuts
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return null;

    let key = e.key;
    const ctrl = e.ctrlKey;
    const alt = e.altKey;

    if (alt && e.code) {
      if (/^Key[A-Z]$/.test(e.code)) {
        const ch = e.code.slice(3);
        key = e.shiftKey ? ch.toUpperCase() : ch.toLowerCase();
      } else if (e.code === 'Semicolon') {
        key = e.shiftKey ? ':' : ';';
      } else if (e.code === 'Comma') {
        key = e.shiftKey ? '<' : ',';
      } else if (e.code === 'Period') {
        key = e.shiftKey ? '>' : '.';
      } else if (e.code === 'Backquote') {
        key = e.shiftKey ? '~' : '`';
      } else if (e.code === 'Digit9' && e.shiftKey) {
        key = '(';
      } else if (e.code === 'Digit0' && e.shiftKey) {
        key = ')';
      }
    }

    return { key, ctrl, alt, meta: false };
  }

  function formatKeycap(spec) {
    if (typeof spec === 'string') {
      if (spec === 'Escape') return 'Esc';
      if (spec === 'Enter') return '⏎';
      if (spec === ' ') return 'Space';
      return spec;
    }
    const { key, ctrl, alt } = spec;
    let label = key;
    if (key === ' ') label = 'Space';
    else if (key === 'Escape') label = 'Esc';
    else if (key === 'Enter') label = '⏎';
    else if (key === 'Backspace') label = '⌫';
    else if (key === 'Tab') label = '⇥';
    else if (key === 'ArrowUp') label = '↑';
    else if (key === 'ArrowDown') label = '↓';
    else if (key === 'ArrowLeft') label = '←';
    else if (key === 'ArrowRight') label = '→';
    if (ctrl) return `Ctrl-${label}`;
    if (alt) return `Alt-${label}`;
    return label;
  }

  function stopDemo() {
    if (appState.demoTimer) {
      clearInterval(appState.demoTimer);
      appState.demoTimer = null;
      const demoBtn = document.getElementById('btn-demo');
      if (demoBtn) demoBtn.textContent = '▶ Watch Optimal';
    }
  }

  function initLesson(index) {
    stopDemo();
    appState.lessonIndex = Math.max(0, Math.min(LESSONS.length - 1, index));
    const lesson = LESSONS[appState.lessonIndex];

    appState.hx = new HelixState(lesson.initialText, {
      filename: lesson.filename,
      commentPrefix: lesson.commentPrefix || '//',
    });

    if (lesson.initialCursor) {
      const lines = appState.hx.getLines();
      const pos = appState.hx.lineColToPos(lesson.initialCursor.line, lesson.initialCursor.col, lines);
      appState.hx.selections = [{ anchor: pos, head: pos }];
      appState.hx.primaryIndex = 0;
    }

    appState.keystrokes = 0;
    appState.keyLog = [];
    appState.solved = false;

    const hintEl = document.getElementById('hint-panel');
    if (hintEl) hintEl.classList.remove('visible');

    renderSidebar();
    renderLessonHeader();
    renderAllEditorViews();
    focusEditor();
  }

  function initPlayground(lang) {
    stopDemo();
    appState.playgroundLang = lang || appState.playgroundLang;
    const snip = PLAYGROUND_SNIPPETS[appState.playgroundLang];
    appState.hx = new HelixState(snip.text, {
      filename: snip.filename,
      commentPrefix: snip.commentPrefix,
    });
    appState.keystrokes = 0;
    appState.keyLog = [];
    appState.solved = false;
    renderLessonHeader();
    renderAllEditorViews();
    focusEditor();
  }

  function switchTab(tab) {
    stopDemo();
    appState.tab = tab;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });

    const trainingArea = document.getElementById('training-area');
    const rosettaView = document.getElementById('rosetta-view');
    const panesGrid = document.getElementById('panes-grid');
    const targetPane = document.getElementById('target-pane');

    if (tab === 'rosetta') {
      trainingArea.style.display = 'none';
      rosettaView.classList.add('visible');
      renderRosetta('');
      document.getElementById('rosetta-search').focus();
      return;
    }

    trainingArea.style.display = 'flex';
    rosettaView.classList.remove('visible');

    if (tab === 'playground') {
      panesGrid.classList.add('single-pane');
      targetPane.style.display = 'none';
      initPlayground(appState.playgroundLang);
    } else {
      panesGrid.classList.remove('single-pane');
      targetPane.style.display = 'flex';
      initLesson(appState.lessonIndex);
    }
  }

  function renderSidebar() {
    const sidebar = document.getElementById('sidebar');
    let html = `<div class="topic-filter-box">`;
    for (const t of TOPICS) {
      const isAct = appState.topicFilter === t.id ? 'active' : '';
      html += `<button class="topic-chip ${isAct}" data-topic="${escapeHtml(t.id)}">${escapeHtml(
        t.label
      )}</button>`;
    }
    html += `</div>`;

    for (const mod of MODULES) {
      const modLessons = LESSONS.map((l, idx) => ({ l, idx })).filter(
        (x) =>
          x.l.module === mod.id &&
          (appState.topicFilter === 'all' || (x.l.topics || []).includes(appState.topicFilter))
      );
      if (modLessons.length === 0) continue;
      html += `<div class="module-group">
        <div class="module-header">
          <span class="module-kicker">Module ${mod.num}</span>
          <span class="module-name">${escapeHtml(mod.title)}</span>
        </div>`;

      for (const { l, idx } of modLessons) {
        const prog = appState.progress[l.id];
        const active = appState.tab === 'lessons' && idx === appState.lessonIndex;
        const completed = Boolean(prog);
        const stars = prog ? '★'.repeat(prog.stars) + '☆'.repeat(3 - prog.stars) : '';
        html += `<button class="lesson-item ${active ? 'active' : ''} ${completed ? 'completed' : ''}" data-idx="${idx}">
          <span class="lesson-item-left">
            <span class="lesson-num">${completed ? '✓' : l.id}</span>
            <span class="lesson-item-title">${escapeHtml(l.title.replace(/^[^:]+:\s*/, ''))}</span>
          </span>
          <span class="lesson-stars">${stars}</span>
        </button>`;
      }
      html += `</div>`;
    }

    sidebar.innerHTML = html;
    sidebar.querySelectorAll('.topic-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        appState.topicFilter = chip.dataset.topic;
        // Jump directly to first lesson matching topic filter if current lesson doesn't match
        if (appState.topicFilter !== 'all') {
          const cur = LESSONS[appState.lessonIndex];
          if (!(cur.topics || []).includes(appState.topicFilter)) {
            const firstMatch = LESSONS.findIndex((l) =>
              (l.topics || []).includes(appState.topicFilter)
            );
            if (firstMatch >= 0) {
              if (appState.tab !== 'lessons') {
                appState.lessonIndex = firstMatch;
                switchTab('lessons');
                return;
              }
              initLesson(firstMatch);
              return;
            }
          }
        }
        renderSidebar();
        focusEditor();
      });
    });
    sidebar.querySelectorAll('.lesson-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.idx, 10);
        if (appState.tab !== 'lessons') {
          appState.lessonIndex = idx;
          switchTab('lessons');
        } else {
          initLesson(idx);
        }
      });
    });

    // Update global progress pill
    const solvedCount = Object.keys(appState.progress).length;
    const pct = Math.round((solvedCount / LESSONS.length) * 100);
    document.getElementById('progress-text').textContent = `${solvedCount} / ${LESSONS.length} Solved`;
    document.getElementById('progress-fill').style.width = `${pct}%`;
  }

  function renderLessonHeader() {
    const headingEl = document.getElementById('lesson-title');
    const subEl = document.getElementById('lesson-subtitle');
    const keysEl = document.getElementById('new-keys');
    const bridgeEl = document.getElementById('bridge-callout');
    const goalEl = document.getElementById('goal-text');
    const hintEl = document.getElementById('hint-panel');
    const actionsEl = document.getElementById('lesson-actions');

    if (appState.tab === 'playground') {
      headingEl.textContent = 'Free Helix Sandbox Playground';
      subEl.textContent =
        'Experiment freely with Normal, Select, Insert, Multi-Cursors (C, %, s, Alt-s, &), Goto (g), Match (m), and Space menus.';
      keysEl.innerHTML = ['NOR', 'SEL', 'INS', 'g', 'm', 'Space', '% + s', 'C'].map(
        (k) => `<span class="kbd">${escapeHtml(k)}</span>`
      ).join('');
      bridgeEl.innerHTML =
        '<strong>Tip for VS Code &amp; Zed users:</strong> Tap <code>Space</code>, <code>g</code>, or <code>m</code> and pause — Helix displays a live popup menu right in the bottom-right corner so you never have to memorize everything upfront.';
      goalEl.innerHTML = 'No fixed target — practice any motion or multi-cursor refactor!';
      hintEl.classList.remove('visible');
      actionsEl.innerHTML = `
        <button class="btn ${appState.playgroundLang === 'typescript' ? 'btn-primary' : ''}" id="pg-ts">TypeScript</button>
        <button class="btn ${appState.playgroundLang === 'rust' ? 'btn-primary' : ''}" id="pg-rs">Rust</button>
        <button class="btn" id="pg-reset">↺ Reset Buffer</button>
      `;
      document.getElementById('pg-ts').onclick = () => initPlayground('typescript');
      document.getElementById('pg-rs').onclick = () => initPlayground('rust');
      document.getElementById('pg-reset').onclick = () => initPlayground(appState.playgroundLang);
      return;
    }

    const lesson = LESSONS[appState.lessonIndex];
    headingEl.textContent = `${lesson.id} — ${lesson.title}`;
    subEl.textContent = lesson.subtitle;
    keysEl.innerHTML = (lesson.newKeys || [])
      .map((k) => `<span class="kbd">${escapeHtml(k)}</span>`)
      .join('');
    bridgeEl.innerHTML = `<strong>VS Code / Zed → Helix:</strong> ${renderInlineCode(lesson.vscodeBridge)}`;
    goalEl.innerHTML = `<strong>Goal:</strong> ${renderInlineCode(lesson.goal)}`;

    const comboCaps = (lesson.solutionKeys || [])
      .map((k) => `<span class="kbd">${escapeHtml(formatKeycap(k))}</span>`)
      .join(' ');
    hintEl.innerHTML = `<div>${renderInlineCode(lesson.hint)}</div>
      <div style="margin-top:7px; display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
        <strong style="color:var(--accent-amber);">Par (${lesson.par}) Combo:</strong> ${comboCaps}
      </div>`;

    actionsEl.innerHTML = `
      <button class="btn" id="btn-hint">💡 Hint &amp; Combo</button>
      <button class="btn" id="btn-demo">▶ Watch Optimal</button>
      <button class="btn" id="btn-reset">↺ Reset</button>
    `;

    document.getElementById('btn-hint').onclick = () => {
      hintEl.classList.toggle('visible');
      focusEditor();
    };
    document.getElementById('btn-reset').onclick = () => initLesson(appState.lessonIndex);
    document.getElementById('btn-demo').onclick = () => playOptimalDemo();
  }

  function playOptimalDemo() {
    if (appState.demoTimer) {
      stopDemo();
      return;
    }
    const lesson = LESSONS[appState.lessonIndex];
    if (!lesson || !lesson.solutionKeys) return;

    initLesson(appState.lessonIndex);
    const demoBtn = document.getElementById('btn-demo');
    if (demoBtn) demoBtn.textContent = '⏹ Stop Demo';

    const seq = lesson.solutionKeys.slice();
    let step = 0;
    appState.demoTimer = setInterval(() => {
      if (step >= seq.length) {
        stopDemo();
        checkGoal();
        return;
      }
      const k = seq[step++];
      appState.hx.handleKey(k);
      appState.keystrokes++;
      appState.keyLog.push(formatKeycap(k));
      if (appState.keyLog.length > 22) appState.keyLog.shift();
      checkGoal();
      renderAllEditorViews();
    }, 320);
  }

  // Render simulated Helix buffer with authentic primary/secondary selections & block/bar cursors
  function renderBuffer() {
    const hx = appState.hx;
    const bufferEl = document.getElementById('helix-buffer');
    const windowEl = document.getElementById('helix-window');

    windowEl.classList.remove('mode-normal', 'mode-insert', 'mode-select');
    windowEl.classList.add(`mode-${hx.mode === 'prompt' ? 'normal' : hx.mode}`);

    // Build per-index selection & search highlight metadata
    const charMeta = new Array(hx.text.length).fill(0);
    // bitmask: 1=inSecondarySel, 2=inPrimarySel, 4=secondaryHead, 8=primaryHead, 16=searchMatch
    const searchRanges = hx.getActiveSearchMatches ? hx.getActiveSearchMatches() : [];
    for (const [sFrom, sTo] of searchRanges) {
      for (let p = sFrom; p <= sTo && p < hx.text.length; p++) {
        charMeta[p] |= 16;
      }
    }
    hx.selections.forEach((sel, idx) => {
      const isPrim = idx === hx.primaryIndex;
      const { from, to } = selRange(sel);
      for (let p = from; p <= to && p < hx.text.length; p++) {
        charMeta[p] |= isPrim ? 2 : 1;
      }
      if (sel.head >= 0 && sel.head < hx.text.length) {
        charMeta[sel.head] |= isPrim ? 8 : 4;
      }
    });

    const lines = hx.getLines();
    const primLine = hx.posToLineCol(hx.selections[hx.primaryIndex].head, lines).line;
    const isInsert = hx.mode === 'insert';

    // Don't render trailing empty synthetic line if buffer ends with \n — wait:
    // getLines() produces one entry per '\n'-terminated line, which matches real line count!
    let html = '';
    for (let lIdx = 0; lIdx < lines.length; lIdx++) {
      const l = lines[lIdx];
      const activeClass = lIdx === primLine ? 'active-line' : '';
      let lineHtml = '';

      for (let i = l.start; i <= l.end; i++) {
        const ch = hx.text[i];
        const isEol = ch === '\n';
        const meta = charMeta[i] || 0;
        const classes = ['ch'];
        if (isEol) classes.push('eol-cell');

        if (meta & 8) {
          classes.push(isInsert ? 'head-primary-bar' : 'head-primary-block');
        } else if (meta & 4) {
          classes.push(isInsert ? 'head-secondary-bar' : 'head-secondary-block');
        }

        if (meta & 2) classes.push('in-sel-primary');
        else if (meta & 1) classes.push('in-sel-secondary');
        else if (meta & 16) classes.push('in-search-match');

        const displayChar = isEol ? ' ' : escapeHtml(ch);
        lineHtml += `<span class="${classes.join(' ')}" data-pos="${i}">${displayChar}</span>`;
      }

      html += `<div class="buffer-line ${activeClass}">
        <span class="gutter-num">${lIdx + 1}</span>
        <span class="line-content">${lineHtml}</span>
      </div>`;
    }

    bufferEl.innerHTML = html;

    // Statusline
    const modeMap = {
      normal: ['NOR', 'normal'],
      insert: ['INS', 'insert'],
      select: ['SEL', 'select'],
      prompt: ['NOR', 'normal'],
    };
    const [modeLabel, modeCls] = modeMap[hx.mode] || ['NOR', 'normal'];
    const modePill = document.getElementById('status-mode');
    modePill.textContent = modeLabel;
    modePill.className = `mode-pill ${modeCls}`;

    document.getElementById('status-filename').textContent = hx.filename;
    document.getElementById('status-dirty').textContent = hx.isDirty ? '[+]' : '';

    const pendingParts = [];
    if (hx.recordingMacro) pendingParts.push(`rec @${hx.recordingMacro}`);
    if (hx.register !== '"') pendingParts.push(`"${hx.register}`);
    if (hx.countStr) pendingParts.push(hx.countStr);
    if (hx.pending) pendingParts.push(hx.pending.type);
    document.getElementById('status-pending').textContent = pendingParts.join(' ');

    document.getElementById('status-sels').textContent =
      hx.selections.length > 1 ? `${hx.selections.length} sels (${hx.primaryIndex + 1})` : '1 sel';

    const primLC = hx.posToLineCol(hx.selections[hx.primaryIndex].head, lines);
    document.getElementById('status-pos').textContent = `${primLC.line + 1}:${primLC.col + 1}`;

    // Command / Prompt Line
    const cmdLineEl = document.getElementById('helix-cmdline');
    if (hx.mode === 'prompt' && hx.prompt) {
      const prefixLabel =
        hx.prompt.kind === 's'
          ? 'select:'
          : hx.prompt.kind === 'S'
          ? 'split:'
          : hx.prompt.kind;
      cmdLineEl.innerHTML = `<span class="prompt-active">${escapeHtml(prefixLabel)}${escapeHtml(
        hx.prompt.value
      )}<span class="prompt-cursor"></span></span><span style="color:var(--fg-muted);font-size:11px;">Enter to confirm · Esc to cancel</span>`;
    } else if (hx.statusMessage) {
      cmdLineEl.innerHTML = `<span class="cmd-msg ${hx.statusKind}">${escapeHtml(
        hx.statusMessage
      )}</span><span></span>`;
    } else {
      cmdLineEl.innerHTML = `<span style="color:var(--fg-muted);font-size:11.5px;">${
        hx.mode === 'insert'
          ? '-- INSERT -- (Press Esc to return to Normal mode)'
          : 'Ready · Press : for commands, / to search, Space / g / m for menus'
      }</span><span></span>`;
    }

    // Authentic Helix Bottom-Right Which-Key Popup
    const popupEl = document.getElementById('whichkey-popup');
    const menu = hx.pending && POPUP_MENUS[hx.pending.type];
    if (menu) {
      popupEl.innerHTML = `<div class="whichkey-title">${escapeHtml(menu.title)}</div>` +
        menu.items
          .map(
            ([k, desc]) =>
              `<div class="whichkey-row"><span class="whichkey-key">${escapeHtml(
                k
              )}</span><span class="whichkey-desc">${escapeHtml(desc)}</span></div>`
          )
          .join('');
      popupEl.classList.add('visible');
    } else {
      popupEl.classList.remove('visible');
    }
  }

  function renderTargetDiff() {
    if (appState.tab !== 'lessons') return;
    const lesson = LESSONS[appState.lessonIndex];
    const targetText = ensureTrailingNewline(lesson.targetText);
    const curLines = appState.hx.text.slice(0, -1).split('\n');
    const tgtLines = targetText.slice(0, -1).split('\n');

    let html = '';
    for (let i = 0; i < tgtLines.length; i++) {
      const matches = curLines[i] === tgtLines[i];
      html += `<div class="buffer-line ${matches ? '' : 'target-line-diff'}">
        <span class="line-status-icon ${matches ? 'ok' : 'diff'}">${matches ? '✓' : '·'}</span>
        <span class="gutter-num" style="width:26px;padding-right:10px;">${i + 1}</span>
        <span class="line-content ${matches ? 'target-line-match' : ''}">${escapeHtml(
        tgtLines[i]
      )}</span>
      </div>`;
    }

    if (curLines.length > tgtLines.length) {
      html += `<div style="padding:6px 14px; font-size:11.5px; color:var(--accent-amber);">
        Buffer currently has ${curLines.length - tgtLines.length} extra line(s) to remove.
      </div>`;
    }

    if (lesson.requireSave) {
      const savedOk = !appState.hx.isDirty && appState.hx.lastSavedCount > 0;
      html += `<div style="padding:8px 14px; margin-top:6px; border-top:1px solid var(--border-subtle); font-size:12px; color:${
        savedOk ? 'var(--accent-green)' : 'var(--accent-amber)'
      };">
        ${savedOk ? '✓ File saved (:w)' : '⏳ Remember to save with :w + Enter after editing'}
      </div>`;
    }

    document.getElementById('target-buffer').innerHTML = html;
  }

  function renderHud() {
    const streamEl = document.getElementById('keystroke-stream');
    const caps = appState.keyLog
      .map(
        (k, idx) =>
          `<span class="keycap ${idx === appState.keyLog.length - 1 ? 'latest' : ''}">${escapeHtml(
            k
          )}</span>`
      )
      .join('');
    streamEl.innerHTML = `<span class="stream-label">Keys</span>${
      caps || '<span style="color:var(--fg-muted);font-size:12px;">Click editor &amp; start typing Helix commands…</span>'
    }`;

    const lesson = LESSONS[appState.lessonIndex];
    const parVal = appState.tab === 'lessons' ? lesson.par : '—';
    const best =
      appState.tab === 'lessons' && appState.progress[lesson.id]
        ? appState.progress[lesson.id].bestKeys
        : '—';

    document.getElementById('stat-keys').textContent = String(appState.keystrokes);
    document.getElementById('stat-par').textContent = String(parVal);
    document.getElementById('stat-best').textContent = String(best);

    // Live Yank (") & Search (/) Register HUD
    const yankVals = (appState.hx.registers['"'] || []).filter((v) => v !== '');
    const yankDisplay =
      yankVals.length === 0
        ? '—'
        : yankVals.length === 1
        ? JSON.stringify(yankVals[0])
        : `[${yankVals.map((v) => JSON.stringify(v)).join(', ')}]`;
    const searchVal = (appState.hx.registers['/'] && appState.hx.registers['/'][0]) || '';
    const regYankEl = document.getElementById('reg-yank');
    const regSearchEl = document.getElementById('reg-search');
    if (regYankEl) {
      regYankEl.innerHTML = `<span>"Yank:</span><code>${escapeHtml(yankDisplay)}</code>`;
      regYankEl.title = `Yank register ("): ${yankDisplay}`;
    }
    if (regSearchEl) {
      regSearchEl.innerHTML = `<span>/Search:</span><code>${escapeHtml(searchVal || '—')}</code>`;
      regSearchEl.title = `Search register (/): ${searchVal || 'empty'}`;
    }

    const banner = document.getElementById('victory-banner');
    if (appState.tab === 'lessons' && appState.solved) {
      const stars = computeStars(appState.keystrokes, lesson.par);
      document.getElementById('victory-stars').textContent =
        '★'.repeat(stars) + '☆'.repeat(3 - stars);
      document.getElementById('victory-title').textContent =
        stars === 3
          ? `Helix Golf Par Achieved! (${appState.keystrokes} keys vs Par ${lesson.par})`
          : `Challenge Solved in ${appState.keystrokes} keys! (Par is ${lesson.par})`;
      const hasNext = appState.lessonIndex + 1 < LESSONS.length;
      document.getElementById('victory-sub').textContent = hasNext
        ? 'Press Cmd+Enter (or click Next Lesson) to advance, or ↺ Reset to golf your score.'
        : 'You completed all 33 lessons! Try golfing earlier levels or jump into the Playground!';
      banner.classList.add('visible');
    } else {
      banner.classList.remove('visible');
    }
  }

  function computeStars(keys, par) {
    if (keys <= par + 2) return 3;
    if (keys <= Math.ceil(par * 1.5) + 3) return 2;
    return 1;
  }

  function checkGoal() {
    if (appState.tab !== 'lessons' || appState.solved) return;
    const lesson = LESSONS[appState.lessonIndex];
    const expected = ensureTrailingNewline(lesson.targetText);

    // Must be back in Normal (or Select) mode so user finishes Insert mode cleanly
    if (appState.hx.mode === 'insert' || appState.hx.mode === 'prompt') return;
    if (appState.hx.text !== expected) return;
    if (lesson.requireSave && (appState.hx.isDirty || appState.hx.lastSavedCount === 0)) return;

    appState.solved = true;
    const stars = computeStars(appState.keystrokes, lesson.par);
    const prev = appState.progress[lesson.id];
    if (!prev || stars > prev.stars || appState.keystrokes < prev.bestKeys) {
      appState.progress[lesson.id] = {
        stars: prev ? Math.max(prev.stars, stars) : stars,
        bestKeys: prev ? Math.min(prev.bestKeys, appState.keystrokes) : appState.keystrokes,
      };
      saveProgress();
    }
    renderSidebar();
  }

  function renderAllEditorViews() {
    renderBuffer();
    renderTargetDiff();
    renderHud();
  }

  function renderRosetta(query) {
    const q = (query || '').trim().toLowerCase();
    const rows = ROSETTA.filter(
      (r) =>
        !q ||
        r.category.toLowerCase().includes(q) ||
        r.vscode.toLowerCase().includes(q) ||
        r.helix.toLowerCase().includes(q) ||
        r.note.toLowerCase().includes(q)
    );
    const tbody = document.getElementById('rosetta-tbody');
    tbody.innerHTML = rows
      .map(
        (r) => `<tr>
        <td style="color:var(--accent-purple); font-weight:600; font-size:12px;">${escapeHtml(
          r.category
        )}</td>
        <td><span class="kbd" style="color:var(--fg-primary);">${escapeHtml(r.vscode)}</span></td>
        <td><span class="kbd">${escapeHtml(r.helix)}</span></td>
        <td style="color:var(--fg-secondary);">${renderInlineCode(r.note)}</td>
      </tr>`
      )
      .join('');
  }

  function focusEditor() {
    const win = document.getElementById('helix-window');
    if (win) win.focus();
  }

  function setupEvents() {
    const win = document.getElementById('helix-window');

    win.addEventListener('keydown', (e) => {
      // Cmd+Enter or Ctrl+Enter when solved -> Next lesson
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        if (appState.tab === 'lessons' && appState.lessonIndex + 1 < LESSONS.length) {
          e.preventDefault();
          initLesson(appState.lessonIndex + 1);
          return;
        }
      }

      const spec = eventToKeySpec(e);
      if (!spec) return;

      e.preventDefault();
      e.stopPropagation();
      stopDemo();

      const handled = appState.hx.handleKey(spec);
      if (handled) {
        appState.keystrokes++;
        appState.keyLog.push(formatKeycap(spec));
        if (appState.keyLog.length > 22) appState.keyLog.shift();
        checkGoal();
        renderAllEditorViews();
      }
    });

    // Click inside buffer focuses editor; Alt+Click adds/removes a multi-caret!
    document.getElementById('helix-buffer').addEventListener('mousedown', (e) => {
      focusEditor();
      const cell = e.target.closest('.ch');
      if (cell && cell.dataset.pos !== undefined && appState.hx.mode !== 'prompt') {
        const pos = parseInt(cell.dataset.pos, 10);
        if (e.altKey) {
          const existingIdx = appState.hx.selections.findIndex(
            (s) => s.head === pos && s.anchor === pos
          );
          if (existingIdx >= 0 && appState.hx.selections.length > 1) {
            appState.hx.selections.splice(existingIdx, 1);
            appState.hx.primaryIndex = Math.min(
              appState.hx.primaryIndex,
              appState.hx.selections.length - 1
            );
          } else {
            appState.hx.selections.push({ anchor: pos, head: pos });
            appState.hx.primaryIndex = appState.hx.selections.length - 1;
            appState.hx.normalizeSelections();
          }
        } else {
          appState.hx.selections = [{ anchor: pos, head: pos }];
          appState.hx.primaryIndex = 0;
        }
        renderAllEditorViews();
      }
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.getElementById('btn-next-lesson').addEventListener('click', () => {
      if (appState.lessonIndex + 1 < LESSONS.length) {
        initLesson(appState.lessonIndex + 1);
      } else {
        switchTab('playground');
      }
    });

    document.getElementById('btn-retry-golf').addEventListener('click', () => {
      initLesson(appState.lessonIndex);
    });

    document.getElementById('rosetta-search').addEventListener('input', (e) => {
      renderRosetta(e.target.value);
    });
  }

  window.addEventListener('DOMContentLoaded', () => {
    setupEvents();
    // Start at first unsolved lesson if returning user!
    const firstUnsolved = LESSONS.findIndex((l) => !appState.progress[l.id]);
    initLesson(firstUnsolved >= 0 ? firstUnsolved : 0);
  });
})();
