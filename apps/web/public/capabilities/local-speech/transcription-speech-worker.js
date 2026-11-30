// Executes only in the separate, explicitly prepared browser worker.
const SAMPLES_PER_SECOND = 16_000;
const MAX_SAMPLES = SAMPLES_PER_SECOND * 4;
let pipeline = null;
let TextStreamer = null;
let preparing = false;
let transcribing = false;

function allowPackagedFetch(files) {
  const original = globalThis.fetch.bind(globalThis);
  const allowed = new Set(files.map((path) => new URL(path, self.location.origin).href));
  globalThis.fetch = (resource, options) => {
    const originalUrl = resource instanceof Request ? resource.url : String(resource);
    const url = new URL(originalUrl, self.location.origin);
    if (url.origin !== self.location.origin || !allowed.has(url.href)) {
      return Promise.reject(new Error("unadmitted model asset"));
    }
    const method = options?.method ?? (resource instanceof Request ? resource.method : "GET");
    if (
      method.toUpperCase() !== "GET" ||
      options?.body != null ||
      (resource instanceof Request && resource.body !== null)
    ) {
      return Promise.reject(new Error("invalid model asset request"));
    }
    return original(url.href, {
      credentials: "omit",
      redirect: "error",
      signal: options?.signal ?? (resource instanceof Request ? resource.signal : undefined),
    });
  };
}

function observePreparation(resources, id) {
  const loaded = new Map();
  const runtimePath = resources.bundle.slice(0, resources.bundle.lastIndexOf("/") + 1);
  const admitted = new Set(resources.files);
  let lastReport = -Infinity;
  function report() {
    let loadedBytes = 0;
    for (const bytes of loaded.values()) loadedBytes += bytes;
    self.postMessage({ id, loadedBytes });
    lastReport = performance.now();
  }
  function observe(path, bytes) {
    if (!Number.isSafeInteger(bytes) || bytes <= (loaded.get(path) ?? 0)) return;
    loaded.set(path, bytes);
    if (performance.now() - lastReport >= 100) report();
  }
  // Module imports and WASM bypass the model loader's progress callback.
  function resourcesLoaded(entries) {
    for (const entry of entries) {
      const url = new URL(entry.name);
      if (
        url.origin === self.location.origin &&
        (admitted.has(url.pathname) || url.pathname.startsWith(runtimePath))
      )
        observe(url.pathname, entry.decodedBodySize);
    }
  }
  const observer = new PerformanceObserver((list) => resourcesLoaded(list.getEntries()));
  observer.observe({ type: "resource", buffered: true });
  return {
    progress(event) {
      if (event?.status !== "progress" || typeof event.file !== "string") return;
      const path = `${resources.modelRoot + resources.modelKey}/${event.file}`;
      if (admitted.has(path)) observe(path, event.loaded);
    },
    finish() {
      resourcesLoaded(observer.takeRecords());
      observer.disconnect();
      report();
    },
  };
}

async function prepare(resources, id) {
  if (preparing || pipeline !== null || !resources.bundle.startsWith("/capabilities/local-speech/"))
    throw new Error("invalid profile");
  preparing = true;
  allowPackagedFetch(resources.files);
  // This bundle is a release-verified same-origin artifact; it is not loaded
  // from a CDN or discovered via model metadata.
  const delivery = observePreparation(resources, id);
  try {
    const speech = await import(resources.bundle);
    TextStreamer = speech.TextStreamer;
    speech.env.allowRemoteModels = false;
    speech.env.allowLocalModels = true;
    speech.env.localModelPath = resources.modelRoot;
    speech.env.useBrowserCache = true;
    const wasm = speech.env.backends.onnx.wasm;
    wasm.wasmPaths = resources.wasmRoot;
    wasm.numThreads = 1;
    wasm.proxy = false;
    pipeline = await speech.pipeline("automatic-speech-recognition", resources.modelKey, {
      device: "webgpu",
      progress_callback: delivery.progress,
      dtype: { encoder_model: "fp32", decoder_model_merged: "q4" },
      local_files_only: true,
    });
  } finally {
    delivery.finish();
  }
}

