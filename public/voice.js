// Push-to-talk and spoken replies. Uses command() and say() from index.html.
(() => {
  const mic = document.getElementById('mic');
  const mute = document.getElementById('mute');
  const MAX_MS = 60000;
  const TAIL_MS = 300; // keep recording briefly so the last word is not cut off
  const IDLE = '🎤  Hold to talk';
  let started = 0, released = 0;
  let recorder = null, holding = false, timer = null, muted = false;

  try { muted = localStorage.getItem('ren-muted') === '1'; } catch (e) {}

  // ---------- Speaking ----------
  // Browsers do not say whether a voice is male, so match the usual names.
  // Listed best first: British men, then other English-speaking men.
  const MALE = [/\bryan\b/, /\bthomas\b/, /\bgeorge\b/, /uk english male/, /\bdaniel\b/, /\bguy\b/,
    /\bchristopher\b/, /\bandrew\b/, /\bdavid\b/, /\bmark\b/, /\bchilemba\b/, /\bwilliam\b/, /\bmale\b/];
  const picker = document.getElementById('voice');
  let chosen = '';
  try { chosen = localStorage.getItem('ren-voice') || ''; } catch (e) {}

  const englishVoices = () => speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith('en'));
  const maleRank = v => MALE.findIndex(pattern => pattern.test(v.name.toLowerCase()));

  function pickVoice() {
    const voices = englishVoices();
    const men = voices.filter(v => maleRank(v) >= 0).sort((a, b) => maleRank(a) - maleRank(b));
    return voices.find(v => v.name === chosen) || men[0] || voices[0] || null;
  }

  // Voices load after the page does, so fill the list again when they arrive.
  function listVoices() {
    const current = pickVoice();
    picker.replaceChildren(...englishVoices().map(v => {
      const name = v.name.replace(/^Microsoft /, '').replace(/ - English.*$/, '');
      return new Option(name + ' (' + v.lang + ')', v.name, false, v === current || v.name === current?.name);
    }));
  }
  if (window.speechSynthesis) {
    speechSynthesis.addEventListener('voiceschanged', listVoices);
    listVoices();
    picker.onchange = () => {
      chosen = picker.value;
      try { localStorage.setItem('ren-voice', chosen); } catch (e) {}
      window.speak('Good day, Yorn. This is how I sound.');
    };
  }

  function stopSpeaking() {
    if (window.speechSynthesis) speechSynthesis.cancel();
  }

  window.speak = text => {
    if (muted || !window.speechSynthesis) return;
    stopSpeaking();
    const plain = String(text).replace(/https?:\/\/\S*[^\s.,;:!?)]/g, 'link on screen').replace(/[*_#`]/g, '');
    // Some browsers cut off long speech, so speak a sentence at a time.
    (plain.match(/[^.!?\n]+[.!?]*/g) || []).filter(s => s.trim()).forEach(sentence => {
      const u = new SpeechSynthesisUtterance(sentence.trim());
      const voice = pickVoice();
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      u.rate = 0.95;
      u.pitch = 0.85;
      speechSynthesis.speak(u);
    });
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

  async function start() {
    // Not while Ren is still answering the last message.
    if (holding || recorder || mic.disabled || document.getElementById('send').disabled) return;
    holding = true;
    stopSpeaking();
    mic.classList.add('pressed'); // respond at once, before the microphone opens
    mic.textContent = 'Opening mic…';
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
      mic.textContent = 'Working on it…';
      try {
        const text = await transcribe(new Blob(chunks, { type }));
        if (text) command(text);
        else say('I did not catch that, Yorn.');
      } catch (e) {
        say('I could not hear that: ' + esc(e.message));
      }
      mic.disabled = false;
      idle();
    };
    recorder.start();
    mic.classList.add('live');
    mic.textContent = 'Listening… release to send';
    if (navigator.vibrate) navigator.vibrate(30);
    timer = setTimeout(stop, MAX_MS);
  }

  function idle() {
    mic.classList.remove('live', 'pressed');
    mic.textContent = IDLE;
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
