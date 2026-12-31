// This page is served before Vite is available, so its styles and logo are inline.
// Keep the logo outline and colors aligned with LogoMark and src/app/globals.css.
const BUMP_FIST_PATH = "M177 40.7L171 42.7L159 49.3L156 49.7L150 49.3L121 41.8L116 41.4L108 42.8L102.2 46L99.5 49L96.2 55L94 56.5L73 56.7L60 59.7L54 62.5L48 66.8L43.5 72L39.9 78L33 80.3L24 81.6L16 85.8L12 89.4L9.5 93L7.7 99L7.7 110L19.7 186L21.7 193L25 197.4L35 204.5L45 205.5L57 205.3L65 204.3L68 203.2L74 198.9L85 200.9L101 200.4L115 194.6L117 194.6L123 198.5L133 200.4L144 199.5L151 197.8L156.7 205L162 209.5L173 213.3L180 213.4L196 207.5L207 201.4L225 187.1L244 168.4L247.4 164L249.3 159L249.4 153L247.5 149L241.8 143L235 137.7L227 132.6L215.3 127L214.4 126L212.5 104L213 97L212.4 92L209.8 81L207.5 63L204.5 56L201.5 51L198 47L192 42.8L185 40.7L177 40.7ZM176.7 51L180 50.3L185 50.9L187.8 53L190.2 56L192.4 60L195.3 69L198.4 86L199.4 98L198.7 106L200.4 127L200.4 142L197.4 161L194.2 170L191 173.8L186 177.4L183 177.4L171 174.2L170.1 173L164.5 95L162.5 84L160.2 79L159 77.7L158 77.6L155 78.4L154 79.4L151.5 87L157.5 168L157 177L155.2 181L152.6 184L150 186.2L144 188.3L136 188.8L131 188.4L128.4 187L125.7 184L123.6 179L119.6 160L114.3 124L110.4 104L106.5 93L104 90.5L101 90.1L99 91L98.5 93L110.2 180L109.4 183L106 186.3L104 187.3L94 189.3L82 189.2L77.6 186L75.7 183L72.7 173L66.2 138L61.3 118L58.1 112L56 110.5L54 110.6L51.2 112L53.6 146L60.6 182L63.4 190L62.7 191L58 193.3L53 194.2L45 194.2L40 193L36.8 191L34.8 188L32.9 182L23.8 114L22.9 101L23.7 97L26 93.7L30 91.6L41 89.3L49 84.7L54 83.5L56.5 81L58.6 76L61 72.5L63 70.6L67 68.7L70 67.6L77 66.6L94 67.3L101 65.4L107 61.4L109.3 59L111.3 56L113 51.5L123 51.7L146 58.4L151 59.4L157 59.5L163 58.5L176.7 51ZM213.8 138L219 140.8L233.2 152L233.9 155L232.3 159L228 164.5L214 178.3L194 195.4L187 199.4L182 201.1L175 201.5L172 200.4L167 195.6L164.5 192L165.9 189L169 185.7L177 188.3L180 188.6L192 187.4L195 186.3L199 183.1L205.4 175L209.4 168L210.7 151L213.8 138Z";

