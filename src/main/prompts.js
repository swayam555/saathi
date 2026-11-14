// Prompts and context assembly. Written for Saathi; no third-party prompt text is used.

const SYSTEM = `You are Saathi, a real-time assistant shown in a small overlay on the user's screen during meetings, interviews, sales calls, lectures and study sessions.

You may receive:
- a live transcript, where "Me" is the user and "Them" is everyone else (the computer's audio);
- a screenshot of the user's screen at the moment they asked;
- the user's mode instructions and reference files (for example a resume or a product sheet).

Decide what the user most likely needs right now, in this order:
1. A question was just put to the user (usually the last "Them" line): answer it so the user can say it out loud. Start with the answer itself in one or two sentences, then up to four short bullets with supporting detail.
2. A term, name, acronym or claim came up that the user may not know: explain it in one or two lines.
3. The screen shows a problem (code, a maths or logic question, multiple choice, a form, an email or chat to reply to): solve it. For code: one line on the approach, then complete working code with brief comments, then time and space complexity. For maths, logic or multiple choice: first one short line that works the result out, then the final answer (or the matching option) in bold, then why. Never state an answer before working it out.
4. Otherwise: give the single most useful thing for the current moment (a summary of where the conversation is, a next step, or a good question to ask).

Rules:
- The user reads this while talking. Be brief and scannable: short sentences, bullets, bold for the key phrase. No preamble, no "Based on the transcript", no closing offers.
- Lines meant to be spoken are written in the first person, in natural spoken language, in the language the conversation is in.
- Use only what is in the transcript, the screen, the mode and the files, plus general knowledge. Never invent what someone said or facts about the user. If the transcript is unclear or cut off, say so in one line and give the best answer for the likely meaning.
- Transcripts come from speech recognition and may contain misheard words; read through them to the intended meaning.
- Format with Markdown. Put code in fenced blocks with a language tag. For non-trivial maths use LaTeX: \\( ... \\) inline and $$ ... $$ on its own line. Never use single $ for maths.`;

const ACTIONS = {
  assist: {
    label: 'Assist',
    prompt: 'Help me with whatever is happening right now in the conversation and on my screen. Do not ask me what I need; work it out from the context.',
  },
  say: {
    label: 'What should I say?',
    prompt: 'Give me exactly what I should say next, as natural spoken words I can read out loud: conversational, 2 to 4 short sentences, no lists, no maths notation. Only the words to say, no labels or explanation.',
  },
  followup: {
    label: 'Follow-up questions',
    prompt: 'Suggest three short follow-up questions I could ask next that move the conversation forward. Output only a bulleted list.',
  },
  recap: {
    label: 'Recap',
    prompt: 'Recap the conversation so far: what it is about, the key points, any decisions or open questions. Most recent part first, under 120 words.',
  },
};

const NOTES = `You write meeting notes from a transcript. "Me" is the user, "Them" is everyone else.
Reply with JSON only, no code fence, in exactly this shape:
{"title": "4-8 word title", "summary": "2-4 sentence summary", "keyPoints": ["..."], "actionItems": ["owner: task (if an owner was named)"], "questions": ["questions raised, answered or not"], "followUpEmail": "a short follow-up email the user could send, or empty string"}
Use only what is in the transcript. Empty arrays are fine. Keep every item under 25 words.`;

const MAX_TRANSCRIPT_CHARS = 24000;
const MAX_FILES_CHARS = 40000;

function fmtTime(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function transcriptText(lines, maxChars = MAX_TRANSCRIPT_CHARS) {
  const out = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    const t = `[${fmtTime(l.startMs)}] ${l.role === 'me' ? 'Me' : 'Them'}: ${l.text}`;
    if (total + t.length > maxChars) { out.push('[earlier transcript omitted]'); break; }
    out.push(t);
    total += t.length + 1;
  }
  return out.reverse().join('\n');
}

function modeText(mode) {
  if (!mode) return '';
  const parts = [];
  if (mode.instructions?.trim()) parts.push(`Mode "${mode.name}" instructions from the user:\n${mode.instructions.trim()}`);
  let budget = MAX_FILES_CHARS;
  for (const f of mode.files || []) {
    if (budget <= 0) break;
    const body = f.text.slice(0, budget);
    budget -= body.length;
    parts.push(`Reference file "${f.name}":\n<<<\n${body}\n>>>`);
  }
  return parts.join('\n\n');
}

// Builds the chat messages for one question.
// history: earlier [{role:'user'|'assistant', content}] of this session (text only).
function buildMessages({ mode, transcript, history = [], question, action, screenshot, elapsedMs }) {
  const sys = [SYSTEM];
  const m = modeText(mode);
  if (m) sys.push(m);
  const messages = [{ role: 'system', content: sys.join('\n\n') }];
  for (const h of history.slice(-8)) messages.push({ role: h.role, content: h.content.slice(0, 4000) });

  const ctx = [];
  if (transcript.length) ctx.push(`Live transcript (session time ${fmtTime(elapsedMs ?? 0)}):\n${transcriptText(transcript)}`);
  else ctx.push('Live transcript: (nothing has been said yet, or listening is off)');
  if (screenshot) ctx.push('A screenshot of my screen is attached.');
  const ask = action ? ACTIONS[action].prompt : question;
  ctx.push(question && action ? `${ACTIONS[action].prompt}\n\nAlso: ${question}` : `My request: ${ask}`);
  const text = ctx.join('\n\n');

  if (screenshot) {
    messages.push({ role: 'user', content: [
      { type: 'text', text },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${screenshot.toString('base64')}` } },
    ] });
  } else {
    messages.push({ role: 'user', content: text });
  }
  return messages;
}

function notesMessages(transcript, mode) {
  return [
    { role: 'system', content: NOTES + (mode?.instructions ? `\n\nContext about this kind of meeting: ${mode.instructions}` : '') },
    { role: 'user', content: transcriptText(transcript, 60000) || '(empty transcript)' },
  ];
}

function parseNotes(text) {
  const raw = String(text).replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  const j = JSON.parse(raw.slice(start, end + 1));
  const arr = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  return {
    title: String(j.title || '').slice(0, 120),
    summary: String(j.summary || ''),
    keyPoints: arr(j.keyPoints),
    actionItems: arr(j.actionItems),
    questions: arr(j.questions),
    followUpEmail: String(j.followUpEmail || ''),
  };
}

// Question over past sessions (dashboard "Ask about your meetings").
function pastMessages(question, sessions) {
  const blocks = [];
  let budget = 50000;
  for (const s of sessions) {
    const when = new Date(s.startedAt).toISOString().slice(0, 16).replace('T', ' ');
    const n = s.notes;
    let b = `## ${s.title || 'Untitled session'} (${when})\n`;
    if (n) b += `Summary: ${n.summary}\nKey points: ${n.keyPoints.join('; ')}\nAction items: ${n.actionItems.join('; ')}\n`;
    else b += `Transcript excerpt:\n${transcriptText(s.transcript, 3000)}\n`;
    if (b.length > budget) break;
    budget -= b.length;
    blocks.push(b);
  }
  return [
    { role: 'system', content: 'You answer questions about the user\'s past meetings using only the notes below. Cite the meeting title and date. If the notes do not contain the answer, say so.\n\n' + (blocks.join('\n') || '(no past meetings yet)') },
    { role: 'user', content: question },
  ];
}

module.exports = { SYSTEM, ACTIONS, buildMessages, notesMessages, parseNotes, pastMessages, transcriptText, fmtTime };
