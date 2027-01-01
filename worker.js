let x, model, session = 0;
const mem = () => new Uint8Array(x.memory.buffer);
const str = p => { const m = mem(); let e = p; while (m[e]) e++; return new TextDecoder().decode(m.slice(p, e)); };
function put(bytes, alloc = x.tinyasr_alloc) { const p = alloc(bytes.length); mem().set(bytes, p); return p; }

async function get(url) {
  const cache = await caches.open("models-v1");
  let r = await cache.match(url);
  if (!r) {
    r = await fetch(url);
    if (!r.ok) throw new Error(url + " not found (" + r.status + ")");
    if (url.endsWith(".tzf.gz")) {
      const total = Number(r.headers.get("content-length"));
      const reader = r.body.getReader(), parts = [];
      let done = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        parts.push(chunk.value);
        done += chunk.value.length;
        postMessage({ status: total
          ? "Downloading model: " + Math.min(100, Math.round(100 * done / total)) + "%"
          : "Downloading model: " + (done / 1e6).toFixed(1) + " MB" });
      }
      r = new Response(new Blob(parts));
    }
    await cache.put(url, r.clone()).catch(() => {});
  }
  let b = new Uint8Array(await r.arrayBuffer());
  if (b[0] === 0x1f && b[1] === 0x8b)
    b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  return b;
}

async function init() {
  const env = { now: () => performance.now() / 1000, parallel_for: () => {} };
  x = (await WebAssembly.instantiate(await get("tinyasr.wasm"), { env })).instance.exports;
  const asr = await get("ta-te-kn-ml.tzf.gz"), vad = await get("silero_vad.onnx.gz");
  const a = put(asr), v = put(vad), err = x.tinyasr_alloc(256);
  mem()[err] = 0;
  model = x.tinyasr_load(a, asr.length, v, vad.length, err, 256);
  if (!model) throw new Error(str(err) || "Could not load the model");
  x.tinyasr_dealloc(a, asr.length); x.tinyasr_dealloc(v, vad.length); x.tinyasr_dealloc(err, 256);
}

function finish() {
  if (!session) return;
  postMessage({ events: JSON.parse(str(x.tinyasr_session_finish(session))) });
  x.tinyasr_session_free(session);
  session = 0;
}

function transcribeFile(pcm, lang) {
  const code = new TextEncoder().encode(lang + "\0"), l = put(code), err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const f = x.tinyasr_file_new(model, l, 1, err, 512);
  if (!f) throw new Error(str(err) || "Could not start");
  x.tinyasr_dealloc(l, code.length); x.tinyasr_dealloc(err, 512);
  const total = pcm.length / 16000;
  const drain = () => {
  for (let r; (r = x.tinyasr_file_next(f));) {
    postMessage({ events: [{ type: "commit", words: JSON.parse(str(r)) }] });
    postMessage({ progress: Math.min(1, x.tinyasr_file_position(f) / total) });
  }
};
  for (let i = 0; i < pcm.length; i += 80000) {
    const chunk = pcm.subarray(i, i + 80000), p = x.tinyasr_alloc(chunk.length * 4);
    new Float32Array(x.memory.buffer, p, chunk.length).set(chunk);
    x.tinyasr_file_push(f, p, chunk.length);
    x.tinyasr_dealloc(p, chunk.length * 4);
    drain();
  }
  x.tinyasr_file_finish(f); drain();
  x.tinyasr_file_free(f);
  postMessage({ stopped: true });
}

function handle({ type, pcm, lang }) {
  if (type === "file") return transcribeFile(pcm, lang);
  if (type === "start") {
    finish();
    const code = new TextEncoder().encode(lang + "\0"), l = put(code), err = x.tinyasr_alloc(512);
    mem()[err] = 0;
    session = x.tinyasr_session_new(model, l, x.tinyasr_clock(), 1, 0, err, 512);
    if (!session) throw new Error(str(err) || "Could not start");
    x.tinyasr_dealloc(l, code.length); x.tinyasr_dealloc(err, 512);
  } else if (type === "audio" && session) {
    const p = x.tinyasr_alloc(pcm.length * 4);
    new Float32Array(x.memory.buffer, p, pcm.length).set(pcm);
    postMessage({ events: JSON.parse(str(x.tinyasr_session_push(session, p, pcm.length))) });
    x.tinyasr_dealloc(p, pcm.length * 4);
  } else if (type === "stop") {
    finish();
    postMessage({ stopped: true });
  }
}

const ready = init();
onmessage = ({ data }) => ready.then(() => handle(data)).catch(e => postMessage({ error: e.message }));
ready.then(() => postMessage({ ready: true }), e => postMessage({ error: e.message }));