const PREVIEW_LOADING_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta http-equiv="refresh" content="3">
  <title>Waiting for preview · Bump AI</title>
  <style>
    :root {
      color-scheme: light dark;
      --canvas: 0 0% 98%;
      --surface: 0 0% 100%;
      --subtle: 0 0% 96%;
      --line: 0 0% 91%;
      --fg: 0 0% 11%;
      --muted: 0 0% 33%;
      --brand: 254 66% 56%;
      --brand-text: 254 62% 48%;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --canvas: 226 14% 13%;
        --surface: 225 13% 17%;
        --subtle: 224 12% 21%;
        --line: 225 10% 28%;
        --fg: 220 18% 95%;
        --muted: 222 12% 78%;
        --brand: 254 72% 62%;
        --brand-text: 254 85% 80%;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      color: hsl(var(--fg));
      background: hsl(var(--canvas));
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    main {
      min-height: 100vh;
      min-height: 100svh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 40px 24px;
      background: radial-gradient(ellipse at 50% 40%, hsl(var(--brand) / .08), transparent 65%);
    }
    .content { width: 100%; max-width: 360px; text-align: center; }
    .illustration { position: relative; width: 224px; height: 144px; margin: 0 auto 32px; }
    .window { position: absolute; inset: 0 0 16px; overflow: hidden; border: 1px solid hsl(var(--line)); border-radius: 12px; background: hsl(var(--surface)); }
    .toolbar { display: flex; align-items: center; gap: 4px; height: 28px; padding: 0 12px; border-bottom: 1px solid hsl(var(--line)); }
    .toolbar i { width: 5px; height: 5px; border-radius: 50%; background: hsl(var(--line)); }
    .address { width: 80px; height: 5px; margin-left: 16px; border-radius: 4px; background: hsl(var(--subtle)); }
    .skeleton { display: flex; gap: 12px; height: 99px; padding: 16px; }
    .sidebar { width: 32px; flex-shrink: 0; border-radius: 4px; background: hsl(var(--subtle)); }
    .page { flex: 1; }
    .line { height: 6px; margin-bottom: 8px; border-radius: 4px; background: hsl(var(--subtle)); }
    .line:first-child { width: 56%; background: hsl(var(--brand) / .14); }
    .line:nth-child(2) { width: 80%; }
    .cards { display: flex; gap: 8px; margin-top: 12px; }
    .cards i { flex: 1; height: 24px; border: 1px solid hsl(var(--line)); border-radius: 4px; }
    .mark { position: absolute; bottom: 0; left: 50%; display: grid; place-items: center; width: 64px; height: 64px; transform: translateX(-50%); border: 1px solid hsl(var(--line)); border-radius: 16px; background: hsl(var(--surface)); box-shadow: 0 0 0 6px hsl(var(--canvas)), 0 8px 24px hsl(var(--brand) / .08); color: hsl(var(--fg)); }
    .mark svg { width: 40px; height: 40px; }
    .wordmark { margin: 0 0 12px; font-size: 14px; font-weight: 600; }
    h1 { margin: 0; font-size: clamp(20px, 4vw, 24px); line-height: 1.3; font-weight: 600; letter-spacing: -.025em; }
    .description { margin: 12px auto 0; max-width: 320px; font-size: 14px; line-height: 24px; color: hsl(var(--muted)); }
    .status { display: inline-flex; align-items: center; gap: 8px; margin: 24px 0 0; padding: 6px 12px; border: 1px solid hsl(var(--brand) / .18); border-radius: 999px; background: hsl(var(--brand) / .05); color: hsl(var(--brand-text)); font-size: 12px; font-weight: 500; line-height: 18px; }
    .spinner { width: 14px; height: 14px; border: 1.5px solid hsl(var(--brand) / .25); border-top-color: currentColor; border-radius: 50%; }
    @media (prefers-reduced-motion: no-preference) {
      .spinner { animation: spin 1s linear infinite; }
      .skeleton { animation: breathe 2.4s ease-in-out infinite; }
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes breathe { 50% { opacity: .5; } }
    @media (max-height: 420px) {
      main { padding-block: 24px; }
      .illustration { display: none; }
    }
  </style>
</head>
<body>
  <main>
    <div class="content">
      <div class="illustration" aria-hidden="true">
        <div class="window">
          <div class="toolbar"><i></i><i></i><i></i><span class="address"></span></div>
          <div class="skeleton">
            <div class="sidebar"></div>
            <div class="page"><div class="line"></div><div class="line"></div><div class="cards"><i></i><i></i></div></div>
          </div>
        </div>
        <div class="mark"><svg viewBox="0 0 256 256" fill="currentColor" fill-rule="evenodd"><path d="${BUMP_FIST_PATH}"/></svg></div>
      </div>
      <p class="wordmark">Bump AI</p>
      <div role="status" aria-live="polite" aria-atomic="true">
        <h1>Waiting for preview</h1>
        <p class="description">Bump is getting your app ready. Your preview will appear here automatically.</p>
        <p class="status"><span class="spinner" aria-hidden="true"></span>Preparing your app</p>
      </div>
    </div>
  </main>
</body>
</html>`;

function sendLoadingPage(res) {
  res.status(200).type('html').set('Cache-Control', 'no-store').send(PREVIEW_LOADING_PAGE);
}

module.exports = { sendLoadingPage };
