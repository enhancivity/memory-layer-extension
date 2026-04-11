(function initEnhancivityVoiceInput(root) {
  'use strict';

  const VOICE_CAPTURE_PAGE = 'voice_permission.html';
  const VOICE_CAPTURE_RESULT = 'enh_voice_capture_result';
  const VOICE_CAPTURE_CANCELLED = 'enh_voice_capture_cancelled';
  const MAX_INLINE_CAPTURE_MS = 15000;
  const LATE_TRANSCRIPT_GRACE_MS = 180;
  const SILENCE_AFTER_SPEECH_MS = 1400;
  const VOICE_ACTIVITY_SAMPLE_MS = 120;

  function getSpeechRecognitionCtor() {
    return root.SpeechRecognition || root.webkitSpeechRecognition || null;
  }

  function getUserMediaFn() {
    return root.navigator?.mediaDevices?.getUserMedia?.bind(root.navigator.mediaDevices) || null;
  }

  function getPermissionsQueryFn() {
    return root.navigator?.permissions?.query?.bind(root.navigator.permissions) || null;
  }

  function getMediaRecorderCtor() {
    return root.MediaRecorder || null;
  }

  function getVoiceTestHooks() {
    return root.__enhancivityVoiceTestHooks || null;
  }

  function getPlatformName() {
    const uaPlatform = String(root.navigator?.userAgentData?.platform || '').toLowerCase();
    const legacyPlatform = String(root.navigator?.platform || '').toLowerCase();
    const userAgent = String(root.navigator?.userAgent || '').toLowerCase();
    const source = `${uaPlatform} ${legacyPlatform} ${userAgent}`;

    if (source.includes('mac')) return 'macos';
    if (source.includes('win')) return 'windows';
    if (source.includes('linux')) return 'linux';
    return 'other';
  }

  function dispatchInputEvent(input) {
    const EventCtor = input?.ownerDocument?.defaultView?.Event || Event;
    input.dispatchEvent(new EventCtor('input', { bubbles: true }));
  }

  function combineTranscript(prefix, transcript) {
    const safePrefix = String(prefix || '').trim();
    const safeTranscript = String(transcript || '').trim();
    if (!safePrefix) return safeTranscript;
    if (!safeTranscript) return safePrefix;
    return `${safePrefix} ${safeTranscript}`.trim();
  }

  function createSessionId() {
    return `voice_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function buildErrorMessage(errorCode) {
    const platform = getPlatformName();
    switch (errorCode) {
      case 'capture-window-failed':
        return 'Enhancivity could not open the voice recorder window. Please try again.';
      case 'dismissed':
        return 'The microphone prompt was dismissed before access was granted. Please try again and approve it in Chrome.';
      case 'not-allowed':
        if (platform === 'windows') {
          return 'Microphone permission was blocked. Allow the mic in Chrome, then check Windows Settings > Privacy & security > Microphone and make sure Google Chrome is allowed.';
        }
        if (platform === 'macos') {
          return 'Microphone permission was blocked. Allow the mic in Chrome, then check System Settings > Privacy & Security > Microphone and make sure Google Chrome is enabled.';
        }
        return 'Microphone permission was blocked. Please allow voice input in Chrome and try again.';
      case 'service-not-allowed':
        return 'Voice transcription is unavailable right now. Please try again in a moment or type your prompt instead.';
      case 'no-speech':
        return 'No speech was detected in the recording. Please try again.';
      case 'audio-capture':
        return 'No microphone was found. Please check your device and try again.';
      case 'network':
        return 'Voice transcription hit a network issue. Please try again.';
      case 'transcription-failed':
        return "Enhancivity couldn't transcribe that recording. Please try again.";
      case 'too-large':
        return 'That recording was too long. Please keep it shorter and try again.';
      case 'unauthenticated':
        return 'Your Enhancivity session expired. Please sign in again before using voice input.';
      case 'aborted':
        return '';
      case 'unsupported':
        return 'Voice transcription is unavailable in this browser. Typing still works.';
      default:
        return 'Voice input failed. Please try again.';
    }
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
    if (name === 'securityerror') return 'service-not-allowed';
    return 'unknown';
  }

  async function getMicrophonePermissionState() {
    const queryPermission = getPermissionsQueryFn();
    if (!queryPermission) return 'unknown';

    try {
      const result = await queryPermission({ name: 'microphone' });
      return String(result?.state || 'unknown');
    } catch {
      return 'unknown';
    }
  }

  async function openVoiceCaptureWindow(sessionId) {
    const hooks = getVoiceTestHooks();
    if (typeof hooks?.openVoiceCaptureWindow === 'function') {
      return hooks.openVoiceCaptureWindow(VOICE_CAPTURE_PAGE, sessionId);
    }

    const runtime = root.chrome?.runtime;
    if (!runtime?.getURL) return { opened: false };

    const captureUrl = `${runtime.getURL(VOICE_CAPTURE_PAGE)}?sessionId=${encodeURIComponent(sessionId)}`;

    try {
      if (root.chrome?.windows?.create) {
        const win = await root.chrome.windows.create({
          url: captureUrl,
          type: 'popup',
          width: 460,
          height: 360,
          focused: true,
        });
        return { opened: true, windowId: win?.id ?? null };
      }
    } catch {}

    try {
      if (root.chrome?.tabs?.create) {
        const tab = await root.chrome.tabs.create({
          url: captureUrl,
          active: true,
        });
        return { opened: true, tabId: tab?.id ?? null };
      }
    } catch {}

    return { opened: false };
  }

  async function closeVoiceCaptureWindow(ref) {
    const hooks = getVoiceTestHooks();
    if (typeof hooks?.closeVoiceCaptureWindow === 'function') {
      await hooks.closeVoiceCaptureWindow(ref || null);
      return;
    }

    try {
      if (ref?.windowId && root.chrome?.windows?.remove) {
        await root.chrome.windows.remove(ref.windowId);
        return;
      }
    } catch {}

    try {
      if (ref?.tabId && root.chrome?.tabs?.remove) {
        await root.chrome.tabs.remove(ref.tabId);
      }
    } catch {}
  }

  function sendRuntimeRequest(payload) {
    return new Promise((resolve, reject) => {
      try {
        if (!root.chrome?.runtime?.sendMessage) {
          reject(new Error('Enhancivity runtime messaging is unavailable.'));
          return;
        }
        root.chrome.runtime.sendMessage(payload, (response) => {
          const runtimeError = root.chrome?.runtime?.lastError;
          if (runtimeError) {
            reject(new Error(runtimeError.message || 'Enhancivity runtime messaging failed.'));
            return;
          }
          resolve(response || null);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function createController(options = {}) {
    const {
      button,
      input,
      onError,
      onStateChange,
      useCaptureWindow = false,
    } = options;

    if (!button || !input) {
      throw new Error('EnhancivityVoiceInput.createController requires both button and input.');
    }

    let promptPrefix = '';
    let activeCaptureSessionId = null;
    let activeCaptureRef = null;

    let mediaRecorder = null;
    let activeStream = null;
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
    let isPreparing = false;
    let isListening = false;
    let isProcessing = false;
    let stopReason = 'manual';
    let recognition = null;
    let recognitionFinalTranscript = '';
    let recognitionInterimTranscript = '';
    let recognitionStarted = false;
    let recognitionEnded = true;
    let recognitionPromise = Promise.resolve('');
    let resolveRecognitionPromise = null;
    let recognitionErrorCode = '';

    function isInlineCaptureSupported() {
      return Boolean(getUserMediaFn() && getMediaRecorderCtor());
    }

    function emitState(state) {
      if (typeof onStateChange === 'function') {
        onStateChange({
          state,
          supported: useCaptureWindow ? true : isInlineCaptureSupported(),
          listening: state === 'listening' || state === 'capturing' || state === 'processing',
          captureWindow: state === 'capturing',
        });
      }
    }

    function updateButtonState(state) {
      const supported = useCaptureWindow ? true : isInlineCaptureSupported();
      const disabled = state === 'unsupported' || state === 'processing';
      const label = state === 'capturing'
        ? 'Voice recorder open'
        : state === 'listening'
          ? 'Stop voice input'
          : state === 'processing'
            ? 'Transcribing voice input'
            : state === 'requesting'
              ? 'Requesting microphone access'
              : supported
                ? 'Start voice input'
                : 'Voice input unavailable';

      button.disabled = disabled;
      button.dataset.voiceState = state;
      button.classList.toggle('recording', state === 'listening');
      button.classList.toggle('requesting', state === 'requesting' || state === 'capturing' || state === 'processing');
      button.setAttribute('aria-label', label);
      button.title = disabled ? 'Voice input is unavailable in this browser.' : label;
      emitState(state);
    }

    function applyCapturedTranscript(transcript) {
      input.value = combineTranscript(promptPrefix, transcript);
      dispatchInputEvent(input);
    }

    function handleError(errorCode) {
      const message = buildErrorMessage(errorCode);
      if (message && typeof onError === 'function') {
        onError(message, errorCode);
      }
    }

    function stopInlineMonitor() {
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

    function cleanupInlineStream() {
      for (const track of activeStream?.getTracks?.() || []) {
        try { track.stop(); } catch {}
      }
      activeStream = null;
    }

    function resetInlineCaptureState() {
      stopInlineMonitor();
      cleanupInlineStream();
      mediaRecorder = null;
      recordedChunks = [];
      recorderMimeType = 'audio/webm';
      captureStartedAt = 0;
      lastSpeechAt = 0;
      heardSpeech = false;
      baselineSamples = [];
      isPreparing = false;
      isListening = false;
      isProcessing = false;
      stopReason = 'manual';
      resetRecognitionFallbackState();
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

    function currentRecognitionTranscript() {
      return combineTranscript(recognitionFinalTranscript, recognitionInterimTranscript);
    }

    function resolveRecognitionWaiter() {
      if (typeof resolveRecognitionPromise === 'function') {
        const resolve = resolveRecognitionPromise;
        resolveRecognitionPromise = null;
        resolve(currentRecognitionTranscript());
      }
    }

    function resetRecognitionFallbackState() {
      recognitionFinalTranscript = '';
      recognitionInterimTranscript = '';
      recognitionStarted = false;
      recognitionEnded = true;
      recognitionErrorCode = '';
      recognitionPromise = Promise.resolve('');
      resolveRecognitionPromise = null;
    }

    function ensureSpeechRecognitionFallback() {
      const SpeechRecognitionCtor = getSpeechRecognitionCtor();
      if (!SpeechRecognitionCtor) return null;
      if (recognition) return recognition;

      recognition = new SpeechRecognitionCtor();
      recognition.continuous = true;
      recognition.interimResults = true;

      recognition.onstart = function onstart() {
        recognitionStarted = true;
        recognitionEnded = false;
      };

      recognition.onresult = function onresult(event) {
        let nextInterimTranscript = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const transcript = String(result?.[0]?.transcript || '').trim();
          if (!transcript) continue;
          if (result.isFinal) {
            recognitionFinalTranscript = combineTranscript(recognitionFinalTranscript, transcript);
          } else {
            nextInterimTranscript = combineTranscript(nextInterimTranscript, transcript);
          }
        }
        recognitionInterimTranscript = nextInterimTranscript;
      };

      recognition.onerror = function onerror(event) {
        recognitionErrorCode = String(event?.error || '');
        recognitionStarted = false;
        recognitionEnded = true;
        resolveRecognitionWaiter();
      };

      recognition.onend = function onend() {
        recognitionStarted = false;
        recognitionEnded = true;
        resolveRecognitionWaiter();
      };

      return recognition;
    }

    function startSpeechRecognitionFallback() {
      const instance = ensureSpeechRecognitionFallback();
      if (!instance) return;

      recognitionFinalTranscript = '';
      recognitionInterimTranscript = '';
      recognitionStarted = false;
      recognitionEnded = false;
      recognitionErrorCode = '';
      recognitionPromise = new Promise((resolve) => {
        resolveRecognitionPromise = resolve;
      });

      try {
        instance.lang = input.getAttribute('lang') || root.document?.documentElement?.lang || root.navigator?.language || 'en-US';
        instance.start();
      } catch {
        recognitionEnded = true;
        resolveRecognitionWaiter();
      }
    }

    function stopSpeechRecognitionFallback() {
      if (!recognition) return;
      try {
        recognition.stop();
      } catch {
        recognitionEnded = true;
        resolveRecognitionWaiter();
      }
    }

    async function resolveSpeechRecognitionFallbackTranscript(timeoutMs = 1200) {
      const immediateTranscript = currentRecognitionTranscript();
      if (immediateTranscript) return immediateTranscript;
      if (!recognition) return '';

      const timeoutResult = new Promise((resolve) => {
        root.setTimeout(() => resolve(currentRecognitionTranscript()), timeoutMs);
      });

      const transcript = await Promise.race([recognitionPromise, timeoutResult]);
      const normalizedTranscript = String(transcript || '').trim();
      if (normalizedTranscript) return normalizedTranscript;

      const graceDeadline = Date.now() + Math.min(timeoutMs, LATE_TRANSCRIPT_GRACE_MS);
      while (Date.now() < graceDeadline) {
        await new Promise((resolve) => {
          root.setTimeout(resolve, 25);
        });
        const lateTranscript = currentRecognitionTranscript();
        if (lateTranscript) return lateTranscript;
      }

      return String(currentRecognitionTranscript() || '').trim();
    }

    function buildRecorderMimeType() {
      const MediaRecorderCtor = getMediaRecorderCtor();
      if (typeof MediaRecorderCtor?.isTypeSupported === 'function') {
        if (MediaRecorderCtor.isTypeSupported('audio/webm;codecs=opus')) return 'audio/webm;codecs=opus';
        if (MediaRecorderCtor.isTypeSupported('audio/webm')) return 'audio/webm';
        if (MediaRecorderCtor.isTypeSupported('audio/ogg;codecs=opus')) return 'audio/ogg;codecs=opus';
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

    function startInlineAudioMonitor() {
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
        stopInlineMonitor();
        return;
      }

      monitorTimerId = root.setInterval(() => {
        if (!isListening || isProcessing) return;

        const now = Date.now();
        const elapsed = now - captureStartedAt;
        const rms = measureRms();

        if (baselineSamples.length < 8) {
          baselineSamples.push(rms);
        }

        if (rms > currentSpeechThreshold()) {
          heardSpeech = true;
          lastSpeechAt = now;
        }

        if (heardSpeech && now - lastSpeechAt >= SILENCE_AFTER_SPEECH_MS) {
          stopInlineCapture('auto-stop');
          return;
        }

        if (elapsed >= MAX_INLINE_CAPTURE_MS) {
          stopInlineCapture('max-duration');
        }
      }, VOICE_ACTIVITY_SAMPLE_MS);
    }

    async function transcribeInlineRecording(audioBlob) {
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

    async function handleInlineRecordingStopped() {
      const audioBlob = new Blob(recordedChunks, { type: recorderMimeType || 'audio/webm' });
      stopInlineMonitor();
      cleanupInlineStream();
      mediaRecorder = null;
      recordedChunks = [];

      if (stopReason === 'aborted') {
        updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
        return;
      }

      if (!audioBlob.size) {
        resetInlineCaptureState();
        updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
        handleError('no-speech');
        return;
      }

      isProcessing = true;
      isListening = false;
      isPreparing = false;
      updateButtonState('processing');

      try {
        const transcript = await transcribeInlineRecording(audioBlob);
        applyCapturedTranscript(transcript);
      } catch (error) {
        const fallbackTranscript = await resolveSpeechRecognitionFallbackTranscript();
        if (fallbackTranscript) {
          applyCapturedTranscript(fallbackTranscript);
        } else {
          handleError(String(error?.code || recognitionErrorCode || 'transcription-failed'));
        }
      } finally {
        resetInlineCaptureState();
        updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
      }
    }

    async function requestInlineMicrophoneStream() {
      const getUserMedia = getUserMediaFn();
      if (!getUserMedia) {
        handleError('unsupported');
        return false;
      }

      const permissionState = await getMicrophonePermissionState();
      if (permissionState === 'denied') {
        handleError('not-allowed');
        return false;
      }

      updateButtonState('requesting');
      try {
        activeStream = await getUserMedia({ audio: true });
        return true;
      } catch (err) {
        updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
        handleError(normalizeMicrophoneError(err));
        return false;
      }
    }

    function resetExternalCapture() {
      activeCaptureSessionId = null;
      activeCaptureRef = null;
      updateButtonState(useCaptureWindow || isInlineCaptureSupported() ? 'idle' : 'unsupported');
    }

    async function stopExternalCapture() {
      if (!activeCaptureSessionId) return;
      const ref = activeCaptureRef;
      resetExternalCapture();
      await closeVoiceCaptureWindow(ref);
    }

    async function startExternalCapture() {
      if (activeCaptureSessionId) return true;

      promptPrefix = input.value;
      activeCaptureSessionId = createSessionId();
      updateButtonState('capturing');

      const launchResult = await openVoiceCaptureWindow(activeCaptureSessionId);
      if (!launchResult || launchResult.opened === false) {
        resetExternalCapture();
        handleError('capture-window-failed');
        return false;
      }

      activeCaptureRef = {
        windowId: launchResult.windowId ?? null,
        tabId: launchResult.tabId ?? null,
      };

      if (launchResult.transcript) {
        applyCapturedTranscript(launchResult.transcript);
        resetExternalCapture();
        return true;
      }

      if (launchResult.errorCode) {
        resetExternalCapture();
        handleError(launchResult.errorCode);
        return false;
      }

      return true;
    }

    async function startInlineCapture() {
      if (isListening || isPreparing || isProcessing) return true;

      promptPrefix = input.value;
      resetInlineCaptureState();

      const hooks = getVoiceTestHooks();
      if (typeof hooks?.startInlineCapture === 'function') {
        updateButtonState('requesting');
        const result = await hooks.startInlineCapture({
          promptPrefix,
          permissionState: await getMicrophonePermissionState(),
        });
        if (result?.transcript) {
          applyCapturedTranscript(result.transcript);
          updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
          return true;
        }
        if (result?.errorCode) {
          updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
          handleError(result.errorCode);
          return false;
        }
        updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
        return true;
      }

      if (!isInlineCaptureSupported()) {
        updateButtonState('unsupported');
        handleError('unsupported');
        return false;
      }

      isPreparing = true;
      const microphoneReady = await requestInlineMicrophoneStream();
      if (!microphoneReady) {
        isPreparing = false;
        return false;
      }

      recorderMimeType = buildRecorderMimeType();
      recordedChunks = [];

      try {
        const MediaRecorderCtor = getMediaRecorderCtor();
        mediaRecorder = recorderMimeType
          ? new MediaRecorderCtor(activeStream, { mimeType: recorderMimeType })
          : new MediaRecorderCtor(activeStream);
      } catch {
        resetInlineCaptureState();
        updateButtonState('unsupported');
        handleError('unsupported');
        return false;
      }

      mediaRecorder.ondataavailable = function ondataavailable(event) {
        if (event?.data?.size) {
          recordedChunks.push(event.data);
        }
      };

      mediaRecorder.onerror = function onerror(event) {
        const errorCode = normalizeMicrophoneError(event?.error || event);
        resetInlineCaptureState();
        updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
        handleError(errorCode);
      };

      mediaRecorder.onstop = function onstop() {
        void handleInlineRecordingStopped();
      };

      captureStartedAt = Date.now();
      lastSpeechAt = captureStartedAt;
      heardSpeech = false;
      baselineSamples = [];
      startInlineAudioMonitor();
      startSpeechRecognitionFallback();

      try {
        mediaRecorder.start();
      } catch (error) {
        resetInlineCaptureState();
        updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
        handleError(normalizeMicrophoneError(error));
        return false;
      }

      isPreparing = false;
      isListening = true;
      updateButtonState('listening');
      return true;
    }

    function stopInlineCapture(reason = 'manual') {
      if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
      stopReason = reason;
      isListening = false;
      isPreparing = false;
      isProcessing = true;
      updateButtonState('processing');
      stopSpeechRecognitionFallback();
      try {
        mediaRecorder.stop();
      } catch {
        resetInlineCaptureState();
        updateButtonState(isInlineCaptureSupported() ? 'idle' : 'unsupported');
        handleError('unknown');
      }
    }

    function handleRuntimeMessage(message) {
      if (!message || !activeCaptureSessionId) return;
      if (message.sessionId !== activeCaptureSessionId) return;

      if (message.type === VOICE_CAPTURE_RESULT) {
        if (message.transcript) {
          applyCapturedTranscript(message.transcript);
        } else if (message.errorCode) {
          handleError(message.errorCode);
        }
        resetExternalCapture();
      }

      if (message.type === VOICE_CAPTURE_CANCELLED) {
        if (message.errorCode && message.errorCode !== 'aborted') {
          handleError(message.errorCode);
        }
        resetExternalCapture();
      }
    }

    async function handleButtonClick(event) {
      event.preventDefault();
      if (useCaptureWindow) {
        if (activeCaptureSessionId) {
          await stopExternalCapture();
          return;
        }
        startExternalCapture();
        return;
      }

      if (isListening) {
        stopInlineCapture();
        return;
      }

      if (isPreparing || isProcessing) return;
      startInlineCapture();
    }

    function destroy() {
      button.removeEventListener('click', handleButtonClick);
      try { root.chrome?.runtime?.onMessage?.removeListener(handleRuntimeMessage); } catch {}
      if (useCaptureWindow) {
        void stopExternalCapture();
      } else if (isListening || mediaRecorder) {
        stopReason = 'aborted';
        stopSpeechRecognitionFallback();
        try { mediaRecorder?.stop?.(); } catch {}
        resetInlineCaptureState();
      } else {
        resetInlineCaptureState();
      }
    }

    button.addEventListener('click', handleButtonClick);
    try { root.chrome?.runtime?.onMessage?.addListener(handleRuntimeMessage); } catch {}
    updateButtonState(useCaptureWindow || isInlineCaptureSupported() ? 'idle' : 'unsupported');

    return {
      start: useCaptureWindow ? startExternalCapture : startInlineCapture,
      stop: useCaptureWindow ? stopExternalCapture : stopInlineCapture,
      destroy,
      isListening: function isListeningNow() {
        return useCaptureWindow ? Boolean(activeCaptureSessionId) : isListening;
      },
      isSupported: function isSupported() {
        return useCaptureWindow ? true : isInlineCaptureSupported();
      },
    };
  }

  root.EnhancivityVoiceInput = {
    createController,
  };
})(globalThis);
