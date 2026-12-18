// Push-to-talk and spoken replies. Uses command() and say() from index.html.
(() => {
  const mic = document.getElementById('mic');
  const label = document.getElementById('miclabel');
  const mute = document.getElementById('mute');
  const picker = document.getElementById('voice');
  const MAX_MS = 60000;
  const TAIL_MS = 300; // keep recording briefly so the last word is not cut off
  const IDLE = 'Hold to talk';
  let started = 0, released = 0;
  let recorder = null, holding = false, timer = null, muted = false, chosen = '';

  try {
    muted = localStorage.getItem('ren-muted') === '1';
    chosen = localStorage.getItem('ren-voice') || '';
  } catch (e) {}

  // ---------- Speaking ----------
  // Two kinds of voice: the browser's own (free and unlimited) and Groq's
  // lifelike voices (limited each day on the free plan). Browsers do not say
  // whether a voice is male, so match the usual names, best first.
  const GROQ = { 'groq:daniel': 'Daniel', 'groq:troy': 'Troy', 'groq:austin': 'Austin' };
  const MALE = [/\bryan\b/, /\bandrew\b/, /\bbrian\b/, /\bthomas\b/, /\bguy\b/, /\bchristopher\b/,
    /\bgeorge\b/, /uk english male/, /\bdaniel\b/, /\bdavid\b/, /\bmark\b/, /\bmale\b/];
  const GROQ_PAUSE_MS = 10 * 60000;
  let groqOffUntil = 0, session = 0, player = null;

  const englishVoices = () => window.speechSynthesis
    ? speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith('en')) : [];
  const maleRank = v => MALE.findIndex(pattern => pattern.test(v.name.toLowerCase()));
  const men = list => list.filter(v => maleRank(v) >= 0).sort((a, b) => maleRank(a) - maleRank(b));
  const browserVoice = name => {
    const voices = englishVoices();
    return voices.find(v => v.name === name) || men(voices)[0] || voices[0] || null;
  };

  // The saved choice, else a natural browser voice, else Groq.
  function currentVoice() {
    const voices = englishVoices();
    if (GROQ[chosen] || voices.some(v => v.name === chosen)) return chosen;
    const natural = men(voices.filter(v => /natural/i.test(v.name)))[0];
    return natural ? natural.name : 'groq:daniel';
  }

  function listVoices() {
    const current = currentVoice();
    const option = (text, value) => new Option(text, value, false, value === current);
    picker.replaceChildren(
      ...Object.entries(GROQ).map(([value, name]) => option(name + ' · lifelike, daily limit', value)),
      ...englishVoices().map(v => option(v.name.replace(/^Microsoft /, '').replace(/ - English.*$/, '') + ' (' + v.lang + ')', v.name))
    );
  }

  function stopSpeaking() {
    session++; // anything still queued belongs to an old session and is dropped
    if (player) { player.pause(); player = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
  }

  // Groq accepts at most 200 characters at a time, so split on sentences.
  function split(text) {
    const chunks = [];
    for (const sentence of text.match(/[^.!?\n]+[.!?]*/g) || []) {
      for (const part of sentence.trim().match(/.{1,200}(\s|$)|.{1,200}/g) || []) {
        const last = chunks.at(-1);
        if (last && (last + ' ' + part.trim()).length <= 200) chunks[chunks.length - 1] = last + ' ' + part.trim();
        else if (part.trim()) chunks.push(part.trim());
      }
    }
    return chunks;
  }

  function speakWithBrowser(chunks, name) {
    if (!window.speechSynthesis) return;
    const voice = browserVoice(name);
    // Some browsers cut off long speech, so speak a sentence at a time.
    chunks.join(' ').match(/[^.!?]+[.!?]*/g)?.filter(s => s.trim()).forEach(sentence => {
      const u = new SpeechSynthesisUtterance(sentence.trim());
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      speechSynthesis.speak(u);
    });
  }

  async function fetchSpeech(text, voice) {
    const r = await fetch('/api/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice }) });
    if (!r.ok) throw new Error('speech ' + r.status);
    return URL.createObjectURL(await r.blob());
  }

  function play(url) {
    return new Promise((resolve, reject) => {
      player = new Audio(url);
      player.onended = player.onpause = () => resolve();
      player.onerror = () => reject(new Error('playback failed'));
      player.play().catch(reject);
    });
  }

  window.speak = async text => {
    if (muted) return;
    stopSpeaking();
    const mine = session;
    const plain = String(text).replace(/https?:\/\/\S*[^\s.,;:!?)]/g, 'link on screen').replace(/[*_#`]/g, '');
    const chunks = split(plain);
    const choice = currentVoice();
    if (!GROQ[choice]) return speakWithBrowser(chunks, choice);
    if (Date.now() < groqOffUntil) return speakWithBrowser(chunks);

    for (let i = 0; i < chunks.length; i++) {
      let url;
      try {
        url = await fetchSpeech(chunks[i], choice.slice(5));
        if (mine !== session) return URL.revokeObjectURL(url);
        await play(url);
      } catch (e) {
        console.error(e);
        // Limit reached or not enabled: finish in the browser voice.
        if (e.name !== 'NotAllowedError') groqOffUntil = Date.now() + GROQ_PAUSE_MS;
        if (mine === session) speakWithBrowser(chunks.slice(i));
        return;
      } finally {
        if (url) URL.revokeObjectURL(url);
      }
      if (mine !== session) return;
    }
  };

  listVoices();
  window.speechSynthesis?.addEventListener('voiceschanged', listVoices);
  picker.onchange = () => {
    chosen = picker.value;
    groqOffUntil = 0;
    try { localStorage.setItem('ren-voice', chosen); } catch (e) {}
    window.speak('Good day, ' + (window.REN_NAME || 'there') + '. This is how I sound.');
  };

  function showMute() {
    mute.textContent = muted ? 'Voice off' : 'Voice on';
    mute.setAttribute('aria-pressed', String(!muted));
  }
  mute.onclick = () => {
    muted = !muted;
    if (muted) stopSpeaking();
    try { localStorage.setItem('ren-muted', muted ? '1' : '0'); } catch (e) {}
    showMute();
  };
  showMute();

  // ---------- Listening ----------
  async function transcribe(blob) {
    const r = await fetch('/api/transcribe', { method: 'POST', headers: { 'Content-Type': blob.type || 'audio/webm' }, body: blob });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || r.status);
    return d.text;
  }

  function idle() {
    mic.classList.remove('live', 'pressed');
    label.textContent = IDLE;
  }

  async function start() {
    // Not while Ren is still answering the last message.
    if (holding || recorder || mic.disabled || document.getElementById('send').disabled) return;
    holding = true;
    stopSpeaking();
    mic.classList.add('pressed'); // respond at once, before the microphone opens
    label.textContent = 'Opening mic…';
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      holding = false;
      idle();
      say('I cannot reach your microphone. Allow it for this page in your browser, then try again.');
      return;
    }
    const release = () => stream.getTracks().forEach(t => t.stop());
    if (!holding) { idle(); return release(); } // let go while the mic was opening

    const chunks = [];
    started = Date.now();
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = e => chunks.push(e.data);
    recorder.onstop = async () => {
      release();
      const type = recorder.mimeType;
      recorder = null;
      mic.classList.remove('live', 'pressed');
      if (released - started < 400) return idle(); // a tap, not speech
      mic.disabled = true;
      label.textContent = 'Working on it…';
      try {
        const text = await transcribe(new Blob(chunks, { type }));
        if (text) command(text);
        else say('I did not catch that, ' + (window.REN_NAME || 'there') + '.');
      } catch (e) {
        say('I could not hear that: ' + esc(e.message));
      }
      mic.disabled = false;
      idle();
    };
    recorder.start();
    mic.classList.add('live');
    label.textContent = 'Listening… release to send';
    if (navigator.vibrate) navigator.vibrate(30);
    timer = setTimeout(stop, MAX_MS);
  }

  function stop() {
    if (!holding) return;
    holding = false;
    released = Date.now();
    clearTimeout(timer);
    const active = recorder;
    if (active) setTimeout(() => { if (active.state === 'recording') active.stop(); }, TAIL_MS);
    else idle();
  }

  mic.addEventListener('pointerdown', e => { if (e.button === 0) { mic.setPointerCapture(e.pointerId); start(); } });
  ['pointerup', 'pointercancel', 'blur'].forEach(name => mic.addEventListener(name, stop));
  mic.addEventListener('contextmenu', e => e.preventDefault());
  mic.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); start(); } });
  mic.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); stop(); } });
})();
