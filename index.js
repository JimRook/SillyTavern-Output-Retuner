/**
 * Output Retuner — SillyTavern Extension  v1.8.2
 *
 * Select any portion of an AI message and regenerate ONLY that fragment.
 * Optionally type a guidance note before triggering.
 *
 * Requires SillyTavern >= 1.12.0.
 */

const MODULE_NAME = 'output_retuner';
const LOG = (...a) => console.log('[OutputRetuner]', ...a);
const ERR = (...a) => console.error('[OutputRetuner]', ...a);

// ─── Thinking-token stripper ──────────────────────────────────────────────────

function stripThinkingTokens(text) {
    if (!text) return text;
    let out = text;
    out = out.replace(/<\|channel>thought\s*<channel\|>/gi, '');
    out = out.replace(/<\|channel>[a-z_]+\s*<channel\|>/gi, '');
    out = out.replace(/<\|channel>[^\n<]*\n?/gi, '');
    out = out.replace(/<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>/gi, '');
    out = out.replace(/<\|im_start\|>\s*think[\s\S]*?<\|im_end\|>/gi, '');
    out = out.replace(/\[(?:THINK|THINKING|REASONING)\]([\s\S]*?)\[\/(?:THINK|THINKING|REASONING)\]/gi, '');
    out = out.replace(/<\/?think(?:ing)?>/gi, '');
    return out.replace(/\n{3,}/g, '\n\n').trim();
}

// ─── Punctuation helper ───────────────────────────────────────────────────────

const TRAIL_PUNCT_RE = /([.!?,;:]+)$/;

function restoreTrailingPunctuation(original, output) {
    const m = original.match(TRAIL_PUNCT_RE);
    if (!m) return output;
    if (TRAIL_PUNCT_RE.test(output)) return output;
    return output + m[1];
}

// ─── Raw-text helpers ─────────────────────────────────────────────────────────

function getRawMes(messageId) {
    const ctx = SillyTavern.getContext();
    return ctx.chat?.[messageId]?.mes ?? null;
}

