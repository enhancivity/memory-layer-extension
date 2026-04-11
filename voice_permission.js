(function initEnhancivityVoicePermissionPage(root) {
  'use strict';
  const MAX_CAPTURE_MS = 15000;
  const SILENCE_AFTER_SPEECH_MS = 1400;
  const VOICE_ACTIVITY_SAMPLE_MS = 120;

  const params = new URLSearchParams(root.location.search);
  const sessionId = params.get('sessionId') || '';

  const statusCard = document.getElementById('status');
  const statusTitle = document.getElementById('status-title');
  const statusDetail = document.getElementById('status-detail');
  const transcriptCard = document.getElementById('transcript');
  const transcriptText = document.getElementById('transcript-text');
  const requestBtn = document.getElementById('request-btn');
  const closeBtn = document.getElementById('close-btn');

  let activeStream = null;
  let mediaRecorder = null;
  let recordedChunks = [];
  let recorderMimeType = 'audio/webm';
  let audioContext = null;
  let analyser = null;
  let sourceNode = null;
  let monitorTimerId = null;
  let captureStartedAt = 0;
  let lastSpeechAt = 0;
  let heardSpeech = false;
  let baselineSamples = [];
  let lastErrorCode = '';
  let completed = false;
  let listening = false;
  let processing = false;
  let stopReason = 'manual';
  let cancellationNotified = false;

  function sendRuntimeMessage(payload) {
    try {
      root.chrome?.runtime?.sendMessage(payload, () => void root.chrome?.runtime?.lastError);
    } catch {}
  }

  function sendRuntimeRequest(payload) {
    return new Promise((resolve, reject) => {
      try {
        if (!root.chrome?.runtime?.sendMessage) {
          reject(new Error('Enhancivity voice messaging is unavailable.'));
          return;
        }
        root.chrome.runtime.sendMessage(payload, (response) => {
          const runtimeError = root.chrome?.runtime?.lastError;
          if (runtimeError) {
            reject(new Error(runtimeError.message || 'Enhancivity voice messaging failed.'));
            return;
          }
          resolve(response || null);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function setStatus(tone, title, detail) {
    statusCard.className = `status ${tone}`;
    statusTitle.textContent = title;
    statusDetail.textContent = detail;
  }

  function setTranscript(text, visible = true) {
    if (!transcriptCard || !transcriptText) return;
    transcriptText.textContent = text || 'Listening for your prompt...';
    transcriptCard.hidden = !visible;
  }

  function stopMonitor() {
    if (monitorTimerId) {
      root.clearInterval(monitorTimerId);
      monitorTimerId = null;
    }
    try { sourceNode?.disconnect?.(); } catch {}
    try { analyser?.disconnect?.(); } catch {}
    try { audioContext?.close?.(); } catch {}
    sourceNode = null;
    analyser = null;
    audioContext = null;
  }

  function cleanupStream() {
    for (const track of activeStream?.getTracks?.() || []) {
      try { track.stop(); } catch {}
    }
    activeStream = null;
  }

  function resetRecorderState() {
    stopMonitor();
    cleanupStream();
    mediaRecorder = null;
    recordedChunks = [];
    recorderMimeType = 'audio/webm';
    captureStartedAt = 0;
    lastSpeechAt = 0;
    heardSpeech = false;
    baselineSamples = [];
    listening = false;
    processing = false;
    stopReason = 'manual';
  }

  function normalizeMicrophoneError(err) {
    const name = String(err?.name || '').toLowerCase();
    const message = String(err?.message || '').toLowerCase();

    if (name === 'notallowederror' || name === 'permissiondeniederror') {
      return message.includes('dismiss') ? 'dismissed' : 'not-allowed';
    }
    if (name === 'notfounderror' || name === 'devicesnotfounderror') return 'audio-capture';
    if (name === 'notreadableerror' || name === 'trackstarterror') return 'audio-capture';
    if (name === 'aborterror') return 'aborted';
    if (name === 'securityerror') return 'unsupported';
    return 'unknown';
  }

  function terminalErrorForCancel() {
    return lastErrorCode || 'aborted';
  }

  function notifyCancellation() {
    if (completed || cancellationNotified) return;
    cancellationNotified = true;
    sendRuntimeMessage({ type: 'enh_voice_capture_cancelled', sessionId, errorCode: terminalErrorForCancel() });
  }

  function setRetryState() {
    listening = false;
    processing = false;
    requestBtn.disabled = false;
    requestBtn.textContent = 'Try again';
    closeBtn.textContent = 'Cancel';
  }

  function applyErrorState(code, detailOverride = '') {
    lastErrorCode = code;

    switch (code) {
      case 'dismissed':
        setStatus('error', 'The microphone prompt was dismissed.', 'Click Try again, then approve the microphone in Chrome when the prompt appears.');
        break;
      case 'not-allowed':
        setStatus('error', 'Microphone access is blocked.', 'Allow the microphone for this extension in Chrome, then try again.');
        break;
      case 'audio-capture':
        setStatus('error', 'No microphone was found.', 'Check your input device and try again.');
        break;
      case 'network':
        setStatus('error', 'Voice transcription could not reach Enhancivity.', detailOverride || 'Check your connection or backend, then try again.');
        break;
      case 'transcription-failed':
        setStatus('error', 'Enhancivity could not transcribe that recording.', detailOverride || 'Please try again with a shorter, clearer prompt.');
        break;
      case 'too-large':
        setStatus('error', 'That recording was too long.', detailOverride || 'Please keep your prompt shorter and try again.');
        break;
      case 'unauthenticated':
        setStatus('error', 'You need to sign in again first.', detailOverride || 'Return to Enhancivity, sign in, and then try voice input again.');
        break;
      case 'unsupported':
        setStatus('error', 'Voice recording is unavailable here.', 'This browser cannot record audio in the Enhancivity recorder window.');
        break;
      case 'no-speech':
        setStatus('error', 'No speech was detected.', 'Try again and speak right after the recorder starts listening, or press Stop manually when you finish.');
        break;
      default:
        setStatus('error', 'Voice capture failed.', detailOverride || 'Enhancivity could not process this recording. Please try again.');
        break;
    }

    setRetryState();
  }

  function buildRecorderMimeType() {
    if (typeof root.MediaRecorder?.isTypeSupported === 'function') {
      if (root.MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) return 'audio/webm;codecs=opus';
      if (root.MediaRecorder.isTypeSupported('audio/webm')) return 'audio/webm';
      if (root.MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')) return 'audio/ogg;codecs=opus';
    }
    return 'audio/webm';
  }

  function measureRms() {
    if (!analyser) return 0;
    const buffer = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(buffer);
    let sumSquares = 0;
    for (let i = 0; i < buffer.length; i += 1) {
      const normalized = (buffer[i] - 128) / 128;
      sumSquares += normalized * normalized;
    }
    return Math.sqrt(sumSquares / buffer.length);
  }

  function currentSpeechThreshold() {
    if (!baselineSamples.length) return 0.025;
    const baselineAverage = baselineSamples.reduce((sum, value) => sum + value, 0) / baselineSamples.length;
    return Math.max(0.025, baselineAverage * 3.5 + 0.008);
  }

  function startAudioMonitor() {
    const AudioContextCtor = root.AudioContext || root.webkitAudioContext;
    if (!AudioContextCtor || !activeStream) return;

    try {
      audioContext = new AudioContextCtor();
      sourceNode = audioContext.createMediaStreamSource(activeStream);
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.15;
      sourceNode.connect(analyser);
    } catch {
      stopMonitor();
      return;
    }

    monitorTimerId = root.setInterval(() => {
      if (!listening || processing) return;

      const now = Date.now();
      const elapsed = now - captureStartedAt;
      const rms = measureRms();

      if (baselineSamples.length < 8) {
        baselineSamples.push(rms);
      }

      if (rms > currentSpeechThreshold()) {
        heardSpeech = true;
        lastSpeechAt = now;
        setStatus('info', 'Hearing you...', 'Keep speaking. Enhancivity will transcribe as soon as you pause.');
        setTranscript('Voice detected. Waiting for you to finish...', true);
      }

      if (heardSpeech && now - lastSpeechAt >= SILENCE_AFTER_SPEECH_MS) {
        stopCapture('auto-stop');
        return;
      }

      if (elapsed >= MAX_CAPTURE_MS) {
        stopCapture('max-duration');
      }
    }, VOICE_ACTIVITY_SAMPLE_MS);
  }

  async function requestMicrophoneAccess() {
    if (!root.navigator?.mediaDevices?.getUserMedia) {
      applyErrorState('unsupported');
      return false;
    }

    try {
      activeStream = await root.navigator.mediaDevices.getUserMedia({ audio: true });
      return true;
    } catch (err) {
      applyErrorState(normalizeMicrophoneError(err));
      return false;
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error || new Error('Failed to read the audio recording.'));
      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIndex = result.indexOf(',');
        resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
      };
      reader.readAsDataURL(blob);
    });
  }

  async function transcribeRecording(audioBlob) {
    const audioBase64 = await blobToBase64(audioBlob);

    let result;
    try {
      result = await sendRuntimeRequest({
        type: 'voice_transcribe_audio',
        data: {
          audioBase64,
          mimeType: audioBlob.type || recorderMimeType || 'audio/webm',
          language: root.navigator?.language || root.document?.documentElement?.lang || 'en',
        },
      });
    } catch (error) {
      const networkError = new Error('Enhancivity could not reach the transcription API.');
      networkError.code = 'network';
      networkError.cause = error;
      throw networkError;
    }

    if (!result?.success) {
      const transcriptionError = new Error(result?.error || 'The transcription service rejected the recording.');
      transcriptionError.code = String(result?.errorCode || 'transcription-failed');
      throw transcriptionError;
    }

    const transcript = String(result?.transcript || '').trim();
    if (!transcript) {
      const emptyError = new Error('The transcription came back empty.');
      emptyError.code = 'no-speech';
      throw emptyError;
    }

    return transcript;
  }

  async function finishSuccess(transcript) {
    if (completed) return;
    completed = true;
    lastErrorCode = '';
    setTranscript(transcript, true);
    setStatus('success', 'Transcript ready.', 'Sending it back to Enhancivity now.');
    sendRuntimeMessage({ type: 'enh_voice_capture_result', sessionId, transcript });
    requestBtn.disabled = true;
    requestBtn.textContent = 'Done';
    closeBtn.textContent = 'Return';
    root.setTimeout(() => {
      try { root.close(); } catch {}
    }, 700);
  }

  async function handleRecordingStopped() {
    const audioBlob = new Blob(recordedChunks, { type: recorderMimeType || 'audio/webm' });
    stopMonitor();
    cleanupStream();
    mediaRecorder = null;
    recordedChunks = [];

    if (stopReason === 'aborted') {
      setRetryState();
      return;
    }

    if (!audioBlob.size) {
      applyErrorState('no-speech');
      return;
    }

    processing = true;
    listening = false;
    requestBtn.disabled = true;
    requestBtn.textContent = 'Transcribing...';
    setStatus('info', 'Transcribing your prompt...', 'Enhancivity is converting the recording into text.');
    setTranscript('Processing your recording...', true);

    try {
      const transcript = await transcribeRecording(audioBlob);
      await finishSuccess(transcript);
    } catch (error) {
      const code = String(error?.code || 'transcription-failed');
      applyErrorState(code, error?.message || '');
    } finally {
      processing = false;
    }
  }

  function stopCapture(reason = 'manual') {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
    stopReason = reason;
    listening = false;
    requestBtn.disabled = true;
    requestBtn.textContent = reason === 'manual' ? 'Transcribing...' : 'Finishing...';
    setStatus('info', 'Finishing your recording...', 'Enhancivity is preparing the audio for transcription.');
    try {
      mediaRecorder.stop();
    } catch {
      applyErrorState('unknown');
    }
  }

  async function startCapture() {
    if (completed || listening || processing) return;

    resetRecorderState();
    lastErrorCode = '';
    requestBtn.disabled = true;
    requestBtn.textContent = 'Starting...';
    closeBtn.textContent = 'Cancel';
    setTranscript('Listening for your prompt...', true);
    setStatus('info', 'Requesting microphone access...', 'The first time, Chrome may show a microphone prompt in this window.');

    if (!root.MediaRecorder) {
      applyErrorState('unsupported');
      return;
    }

    const microphoneReady = await requestMicrophoneAccess();
    if (!microphoneReady) return;

    recorderMimeType = buildRecorderMimeType();
    recordedChunks = [];
    captureStartedAt = Date.now();
    heardSpeech = false;
    baselineSamples = [];
    stopReason = 'manual';

    try {
      mediaRecorder = new root.MediaRecorder(activeStream, {
        mimeType: recorderMimeType,
        audioBitsPerSecond: 32000,
      });
    } catch (error) {
      cleanupStream();
      applyErrorState('unsupported', error?.message || '');
      return;
    }

    mediaRecorder.ondataavailable = (event) => {
      if (event?.data?.size) {
        recordedChunks.push(event.data);
      }
    };

    mediaRecorder.onerror = (event) => {
      cleanupStream();
      stopMonitor();
      applyErrorState(normalizeMicrophoneError(event?.error || event));
    };

    mediaRecorder.onstop = () => {
      handleRecordingStopped();
    };

    try {
      mediaRecorder.start(300);
      listening = true;
      requestBtn.disabled = false;
      requestBtn.textContent = 'Stop & transcribe';
      setStatus('info', 'Listening now...', 'Speak your prompt. Enhancivity will transcribe it after you pause, or you can press Stop manually.');
      setTranscript('Listening for your prompt...', true);
      startAudioMonitor();
    } catch (error) {
      cleanupStream();
      stopMonitor();
      applyErrorState('unknown', error?.message || '');
    }
  }

  function cancelCapture() {
    if (completed) {
      try { root.close(); } catch {}
      return;
    }

    stopReason = 'aborted';
    const recorder = mediaRecorder;
    try {
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
      }
    } catch {}
    try {
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
    } catch {}

    resetRecorderState();
    notifyCancellation();
    try { root.close(); } catch {}
  }

  requestBtn.addEventListener('click', () => {
    if (processing) return;
    if (listening) {
      stopCapture('manual');
      return;
    }
    startCapture();
  });

  closeBtn.addEventListener('click', cancelCapture);
  root.addEventListener('beforeunload', () => {
    notifyCancellation();
    stopMonitor();
    cleanupStream();
  });

  startCapture();
})(globalThis);
