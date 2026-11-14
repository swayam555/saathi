// Markdown -> sanitised HTML, with maths and copy buttons on code blocks. Shared by the
// answer panel and the dashboard.
(function () {
  marked.setOptions({ gfm: true, breaks: true });

  // Maths is cut out before Markdown runs (Markdown would eat the backslashes in \( \)),
  // rendered by KaTeX, and put back afterwards. Single $ only counts when what is inside is
  // clearly LaTeX (a \command, ^, _ or {) with no space next to the $, so prices stay prices.
  const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?![\s$])([^$\n]*?(?:\\[a-zA-Z]+|[\^_{])[^$\n]*?)(?<!\s)\$(?!\d)/g;

  function render(el, text) {
    const parts = [];
    let src = String(text || '');
    // do not touch maths-looking text inside code
    const code = [];
    src = src.replace(/```[\s\S]*?(```|$)|`[^`\n]*`/g, (m) => { code.push(m); return `SAATHICODE${code.length - 1}X`; });
    src = src.replace(MATH, (m, a, b, c, d) => {
      const tex = a ?? b ?? c ?? d;
      const display = a !== undefined || b !== undefined;
      let html;
      try { html = katex.renderToString(tex.trim(), { displayMode: display, throwOnError: false, output: 'html' }); } catch { html = null; }
      if (!html) return m;
      parts.push(html);
      return `SAATHIMATH${parts.length - 1}X`;
    });
    src = src.replace(/SAATHICODE(\d+)X/g, (_m, i) => code[Number(i)]);
    let html = marked.parse(src);
    html = DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
    html = html.replace(/SAATHIMATH(\d+)X/g, (_m, i) => DOMPurify.sanitize(parts[Number(i)], { USE_PROFILES: { html: true, svg: true, mathMl: true } }));
    el.innerHTML = html;
    for (const a of el.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noreferrer'; }
    for (const pre of el.querySelectorAll('pre')) {
      const b = document.createElement('button');
      b.className = 'copy';
      b.textContent = 'Copy';
      b.onclick = () => { navigator.clipboard.writeText(pre.querySelector('code')?.innerText ?? pre.innerText); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); };
      pre.appendChild(b);
    }
  }

  window.renderMarkdown = render;
}());