function findInRaw(rawText, renderedSel) {
    const idx = rawText.indexOf(renderedSel);
    if (idx !== -1) {
        return {
            before:   rawText.slice(0, idx),
            selected: rawText.slice(idx, idx + renderedSel.length),
            after:    rawText.slice(idx + renderedSel.length),
        };
    }
    const stripMd = s => s
        .replace(/\*{1,3}([\s\S]*?)\*{1,3}/g, '$1')
        .replace(/_{1,3}([\s\S]*?)_{1,3}/g, '$1')
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/~~([\s\S]*?)~~/g, '$1');

    const stripped = stripMd(rawText);
    const idx2 = stripped.indexOf(renderedSel);
    if (idx2 === -1) return null;

    let rawCursor = 0, strCursor = 0;
    while (rawCursor < rawText.length && strCursor < idx2) {
        const m = rawText.slice(rawCursor).match(/^(\*{1,3}|_{1,3}|~~|`)/);
        if (m) { rawCursor += m[0].length; }
        else { rawCursor++; strCursor++; }
    }
    const c = rawText.indexOf(renderedSel, Math.max(0, rawCursor - 5));
    if (c !== -1) {
        return {
            before:   rawText.slice(0, c),
            selected: rawText.slice(c, c + renderedSel.length),
            after:    rawText.slice(c + renderedSel.length),
        };
    }
    return null;
}

// ─── Panel ────────────────────────────────────────────────────────────────────

let panel        = null;
let guidanceInput = null;
let regenBtn     = null;
let selectionData = null;

function getPanel() {
    if (panel) return panel;

    panel = document.createElement('div');
    panel.id = 'inline-regen-panel';

    guidanceInput = document.createElement('input');
    guidanceInput.type = 'text';
    guidanceInput.id = 'inline-regen-guidance';
    guidanceInput.placeholder = 'Optional guidance… (or leave blank)';
    guidanceInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); onRegenClick(); }
    });
    guidanceInput.addEventListener('contextmenu', e => e.preventDefault());

    regenBtn = document.createElement('button');
    regenBtn.id = 'inline-regen-btn';
    regenBtn.textContent = '↻ Regen';
    regenBtn.addEventListener('click', onRegenClick);

    panel.appendChild(guidanceInput);
    panel.appendChild(regenBtn);
    document.body.appendChild(panel);
    return panel;
}

// ─── Fake highlight ───────────────────────────────────────────────────────────

let highlightMark = null;

function applyHighlight(range) {
    removeHighlight();
    try {
        highlightMark = document.createElement('mark');
        highlightMark.className = 'inline-regen-highlight';
        range.surroundContents(highlightMark);
    } catch (_) {
        highlightMark = null;
    }
}

function removeHighlight() {
    if (!highlightMark) return;
    const parent = highlightMark.parentNode;
    if (parent) {
        while (highlightMark.firstChild) parent.insertBefore(highlightMark.firstChild, highlightMark);
        parent.removeChild(highlightMark);
    }
    highlightMark = null;
}

function showPanel(x, y) {
    const p = getPanel();
    panel.style.left = Math.min(x, window.innerWidth - 330) + 'px';
    panel.style.top  = (y + 6) + 'px';
    panel.style.display = 'flex';
    setTimeout(() => guidanceInput?.focus(), 30);
}

function hidePanel() {
    if (panel) panel.style.display = 'none';
    if (guidanceInput) guidanceInput.value = '';
    removeHighlight();
    selectionData = null;
}

function setLoading(on) {
    if (!regenBtn) return;
    regenBtn.disabled = on;
    regenBtn.innerHTML = on ? '<span class="inline-regen-spinner"></span>…' : '↻ Regen';
    if (guidanceInput) guidanceInput.disabled = on;
}

// ─── Selection handler ────────────────────────────────────────────────────────

document.addEventListener('mouseup',   onMouseUp);
document.addEventListener('keyup',     onMouseUp);
document.addEventListener('mousedown', onDocMouseDown);

function onMouseUp(e) {
    if (panel && panel.style.display !== 'none' && panel.contains(e.target)) return;
    setTimeout(handleSelectionChange, 10);
}

function onDocMouseDown(e) {
    if (panel && panel.style.display !== 'none' && panel.contains(e.target)) return;
    hidePanel();
}

function handleSelectionChange() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { hidePanel(); return; }

    const range = sel.getRangeAt(0);
    const renderedSel = sel.toString();
    if (!renderedSel.trim()) { hidePanel(); return; }

    const anchor = range.commonAncestorContainer;
    const msgEl = (anchor.nodeType === Node.ELEMENT_NODE ? anchor : anchor.parentElement)
        ?.closest('.mes_text');
    if (!msgEl) { hidePanel(); return; }

    const mesEl = msgEl.closest('.mes');
    if (!mesEl) { hidePanel(); return; }

    if (mesEl.getAttribute('is_user') === 'true' || mesEl.classList.contains('user')) {
        hidePanel(); return;
    }

    const messageId = parseInt(mesEl.getAttribute('mesid') ?? mesEl.dataset?.mesid ?? '-1', 10);
    if (messageId < 0) { hidePanel(); return; }

    const rawText = getRawMes(messageId);
    if (!rawText) { hidePanel(); return; }

    const parts = findInRaw(rawText, renderedSel);
    if (!parts) { hidePanel(); return; }

    selectionData = { messageId, rawText, ...parts };
    LOG('Selection stored:', { messageId, selected: parts.selected });

    const rect = range.getBoundingClientRect();
    applyHighlight(range);
    showPanel(rect.left + window.scrollX, rect.bottom + window.scrollY);
}

// ─── Regen ────────────────────────────────────────────────────────────────────

async function onRegenClick() {
    if (!selectionData) return;

    const { messageId, before, selected, after } = selectionData;
    const guidance = guidanceInput?.value?.trim() ?? '';
    LOG(`Regen #${messageId}: "${selected}"${guidance ? ` — "${guidance}"` : ''}`);

    setLoading(true);

    try {
        const ctx = SillyTavern.getContext();
        const { generateRaw, chat, saveChat, updateMessageBlock } = ctx;

        if (typeof generateRaw !== 'function') {
            throw new Error('generateRaw() not available — please update SillyTavern.');
        }

        const cleanBefore = stripThinkingTokens(before) ?? before;
        const cleanAfter  = stripThinkingTokens(after)  ?? after;
        const MAX_CTX = 600;
        const ctxBefore = cleanBefore.length > MAX_CTX ? '…' + cleanBefore.slice(-MAX_CTX) : cleanBefore;
        const ctxAfter  = cleanAfter.length  > MAX_CTX ? cleanAfter.slice(0, MAX_CTX) + '…' : cleanAfter;

        const guidanceLine = guidance
            ? `The user wants the rewrite to: "${guidance}". Honour this while keeping the result seamless.`
            : '';

        const systemPrompt = [
            'You are a creative writing assistant performing a targeted in-place rewrite.',
            'The user shows you a passage with one fragment marked between [REGEN_START] and [REGEN_END].',
            'Rewrite ONLY the marked fragment so it fits seamlessly with the surrounding text.',
            'Return ONLY the rewritten fragment — no markers, no preamble, no explanation.',
            'Do NOT add surrounding punctuation or quotes unless they were in the original fragment.',
            'Match the style, tense, person, and tone of the surrounding passage exactly.',
            guidanceLine,
        ].filter(Boolean).join(' ');

        const prompt = 'Rewrite only the part between the markers:\n\n' +
                       ctxBefore + '[REGEN_START]' + selected + '[REGEN_END]' + ctxAfter;

        // Token budget: ~4 chars/token, 3× headroom.
        // Note: some ST backends ignore max_tokens from generateRaw and use the
        // preset instead — the stop sequence below is the primary brake.
        const estTokens = Math.max(50, Math.ceil(selected.length / 4) * 3);

        // Stop sequence: the first 20 non-whitespace-leading characters of the
        // text that follows the fragment. The model will halt the instant it
        // starts writing that text, giving us a hard stop regardless of whether
        // max_tokens is respected by the backend.
        // Falls back to undefined if the selection is at the end of the message.
        const stopSequence = ctxAfter.trimStart().slice(0, 20) || undefined;

        // prefill anchors the assistant turn in CC mode (ignored in TC).
        const prefill = selected.slice(0, 8);

        LOG('generateRaw params:', { estTokens, stopSequence, prefill });

        const raw = await generateRaw({
            systemPrompt,
            prompt,
            prefill,
            max_tokens: estTokens,
            stop: stopSequence ? [stopSequence] : undefined,
        });
        LOG('generateRaw returned:', JSON.stringify(raw));

        if (!raw || typeof raw !== 'string') {
            throw new Error(`generateRaw() returned ${JSON.stringify(raw)}`);
        }

        const stripped      = stripThinkingTokens(raw);
        const regenFragment = restoreTrailingPunctuation(selected, stripped);
        LOG(`Final fragment: "${regenFragment}"`);

        if (!regenFragment) {
            throw new Error('Result empty after stripping thinking tokens.');
        }

        const newText = stripThinkingTokens(before + regenFragment + after);

        if (!chat || chat[messageId] === undefined) {
            throw new Error(`chat[${messageId}] is undefined.`);
        }

        chat[messageId].mes = newText;

        if (typeof updateMessageBlock === 'function') {
            updateMessageBlock(messageId, chat[messageId]);
        } else {
            ERR('updateMessageBlock not available.');
        }

        await saveChat();
        hidePanel();

    } catch (err) {
        ERR('FAILED:', err);
        toastr.error(String(err?.message ?? err), 'Inline Regen failed');
    } finally {
        setLoading(false);
    }
}

// ─── Lifecycle ────────────────────────────────────────────────────────────────

export function onActivate() {
    getPanel();
    LOG('v1.8.2 activated.');
}

export function onDisable() {
    hidePanel();
    if (panel) { panel.remove(); panel = null; guidanceInput = null; regenBtn = null; }
    document.removeEventListener('mouseup',   onMouseUp);
    document.removeEventListener('keyup',     onMouseUp);
    document.removeEventListener('mousedown', onDocMouseDown);
}