async function transcribe(samples, kind, id) {
  if (
    (kind !== "preview" && kind !== "final") ||
    pipeline === null ||
    transcribing ||
    !(samples instanceof Float32Array) ||
    samples.length === 0 ||
    samples.length > MAX_SAMPLES
  )
    throw new Error("ineligible samples");
  transcribing = true;
  try {
    if (!samples.some((sample) => sample !== 0)) return [];
    if (kind === "preview") {
      let text = "";
      const streamer = new TextStreamer(pipeline.tokenizer, {
        skip_prompt: true,
        callback_function: (words) => {
          text += words;
          if (text.trim() && text.length <= 2000) self.postMessage({ id, preview: text });
        },
      });
      const hypothesis = await pipeline(samples, {
        streamer,
        return_timestamps: false,
        max_new_tokens: 32,
      });
      return hypothesis.text;
    }
    const duration = samples.length / SAMPLES_PER_SECOND;
    const { processor, model, tokenizer } = pipeline;
    const timePrecision =
      processor.feature_extractor.config.chunk_length / model.config.max_source_positions;
    // Transformers.js 3.8.1 counts 10 ms feature frames, then slices the
    // 20 ms encoder attention axis by that count, including padded audio.
    // Pass the actual encoder frame count through the same word decoder.
    const encoderFrames = Math.floor(samples.length / (timePrecision * SAMPLES_PER_SECOND));
    if (encoderFrames === 0) return { kind: "alignment-gap", reason: "missing-word-alignment" };
    const { input_features: inputs } = await processor(samples);
    const { sequences, token_timestamps: timings } = await model.generate({
      inputs,
      num_frames: encoderFrames,
      return_token_timestamps: true,
      return_timestamps: false,
      max_new_tokens: 96,
    });
    const [modelText, { chunks }] = tokenizer._decode_asr(
      [
        {
          tokens: sequences.tolist()[0],
          token_timestamps: timings.tolist()[0].map((value) => Math.round(value * 100) / 100),
          stride: [duration, 0, 0],
        },
      ],
      {
        return_timestamps: "word",
        time_precision: timePrecision,
        force_full_sequences: false,
      },
    );
    if (!Array.isArray(chunks)) throw new Error("timed result unavailable");
    let firstStart = null;
    let lastEnd = 0;
    let text = "";
    for (const word of chunks) {
      const [start, end] = Array.isArray(word?.timestamp) ? word.timestamp : [];
      if (
        typeof start !== "number" ||
        typeof end !== "number" ||
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        typeof word?.text !== "string"
      ) {
        return { kind: "alignment-gap", reason: "missing-word-alignment" };
      }
      // Whisper can align several tokens to the same 20 ms frame. Only the
      // enclosing turn needs positive duration. Its inputs still need to be
      // ordered and wholly contained in the samples sent for this request.
      if (start < lastEnd || end < start) {
        return { kind: "alignment-gap", reason: "reversed-word-alignment" };
      }
      if (end > duration) {
        return { kind: "alignment-gap", reason: "word-outside-capture-window" };
      }
      firstStart ??= start;
      lastEnd = end;
      text += word.text;
    }
    if (firstStart !== null && lastEnd > firstStart && text.trim() !== "") {
      return [{ startMs: firstStart * 1_000, endMs: lastEnd * 1_000, text }];
    }
    if (firstStart !== null) return { kind: "alignment-gap", reason: "empty-turn-alignment" };
    return typeof modelText === "string" && modelText.trim() !== ""
      ? { kind: "alignment-gap", reason: "no-word-alignment" }
      : [];
  } finally {
    samples.fill(0);
    transcribing = false;
  }
}

self.onmessage = async ({ data }) => {
  const { id, type } = data ?? {};
  if (!Number.isSafeInteger(id)) return;
  try {
    let result;
    if (type === "prepare") {
      await prepare(data.resources, id);
      result = null;
    } else if (type === "transcribe") {
      result = await transcribe(data.samples, data.kind, id);
    } else return;
    self.postMessage({ id, ok: true, result });
  } catch {
    // No source text, audio bytes, context identifiers or URLs leave this worker.
    self.postMessage({ id, ok: false });
  }
};
