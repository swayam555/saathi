// Real-API check that each configured model accepts Saathi's request parameters and streams.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AiClient } = require('../../src/main/ai');
const prompts = require('../../src/main/prompts');

const key = process.env.SAATHI_API_KEY || fs.readFileSync(path.join(os.homedir(), '.config/bolo/groq.key'), 'utf8').trim();
const ai = new AiClient(() => ({ baseUrl: 'https://api.groq.com/openai/v1', key }));
const transcript = [{ role: 'them', text: 'Can you explain the time complexity of binary search, and why it is that fast?', startMs: 800, endMs: 8600 }];
const png = process.argv[2] ? fs.readFileSync(process.argv[2]) : null;

(async () => {
  const cases = [
    ['openai/gpt-oss-120b', false, null, 'say'],
    ['openai/gpt-oss-120b', true, null, 'assist'],
    ...(png ? [['qwen/qwen3.8-27b', false, png, null], ['qwen/qwen3.8-27b', true, png, null]] : []),
  ];
  for (const [model, smart, shot, action] of cases) {
    const t0 = Date.now();
    let first = 0; let out = '';
    const messages = prompts.buildMessages({ mode: null, transcript: shot ? [] : transcript, question: shot ? 'Solve the problem on my screen.' : '', action, screenshot: shot, elapsedMs: 9000 });
    try {
      for await (const d of ai.chat({ model, messages, smart, maxTokens: smart ? 6000 : 2500 })) { if (!first) first = Date.now() - t0; out += d; }
      console.log(`\n=== ${model} smart=${smart} first token ${first} ms, total ${Date.now() - t0} ms\n${out.slice(0, 700)}`);
    } catch (e) { console.log(`\n=== ${model} smart=${smart} FAILED: ${e.message}`); process.exitCode = 1; }
  }
})();
