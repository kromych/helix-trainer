(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HelixEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PAIRS = {
    '(': ['(', ')'],
    ')': ['(', ')'],
    '[': ['[', ']'],
    ']': ['[', ']'],
    '{': ['{', '}'],
    '}': ['{', '}'],
    '<': ['<', '>'],
    '>': ['<', '>'],
    '"': ['"', '"'],
    "'": ["'", "'"],
    '`': ['`', '`'],
  };

  function ensureTrailingNewline(str) {
    const normalized = String(str || '').replace(/\r\n/g, '\n');
    return normalized.endsWith('\n') ? normalized : normalized + '\n';
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function charCategory(ch, longWord) {
    if (ch === '\n') return 'eol';
    if (ch === ' ' || ch === '\t') return 'ws';
    if (longWord) return 'word';
    if (/[A-Za-z0-9_]/.test(ch)) return 'word';
    return 'punct';
  }

  function selRange(sel) {
    return {
      from: Math.min(sel.anchor, sel.head),
      to: Math.max(sel.anchor, sel.head),
    };
  }

  function cloneSelections(sels) {
    return sels.map((s) => ({ anchor: s.anchor, head: s.head }));
  }

  class HelixState {
    constructor(initialText, options = {}) {
      this.commentPrefix = options.commentPrefix || '//';
      this.indentUnit = options.indentUnit || '  ';
      this.filename = options.filename || 'lesson.ts';
      this.reset(initialText, options.initialSelections, options.initialPrimary);
    }

    reset(text, initialSelections, initialPrimary = 0) {
      this.text = ensureTrailingNewline(text);
      this.initialText = this.text;
      this.mode = 'normal'; // 'normal' | 'insert' | 'select' | 'prompt'
      this.pending = null; // null | { type: 'g'|'m'|'mi'|'ma'|'ms'|'md'|'mr1'|'mr2'|'f'|'t'|'F'|'T'|'r'|'space'|'reg', ... }
      this.countStr = '';
      this.register = '"';
      this.registers = { '"': [''], '/': [''] };
      this.prompt = null; // { kind: ':'|'/'|'?'|'s'|'S', value: '', snapshot: ... }
      this.statusMessage = '';
      this.statusKind = 'info'; // 'info' | 'error' | 'success'
      this.savedText = this.text;
      this.lastSavedCount = 0;
      this.lastCommand = null;
      this.lastFt = null; // { op: 'f'|'t'|'F'|'T', ch: '' }
      this.lastInsertKeys = [];
      this.currentInsertKeys = [];
      this.recordingMacro = null; // register char or null
      this.macroBuffer = [];
      this.undoStack = [];
      this.redoStack = [];
      this.pickerEvent = null; // tracks Space+f / Space+/ / gd etc. for lessons
      this.searchHighlightActive = false;
      this.expansionStack = [];

      if (initialSelections && initialSelections.length > 0) {
        this.selections = cloneSelections(initialSelections);
        this.primaryIndex = clamp(initialPrimary, 0, this.selections.length - 1);
        this.normalizeSelections();
      } else {
        this.selections = [{ anchor: 0, head: 0 }];
        this.primaryIndex = 0;
      }
    }

    get isDirty() {
      return this.text !== this.savedText;
    }

    maxIndex() {
      return Math.max(0, this.text.length - 1);
    }

    saveSnapshot() {
      this.undoStack.push({
        text: this.text,
        selections: cloneSelections(this.selections),
        primaryIndex: this.primaryIndex,
      });
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack = [];
    }

    undo() {
      if (this.undoStack.length === 0) {
        this.setStatus('Already at oldest change', 'info');
        return;
      }
      this.redoStack.push({
        text: this.text,
        selections: cloneSelections(this.selections),
        primaryIndex: this.primaryIndex,
      });
      const snap = this.undoStack.pop();
      this.text = snap.text;
      this.selections = snap.selections;
      this.primaryIndex = snap.primaryIndex;
      this.setStatus('Undo', 'info');
    }

    redo() {
      if (this.redoStack.length === 0) {
        this.setStatus('Already at newest change', 'info');
        return;
      }
      this.undoStack.push({
        text: this.text,
        selections: cloneSelections(this.selections),
        primaryIndex: this.primaryIndex,
      });
      const snap = this.redoStack.pop();
      this.text = snap.text;
      this.selections = snap.selections;
      this.primaryIndex = snap.primaryIndex;
      this.setStatus('Redo', 'info');
    }

    setStatus(msg, kind = 'info') {
      this.statusMessage = msg;
      this.statusKind = kind;
    }

    normalizeSelections() {
      const max = this.maxIndex();
      let indexed = this.selections.map((s, idx) => ({
        anchor: clamp(s.anchor, 0, max),
        head: clamp(s.head, 0, max),
        isPrimary: idx === this.primaryIndex,
      }));

      indexed.sort((a, b) => {
        const ra = selRange(a);
        const rb = selRange(b);
        return ra.from !== rb.from ? ra.from - rb.from : ra.to - rb.to;
      });

      const merged = [];
      for (const cur of indexed) {
        if (merged.length === 0) {
          merged.push(cur);
          continue;
        }
        const prev = merged[merged.length - 1];
        const rp = selRange(prev);
        const rc = selRange(cur);
        if (rc.from <= rp.to) {
          const from = Math.min(rp.from, rc.from);
          const to = Math.max(rp.to, rc.to);
          const forward = cur.head >= cur.anchor;
          prev.anchor = forward ? from : to;
          prev.head = forward ? to : from;
          prev.isPrimary = prev.isPrimary || cur.isPrimary;
        } else {
          merged.push(cur);
        }
      }

      let newPrimary = merged.findIndex((s) => s.isPrimary);
      if (newPrimary < 0) newPrimary = 0;
      this.selections = merged.map((s) => ({ anchor: s.anchor, head: s.head }));
      this.primaryIndex = newPrimary;
    }

    // Line utilities
    getLines() {
      // text always ends with \n; split into line metadata
      const lines = [];
      let start = 0;
      for (let i = 0; i < this.text.length; i++) {
        if (this.text[i] === '\n') {
          lines.push({
            start,
            end: i, // index of '\n'
            length: i - start, // excluding '\n'
            text: this.text.slice(start, i),
          });
          start = i + 1;
        }
      }
      if (start < this.text.length) {
        lines.push({
          start,
          end: this.text.length - 1,
          length: this.text.length - start,
          text: this.text.slice(start),
        });
      }
      return lines;
    }

    posToLineCol(pos, lines = null) {
      const ls = lines || this.getLines();
      const p = clamp(pos, 0, this.maxIndex());
      let lo = 0;
      let hi = ls.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (p < ls[mid].start) hi = mid - 1;
        else if (p > ls[mid].end) lo = mid + 1;
        else return { line: mid, col: p - ls[mid].start };
      }
      return { line: Math.max(0, ls.length - 1), col: 0 };
    }

    lineColToPos(lineIdx, col, lines = null) {
      const ls = lines || this.getLines();
      const l = ls[clamp(lineIdx, 0, ls.length - 1)];
      // Allow landing on '\n' if line is empty or cursor moves to end
      const maxCol = l.end - l.start;
      return l.start + clamp(col, 0, maxCol);
    }

    takeCount() {
      const n = this.countStr ? Math.max(1, parseInt(this.countStr, 10)) : 1;
      this.countStr = '';
      return Math.min(n, 500);
    }

    // Core batch edit helper: edits = [{ from, toInclusive, insert, newAnchorOffset, newHeadOffset }]
    // Sorted ascending, non-overlapping.
    applyEdits(buildReplacementFn, recordUndo = true) {
      if (recordUndo) this.saveSnapshot();
      // Selections are already normalized & sorted ascending
      this.normalizeSelections();
      let out = '';
      let cursor = 0;
      const newSels = [];

      for (let i = 0; i < this.selections.length; i++) {
        const sel = this.selections[i];
        const { from, to } = selRange(sel);
        const selectedText = this.text.slice(from, to + 1);
        out += this.text.slice(cursor, from);
        const baseOffset = out.length;
        const spec = buildReplacementFn(selectedText, sel, i, from, to);
        const ins = spec.insert;
        out += ins;
        const anchorPos = baseOffset + (spec.anchorOffset !== undefined ? spec.anchorOffset : 0);
        const headPos =
          baseOffset +
          (spec.headOffset !== undefined ? spec.headOffset : Math.max(0, ins.length - 1));
        newSels.push({ anchor: anchorPos, head: headPos });
        cursor = to + 1;
      }
      out += this.text.slice(cursor);
      this.text = ensureTrailingNewline(out);
      this.selections = newSels;
      this.normalizeSelections();
    }

    // Main key dispatcher
    // keySpec: { key: 'a'|'Enter'|'Escape'|'Backspace'|..., ctrl: false, alt: false, meta: false, shift: false }
    handleKey(keySpec) {
      const norm = this.normalizeKeySpec(keySpec);
      if (!norm) return false;

      if (this.recordingMacro && !(this.mode === 'normal' && norm.id === 'Q')) {
        this.macroBuffer.push(norm);
      }

      this.statusMessage = '';

      if (this.mode === 'prompt') {
        return this.handlePromptKey(norm);
      }
      if (this.mode === 'insert') {
        this.currentInsertKeys.push(norm);
        return this.handleInsertKey(norm);
      }
      // 'normal' or 'select'
      return this.handleNormalOrSelectKey(norm);
    }

    normalizeKeySpec(raw) {
      if (typeof raw === 'string') {
        // Shorthand string like 'w', 'Escape', 'Alt-s', 'Ctrl-c'
        if (raw.startsWith('Alt-') && raw.length > 4) {
          return { key: raw.slice(4), ctrl: false, alt: true, id: raw };
        }
        if (raw.startsWith('Ctrl-') && raw.length > 5) {
          return { key: raw.slice(5), ctrl: true, alt: false, id: raw };
        }
        return { key: raw, ctrl: false, alt: false, id: raw };
      }
      const { key, ctrl = false, alt = false, meta = false } = raw;
      if (meta) return null; // let browser shortcuts pass if any
      if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(key)) return null;
      let k = key;
      if (k === 'Esc') k = 'Escape';
      if (ctrl && k.length === 1) k = k.toLowerCase();
      let id = k;
      if (ctrl) id = `Ctrl-${k}`;
      else if (alt) id = `Alt-${k}`;
      return { key: k, ctrl, alt, id };
    }

    // ==================== INSERT MODE ====================
    handleInsertKey(norm) {
      const { key, ctrl, alt, id } = norm;
      if (key === 'Escape' || id === 'Ctrl-[') {
        this.mode = 'normal';
        this.lastInsertKeys = this.currentInsertKeys.slice(0, -1);
        this.currentInsertKeys = [];
        // Collapse or clamp cursors cleanly
        const max = this.maxIndex();
        this.selections = this.selections.map((s) => ({
          anchor: clamp(s.anchor, 0, max),
          head: clamp(s.head, 0, max),
        }));
        this.normalizeSelections();
        return true;
      }

      if (key === 'Backspace' || id === 'Ctrl-h') {
        // Delete 1 char before insertion point (min(anchor, head) when inserting before, or cursor pos)
        this.normalizeSelections();
        let out = '';
        let cursor = 0;
        const newSels = [];
        for (const sel of this.selections) {
          const pos = sel.head;
          const delAt = pos > 0 ? pos - 1 : -1;
          if (delAt >= cursor) {
            out += this.text.slice(cursor, delAt);
            const newHead = out.length;
            newSels.push({ anchor: newHead, head: newHead });
            cursor = pos;
          } else {
            out += this.text.slice(cursor, pos);
            const newHead = out.length;
            newSels.push({ anchor: newHead, head: newHead });
            cursor = pos;
          }
        }
        out += this.text.slice(cursor);
        this.text = ensureTrailingNewline(out);
        this.selections = newSels;
        this.normalizeSelections();
        return true;
      }

      if (key === 'Delete') {
        this.normalizeSelections();
        let out = '';
        let cursor = 0;
        const newSels = [];
        for (const sel of this.selections) {
          const pos = sel.head;
          out += this.text.slice(cursor, pos);
          const newHead = out.length;
          newSels.push({ anchor: newHead, head: newHead });
          cursor = Math.min(this.text.length, pos + 1);
        }
        out += this.text.slice(cursor);
        this.text = ensureTrailingNewline(out);
        this.selections = newSels;
        this.normalizeSelections();
        return true;
      }

      if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
        this.moveArrow(key, false);
        return true;
      }

      let ch = null;
      if (key === 'Enter') ch = '\n';
      else if (key === 'Tab') ch = this.indentUnit;
      else if (!ctrl && !alt && key.length === 1) ch = key;

      if (ch !== null) {
        this.insertAtHeads(ch);
        return true;
      }
      return false;
    }

    insertAtHeads(str) {
      this.normalizeSelections();
      let out = '';
      let cursor = 0;
      const newSels = [];
      for (const sel of this.selections) {
        const pos = sel.head;
        out += this.text.slice(cursor, pos);
        out += str;
        const newPos = out.length;
        newSels.push({ anchor: newPos, head: newPos });
        cursor = pos;
      }
      out += this.text.slice(cursor);
      this.text = ensureTrailingNewline(out);
      this.selections = newSels;
      this.normalizeSelections();
    }

    enterInsertAt(where) {
      this.saveSnapshot();
      this.currentInsertKeys = [];
      const lines = this.getLines();
      if (where === 'before') {
        this.selections = this.selections.map((s) => {
          const p = Math.min(s.anchor, s.head);
          return { anchor: p, head: p };
        });
      } else if (where === 'after') {
        const max = this.maxIndex();
        this.selections = this.selections.map((s) => {
          const hi = Math.max(s.anchor, s.head);
          // If hi is on '\n', stay on '\n' so typing inserts at end of line rather than next line
          const p = this.text[hi] === '\n' ? hi : Math.min(max, hi + 1);
          return { anchor: p, head: p };
        });
      } else if (where === 'lineStart') {
        this.selections = this.selections.map((s) => {
          const { line } = this.posToLineCol(s.head, lines);
          const l = lines[line];
          let p = l.start;
          while (p < l.end && (this.text[p] === ' ' || this.text[p] === '\t')) p++;
          return { anchor: p, head: p };
        });
      } else if (where === 'lineEnd') {
        this.selections = this.selections.map((s) => {
          const { line } = this.posToLineCol(s.head, lines);
          const l = lines[line];
          return { anchor: l.end, head: l.end };
        });
      }
      this.normalizeSelections();
      this.mode = 'insert';
    }

    openLine(direction) {
      this.saveSnapshot();
      this.currentInsertKeys = [];
      const lines = this.getLines();
      // Deduplicate target lines across cursors
      const lineSet = new Map();
      for (const sel of this.selections) {
        const { line } = this.posToLineCol(sel.head, lines);
        lineSet.set(line, lines[line]);
      }
      const sortedLines = Array.from(lineSet.entries()).sort((a, b) => a[0] - b[0]);

      let out = '';
      let cursor = 0;
      const newSels = [];
      for (const [, l] of sortedLines) {
        const indentMatch = l.text.match(/^[ \t]*/);
        const indent = indentMatch ? indentMatch[0] : '';
        if (direction === 'below') {
          const insertPos = l.end + 1; // right after '\n'
          out += this.text.slice(cursor, insertPos);
          out += indent;
          const headPos = out.length;
          out += '\n';
          newSels.push({ anchor: headPos, head: headPos });
          cursor = insertPos;
        } else {
          const insertPos = l.start;
          out += this.text.slice(cursor, insertPos);
          out += indent;
          const headPos = out.length;
          out += '\n';
          newSels.push({ anchor: headPos, head: headPos });
          cursor = insertPos;
        }
      }
      out += this.text.slice(cursor);
      this.text = ensureTrailingNewline(out);
      this.selections = newSels;
      this.primaryIndex = 0;
      this.normalizeSelections();
      this.mode = 'insert';
    }

    // ==================== PROMPT MODE (:, /, ?, s, S) ====================
    openPrompt(kind) {
      this.prompt = {
        kind,
        value: '',
        awaitingRegister: false,
        snapshotSelections: cloneSelections(this.selections),
        snapshotPrimary: this.primaryIndex,
        prevMode: this.mode === 'select' ? 'select' : 'normal',
      };
      this.mode = 'prompt';
    }

    handlePromptKey(norm) {
      const { key, ctrl, id } = norm;
      if (this.prompt && this.prompt.awaitingRegister) {
        this.prompt.awaitingRegister = false;
        this.pending = null;
        if (key === 'Escape') return true;
        if (key.length === 1) {
          const vals = this.registers[key] || [];
          const ins = Array.isArray(vals) && vals.length > 0 ? String(vals[0]) : '';
          this.prompt.value += ins;
          this.updatePromptPreview();
        }
        return true;
      }
      if (id === 'Ctrl-r') {
        this.prompt.awaitingRegister = true;
        this.pending = { type: 'reg' };
        return true;
      }
      if (key === 'Escape' || (ctrl && key === 'c')) {
        if (this.prompt) {
          this.selections = this.prompt.snapshotSelections;
          this.primaryIndex = this.prompt.snapshotPrimary;
        }
        this.prompt = null;
        this.pending = null;
        this.mode = 'normal';
        return true;
      }
      if (key === 'Backspace') {
        this.prompt.value = this.prompt.value.slice(0, -1);
        this.updatePromptPreview();
        return true;
      }
      if (key === 'Enter') {
        const { kind, value, snapshotSelections, snapshotPrimary, prevMode } = this.prompt;
        this.prompt = null;
        this.pending = null;
        this.mode = prevMode === 'select' && (kind === '/' || kind === '?') ? 'select' : 'normal';
        this.executePrompt(kind, value, snapshotSelections, snapshotPrimary);
        return true;
      }
      if (!ctrl && !norm.alt && key.length === 1) {
        this.prompt.value += key;
        this.updatePromptPreview();
        return true;
      }
      return false;
    }

    updatePromptPreview() {
      if (!this.prompt) return;
      const { kind, value, snapshotSelections, snapshotPrimary } = this.prompt;
      if (!value) {
        this.selections = cloneSelections(snapshotSelections);
        this.primaryIndex = snapshotPrimary;
        return;
      }
      if (kind === '/' || kind === '?') {
        this.selections = cloneSelections(snapshotSelections);
        this.primaryIndex = snapshotPrimary;
        this.searchJump(value, kind === '/' ? 1 : -1, false, true);
      }
    }

    executePrompt(kind, value, snapshotSelections, snapshotPrimary) {
      this.selections = cloneSelections(snapshotSelections);
      this.primaryIndex = snapshotPrimary;

      if (kind === ':') {
        const cmd = value.trim();
        this.lastCommand = cmd;
        if (cmd === 'w' || cmd === 'write' || cmd.startsWith('w ')) {
          this.savedText = this.text;
          this.lastSavedCount++;
          this.setStatus(`"${this.filename}" written`, 'success');
        } else if (cmd === 'wq' || cmd === 'write-quit' || cmd === 'x') {
          this.savedText = this.text;
          this.lastSavedCount++;
          this.setStatus(`"${this.filename}" written & quit`, 'success');
        } else if (cmd === 'q' || cmd === 'quit') {
          if (this.isDirty) {
            this.setStatus('Unsaved changes! Use :q! to force quit or :w to save', 'error');
          } else {
            this.setStatus('Quit buffer', 'info');
          }
        } else if (cmd === 'q!' || cmd === 'quit!') {
          this.text = this.savedText;
          this.selections = [{ anchor: 0, head: 0 }];
          this.primaryIndex = 0;
          this.setStatus('Discarded changes & quit', 'info');
        } else if (/^\d+$/.test(cmd)) {
          const lineNum = Math.max(1, parseInt(cmd, 10)) - 1;
          const lines = this.getLines();
          const pos = this.lineColToPos(lineNum, 0, lines);
          this.selections = [{ anchor: pos, head: pos }];
          this.primaryIndex = 0;
        } else if (cmd === 'sort') {
          this.sortSelectedLines();
        } else {
          this.setStatus(`Unknown command: :${cmd}`, 'error');
        }
        return;
      }

      if (kind === '/' || kind === '?') {
        if (!value) return;
        this.registers['/'] = [value];
        this.searchHighlightActive = true;
        const extend = this.mode === 'select';
        this.searchJump(value, kind === '/' ? 1 : -1, extend, false);
        return;
      }

      if (kind === 's') {
        if (!value) return;
        let regex;
        try {
          regex = new RegExp(value, 'gm');
        } catch (e) {
          this.setStatus(`Invalid regex: ${e.message}`, 'error');
          return;
        }
        const matches = [];
        for (const sel of this.selections) {
          const { from, to } = selRange(sel);
          const sub = this.text.slice(from, to + 1);
          regex.lastIndex = 0;
          let m;
          while ((m = regex.exec(sub)) !== null) {
            if (m[0].length === 0) {
              regex.lastIndex++;
              continue;
            }
            const mFrom = from + m.index;
            const mTo = mFrom + m[0].length - 1;
            matches.push({ anchor: mFrom, head: mTo });
          }
        }
        if (matches.length === 0) {
          this.setStatus('Nothing selected (no regex matches in selection)', 'error');
          return;
        }
        this.selections = matches;
        this.primaryIndex = 0;
        this.normalizeSelections();
        this.setStatus(`${this.selections.length} selection(s)`, 'info');
        return;
      }

      if (kind === 'S') {
        if (!value) return;
        let regex;
        try {
          regex = new RegExp(value, 'gm');
        } catch (e) {
          this.setStatus(`Invalid regex: ${e.message}`, 'error');
          return;
        }
        const parts = [];
        for (const sel of this.selections) {
          const { from, to } = selRange(sel);
          const sub = this.text.slice(from, to + 1);
          let last = 0;
          regex.lastIndex = 0;
          let m;
          while ((m = regex.exec(sub)) !== null) {
            if (m[0].length === 0) {
              regex.lastIndex++;
              continue;
            }
            if (m.index > last) {
              parts.push({ anchor: from + last, head: from + m.index - 1 });
            }
            last = m.index + m[0].length;
          }
          if (last <= sub.length - 1) {
            parts.push({ anchor: from + last, head: from + sub.length - 1 });
          }
        }
        if (parts.length === 0) {
          this.setStatus('Split produced no selections', 'error');
          return;
        }
        this.selections = parts;
        this.primaryIndex = 0;
        this.normalizeSelections();
        return;
      }
    }

    searchJump(pattern, dir, addSelection, isPreview) {
      let regex;
      try {
        regex = new RegExp(pattern, 'gm');
      } catch (e) {
        if (!isPreview) this.setStatus(`Invalid regex: ${e.message}`, 'error');
        return;
      }
      const allMatches = [];
      let m;
      // Search excluding final synthetic EOF newline unless pattern explicitly matches \n
      const searchable = this.text.slice(0, Math.max(0, this.text.length - 1));
      while ((m = regex.exec(searchable)) !== null) {
        if (m[0].length === 0) {
          regex.lastIndex++;
          continue;
        }
        allMatches.push({ anchor: m.index, head: m.index + m[0].length - 1 });
      }
      if (allMatches.length === 0) {
        if (!isPreview) this.setStatus(`No matches for /${pattern}/`, 'error');
        return;
      }

      const prim = this.selections[this.primaryIndex];
      const { from, to } = selRange(prim);
      let target = null;
      if (dir > 0) {
        const startAfter = isPreview ? from - 1 : to;
        target = allMatches.find((x) => x.anchor > startAfter) || allMatches[0];
      } else {
        for (let i = allMatches.length - 1; i >= 0; i--) {
          if (allMatches[i].head < from) {
            target = allMatches[i];
            break;
          }
        }
        if (!target) target = allMatches[allMatches.length - 1];
      }

      if (addSelection) {
        this.selections.push({ anchor: target.anchor, head: target.head });
        this.primaryIndex = this.selections.length - 1;
        this.normalizeSelections();
      } else {
        this.selections[this.primaryIndex] = { anchor: target.anchor, head: target.head };
        this.normalizeSelections();
      }
    }

    // ==================== NORMAL & SELECT MODES ====================
    handleNormalOrSelectKey(norm) {
      const { key, ctrl, alt, id } = norm;
      const extend = this.mode === 'select';

      // Handle pending multi-key submodes first (Goto, Match, Find/Till, Replace, Space, Register)
      if (this.pending) {
        return this.handlePendingKey(norm);
      }

      // Escape cancels count, clears search highlight, or exits select mode
      if (key === 'Escape') {
        this.countStr = '';
        this.register = '"';
        if (this.mode === 'select') this.mode = 'normal';
        else this.searchHighlightActive = false;
        return true;
      }

      // Count prefix (1-9 to start, 0-9 to continue)
      if (!ctrl && !alt && /^[0-9]$/.test(key)) {
        if (key !== '0' || this.countStr.length > 0) {
          this.countStr += key;
          return true;
        }
      }

      // Mode toggles
      if (id === 'v') {
        this.mode = this.mode === 'select' ? 'normal' : 'select';
        return true;
      }

      // Submode triggers (show Which-Key popups!)
      if (id === 'g') {
        this.pending = { type: 'g' };
        return true;
      }
      if (id === 'm') {
        this.pending = { type: 'm' };
        return true;
      }
      if (id === ' ') {
        this.pending = { type: 'space' };
        return true;
      }
      if (id === '"') {
        this.pending = { type: 'reg' };
        return true;
      }
      if (id === 'f' || id === 't' || id === 'F' || id === 'T') {
        const count = this.takeCount();
        this.pending = { type: id, count };
        return true;
      }
      if (id === 'r') {
        this.takeCount();
        this.pending = { type: 'r' };
        return true;
      }

      // Prompts
      if (id === ':' || id === '/' || id === '?' || id === 's' || id === 'S') {
        this.takeCount();
        this.openPrompt(id);
        return true;
      }

      // Basic motions
      if (id === 'h' || key === 'ArrowLeft') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.moveHoriz(-1, extend);
        return true;
      }
      if (id === 'l' || key === 'ArrowRight') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.moveHoriz(1, extend);
        return true;
      }
      if (id === 'j' || key === 'ArrowDown') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.moveVert(1, extend);
        return true;
      }
      if (id === 'k' || key === 'ArrowUp') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.moveVert(-1, extend);
        return true;
      }

      // Word motions
      if (id === 'w' || id === 'W') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.moveWordNextStart(id === 'W', extend);
        return true;
      }
      if (id === 'e' || id === 'E') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.moveWordNextEnd(id === 'E', extend);
        return true;
      }
      if (id === 'b' || id === 'B') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.moveWordPrevStart(id === 'B', extend);
        return true;
      }

      // Line & buffer selection
      if (id === 'x') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.extendLineBelow();
        return true;
      }
      if (id === 'X') {
        this.takeCount();
        this.extendToLineBounds();
        return true;
      }
      if (id === '%') {
        this.takeCount();
        const end = Math.max(0, this.text.length - 1);
        this.selections = [{ anchor: 0, head: end }];
        this.primaryIndex = 0;
        return true;
      }

      // Selection manipulation (;  Alt-;  ,  Alt-,  (  )  Alt-s  &)
      if (id === ';') {
        this.takeCount();
        this.selections = this.selections.map((s) => ({ anchor: s.head, head: s.head }));
        return true;
      }
      if (id === 'Alt-;') {
        this.takeCount();
        this.selections = this.selections.map((s) => ({ anchor: s.head, head: s.anchor }));
        return true;
      }
      if (id === ',') {
        this.takeCount();
        this.selections = [cloneSelections([this.selections[this.primaryIndex]])[0]];
        this.primaryIndex = 0;
        return true;
      }
      if (id === 'Alt-,') {
        this.takeCount();
        if (this.selections.length > 1) {
          this.selections.splice(this.primaryIndex, 1);
          this.primaryIndex = clamp(this.primaryIndex, 0, this.selections.length - 1);
        }
        return true;
      }
      if (id === ')') {
        const count = this.takeCount();
        this.primaryIndex = (this.primaryIndex + count) % this.selections.length;
        return true;
      }
      if (id === '(') {
        const count = this.takeCount();
        this.primaryIndex =
          (this.primaryIndex - (count % this.selections.length) + this.selections.length) %
          this.selections.length;
        return true;
      }
      if (id === 'Alt-)' || id === 'Alt-(') {
        this.takeCount();
        this.rotateSelectionContents(id === 'Alt-)' ? 1 : -1);
        return true;
      }
      if (id === 'Alt-s') {
        this.takeCount();
        this.splitSelectionOnNewlines();
        return true;
      }
      if (id === '&') {
        this.takeCount();
        this.alignSelections();
        return true;
      }
      if (id === '_') {
        this.takeCount();
        this.trimSelections();
        return true;
      }
      if (id === 'Alt-o') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.expandSelections();
        return true;
      }
      if (id === 'Alt-i') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.shrinkSelections();
        return true;
      }

      // Copy cursor vertically (C / Alt-C)
      if (id === 'C' || id === 'Alt-C') {
        const count = this.takeCount();
        const dir = id === 'C' ? 1 : -1;
        for (let i = 0; i < count; i++) this.copySelectionOnLine(dir);
        return true;
      }

      // Insert commands
      if (id === 'i') {
        this.takeCount();
        this.mode = 'normal';
        this.enterInsertAt('before');
        return true;
      }
      if (id === 'a') {
        this.takeCount();
        this.mode = 'normal';
        this.enterInsertAt('after');
        return true;
      }
      if (id === 'I') {
        this.takeCount();
        this.mode = 'normal';
        this.enterInsertAt('lineStart');
        return true;
      }
      if (id === 'A') {
        this.takeCount();
        this.mode = 'normal';
        this.enterInsertAt('lineEnd');
        return true;
      }
      if (id === 'o') {
        this.takeCount();
        this.mode = 'normal';
        this.openLine('below');
        return true;
      }
      if (id === 'O') {
        this.takeCount();
        this.mode = 'normal';
        this.openLine('above');
        return true;
      }

      // Delete & Change
      if (id === 'd' || id === 'Alt-d') {
        this.takeCount();
        this.deleteSelections(id === 'd');
        this.mode = 'normal';
        return true;
      }
      if (id === 'c' || id === 'Alt-c') {
        this.takeCount();
        this.changeSelections(id === 'c');
        return true;
      }

      // Yank, Paste, Replace with Yanked
      if (id === 'y') {
        this.takeCount();
        this.yankSelections();
        this.mode = 'normal';
        return true;
      }
      if (id === 'p' || id === 'P') {
        const count = this.takeCount();
        this.pasteSelections(id === 'p' ? 'after' : 'before', count);
        this.mode = 'normal';
        return true;
      }
      if (id === 'R') {
        this.takeCount();
        this.replaceWithYanked();
        this.mode = 'normal';
        return true;
      }

      // Undo / Redo
      if (id === 'u') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.undo();
        this.mode = 'normal';
        return true;
      }
      if (id === 'U') {
        const count = this.takeCount();
        for (let i = 0; i < count; i++) this.redo();
        this.mode = 'normal';
        return true;
      }

      // Search *, Alt-*, n, N
      if (id === '*' || id === 'Alt-*') {
        this.takeCount();
        const prim = this.selections[this.primaryIndex];
        const { from, to } = selRange(prim);
        const raw = this.text.slice(from, to + 1);
        const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const useBounds =
          id === '*' &&
          raw.length > 0 &&
          /^[A-Za-z0-9_]/.test(raw) &&
          /[A-Za-z0-9_]$/.test(raw);
        const pat = useBounds ? `\\b${escaped}\\b` : escaped;
        this.registers['/'] = [pat];
        this.searchHighlightActive = true;
        this.setStatus(`Search set to /${pat}/`, 'info');
        return true;
      }
      if (id === 'n' || id === 'N') {
        const count = this.takeCount();
        const pat = (this.registers['/'] && this.registers['/'][0]) || '';
        if (!pat) {
          this.setStatus('Search register is empty', 'error');
          return true;
        }
        this.searchHighlightActive = true;
        for (let i = 0; i < count; i++) {
          this.searchJump(pat, id === 'n' ? 1 : -1, extend, false);
        }
        return true;
      }

      // Join, Indent, Case, Increment, Comment, Repeat
      if (id === 'J') {
        this.takeCount();
        this.joinLines();
        this.mode = 'normal';
        return true;
      }
      if (id === '>' || id === '<') {
        const count = this.takeCount();
        this.indentLines(id === '>' ? count : -count);
        return true;
      }
      if (id === '~' || id === '`' || id === 'Alt-`') {
        this.takeCount();
        this.transformCase(id);
        return true;
      }
      if (id === 'Ctrl-a' || id === 'Ctrl-x') {
        const count = this.takeCount();
        this.incrementNumbers(id === 'Ctrl-a' ? count : -count);
        return true;
      }
      if (id === 'Ctrl-c') {
        this.takeCount();
        this.toggleComments();
        return true;
      }
      if (id === '.') {
        this.takeCount();
        if (this.lastInsertKeys.length > 0) {
          this.enterInsertAt('after');
          for (const k of this.lastInsertKeys) this.handleInsertKey(k);
          this.mode = 'normal';
        }
        return true;
      }
      if (id === 'Alt-.') {
        const count = this.takeCount();
        if (this.lastFt) {
          for (let i = 0; i < count; i++) {
            this.findChar(this.lastFt.op, this.lastFt.ch, extend);
          }
        }
        return true;
      }

      // Macros Q / q
      if (id === 'Q') {
        this.takeCount();
        if (this.recordingMacro) {
          const reg = this.recordingMacro;
          this.registers[reg] = this.macroBuffer.slice();
          this.recordingMacro = null;
          this.macroBuffer = [];
          this.setStatus(`Recorded macro to @${reg}`, 'success');
        } else {
          const reg = this.register === '"' ? '@' : this.register;
          this.recordingMacro = reg;
          this.macroBuffer = [];
          this.setStatus(`Recording macro @${reg}...`, 'info');
        }
        return true;
      }
      if (id === 'q') {
        const count = this.takeCount();
        const reg = this.register === '"' ? '@' : this.register;
        const macro = this.registers[reg];
        if (!macro || !Array.isArray(macro) || macro.length === 0) {
          this.setStatus(`No macro recorded in @${reg}`, 'error');
          return true;
        }
        for (let i = 0; i < count; i++) {
          for (const mk of macro) this.handleKey(mk);
        }
        return true;
      }

      this.countStr = '';
      return false;
    }

    // ==================== PENDING SUBMODES ====================
    handlePendingKey(norm) {
      const p = this.pending;
      this.pending = null;
      const { key, ctrl, alt, id } = norm;
      const extend = this.mode === 'select';

      if (key === 'Escape') return true;

      // Register selection "<ch>
      if (p.type === 'reg') {
        if (key.length === 1) {
          this.register = key;
          this.setStatus(`Register "${key}`, 'info');
        }
        return true;
      }

      // Single-char replace r<ch>
      if (p.type === 'r') {
        const rep = key === 'Enter' ? '\n' : key.length === 1 && !ctrl && !alt ? key : null;
        if (rep !== null) {
          this.applyEdits((selectedText, sel) => {
            // Preserve newlines inside multi-line selections unless replacing single newline
            const replaced =
              selectedText.length === 1
                ? rep
                : selectedText
                    .split('')
                    .map((c) => (c === '\n' ? '\n' : rep))
                    .join('');
            const forward = sel.head >= sel.anchor;
            return {
              insert: replaced,
              anchorOffset: forward ? 0 : Math.max(0, replaced.length - 1),
              headOffset: forward ? Math.max(0, replaced.length - 1) : 0,
            };
          });
        }
        return true;
      }

      // Find / Till character f, t, F, T
      if (p.type === 'f' || p.type === 't' || p.type === 'F' || p.type === 'T') {
        const ch = key === 'Enter' ? '\n' : key.length === 1 && !ctrl && !alt ? key : null;
        if (ch !== null) {
          this.lastFt = { op: p.type, ch };
          for (let i = 0; i < (p.count || 1); i++) {
            this.findChar(p.type, ch, extend);
          }
        }
        return true;
      }

      // Goto mode (g...)
      if (p.type === 'g') {
        const lines = this.getLines();
        if (id === 'g') {
          const lineNum = this.countStr ? Math.max(1, parseInt(this.countStr, 10)) - 1 : 0;
          this.countStr = '';
          const targetPos = this.lineColToPos(lineNum, 0, lines);
          this.selections = this.selections.map((s) => ({
            anchor: extend ? s.anchor : targetPos,
            head: targetPos,
          }));
          this.normalizeSelections();
          return true;
        }
        this.countStr = '';
        if (id === 'e') {
          const lastLine = Math.max(0, lines.length - 1);
          const targetPos = lines[lastLine].start;
          this.selections = this.selections.map((s) => ({
            anchor: extend ? s.anchor : targetPos,
            head: targetPos,
          }));
          this.normalizeSelections();
          return true;
        }
        if (id === 'h') {
          this.selections = this.selections.map((s) => {
            const { line } = this.posToLineCol(s.head, lines);
            const target = lines[line].start;
            return { anchor: extend ? s.anchor : target, head: target };
          });
          this.normalizeSelections();
          return true;
        }
        if (id === 'l') {
          this.selections = this.selections.map((s) => {
            const { line } = this.posToLineCol(s.head, lines);
            const l = lines[line];
            const target = l.length > 0 ? l.end - 1 : l.start;
            return { anchor: extend ? s.anchor : target, head: target };
          });
          this.normalizeSelections();
          return true;
        }
        if (id === 's') {
          this.selections = this.selections.map((s) => {
            const { line } = this.posToLineCol(s.head, lines);
            const l = lines[line];
            let target = l.start;
            while (target < l.end && (this.text[target] === ' ' || this.text[target] === '\t')) {
              target++;
            }
            return { anchor: extend ? s.anchor : target, head: target };
          });
          this.normalizeSelections();
          return true;
        }
        if (id === 'd' || id === 'r' || id === 'y') {
          this.pickerEvent = `g${id}`;
          this.jumpToSymbolDefinition();
          return true;
        }
        return true;
      }

      // Match mode (m...)
      if (p.type === 'm') {
        if (id === 'm') {
          this.matchJump(extend);
          return true;
        }
        if (id === 'i' || id === 'a' || id === 's' || id === 'd') {
          this.pending = { type: `m${id}` };
          return true;
        }
        if (id === 'r') {
          this.pending = { type: 'mr1' };
          return true;
        }
        return true;
      }

      if (p.type === 'mi' || p.type === 'ma') {
        if (key.length === 1) {
          this.matchSelect(key, p.type === 'ma');
        }
        return true;
      }

      if (p.type === 'ms') {
        if (key.length === 1) {
          this.matchSurround(key);
        }
        return true;
      }

      if (p.type === 'md') {
        if (key.length === 1) {
          this.matchDelete(key);
        }
        return true;
      }

      if (p.type === 'mr1') {
        if (key.length === 1) {
          this.pending = { type: 'mr2', fromCh: key };
        }
        return true;
      }

      if (p.type === 'mr2') {
        if (key.length === 1) {
          this.matchReplace(p.fromCh, key);
        }
        return true;
      }

      // Space mode (Space + y/p/f/b/s///r/a)
      if (p.type === 'space') {
        if (id === 'y') {
          this.yankSelections();
          this.setStatus('Yanked to system clipboard (+)', 'success');
          return true;
        }
        if (id === 'p' || id === 'P') {
          this.pasteSelections(id === 'p' ? 'after' : 'before', 1);
          return true;
        }
        if (id === 'R') {
          this.replaceWithYanked();
          return true;
        }
        if (id === 'f') {
          this.pickerEvent = 'space-f';
          this.setStatus('File Picker (Space + f — equivalent to Cmd+P in VS Code/Zed)', 'info');
          return true;
        }
        if (id === '/') {
          this.pickerEvent = 'space-search';
          this.openPrompt('/');
          return true;
        }
        if (id === 'r') {
          // LSP Rename symbol under cursor -> select all occurrences of identifier!
          this.pickerEvent = 'space-r';
          const prim = this.selections[this.primaryIndex];
          const wordBounds = this.wordAt(prim.head);
          if (wordBounds) {
            const ident = this.text.slice(wordBounds.from, wordBounds.to + 1);
            const regex = new RegExp(`\\b${ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gm');
            const matches = [];
            let m;
            while ((m = regex.exec(this.text)) !== null) {
              matches.push({ anchor: m.index, head: m.index + m[0].length - 1 });
            }
            if (matches.length > 0) {
              this.selections = matches;
              this.primaryIndex = 0;
              this.changeSelections(false);
              this.setStatus(`Rename symbol '${ident}' (${matches.length} occurrences)`, 'info');
            }
          }
          return true;
        }
        return true;
      }

      return false;
    }

    // ==================== MOTION IMPLEMENTATIONS ====================
    moveArrow(key, extend) {
      if (key === 'ArrowLeft') this.moveHoriz(-1, extend);
      else if (key === 'ArrowRight') this.moveHoriz(1, extend);
      else if (key === 'ArrowDown') this.moveVert(1, extend);
      else if (key === 'ArrowUp') this.moveVert(-1, extend);
    }

    moveHoriz(delta, extend) {
      const max = this.maxIndex();
      this.selections = this.selections.map((s) => {
        const nextHead = clamp(s.head + delta, 0, max);
        return {
          anchor: extend ? s.anchor : nextHead,
          head: nextHead,
        };
      });
      this.normalizeSelections();
    }

    moveVert(delta, extend) {
      const lines = this.getLines();
      this.selections = this.selections.map((s) => {
        const { line, col } = this.posToLineCol(s.head, lines);
        const nextLineIdx = clamp(line + delta, 0, lines.length - 1);
        const nl = lines[nextLineIdx];
        const maxCol = nl.length > 0 ? nl.length - 1 : 0;
        const nextHead = nl.start + Math.min(col, maxCol);
        return {
          anchor: extend ? s.anchor : nextHead,
          head: nextHead,
        };
      });
      this.normalizeSelections();
    }

    moveWordNextStart(longWord, extend) {
      const max = Math.max(0, this.text.length - 2); // avoid moving past last real char onto final EOF \n unless empty
      this.selections = this.selections.map((s) => {
        let head = s.head;
        let anchor = s.anchor;
        if (head >= max) {
          return { anchor: extend ? anchor : head, head };
        }
        // Check if head is right before a category transition (or on '\n')
        const c0 = charCategory(this.text[head], longWord);
        const c1 = charCategory(this.text[head + 1], longWord);
        if (c0 === 'eol' || c1 === 'eol' || (c0 !== c1 && !(c0 !== 'ws' && c1 === 'ws'))) {
          head++;
        }
        if (!extend) anchor = head;
        if (this.text[head] === '\n') {
          // On empty/newline, advance onto next line if possible
          if (head < max && this.text[head + 1] !== undefined) {
            // Stay on newline as single step or skip leading spaces
          }
          return { anchor, head };
        }
        // Consume same non-ws category
        const cat = charCategory(this.text[head], longWord);
        if (cat !== 'ws' && cat !== 'eol') {
          while (head + 1 <= max && charCategory(this.text[head + 1], longWord) === cat) {
            head++;
          }
        }
        // Consume trailing horizontal whitespace on the same line
        while (head + 1 <= max && charCategory(this.text[head + 1], longWord) === 'ws') {
          head++;
        }
        return { anchor, head };
      });
      this.normalizeSelections();
    }

    moveWordNextEnd(longWord, extend) {
      const max = Math.max(0, this.text.length - 2);
      this.selections = this.selections.map((s) => {
        let head = s.head;
        let anchor = s.anchor;
        if (head >= max) {
          return { anchor: extend ? anchor : head, head };
        }
        const c0 = charCategory(this.text[head], longWord);
        const c1 = charCategory(this.text[head + 1], longWord);
        if (c0 === 'eol' || c0 === 'ws' || c0 !== c1) {
          head++;
        }
        if (!extend) anchor = head;
        // Skip horizontal whitespace; in Normal mode move anchor past whitespace too so `e` selects just the word
        if (charCategory(this.text[head], longWord) === 'ws') {
          while (head + 1 <= max && charCategory(this.text[head + 1], longWord) === 'ws') {
            head++;
          }
          if (head + 1 <= max && charCategory(this.text[head + 1], longWord) !== 'eol') {
            head++;
            if (!extend) anchor = head;
          }
        }
        const cat = charCategory(this.text[head], longWord);
        if (cat !== 'ws' && cat !== 'eol') {
          while (head + 1 <= max && charCategory(this.text[head + 1], longWord) === cat) {
            head++;
          }
        }
        return { anchor, head };
      });
      this.normalizeSelections();
    }

    moveWordPrevStart(longWord, extend) {
      this.selections = this.selections.map((s) => {
        let head = s.head;
        let anchor = s.anchor;
        if (head <= 0) {
          return { anchor: extend ? anchor : 0, head: 0 };
        }
        const c0 = charCategory(this.text[head], longWord);
        const cPrev = charCategory(this.text[head - 1], longWord);
        if (c0 === 'eol' || c0 === 'ws' || c0 !== cPrev) {
          head--;
        }
        if (!extend) anchor = head;
        // Skip horizontal whitespace backwards
        if (charCategory(this.text[head], longWord) === 'ws') {
          while (head > 0 && charCategory(this.text[head - 1], longWord) === 'ws') {
            head--;
          }
          if (head > 0 && charCategory(this.text[head - 1], longWord) !== 'eol') {
            head--;
            if (!extend) anchor = head;
          }
        }
        const cat = charCategory(this.text[head], longWord);
        if (cat !== 'ws' && cat !== 'eol') {
          while (head > 0 && charCategory(this.text[head - 1], longWord) === cat) {
            head--;
          }
        }
        return { anchor, head };
      });
      this.normalizeSelections();
    }

    extendLineBelow() {
      const lines = this.getLines();
      this.selections = this.selections.map((s) => {
        const { from, to } = selRange(s);
        const startLine = this.posToLineCol(from, lines).line;
        const endLine = this.posToLineCol(to, lines).line;
        const lStart = lines[startLine].start;
        const lEnd = lines[endLine].end;
        // If already covering whole line(s) including '\n', extend to next line!
        if (from === lStart && to === lEnd && endLine + 1 < lines.length) {
          return { anchor: lStart, head: lines[endLine + 1].end };
        }
        return { anchor: lStart, head: lEnd };
      });
      this.normalizeSelections();
    }

    extendToLineBounds() {
      const lines = this.getLines();
      this.selections = this.selections.map((s) => {
        const { from, to } = selRange(s);
        const startLine = this.posToLineCol(from, lines).line;
        const endLine = this.posToLineCol(to, lines).line;
        return { anchor: lines[startLine].start, head: lines[endLine].end };
      });
      this.normalizeSelections();
    }

    findChar(op, ch, extend) {
      const forward = op === 'f' || op === 't';
      const inclusive = op === 'f' || op === 'F';
      const max = this.maxIndex();
      this.selections = this.selections.map((s) => {
        let pos = s.head;
        const anchor = extend ? s.anchor : s.head;
        // If last op was till, step over adjacent target so repeated t progresses
        if (!inclusive) {
          const adj = forward ? pos + 1 : pos - 1;
          if (adj >= 0 && adj <= max && this.text[adj] === ch) {
            pos = adj;
          }
        }
        if (forward) {
          for (let i = pos + 1; i <= max; i++) {
            if (this.text[i] === ch) {
              const newHead = inclusive ? i : Math.max(anchor, i - 1);
              return { anchor, head: newHead };
            }
          }
        } else {
          for (let i = pos - 1; i >= 0; i--) {
            if (this.text[i] === ch) {
              const newHead = inclusive ? i : Math.min(anchor, i + 1);
              return { anchor, head: newHead };
            }
          }
        }
        return s;
      });
      this.normalizeSelections();
    }

    // ==================== MULTI-CURSOR & SELECTION OPS ====================
    copySelectionOnLine(dir) {
      const lines = this.getLines();
      const prim = this.selections[this.primaryIndex];
      const aLC = this.posToLineCol(prim.anchor, lines);
      const hLC = this.posToLineCol(prim.head, lines);
      const lineDiff = aLC.line - hLC.line;
      let candidateLine = hLC.line + dir;

      const minColRequired = Math.max(aLC.col, hLC.col);
      while (candidateLine >= 0 && candidateLine < lines.length) {
        const candAnchorLine = candidateLine + lineDiff;
        if (candAnchorLine < 0 || candAnchorLine >= lines.length) break;
        const hl = lines[candidateLine];
        const al = lines[candAnchorLine];
        // Helix skips lines that are too short to fit the column! (See Tutor 5.1)
        const fitsHead = hl.length > hLC.col || (hLC.col === 0 && hl.length === 0);
        const fitsAnchor = al.length > aLC.col || (aLC.col === 0 && al.length === 0);
        if (fitsHead && fitsAnchor && (minColRequired === 0 || hl.length > 0)) {
          const newHead = hl.start + Math.min(hLC.col, Math.max(0, hl.length - 1));
          const newAnchor = al.start + Math.min(aLC.col, Math.max(0, al.length - 1));
          const exists = this.selections.some(
            (s) => s.head === newHead && s.anchor === newAnchor
          );
          if (!exists) {
            this.selections.push({ anchor: newAnchor, head: newHead });
            this.primaryIndex = this.selections.length - 1;
            this.normalizeSelections();
            return;
          }
        }
        candidateLine += dir;
      }
    }

    splitSelectionOnNewlines() {
      const parts = [];
      for (const sel of this.selections) {
        const { from, to } = selRange(sel);
        const forward = sel.head >= sel.anchor;
        let segStart = from;
        for (let i = from; i <= to; i++) {
          if (this.text[i] === '\n') {
            if (i > segStart) {
              parts.push({
                anchor: forward ? segStart : i - 1,
                head: forward ? i - 1 : segStart,
              });
            }
            segStart = i + 1;
          }
        }
        if (segStart <= to) {
          parts.push({
            anchor: forward ? segStart : to,
            head: forward ? to : segStart,
          });
        }
      }
      if (parts.length > 0) {
        this.selections = parts;
        this.primaryIndex = 0;
        this.normalizeSelections();
      }
    }

    alignSelections() {
      if (this.selections.length < 2) return;
      this.saveSnapshot();
      this.normalizeSelections();
      const lines = this.getLines();
      // Group selections by column index on their line (0th sel on line, 1st sel on line, ...)
      const perLineCount = new Map();
      const selMeta = this.selections.map((sel, idx) => {
        const { from } = selRange(sel);
        const lc = this.posToLineCol(from, lines);
        const colRank = perLineCount.get(lc.line) || 0;
        perLineCount.set(lc.line, colRank + 1);
        return { idx, line: lc.line, colRank };
      });

      const maxRank = Math.max(...selMeta.map((m) => m.colRank));
      for (let rank = 0; rank <= maxRank; rank++) {
        const curLines = this.getLines();
        const targets = selMeta.filter((m) => m.colRank === rank);
        if (targets.length < 2) continue;
        const cols = targets.map((t) => {
          const sel = this.selections[t.idx];
          const { from } = selRange(sel);
          return this.posToLineCol(from, curLines).col;
        });
        const maxCol = Math.max(...cols);
        // Pad from bottom to top so earlier indices remain valid
        for (let k = targets.length - 1; k >= 0; k--) {
          const t = targets[k];
          const pad = maxCol - cols[k];
          if (pad > 0) {
            const sel = this.selections[t.idx];
            const { from } = selRange(sel);
            const spaces = ' '.repeat(pad);
            this.text = this.text.slice(0, from) + spaces + this.text.slice(from);
            // Shift all selections at or after `from`
            for (let j = 0; j < this.selections.length; j++) {
              if (this.selections[j].anchor >= from) this.selections[j].anchor += pad;
              if (this.selections[j].head >= from) this.selections[j].head += pad;
            }
          }
        }
      }
      this.normalizeSelections();
    }

    rotateSelectionContents(dir) {
      if (this.selections.length < 2) return;
      this.normalizeSelections();
      const contents = this.selections.map((s) => {
        const { from, to } = selRange(s);
        return this.text.slice(from, to + 1);
      });
      const n = contents.length;
      const rotated = contents.map((_, i) => contents[(i - dir + n) % n]);
      this.applyEdits((_, sel, idx) => {
        const ins = rotated[idx];
        const forward = sel.head >= sel.anchor;
        return {
          insert: ins,
          anchorOffset: forward ? 0 : Math.max(0, ins.length - 1),
          headOffset: forward ? Math.max(0, ins.length - 1) : 0,
        };
      });
    }

    // ==================== EDITING ACTIONS ====================
    yankSelections(regOverride = null) {
      this.normalizeSelections();
      const reg = regOverride || this.register;
      this.registers[reg] = this.selections.map((s) => {
        const { from, to } = selRange(s);
        return this.text.slice(from, to + 1);
      });
      this.register = '"';
      this.setStatus(`Yanked ${this.selections.length} selection(s)`, 'info');
    }

    deleteSelections(yank) {
      if (yank) this.yankSelections();
      this.saveSnapshot();
      this.normalizeSelections();
      let out = '';
      let cursor = 0;
      const newSels = [];
      for (const sel of this.selections) {
        const { from, to } = selRange(sel);
        out += this.text.slice(cursor, from);
        const pos = out.length;
        newSels.push({ anchor: pos, head: pos });
        cursor = to + 1;
      }
      out += this.text.slice(cursor);
      this.text = ensureTrailingNewline(out);
      const max = this.maxIndex();
      this.selections = newSels.map((s) => {
        const p = clamp(s.head, 0, max);
        return { anchor: p, head: p };
      });
      this.normalizeSelections();
    }

    changeSelections(yank) {
      if (yank) this.yankSelections();
      this.saveSnapshot();
      this.currentInsertKeys = [];
      this.normalizeSelections();
      let out = '';
      let cursor = 0;
      const newSels = [];
      for (const sel of this.selections) {
        const { from, to } = selRange(sel);
        const selected = this.text.slice(from, to + 1);
        // Notice: if a whole line ending in '\n' was selected (e.g. via `x`), keep the '\n' if user changes line?
        // In Helix, `xc` deletes the '\n' too unless `X` or `gs`/`gl` was used, so deleting [from..to] is exact!
        void selected;
        out += this.text.slice(cursor, from);
        const pos = out.length;
        newSels.push({ anchor: pos, head: pos });
        cursor = to + 1;
      }
      out += this.text.slice(cursor);
      this.text = ensureTrailingNewline(out);
      this.selections = newSels;
      this.normalizeSelections();
      this.mode = 'insert';
    }

    pasteSelections(where, count) {
      const reg = this.register;
      this.register = '"';
      const vals = this.registers[reg] || this.registers['"'] || [''];
      if (!vals.length || vals.every((v) => v === '')) return;
      this.saveSnapshot();
      this.normalizeSelections();
      const lines = this.getLines();

      let out = '';
      let cursor = 0;
      const newSels = [];
      for (let i = 0; i < this.selections.length; i++) {
        const sel = this.selections[i];
        const { from, to } = selRange(sel);
        const rawVal = vals[i < vals.length ? i : vals.length - 1].repeat(count);
        const isLinewise = rawVal.endsWith('\n');

        if (isLinewise) {
          const lineIdx = this.posToLineCol(where === 'after' ? to : from, lines).line;
          const insPos = where === 'after' ? lines[lineIdx].end + 1 : lines[lineIdx].start;
          if (insPos >= cursor) {
            out += this.text.slice(cursor, insPos);
            const startOff = out.length;
            out += rawVal;
            newSels.push({ anchor: startOff, head: Math.max(startOff, out.length - 1) });
            cursor = insPos;
          }
        } else {
          const insPos =
            where === 'after' ? (this.text[to] === '\n' ? to : to + 1) : from;
          out += this.text.slice(cursor, insPos);
          const startOff = out.length;
          out += rawVal;
          newSels.push({ anchor: startOff, head: Math.max(startOff, out.length - 1) });
          cursor = insPos;
        }
      }
      out += this.text.slice(cursor);
      this.text = ensureTrailingNewline(out);
      if (newSels.length > 0) this.selections = newSels;
      this.normalizeSelections();
    }

    replaceWithYanked() {
      const reg = this.register;
      this.register = '"';
      const vals = this.registers[reg] || this.registers['"'] || [''];
      this.applyEdits((_, sel, idx) => {
        const ins = vals[idx < vals.length ? idx : vals.length - 1];
        const forward = sel.head >= sel.anchor;
        return {
          insert: ins,
          anchorOffset: forward ? 0 : Math.max(0, ins.length - 1),
          headOffset: forward ? Math.max(0, ins.length - 1) : 0,
        };
      });
    }

    joinLines() {
      this.saveSnapshot();
      const lines = this.getLines();
      // Collect line ranges to join
      const ranges = [];
      for (const sel of this.selections) {
        const { from, to } = selRange(sel);
        const sLine = this.posToLineCol(from, lines).line;
        let eLine = this.posToLineCol(to, lines).line;
        if (sLine === eLine && eLine + 1 < lines.length) eLine++;
        ranges.push([sLine, eLine]);
      }
      // Process from bottom to top
      ranges.sort((a, b) => b[0] - a[0]);
      for (const [sLine, eLine] of ranges) {
        if (sLine >= eLine) continue;
        const curLines = this.getLines();
        const joined = [];
        for (let l = sLine; l <= Math.min(eLine, curLines.length - 1); l++) {
          const t = curLines[l].text;
          joined.push(l === sLine ? t.replace(/[ \t]+$/, '') : t.trim());
        }
        const startPos = curLines[sLine].start;
        const endPos = curLines[Math.min(eLine, curLines.length - 1)].end;
        const replacement = joined.filter((x, idx) => idx === 0 || x.length > 0).join(' ');
        this.text = this.text.slice(0, startPos) + replacement + this.text.slice(endPos);
      }
      this.text = ensureTrailingNewline(this.text);
      this.normalizeSelections();
    }

    indentLines(steps) {
      this.saveSnapshot();
      const lines = this.getLines();
      const targetLines = new Set();
      for (const sel of this.selections) {
        const { from, to } = selRange(sel);
        const sLine = this.posToLineCol(from, lines).line;
        let eLine = this.posToLineCol(to, lines).line;
        // If `to` is on '\n' of a line, eLine is that line (good!)
        for (let l = sLine; l <= eLine; l++) targetLines.add(l);
      }
      const sorted = Array.from(targetLines).sort((a, b) => b - a);
      const unit = this.indentUnit;
      const count = Math.abs(steps);
      for (const lIdx of sorted) {
        const curLines = this.getLines();
        const l = curLines[lIdx];
        if (!l) continue;
        if (steps > 0) {
          if (l.length === 0) continue;
          const add = unit.repeat(count);
          this.text = this.text.slice(0, l.start) + add + this.text.slice(l.start);
          for (const s of this.selections) {
            if (s.anchor >= l.start) s.anchor += add.length;
            if (s.head >= l.start) s.head += add.length;
          }
        } else {
          let removeCount = 0;
          const maxRemove = unit.length * count;
          while (
            removeCount < maxRemove &&
            l.start + removeCount < l.end &&
            this.text[l.start + removeCount] === ' '
          ) {
            removeCount++;
          }
          if (removeCount > 0) {
            this.text = this.text.slice(0, l.start) + this.text.slice(l.start + removeCount);
            for (const s of this.selections) {
              if (s.anchor > l.start) s.anchor = Math.max(l.start, s.anchor - removeCount);
              if (s.head > l.start) s.head = Math.max(l.start, s.head - removeCount);
            }
          }
        }
      }
      this.normalizeSelections();
    }

    transformCase(op) {
      this.applyEdits((selectedText, sel) => {
        let out = '';
        if (op === '`') out = selectedText.toLowerCase();
        else if (op === 'Alt-`') out = selectedText.toUpperCase();
        else {
          for (const ch of selectedText) {
            out += ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase();
          }
        }
        const forward = sel.head >= sel.anchor;
        return {
          insert: out,
          anchorOffset: forward ? 0 : Math.max(0, out.length - 1),
          headOffset: forward ? Math.max(0, out.length - 1) : 0,
        };
      });
    }

    incrementNumbers(delta) {
      this.saveSnapshot();
      const lines = this.getLines();
      // Find number intersecting or after cursor on the same line for each selection
      const targets = [];
      for (let i = 0; i < this.selections.length; i++) {
        const sel = this.selections[i];
        const { from, to } = selRange(sel);
        const { line } = this.posToLineCol(from, lines);
        const l = lines[line];
        const re = /-?\d+/g;
        let m;
        let found = null;
        while ((m = re.exec(l.text)) !== null) {
          const nStart = l.start + m.index;
          const nEnd = nStart + m[0].length - 1;
          if (nEnd >= from && (nStart <= to || found === null)) {
            found = { selIdx: i, from: nStart, to: nEnd, val: parseInt(m[0], 10) };
            if (nStart <= to) break;
          }
        }
        if (found) targets.push(found);
      }
      // Deduplicate and apply bottom-to-top
      targets.sort((a, b) => b.from - a.from);
      let prevFrom = Infinity;
      for (const t of targets) {
        if (t.from === prevFrom) continue;
        prevFrom = t.from;
        const nextStr = String(t.val + delta);
        const oldLen = t.to - t.from + 1;
        const diff = nextStr.length - oldLen;
        this.text = this.text.slice(0, t.from) + nextStr + this.text.slice(t.to + 1);
        for (const s of this.selections) {
          if (s.anchor > t.to) s.anchor += diff;
          if (s.head > t.to) s.head += diff;
        }
        this.selections[t.selIdx] = {
          anchor: t.from,
          head: t.from + nextStr.length - 1,
        };
      }
      this.normalizeSelections();
    }

    toggleComments() {
      this.saveSnapshot();
      const lines = this.getLines();
      const targetLines = new Set();
      for (const sel of this.selections) {
        const { from, to } = selRange(sel);
        const sLine = this.posToLineCol(from, lines).line;
        let eLine = this.posToLineCol(to, lines).line;
        if (eLine > sLine && from < to && to === lines[eLine - 1].end) {
          eLine = eLine - 1;
        }
        for (let l = sLine; l <= eLine; l++) targetLines.add(l);
      }
      const sortedAsc = Array.from(targetLines).sort((a, b) => a - b);
      const nonEmpty = sortedAsc.filter((idx) => lines[idx].text.trim().length > 0);
      if (nonEmpty.length === 0) return;

      const prefix = this.commentPrefix;
      const prefixRe = new RegExp(
        `^([ \\t]*)${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ?`
      );
      const allCommented = nonEmpty.every((idx) => prefixRe.test(lines[idx].text));

      // Compute min indent among target non-empty lines for clean block commenting
      const minIndent = Math.min(
        ...nonEmpty.map((idx) => (lines[idx].text.match(/^[ \t]*/)[0] || '').length)
      );

      for (let k = nonEmpty.length - 1; k >= 0; k--) {
        const idx = nonEmpty[k];
        const curLines = this.getLines();
        const l = curLines[idx];
        if (allCommented) {
          const m = l.text.match(prefixRe);
          if (m) {
            const remLen = m[0].length - m[1].length;
            const pos = l.start + m[1].length;
            this.text = this.text.slice(0, pos) + this.text.slice(pos + remLen);
            for (const s of this.selections) {
              if (s.anchor > pos) s.anchor = Math.max(pos, s.anchor - remLen);
              if (s.head > pos) s.head = Math.max(pos, s.head - remLen);
            }
          }
        } else {
          const ins = prefix + ' ';
          const pos = l.start + minIndent;
          this.text = this.text.slice(0, pos) + ins + this.text.slice(pos);
          for (const s of this.selections) {
            if (s.anchor >= pos) s.anchor += ins.length;
            if (s.head >= pos) s.head += ins.length;
          }
        }
      }
      this.normalizeSelections();
    }

    sortSelectedLines() {
      this.saveSnapshot();
      const lines = this.getLines();
      const prim = this.selections[this.primaryIndex];
      const { from, to } = selRange(prim);
      const sLine = this.posToLineCol(from, lines).line;
      const eLine = this.posToLineCol(to, lines).line;
      const slice = lines.slice(sLine, eLine + 1).map((l) => l.text);
      slice.sort();
      const startPos = lines[sLine].start;
      const endPos = lines[eLine].end;
      this.text = this.text.slice(0, startPos) + slice.join('\n') + this.text.slice(endPos);
      this.normalizeSelections();
    }

    // ==================== MATCH MODE (mm, mi, ma, ms, md, mr) ====================
    findEnclosingPair(pos, ch) {
      const pair = PAIRS[ch] || [ch, ch];
      const [openCh, closeCh] = pair;

      if (openCh === closeCh) {
        // Symmetric quote delimiter: search on current line first, then whole text
        const lines = this.getLines();
        const { line } = this.posToLineCol(pos, lines);
        const l = lines[line];
        const quotes = [];
        for (let i = l.start; i < l.end; i++) {
          if (this.text[i] === openCh && (i === 0 || this.text[i - 1] !== '\\')) {
            quotes.push(i);
          }
        }
        for (let k = 0; k + 1 < quotes.length; k += 2) {
          if (pos >= quotes[k] && pos <= quotes[k + 1]) {
            return { open: quotes[k], close: quotes[k + 1] };
          }
        }
        // Fallback: nearest left & right quote on line
        let left = -1;
        let right = -1;
        for (const q of quotes) {
          if (q <= pos) left = q;
          else if (right === -1) right = q;
        }
        if (left !== -1 && right !== -1 && left < right) {
          return { open: left, close: right };
        }
        // Next quote pair forward on same line (handy convenience!)
        if (quotes.length >= 2 && pos < quotes[0]) {
          return { open: quotes[0], close: quotes[1] };
        }
        return null;
      }

      // Asymmetric bracket pair: scan outward respecting nesting
      // For '<>', restrict to current line so comparison operators across lines don't false-pair
      const linesForAngle = openCh === '<' ? this.getLines() : null;
      const angleLine = linesForAngle ? linesForAngle[this.posToLineCol(pos, linesForAngle).line] : null;
      const minScan = angleLine ? angleLine.start : 0;
      const maxScan = angleLine ? angleLine.end : this.text.length - 1;

      let openPos = -1;
      if (this.text[pos] === openCh) {
        openPos = pos;
      } else {
        let depth = 0;
        for (let i = pos; i >= minScan; i--) {
          if (i < pos && this.text[i] === closeCh) depth++;
          else if (this.text[i] === openCh) {
            if (depth === 0) {
              openPos = i;
              break;
            }
            depth--;
          }
        }
      }
      if (openPos === -1) return null;

      let depth = 0;
      for (let i = openPos + 1; i <= maxScan; i++) {
        if (this.text[i] === openCh) depth++;
        else if (this.text[i] === closeCh) {
          if (depth === 0) {
            if (pos <= i) return { open: openPos, close: i };
            return null;
          }
          depth--;
        }
      }
      return null;
    }

    findNearestEnclosingPair(pos) {
      const candidates = ['(', '[', '{', '<', '"', "'", '`'];
      let best = null;
      for (const c of candidates) {
        const found = this.findEnclosingPair(pos, c);
        if (!found) continue;
        // Must actually enclose pos (for symmetric quotes fallback forward-pair, require open <= pos <= close)
        if (pos < found.open || pos > found.close) continue;
        if (!best || found.close - found.open < best.close - best.open) {
          best = found;
        }
      }
      return best;
    }

    matchJump(extend) {
      this.selections = this.selections.map((s) => {
        const ch = this.text[s.head];
        const pair = PAIRS[ch];
        if (!pair || pair[0] === pair[1]) {
          // Search nearest bracket on line if not currently on one
          return s;
        }
        const [openCh, closeCh] = pair;
        if (ch === openCh) {
          let depth = 0;
          for (let i = s.head + 1; i < this.text.length; i++) {
            if (this.text[i] === openCh) depth++;
            else if (this.text[i] === closeCh) {
              if (depth === 0) return { anchor: extend ? s.anchor : i, head: i };
              depth--;
            }
          }
        } else {
          let depth = 0;
          for (let i = s.head - 1; i >= 0; i--) {
            if (this.text[i] === closeCh) depth++;
            else if (this.text[i] === openCh) {
              if (depth === 0) return { anchor: extend ? s.anchor : i, head: i };
              depth--;
            }
          }
        }
        return s;
      });
      this.normalizeSelections();
    }

    matchSelect(ch, around) {
      if (ch === 'w' || ch === 'W') {
        const longWord = ch === 'W';
        let matched = false;
        this.selections = this.selections.map((s) => {
          const cat = charCategory(this.text[s.head], longWord);
          if (cat === 'ws' || cat === 'eol') return s;
          matched = true;
          let from = s.head;
          let to = s.head;
          while (from > 0 && charCategory(this.text[from - 1], longWord) === cat) from--;
          while (
            to + 1 < this.text.length &&
            charCategory(this.text[to + 1], longWord) === cat
          ) {
            to++;
          }
          if (around) {
            if (to + 1 < this.text.length && charCategory(this.text[to + 1], false) === 'ws') {
              while (
                to + 1 < this.text.length &&
                charCategory(this.text[to + 1], false) === 'ws'
              ) {
                to++;
              }
            } else {
              while (from > 0 && charCategory(this.text[from - 1], false) === 'ws') {
                from--;
              }
            }
          }
          return { anchor: from, head: to };
        });
        if (!matched) this.setStatus('Cursor is not on a word', 'error');
        this.normalizeSelections();
        return;
      }

      if (ch === 'p') {
        const lines = this.getLines();
        this.selections = this.selections.map((s) => {
          const { line } = this.posToLineCol(s.head, lines);
          if (lines[line].text.trim().length === 0) return s;
          let startL = line;
          let endL = line;
          while (startL > 0 && lines[startL - 1].text.trim().length > 0) startL--;
          while (endL + 1 < lines.length && lines[endL + 1].text.trim().length > 0) endL++;
          if (around) {
            while (endL + 1 < lines.length && lines[endL + 1].text.trim().length === 0) endL++;
          }
          return { anchor: lines[startL].start, head: lines[endL].end };
        });
        this.normalizeSelections();
        return;
      }

      let matched = false;
      this.selections = this.selections.map((s) => {
        const found =
          ch === 'm'
            ? this.findNearestEnclosingPair(s.head)
            : this.findEnclosingPair(s.head, ch);
        if (!found) return s;
        matched = true;
        if (around) return { anchor: found.open, head: found.close };
        if (found.close - found.open <= 1) {
          return { anchor: found.close, head: found.close };
        }
        return { anchor: found.open + 1, head: found.close - 1 };
      });
      if (!matched) this.setStatus(`No surrounding '${ch}' pair found`, 'error');
      this.normalizeSelections();
    }

    trimSelections() {
      this.selections = this.selections.map((s) => {
        let { from, to } = selRange(s);
        const forward = s.head >= s.anchor;
        while (from < to && /\s/.test(this.text[from])) from++;
        while (to > from && /\s/.test(this.text[to])) to--;
        return { anchor: forward ? from : to, head: forward ? to : from };
      });
      this.normalizeSelections();
    }

    expandSelections() {
      this.expansionStack.push(cloneSelections(this.selections));
      if (this.expansionStack.length > 50) this.expansionStack.shift();
      const lines = this.getLines();
      const maxBuf = Math.max(0, this.text.length - 1);

      this.selections = this.selections.map((s) => {
        const { from, to } = selRange(s);
        const candidates = [];

        // 1. Word & WORD bounds at head
        for (const lw of [false, true]) {
          const cat = charCategory(this.text[from], lw);
          if (cat !== 'ws' && cat !== 'eol') {
            let wf = from;
            let wt = from;
            while (wf > 0 && charCategory(this.text[wf - 1], lw) === cat) wf--;
            while (wt + 1 < this.text.length && charCategory(this.text[wt + 1], lw) === cat) wt++;
            candidates.push([wf, wt]);
          }
        }

        // 2. All enclosing quote & bracket pairs (inside & around, including nested outer ones!)
        for (const delim of ['"', "'", '`', '(', '[', '{', '<']) {
          let probe = from;
          for (let depthStep = 0; depthStep < 6; depthStep++) {
            const p = this.findEnclosingPair(probe, delim);
            if (!p || p.open > from || p.close < to) break;
            if (p.close - p.open > 1) {
              candidates.push([p.open + 1, p.close - 1]);
            }
            candidates.push([p.open, p.close]);
            if (p.open === 0) break;
            probe = p.open - 1;
          }
        }

        // 3. Current line (trimmed & full) and whole buffer
        const sLine = this.posToLineCol(from, lines).line;
        const eLine = this.posToLineCol(to, lines).line;
        if (sLine === eLine) {
          const l = lines[sLine];
          let ls = l.start;
          while (ls < l.end && (this.text[ls] === ' ' || this.text[ls] === '\t')) ls++;
          if (l.end > ls) candidates.push([ls, l.end - 1]);
          candidates.push([l.start, l.end]);
        }
        candidates.push([0, maxBuf]);

        let best = null;
        for (const [cf, ct] of candidates) {
          if (cf <= from && ct >= to && (cf < from || ct > to)) {
            if (!best || ct - cf < best[1] - best[0]) {
              best = [cf, ct];
            }
          }
        }
        return best ? { anchor: best[0], head: best[1] } : s;
      });
      this.normalizeSelections();
    }

    shrinkSelections() {
      if (this.expansionStack.length > 0) {
        this.selections = this.expansionStack.pop();
        this.normalizeSelections();
      }
    }

    getActiveSearchMatches() {
      let pat = null;
      if (
        this.mode === 'prompt' &&
        this.prompt &&
        (this.prompt.kind === '/' || this.prompt.kind === '?') &&
        this.prompt.value
      ) {
        pat = this.prompt.value;
      } else if (
        this.searchHighlightActive &&
        this.registers['/'] &&
        this.registers['/'][0]
      ) {
        pat = this.registers['/'][0];
      }
      if (!pat) return [];
      let regex;
      try {
        regex = new RegExp(pat, 'gm');
      } catch (_) {
        return [];
      }
      const ranges = [];
      const searchable = this.text.slice(0, Math.max(0, this.text.length - 1));
      let m;
      while ((m = regex.exec(searchable)) !== null) {
        if (m[0].length === 0) {
          regex.lastIndex++;
          continue;
        }
        ranges.push([m.index, m.index + m[0].length - 1]);
        if (ranges.length > 500) break;
      }
      return ranges;
    }

    matchSurround(ch) {
      const [openCh, closeCh] = PAIRS[ch] || [ch, ch];
      this.applyEdits((selectedText, sel) => {
        const ins = openCh + selectedText + closeCh;
        const forward = sel.head >= sel.anchor;
        return {
          insert: ins,
          anchorOffset: forward ? 0 : ins.length - 1,
          headOffset: forward ? ins.length - 1 : 0,
        };
      });
    }

    matchDelete(ch) {
      const pairs = [];
      for (let i = 0; i < this.selections.length; i++) {
        const found =
          ch === 'm'
            ? this.findNearestEnclosingPair(this.selections[i].head)
            : this.findEnclosingPair(this.selections[i].head, ch);
        if (found) pairs.push(found);
      }
      if (pairs.length === 0) {
        this.setStatus(`No surrounding '${ch}' pair found`, 'error');
        return;
      }
      this.saveSnapshot();
      // Collect unique indices to delete in descending order
      const delIndices = Array.from(
        new Set(pairs.flatMap((p) => [p.open, p.close]))
      ).sort((a, b) => b - a);
      for (const idx of delIndices) {
        this.text = this.text.slice(0, idx) + this.text.slice(idx + 1);
        for (const s of this.selections) {
          if (s.anchor > idx) s.anchor--;
          if (s.head > idx) s.head--;
        }
      }
      this.normalizeSelections();
    }

    matchReplace(fromCh, toCh) {
      const [openTo, closeTo] = PAIRS[toCh] || [toCh, toCh];
      const pairs = [];
      for (let i = 0; i < this.selections.length; i++) {
        const found =
          fromCh === 'm'
            ? this.findNearestEnclosingPair(this.selections[i].head)
            : this.findEnclosingPair(this.selections[i].head, fromCh);
        if (found) pairs.push(found);
      }
      if (pairs.length === 0) {
        this.setStatus(`No surrounding '${fromCh}' pair found`, 'error');
        return;
      }
      this.saveSnapshot();
      const seen = new Set();
      for (const p of pairs) {
        const key = `${p.open}:${p.close}`;
        if (seen.has(key)) continue;
        seen.add(key);
        this.text =
          this.text.slice(0, p.open) +
          openTo +
          this.text.slice(p.open + 1, p.close) +
          closeTo +
          this.text.slice(p.close + 1);
      }
      this.normalizeSelections();
    }

    wordAt(pos) {
      if (!/[A-Za-z0-9_]/.test(this.text[pos] || '')) return null;
      let from = pos;
      let to = pos;
      while (from > 0 && /[A-Za-z0-9_]/.test(this.text[from - 1])) from--;
      while (to + 1 < this.text.length && /[A-Za-z0-9_]/.test(this.text[to + 1])) to++;
      return { from, to };
    }

    jumpToSymbolDefinition() {
      const prim = this.selections[this.primaryIndex];
      const wb = this.wordAt(prim.head);
      if (!wb) return;
      const ident = this.text.slice(wb.from, wb.to + 1);
      const defs = [
        new RegExp(`\\b(?:function|const|let|var|class|interface|type|fn|def|struct)\\s+(${ident})\\b`),
        new RegExp(`\\b(${ident})\\s*[:=]`),
      ];
      for (const re of defs) {
        const m = re.exec(this.text);
        if (m) {
          const idx = m.index + m[0].indexOf(ident);
          this.selections = [{ anchor: idx, head: idx + ident.length - 1 }];
          this.primaryIndex = 0;
          this.setStatus(`Jumped to definition of '${ident}'`, 'info');
          return;
        }
      }
    }
  }

  // Which-Key Popup Metadata (matches authentic Helix popups!)
  const POPUP_MENUS = {
    g: {
      title: 'Goto',
      items: [
        ['g', 'Goto top of file (or line n)'],
        ['e', 'Goto last line'],
        ['h', 'Goto line start'],
        ['l', 'Goto line end'],
        ['s', 'Goto first non-whitespace'],
        ['d', 'Goto definition (LSP)'],
        ['r', 'Goto references (LSP)'],
      ],
    },
    m: {
      title: 'Match',
      items: [
        ['m', 'Goto matching bracket'],
        ['i', 'Select inside <pair> (e.g. mi( mi")'],
        ['a', 'Select around <pair> (e.g. ma( ma")'],
        ['s', 'Surround selection with <char>'],
        ['d', 'Delete surrounding <pair>'],
        ['r', 'Replace surrounding <from><to>'],
      ],
    },
    mi: {
      title: 'Select inside object',
      items: [
        ['m', 'Nearest enclosing pair (auto!)'],
        ['" \' `', 'Inside quotes'],
        ['( ) [ ] { } < >', 'Inside brackets/parens/braces'],
        ['w / W / p', 'Inside word / WORD / paragraph'],
      ],
    },
    ma: {
      title: 'Select around object',
      items: [
        ['m', 'Nearest enclosing pair (auto!)'],
        ['" \' `', 'Around quotes (includes quotes)'],
        ['( ) [ ] { } < >', 'Around brackets/parens/braces'],
        ['w / W / p', 'Around word / WORD / paragraph'],
      ],
    },
    ms: { title: 'Surround with', items: [['( ) [ ] { } " \' `', 'Type delimiter char']] },
    md: { title: 'Delete surround', items: [['( ) [ ] { } " \' `', 'Type delimiter char']] },
    mr1: { title: 'Replace surround (1/2)', items: [['<from>', 'Delimiter to replace']] },
    mr2: { title: 'Replace surround (2/2)', items: [['<to>', 'New delimiter']] },
    space: {
      title: 'Space',
      items: [
        ['f', 'Open file picker (Cmd+P)'],
        ['/', 'Global search in workspace'],
        ['r', 'Rename symbol (LSP F2)'],
        ['y', 'Yank to system clipboard'],
        ['p', 'Paste from system clipboard'],
        ['R', 'Replace with system clipboard'],
      ],
    },
    reg: {
      title: 'Register',
      items: [
        ['a-z', 'Named register'],
        ['"', 'Default yank register'],
        ['/', 'Search pattern register'],
        ['@', 'Default macro register'],
      ],
    },
    f: { title: 'Find next char', items: [['<char>', 'Select up to & including char']] },
    t: { title: 'Till next char', items: [['<char>', 'Select up to (before) char']] },
    F: { title: 'Find prev char', items: [['<char>', 'Select back to & including char']] },
    T: { title: 'Till prev char', items: [['<char>', 'Select back to (after) char']] },
    r: { title: 'Replace char', items: [['<char>', 'Replace selected chars with <char>']] },
  };

  return {
    HelixState,
    POPUP_MENUS,
    ensureTrailingNewline,
    selRange,
  };
});
