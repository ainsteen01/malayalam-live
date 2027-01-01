// Microphone and screen. Recognition happens in worker.js.
let started;
const $ = id => document.getElementById(id);
const worker = new Worker("worker.js");
let ctx, stream, words = [];
const join = ws => ws.map((w, i) => (i && !w.join ? " " : "") + w.text).join("");

worker.onmessage = ({ data: m }) => {
  if (m.progress !== undefined) {
  const p = m.progress, spent = (performance.now() - started) / 1000;
  $("bar").hidden = false;
  $("bar").value = p;
  $("status").textContent = Math.round(p * 100) + "% done" +
    (p > 0.05 ? ", about " + Math.ceil(spent * (1 - p) / p) + " seconds left" : "");
  return;
}
  if (m.status) { $("status").textContent = m.status; return; }
  if (m.error) { release(); idle(m.error); return; }
  if (m.ready || m.stopped) { idle("Ready"); return; }
  const box = document.querySelector("article");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  for (const e of m.events || []) {
    if (e.type === "commit") { words.push(...e.words); $("draft").textContent = ""; }
    else if (e.type === "replace") { words = e.words; $("draft").textContent = ""; }
    else if (e.type === "partial") $("draft").textContent = join([...e.open, ...e.tail]);
    $("done").textContent = join(words);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
};

// Runs on the audio thread: collects 100 ms of samples, then sends them on
const worklet = `registerProcessor("tap", class extends AudioWorkletProcessor {
  buf = new Float32Array(1600); n = 0;
  process([input]) {
    for (const s of input[0] || []) {
      this.buf[this.n++] = s;
      if (this.n === 1600) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
});`;

function busy(on) {
  $("file").disabled = $("lang").disabled = on;
  $("drop").classList.toggle("off", on);
}
function idle(text) {
  $("bar").hidden = true;
  busy(false);
  $("btn").disabled = false; $("btn").textContent = "Start"; $("status").textContent = text;
}
function clear() { words = []; $("done").textContent = $("draft").textContent = ""; }

async function upload(file) {
  started = performance.now();
  if (!file || $("file").disabled) return;
  busy(true); $("btn").disabled = true; clear(); $("status").textContent = "Transcribing " + file.name + "…";
  try {
    const decoder = new AudioContext({ sampleRate: 16000 });
    const pcm = (await decoder.decodeAudioData(await file.arrayBuffer())).getChannelData(0).slice();
    decoder.close();
    worker.postMessage({ type: "file", pcm, lang: $("lang").value }, [pcm.buffer]);
  } catch (e) { idle("Could not read that file. Try MP3 or WAV."); }
}
$("file").onchange = e => { upload(e.target.files[0]); e.target.value = ""; };
$("drop").ondragover = e => { e.preventDefault(); $("drop").classList.add("over"); };
$("drop").ondragleave = () => $("drop").classList.remove("over");
$("drop").ondrop = e => { e.preventDefault(); $("drop").classList.remove("over"); upload(e.dataTransfer.files[0]); };

const text = () => ($("done").textContent + " " + $("draft").textContent).trim();
$("copy").onclick = () => navigator.clipboard.writeText(text()).then(() => $("status").textContent = "Copied");
$("save").onclick = () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text()], { type: "text/plain" }));
  link.download = "transcript.txt";
  link.click();
};

function release() {
  $("btn").style.setProperty("--level", 0);
  stream?.getTracks().forEach(t => t.stop());
  ctx?.close();
  stream = ctx = null;
}

async function start() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    ctx = new AudioContext({ sampleRate: 16000 }); // the model expects 16 kHz
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([worklet], { type: "text/javascript" })));
    const tap = new AudioWorkletNode(ctx, "tap");
    tap.port.onmessage = e => {
      $("btn").style.setProperty("--level", Math.min(1, Math.max(...e.data) * 3));
      worker.postMessage({ type: "audio", pcm: e.data }, [e.data.buffer]);
    };
    clear(); busy(true);
    worker.postMessage({ type: "start", lang: $("lang").value });
    ctx.createMediaStreamSource(stream).connect(tap);
    $("btn").textContent = "Stop"; $("status").textContent = "Listening…";
  } catch (e) { release(); idle("Microphone problem: " + e.message); }
}

$("btn").onclick = () => {
  if (!ctx) return start();
  release();
  $("btn").disabled = true;
  worker.postMessage({ type: "stop" });
};
