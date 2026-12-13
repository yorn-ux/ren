// Push-to-talk and spoken replies. Uses command() and say() from index.html.
(() => {
  const mic = document.getElementById('mic');
  const mute = document.getElementById('mute');
  const MAX_MS = 60000;
  let recorder = null, holding = false, timer = null, muted = false;

  try { muted = localStorage.getItem('ren-muted') === '1'; } catch (e) {}

  // ---------- Speaking ----------
  function pickVoice() {
    const voices = speechSynthesis.getVoices();
    const british = voices.filter(v => v.lang.replace('_', '-') === 'en-GB');
    return british.find(v => /george|ryan|daniel|male/i.test(v.name) && !/female/i.test(v.name))
      || british[0] || voices.find(v => v.lang.startsWith('en')) || null;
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
      if (voice) u.voice = voice;
      u.rate = 0.95;
      u.pitch = 0.9;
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
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      holding = false;
      say('I cannot reach your microphone. Allow it for this page in your browser, then try again.');
      return;
    }
    const release = () => stream.getTracks().forEach(t => t.stop());
    if (!holding) return release(); // let go while the browser was still asking

    const chunks = [];
    const started = Date.now();
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = e => chunks.push(e.data);
    recorder.onstop = async () => {
      release();
      const type = recorder.mimeType;
      recorder = null;
      mic.classList.remove('live');
      if (Date.now() - started < 500) return; // a tap, not speech
      mic.disabled = true;
      mic.textContent = 'Listening…';
      try {
        const text = await transcribe(new Blob(chunks, { type }));
        if (text) command(text);
        else say('I did not catch that, Yorn.');
      } catch (e) {
        say('I could not hear that: ' + esc(e.message));
      }
      mic.disabled = false;
      mic.textContent = 'Hold to talk';
    };
    recorder.start();
    mic.classList.add('live');
    mic.textContent = 'Release to send';
    timer = setTimeout(stop, MAX_MS);
  }

  function stop() {
    holding = false;
    clearTimeout(timer);
    if (recorder && recorder.state === 'recording') recorder.stop();
    else if (!recorder) mic.textContent = 'Hold to talk';
  }

  mic.addEventListener('pointerdown', e => { if (e.button === 0) { mic.setPointerCapture(e.pointerId); start(); } });
  ['pointerup', 'pointercancel', 'blur'].forEach(name => mic.addEventListener(name, stop));
  mic.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); start(); } });
  mic.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); stop(); } });
})();
